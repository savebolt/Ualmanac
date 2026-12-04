//! Account registry and per-account storage layout.
//!
//! LeADS used to keep one Moodle token and one WebView2 profile. This module
//! splits both per account:
//!
//! ```text
//! %APPDATA%\id.ac.upnvj.leads.app\
//!   accounts.json                 registry + activeId
//!   accounts\<id>\
//!     cache\ settings.json notify-state.json background.png
//!
//! %LOCALAPPDATA%\id.ac.upnvj.leads.app\
//!   EBWebView\                    profile of the first (legacy) account
//!   accounts\<id>\webview\        profile of accounts two and three
//! ```
//!
//! Everything here takes paths as arguments: no `AppHandle`, no `app_dir()`,
//! so the whole module is unit-testable without a Tauri app.
//!
//! The token lives in the registry (`Account::token`), not in `session.json`.
//! `migrate()` moves the old token over once and deletes the old file;
//! `set_token()` is the only way it is written afterwards.
//!
//! Design: `LeADS/Architecture/Multi akun.md` in the vault.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Accounts are capped so the disk cost of one Chromium profile per account
/// stays bounded (D6).
pub(crate) const MAX_ACCOUNTS: usize = 3;
/// Registry format. 2 = per-account layout with the token inside the registry.
pub(crate) const SCHEMA: u32 = 2;

const REGISTRY: &str = "accounts.json";
const ACCOUNTS: &str = "accounts";
/// Where a new account's profile goes inside its data folder.
const WEBVIEW: &str = "webview";
const CACHE: &str = "cache";
const PROFILE_CACHE: &str = "profile.json";
/// Files owned by an account, moved into `accounts/<id>/` by `migrate`.
const LEGACY_FILES: [&str; 3] = ["settings.json", "notify-state.json", "background.png"];
const LEGACY_SESSION: &str = "session.json";

/* ---------------------------------------------------------------- types */

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Account {
    /// Slug, e.g. `u27535`. Stable across label renames and safe as a folder name.
    pub id: String,
    pub label: String,
    /// The sign-in identity, as Moodle reports it. `email` is often empty on
    /// portals that hide it from the web service, so `name` is what the account
    /// menu falls back to when two accounts would otherwise look identical.
    #[serde(default)]
    pub name: Option<String>,
    pub email: Option<String>,
    pub userid: Option<i64>,
    pub token: Option<String>,
    /// `None` means the legacy `EBWebView` profile (D7).
    pub data_directory: Option<String>,
    pub saved_at: u64,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AccountsFile {
    pub schema: u32,
    pub active_id: Option<String>,
    pub accounts: Vec<Account>,
}

impl Default for AccountsFile {
    fn default() -> Self {
        Self {
            schema: SCHEMA,
            active_id: None,
            accounts: Vec::new(),
        }
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/* ------------------------------------------------------------- registry */

pub(crate) fn registry_path(root: &Path) -> PathBuf {
    root.join(REGISTRY)
}

/// Missing, unreadable or malformed registry all mean "no accounts yet". A
/// broken file must never stop the app from opening.
pub(crate) fn load(root: &Path) -> AccountsFile {
    let text = match std::fs::read_to_string(registry_path(root)) {
        Ok(text) => text,
        Err(_) => return AccountsFile::default(),
    };
    serde_json::from_str(&text).unwrap_or_default()
}

pub(crate) fn save(root: &Path, file: &AccountsFile) -> Result<(), String> {
    std::fs::create_dir_all(root).map_err(|e| format!("could not create app data dir: {e}"))?;
    let text = serde_json::to_string_pretty(file)
        .map_err(|e| format!("could not encode accounts: {e}"))?;
    let path = registry_path(root);
    // Write beside the target and rename, so an interrupted write leaves the
    // previous registry readable instead of a truncated one.
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("could not write accounts: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("could not replace accounts: {e}")
    })
}

pub(crate) fn active_id(root: &Path) -> Option<String> {
    let file = load(root);
    let id = file.active_id?;
    if file.accounts.iter().any(|a| a.id == id) {
        Some(id)
    } else {
        None
    }
}

pub(crate) fn set_active(root: &Path, id: Option<&str>) -> Result<(), String> {
    let mut file = load(root);
    if let Some(id) = id {
        if !file.accounts.iter().any(|a| a.id == id) {
            return Err(format!("unknown account: {id}"));
        }
    }
    file.active_id = id.map(|id| id.to_string());
    save(root, &file)
}

/// Sets or clears one account's token. The only writer of the token now that
/// `session.json` is gone; `lib.rs` calls it on login and logout. It always
/// refreshes `saved_at`, so the UI can tell when the token was last replaced.
pub(crate) fn set_token(root: &Path, id: &str, token: Option<&str>) -> Result<(), String> {
    let mut file = load(root);
    let account = file
        .accounts
        .iter_mut()
        .find(|a| a.id == id)
        .ok_or_else(|| format!("unknown account: {id}"))?;
    account.token = token.map(|t| t.to_string());
    account.saved_at = now_secs();
    save(root, &file)
}

/// Records who the account belongs to, so the account list can show a name and
/// an email instead of a bare id.
///
/// Returns whether anything changed: the profile is fetched on every sign-in,
/// and rewriting `accounts.json` for an unchanged identity would be pointless.
pub(crate) fn set_identity(
    root: &Path,
    id: &str,
    userid: Option<i64>,
    email: Option<&str>,
    name: Option<&str>,
) -> Result<bool, String> {
    let mut file = load(root);
    let account = file
        .accounts
        .iter_mut()
        .find(|a| a.id == id)
        .ok_or_else(|| format!("unknown account: {id}"))?;
    let email = email.filter(|e| !e.is_empty()).map(|e| e.to_string());
    let name = name.filter(|n| !n.is_empty()).map(|n| n.to_string());
    if account.userid == userid && account.email == email && account.name == name {
        return Ok(false);
    }
    account.userid = userid;
    account.email = email;
    account.name = name;
    save(root, &file)?;
    Ok(true)
}

/// Fills identity fields from each account's own cached profile.
///
/// The shell serves a profile read from a 24-hour cache, so `fetch_profile` —
/// the only place that records the identity of the account in use — can be
/// skipped for a whole day after an upgrade. Without this the account menu shows
/// a bare label and two students look identical until the cache expires. Reading
/// the cached envelope is offline and needs no token.
///
/// Returns how many accounts gained a field, so nothing is written when there is
/// nothing to fill in.
pub(crate) fn backfill_identities(root: &Path) -> Result<usize, String> {
    let mut file = load(root);
    let mut filled = 0;
    for account in file.accounts.iter_mut() {
        // `email` is empty on this portal, so it cannot be part of the guard:
        // requiring it would re-read the cache on every menu open forever.
        if account.name.is_some() && account.userid.is_some() {
            continue;
        }
        let path = account_dir(root, &account.id)
            .join(CACHE)
            .join(PROFILE_CACHE);
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let mut changed = false;
        if account.name.is_none() {
            if let Some(name) = find_str(&value, "fullname") {
                account.name = Some(name.to_string());
                changed = true;
            }
        }
        if account.email.is_none() {
            if let Some(email) = find_str(&value, "email") {
                account.email = Some(email.to_string());
                changed = true;
            }
        }
        if account.userid.is_none() {
            if let Some(userid) = find_userid(&value) {
                account.userid = Some(userid);
                changed = true;
            }
        }
        if changed {
            filled += 1;
        }
    }
    if filled > 0 {
        save(root, &file)?;
    }
    Ok(filled)
}

/* --------------------------------------------------------------- layout */

pub(crate) fn account_dir(root: &Path, id: &str) -> PathBuf {
    root.join(ACCOUNTS).join(id)
}

pub(crate) fn slug_for(userid: Option<i64>) -> String {
    match userid {
        Some(id) if id > 0 => format!("u{id}"),
        _ => "u0".to_string(),
    }
}

/// Next free `u<n>`. Counts up from the number of accounts so ids stay short
/// and predictable, skipping anything already taken.
///
/// A forgotten account keeps its webview folder on purpose, so "taken" cannot
/// mean "in the registry": reusing `u1` would hand a new account the old
/// profile, and with it the previous student's Google session. The caller
/// passes the ids whose folder still exists on disk.
pub(crate) fn new_id(file: &AccountsFile, retired: &[String]) -> String {
    let mut n = file.accounts.len();
    loop {
        let candidate = format!("u{n}");
        let in_registry = file.accounts.iter().any(|a| a.id == candidate);
        if !in_registry && !retired.iter().any(|r| r == &candidate) {
            return candidate;
        }
        n += 1;
    }
}

/// Profile folder for `account`. The legacy account (no `dataDirectory`) uses
/// the pre-existing `EBWebView` and therefore has no separate folder.
pub(crate) fn webview_dir(local_data: &Path, account: &Account) -> Option<PathBuf> {
    if account.data_directory.is_none() {
        return None;
    }
    Some(
        local_data
            .join(ACCOUNTS)
            .join(&account.id)
            .join(WEBVIEW),
    )
}

/// Ids whose profile folder still exists under `local_data`, including accounts
/// that were forgotten.
///
/// Forgetting an account deliberately keeps its webview folder, so the folder on
/// disk is the real record of "an id was used here". Minting a new id from the
/// registry alone would reuse one of these and hand the new account the old
/// profile — and the previous student's Google session with it.
pub(crate) fn retired_ids(local_data: &Path) -> Vec<String> {
    let dir = local_data.join(ACCOUNTS);
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    entries
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.path().is_dir())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .collect()
}


/* ------------------------------------------------------------- migration */

/// Shape of the pre-multi-account `session.json`.
#[derive(Deserialize)]
struct LegacySession {
    token: String,
    #[serde(default)]
    saved_at: u64,
}

fn read_legacy_session(root: &Path) -> Option<LegacySession> {
    let text = std::fs::read_to_string(root.join(LEGACY_SESSION)).ok()?;
    serde_json::from_str(&text).ok()
}

/// First `userid` number anywhere in a JSON value. The profile cache wraps the
/// payload in an envelope (`{ "at": …, "data": { … } }`) whose depth is not
/// something this module should depend on, so the key is searched structurally.
fn find_userid(value: &Value) -> Option<i64> {
    match value {
        Value::Object(map) => {
            if let Some(id) = map.get("userid").and_then(as_i64) {
                return Some(id);
            }
            map.values().find_map(find_userid)
        }
        Value::Array(items) => items.iter().find_map(find_userid),
        _ => None,
    }
}

/// First non-empty string under `key` anywhere in a JSON value. Same reasoning as
/// `find_userid`: the envelope's depth is not this module's business.
fn find_str<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    match value {
        Value::Object(map) => {
            if let Some(s) = map.get(key).and_then(|v| v.as_str()) {
                if !s.is_empty() {
                    return Some(s);
                }
            }
            map.values().find_map(|v| find_str(v, key))
        }
        Value::Array(items) => items.iter().find_map(|v| find_str(v, key)),
        _ => None,
    }
}

fn as_i64(value: &Value) -> Option<i64> {
    match value {
        Value::Number(n) => n.as_i64().or_else(|| {
            n.as_f64().filter(|f| f.fract() == 0.0).map(|f| f as i64)
        }),
        Value::String(s) => s.trim().parse::<i64>().ok(),
        _ => None,
    }
}

fn profile_userid(root: &Path) -> Option<i64> {
    let path = root.join(CACHE).join(PROFILE_CACHE);
    let text = std::fs::read_to_string(path).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    find_userid(&value)
}

fn count_files(dir: &Path) -> usize {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => return 0,
    };
    let mut total = 0;
    for entry in entries.flatten() {
        match entry.file_type() {
            Ok(kind) if kind.is_dir() => total += count_files(&entry.path()),
            Ok(kind) if kind.is_file() => total += 1,
            _ => {}
        }
    }
    total
}

/// Copies whatever is missing in `dst`. Files already present are left exactly
/// as they are, so a run interrupted halfway through a previous migration
/// resumes instead of duplicating or clobbering.
fn copy_tree_missing(src: &Path, dst: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dst).map_err(|e| format!("could not create {}: {e}", dst.display()))?;
    let entries = std::fs::read_dir(src).map_err(|e| format!("could not read {}: {e}", src.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("could not read {}: {e}", src.display()))?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        let kind = entry
            .file_type()
            .map_err(|e| format!("could not inspect {}: {e}", from.display()))?;
        if kind.is_dir() {
            copy_tree_missing(&from, &to)?;
        } else if kind.is_file() && !to.exists() {
            std::fs::copy(&from, &to)
                .map_err(|e| format!("could not copy {}: {e}", from.display()))?;
        }
    }
    Ok(())
}

fn file_len(path: &Path) -> Option<u64> {
    std::fs::metadata(path).ok().map(|m| m.len())
}

/// Copies one top-level file unless the target already exists.
fn copy_file_missing(src: &Path, dst: &Path) -> Result<(), String> {
    if !src.exists() {
        return Ok(());
    }
    if dst.exists() {
        return Ok(());
    }
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("could not create {}: {e}", parent.display()))?;
    }
    std::fs::copy(src, dst).map_err(|e| format!("could not copy {}: {e}", src.display()))?;
    Ok(())
}

fn has_legacy_data(root: &Path) -> bool {
    root.join(CACHE).is_dir()
        || root.join("settings.json").is_file()
        || root.join(LEGACY_SESSION).is_file()
        || !existing_account_dirs(root).is_empty()
}

/// Folders already under `accounts/`, sorted. Non-empty without a registry
/// means a previous migration was interrupted before it wrote `accounts.json`.
fn existing_account_dirs(root: &Path) -> Vec<String> {
    let mut ids = Vec::new();
    if let Ok(entries) = std::fs::read_dir(root.join(ACCOUNTS)) {
        for entry in entries.flatten() {
            if entry.file_type().map(|k| k.is_dir()).unwrap_or(false) {
                if let Some(name) = entry.file_name().to_str() {
                    ids.push(name.to_string());
                }
            }
        }
    }
    ids.sort();
    ids
}

/// One-time move of the global data into `accounts/<id>/`. Runs when
/// `accounts.json` is absent; a second call is a no-op.
///
/// Order matters: copy, verify, delete the originals, and only then write the
/// registry. An interruption at any point leaves the old data usable. The
/// token is the one thing whose old home is removed: it moves into the account
/// entry, and `session.json` is deleted after the registry is written.
pub(crate) fn migrate(root: &Path) -> Result<(), String> {
    if registry_path(root).exists() {
        return Ok(());
    }
    if !has_legacy_data(root) {
        return save(root, &AccountsFile::default());
    }

    let session = read_legacy_session(root);
    // A half-migrated tree already has the folder; reuse it rather than
    // deriving a new id from data that was itself moved into that folder.
    let existing = existing_account_dirs(root);
    let mut userid = profile_userid(root);
    let id = match existing.first() {
        Some(id) => {
            if userid.is_none() {
                userid = profile_userid(&account_dir(root, id));
            }
            id.clone()
        }
        None => slug_for(userid),
    };
    let target = account_dir(root, &id);

    // 1. cache/
    let cache_src = root.join(CACHE);
    let cache_dst = target.join(CACHE);
    if cache_src.is_dir() {
        copy_tree_missing(&cache_src, &cache_dst)?;
        let before = count_files(&cache_src);
        let after = count_files(&cache_dst);
        if after < before {
            return Err(format!(
                "migration incomplete: cache has {after} of {before} files"
            ));
        }
    } else if cache_src.exists() {
        return Err("migration incomplete: cache is not a folder".to_string());
    }

    // 2. account files
    for name in LEGACY_FILES {
        let src = root.join(name);
        let dst = target.join(name);
        copy_file_missing(&src, &dst)?;
        if src.is_file() {
            if file_len(&src) != file_len(&dst) {
                return Err(format!("migration incomplete: {name} size mismatch"));
            }
        }
    }

    // 3. drop the originals only once everything checked out
    if cache_src.is_dir() {
        std::fs::remove_dir_all(&cache_src)
            .map_err(|e| format!("could not remove old cache: {e}"))?;
    }
    for name in LEGACY_FILES {
        let src = root.join(name);
        if src.is_file() {
            std::fs::remove_file(&src).map_err(|e| format!("could not remove old {name}: {e}"))?;
        }
    }

    // 4. registry — the first moment the new layout is considered committed
    let account = Account {
        id: id.clone(),
        label: "Main account".to_string(),
        name: None,
        email: None,
        userid,
        token: session.as_ref().map(|s| s.token.clone()),
        data_directory: None,
        saved_at: session
            .as_ref()
            .map(|s| s.saved_at)
            .filter(|at| *at > 0)
            .unwrap_or_else(now_secs),
    };
    let file = AccountsFile {
        schema: SCHEMA,
        active_id: Some(id),
        accounts: vec![account],
    };
    save(root, &file)?;

    // 5. the token now lives in the registry, so the old file goes away
    if root.join(LEGACY_SESSION).exists() {
        let _ = std::fs::remove_file(root.join(LEGACY_SESSION));
    }
    Ok(())
}

/* ----------------------------------------------------------------- tests */

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(0);

    /// A fresh folder under the real temp dir, unique per call.
    struct TempRoot(PathBuf);

    impl TempRoot {
        fn new() -> Self {
            let n = SEQ.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "leads-accounts-test-{}-{}-{}",
                std::process::id(),
                now_secs(),
                n
            ));
            std::fs::create_dir_all(&path).expect("temp root");
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }

        fn write(&self, rel: &str, body: &str) {
            let path = self.0.join(rel);
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).expect("temp parent");
            }
            std::fs::write(path, body).expect("temp write");
        }
    }

    impl Drop for TempRoot {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn account(id: &str) -> Account {
        Account {
            id: id.to_string(),
            label: id.to_string(),
            name: None,
            email: None,
            userid: None,
            token: None,
            data_directory: None,
            saved_at: 0,
        }
    }

    #[test]
    fn slug_is_stable_and_folder_safe() {
        assert_eq!(slug_for(Some(27535)), "u27535");
        assert_eq!(slug_for(None), "u0");
        assert_eq!(slug_for(Some(0)), "u0");
        assert_eq!(slug_for(Some(-4)), "u0");
    }

    #[test]
    fn new_id_does_not_repeat_as_accounts_are_added() {
        let mut file = AccountsFile::default();
        let first = new_id(&file, &[]);
        assert_eq!(first, "u0");
        file.accounts.push(account(&first));
        let second = new_id(&file, &[]);
        assert_eq!(second, "u1");
        file.accounts.push(account(&second));
        let third = new_id(&file, &[]);
        assert_eq!(third, "u2");
        assert_ne!(third, first);
        assert_ne!(third, second);
    }

    #[test]
    fn new_id_skips_an_id_taken_out_of_order() {
        let mut file = AccountsFile::default();
        file.accounts.push(account("u0"));
        file.accounts.push(account("u2"));
        // len() is 2, but u2 is taken, so it must fall through to u3.
        assert_eq!(new_id(&file, &[]), "u3");
    }

    /// A forgotten account keeps its webview folder. Reusing its id would let a
    /// new account inherit that profile, and with it another student's Google
    /// session — so retired ids are skipped even though the registry is smaller.
    #[test]
    fn new_id_skips_a_retired_profile_folder() {
        let mut file = AccountsFile::default();
        // One account left in the registry, but u1 and u2 are still on disk.
        file.accounts.push(account("u0"));
        let retired = vec!["u1".to_string(), "u2".to_string()];
        assert_eq!(new_id(&file, &retired), "u3");
    }

    #[test]
    fn load_of_a_missing_registry_is_the_default() {
        let root = TempRoot::new();
        let file = load(root.path());
        assert_eq!(file.schema, SCHEMA);
        assert!(file.active_id.is_none());
        assert!(file.accounts.is_empty());
        assert!(active_id(root.path()).is_none());
    }

    #[test]
    fn load_of_corrupt_json_is_the_default() {
        let root = TempRoot::new();
        root.write("accounts.json", "{ this is not json ");
        let file = load(root.path());
        assert_eq!(file.schema, SCHEMA);
        assert!(file.accounts.is_empty());
    }

    #[test]
    fn save_then_load_roundtrips() {
        let root = TempRoot::new();
        let mut file = AccountsFile::default();
        let mut a = account("u27535");
        a.userid = Some(27535);
        a.token = Some("abc123".to_string());
        a.label = "Main".to_string();
        a.saved_at = 1700;
        file.accounts.push(a);
        file.active_id = Some("u27535".to_string());

        save(root.path(), &file).expect("save");
        let back = load(root.path());
        assert_eq!(back.schema, SCHEMA);
        assert_eq!(back.active_id.as_deref(), Some("u27535"));
        assert_eq!(back.accounts.len(), 1);
        assert_eq!(back.accounts[0].token.as_deref(), Some("abc123"));
        assert_eq!(back.accounts[0].userid, Some(27535));
        assert_eq!(back.accounts[0].saved_at, 1700);
    }

    #[test]
    fn registry_json_uses_camel_case_keys() {
        let root = TempRoot::new();
        let mut file = AccountsFile::default();
        file.accounts.push(account("u1"));
        file.active_id = Some("u1".to_string());
        save(root.path(), &file).expect("save");
        let text = std::fs::read_to_string(registry_path(root.path())).expect("read");
        assert!(text.contains("\"activeId\""));
        assert!(text.contains("\"savedAt\""));
        assert!(text.contains("\"dataDirectory\""));
    }

    #[test]
    fn set_token_updates_one_account_and_saved_at() {
        let root = TempRoot::new();
        let mut file = AccountsFile::default();
        file.accounts.push(account("u1"));
        file.accounts.push(account("u2"));
        save(root.path(), &file).expect("save");

        set_token(root.path(), "u2", Some("tok")).expect("set");
        let back = load(root.path());
        assert_eq!(back.accounts[0].token, None);
        assert_eq!(back.accounts[1].token.as_deref(), Some("tok"));
        assert!(back.accounts[1].saved_at > 0);

        set_token(root.path(), "u2", None).expect("clear");
        assert_eq!(load(root.path()).accounts[1].token, None);
    }

    /// The account list shows a label and an email; a migrated or freshly added
    /// entry has neither until the profile is read once. The write must land on
    /// one account only, and report whether it changed anything so a repeated
    /// profile fetch does not rewrite the registry forever.
    #[test]
    fn set_identity_fills_one_account_and_reports_a_change() {
        let root = TempRoot::new();
        let mut file = AccountsFile::default();
        file.accounts.push(account("u1"));
        file.accounts.push(account("u2"));
        save(root.path(), &file).expect("save");

        assert!(
            set_identity(root.path(), "u2", Some(27535), Some("a@b.test"), Some("A Student"))
                .expect("set"),
            "the first write changes something"
        );
        let back = load(root.path());
        assert_eq!(back.accounts[0].userid, None);
        assert_eq!(back.accounts[0].email, None);
        assert_eq!(back.accounts[0].name, None);
        assert_eq!(back.accounts[1].userid, Some(27535));
        assert_eq!(back.accounts[1].email.as_deref(), Some("a@b.test"));
        assert_eq!(back.accounts[1].name.as_deref(), Some("A Student"));

        assert!(
            !set_identity(root.path(), "u2", Some(27535), Some("a@b.test"), Some("A Student"))
                .expect("again"),
            "an unchanged identity must not rewrite the file"
        );
        assert!(
            set_identity(root.path(), "u2", Some(27535), Some(""), Some("A Student"))
                .expect("blank"),
            "an empty email is stored as absent, which is a change"
        );
        assert_eq!(load(root.path()).accounts[1].email, None);
        // Moodle hides the email on this portal, and the name is then the only
        // thing telling two accounts apart.
        assert_eq!(load(root.path()).accounts[1].name.as_deref(), Some("A Student"));
        assert!(set_identity(root.path(), "nope", Some(1), None, None).is_err());
    }

    /// A warm profile cache means `fetch_profile` may not run for a day after an
    /// upgrade, so the name has to be recoverable from the cached envelope —
    /// otherwise both menus show a bare label until the cache expires.
    #[test]
    fn backfill_fills_identity_from_the_cached_profile() {
        let root = TempRoot::new();
        let mut file = AccountsFile::default();
        file.accounts.push(account("u1"));
        file.accounts.push(account("u2"));
        save(root.path(), &file).expect("save");

        root.write(
            "accounts/u2/cache/profile.json",
            r#"{"at":1,"data":{"userid":27535,"fullname":"A Student","email":""}}"#,
        );

        assert_eq!(backfill_identities(root.path()).expect("backfill"), 1);
        let back = load(root.path());
        assert_eq!(back.accounts[0].name, None, "no cache, nothing to fill");
        assert_eq!(back.accounts[1].name.as_deref(), Some("A Student"));
        assert_eq!(back.accounts[1].userid, Some(27535));
        assert_eq!(back.accounts[1].email, None, "an empty email stays absent");

        assert_eq!(
            backfill_identities(root.path()).expect("second pass"),
            0,
            "a filled account must not be counted as changed again"
        );
    }

    /// One unreadable envelope must not stop the others, and must not throw the
    /// registry away: the account simply stays without a name.
    #[test]
    fn backfill_tolerates_a_corrupt_profile_cache() {
        let root = TempRoot::new();
        let mut file = AccountsFile::default();
        file.accounts.push(account("u1"));
        file.accounts.push(account("u2"));
        save(root.path(), &file).expect("save");

        root.write("accounts/u1/cache/profile.json", "{ not json");
        root.write(
            "accounts/u2/cache/profile.json",
            r#"{"at":1,"data":{"fullname":"B Student"}}"#,
        );

        assert_eq!(backfill_identities(root.path()).expect("backfill"), 1);
        let back = load(root.path());
        assert_eq!(back.accounts[0].name, None);
        assert_eq!(back.accounts[1].name.as_deref(), Some("B Student"));
        assert_eq!(back.accounts[1].email, None, "absent, not invented");
    }

    #[test]
    fn set_token_on_an_unknown_account_is_an_error() {
        let root = TempRoot::new();
        let err = set_token(root.path(), "nope", Some("tok")).expect_err("unknown account");
        assert!(err.contains("unknown account"), "got {err}");
        assert!(!err.ends_with('.'), "got {err}");
    }

    #[test]
    fn set_active_rejects_an_id_that_is_not_in_the_file() {
        let root = TempRoot::new();
        let mut file = AccountsFile::default();
        file.accounts.push(account("u0"));
        save(root.path(), &file).expect("save");
        assert!(set_active(root.path(), Some("u9")).is_err());
        set_active(root.path(), Some("u0")).expect("known id");
        assert_eq!(active_id(root.path()).as_deref(), Some("u0"));
        set_active(root.path(), None).expect("clear");
        assert!(active_id(root.path()).is_none());
    }

    #[test]
    fn webview_dir_is_none_for_the_legacy_account() {
        let local = Path::new("C:/local");
        let legacy = account("u27535");
        assert!(webview_dir(local, &legacy).is_none());
    }

    #[test]
    fn webview_dir_points_under_the_account_folder() {
        let local = Path::new("C:/local");
        let mut a = account("u27535");
        a.data_directory = Some("C:/local/accounts/u27535/webview".to_string());
        let dir = webview_dir(local, &a).expect("path");
        assert_eq!(dir, local.join("accounts").join("u27535").join("webview"));
    }

    #[test]
    fn migrate_moves_legacy_data_and_leaves_the_root_clean() {
        let root = TempRoot::new();
        root.write("settings.json", "{\"theme\":\"everforest-dark\"}");
        root.write("notify-state.json", "{\"fired\":[]}");
        root.write("cache/profile.json", "{\"at\":1,\"data\":{\"userid\":27535,\"fullname\":\"A\"}}");
        root.write("cache/courses.json", "{\"at\":1,\"data\":[]}");
        root.write("cache/deadlines.json", "{\"at\":1,\"data\":[]}");
        root.write("session.json", "{\"token\":\"abc123\",\"saved_at\":1793611935}");

        migrate(root.path()).expect("migrate");

        let file = load(root.path());
        assert_eq!(file.schema, SCHEMA);
        assert_eq!(file.active_id.as_deref(), Some("u27535"));
        assert_eq!(file.accounts.len(), 1);
        let a = &file.accounts[0];
        assert_eq!(a.id, "u27535");
        assert_eq!(a.userid, Some(27535));
        assert_eq!(a.token.as_deref(), Some("abc123"));
        assert_eq!(a.saved_at, 1793611935);
        assert!(a.data_directory.is_none());

        let dir = account_dir(root.path(), "u27535");
        assert!(dir.join("settings.json").is_file());
        assert!(dir.join("notify-state.json").is_file());
        assert!(dir.join("cache").join("profile.json").is_file());
        assert_eq!(count_files(&dir.join("cache")), 3);

        // originals gone, registry present
        assert!(!root.path().join("cache").exists());
        assert!(!root.path().join("settings.json").exists());
        assert!(!root.path().join("notify-state.json").exists());
        assert!(!root.path().join("session.json").exists());
        assert!(registry_path(root.path()).is_file());
    }

    #[test]
    fn migrate_without_a_profile_falls_back_to_u0() {
        let root = TempRoot::new();
        root.write("settings.json", "{}");
        root.write("session.json", "{\"token\":\"t\",\"saved_at\":5}");
        migrate(root.path()).expect("migrate");
        let file = load(root.path());
        assert_eq!(file.active_id.as_deref(), Some("u0"));
        assert_eq!(file.accounts[0].userid, None);
        assert_eq!(file.accounts[0].token.as_deref(), Some("t"));
    }

    #[test]
    fn migrate_finds_a_nested_userid_defensively() {
        let root = TempRoot::new();
        root.write(
            "cache/profile.json",
            "{\"at\":7,\"data\":{\"site\":{\"userid\":42,\"name\":\"x\"}}}",
        );
        migrate(root.path()).expect("migrate");
        assert_eq!(load(root.path()).active_id.as_deref(), Some("u42"));
    }

    #[test]
    fn migrate_is_idempotent() {
        let root = TempRoot::new();
        root.write("settings.json", "{\"a\":1}");
        root.write("cache/courses.json", "{}");
        root.write("session.json", "{\"token\":\"abc\",\"saved_at\":1}");

        migrate(root.path()).expect("first");
        let first = std::fs::read_to_string(registry_path(root.path())).expect("registry");

        migrate(root.path()).expect("second");
        let second = std::fs::read_to_string(registry_path(root.path())).expect("registry");
        assert_eq!(first, second);
        assert_eq!(load(root.path()).accounts.len(), 1);
        assert_eq!(count_files(&account_dir(root.path(), "u0").join("cache")), 1);
    }

    #[test]
    fn migrate_on_an_empty_root_writes_a_default_registry() {
        let root = TempRoot::new();
        migrate(root.path()).expect("migrate");
        let file = load(root.path());
        assert_eq!(file.schema, SCHEMA);
        assert!(file.accounts.is_empty());
        assert!(file.active_id.is_none());
    }

    #[test]
    fn migrate_drops_an_unreadable_session_and_still_writes_the_registry() {
        let root = TempRoot::new();
        root.write("settings.json", "{}");
        root.write("session.json", "{ not json");

        migrate(root.path()).expect("migrate");

        let file = load(root.path());
        assert_eq!(file.accounts.len(), 1);
        assert_eq!(file.accounts[0].token, None);
        assert!(!root.path().join("session.json").exists());
    }

    #[test]
    fn migrate_does_not_duplicate_a_half_migrated_tree() {
        let root = TempRoot::new();
        // A previous run copied the folder but died before writing the registry.
        root.write("accounts/u99/settings.json", "{\"kept\":true}");
        root.write("accounts/u99/cache/courses.json", "{\"old\":1}");

        migrate(root.path()).expect("migrate");

        let file = load(root.path());
        assert_eq!(file.active_id.as_deref(), Some("u99"));
        assert_eq!(file.accounts.len(), 1);
        assert_eq!(
            std::fs::read_to_string(root.path().join("accounts/u99/settings.json")).expect("read"),
            "{\"kept\":true}"
        );
        assert_eq!(count_files(&account_dir(root.path(), "u99").join("cache")), 1);
        assert!(!root.path().join("accounts/u0").exists());
    }

    #[test]
    fn migrate_keeps_the_old_data_when_the_copy_cannot_run() {
        let root = TempRoot::new();
        // `cache` exists but is a file, so the folder copy cannot run. The old
        // settings must survive and no registry may be written.
        root.write("settings.json", "{\"a\":1}");
        root.write("cache", "not a directory");

        let result = migrate(root.path());
        assert!(result.is_err(), "expected a failure");
        assert!(!registry_path(root.path()).exists());
        assert!(root.path().join("settings.json").is_file());
        assert_eq!(
            std::fs::read_to_string(root.path().join("settings.json")).expect("read"),
            "{\"a\":1}"
        );
    }
}
