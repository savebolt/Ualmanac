use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(desktop)]
use std::sync::atomic::AtomicBool;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{Emitter, Manager, State};

#[cfg(desktop)]
use tauri::webview::PageLoadEvent;
#[cfg(desktop)]
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
#[cfg(desktop)]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
#[cfg(desktop)]
use tauri::{WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_opener::OpenerExt;

mod accounts;
mod appearance;
mod notify;
mod siakad;
#[cfg(mobile)]
mod mobile;

const SITE: &str = "https://leads.upnvj.ac.id";
const MOBILE_SERVICE: &str = "moodle_mobile_app";
/// Custom scheme the login redirect comes back on. Shared with `mobile.rs` so
/// both platforms answer to the same URL; desktop intercepts it inside the
/// login webview, mobile receives it as an OS deep link.
const URL_SCHEME: &str = "leads-upnvj";
/// Issuer id of the "OneUPNVJ" OAuth2 identity provider (from public config).
/// Kept for reference: the login page links to `auth/oauth2/login.php?id=2`.
const _OAUTH_SSO_ID: u32 = 2;
/// Plain Chrome UA so Google allows the SSO inside the embedded webview.
const UA_BROWSER: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
/// UA the official Moodle app sends; used when talking to the mobile endpoints.
const UA_MOBILE: &str = "MoodleMobile 4.4.0 (Linux; Android 14)";
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);

/// Deadlines are fetched across a window around "now" so the UI can show both
/// recent overdue work and the upcoming months.
const DEADLINE_DAYS_BACK: i64 = 45;
const DEADLINE_DAYS_FORWARD: i64 = 180;
/// When the user opts into history, look back this far.
const DEADLINE_DAYS_BACK_HISTORY: i64 = 3 * 365;
/// How far back the plain-event feed may look.
///
/// Three years of events takes 20-40 s on a large account, which exceeds
/// `HTTP_TIMEOUT`; one year takes about 5 s. Recovery therefore stops at a
/// year, so older months show only what the action feed still carries.
const CALENDAR_EVENTS_DAYS_BACK: i64 = 365;
/// Moodle caps `limitnum` at 50; walk pages with `aftereventid`.
const DEADLINE_PAGE_SIZE: i64 = 50;
const DEADLINE_MAX_PAGES: usize = 6;

#[cfg(desktop)]
static CAPTURING: AtomicBool = AtomicBool::new(false);
static PASSPORT_SEQ: AtomicU64 = AtomicU64::new(0);
/// Set while the login window is open *only* to refresh the browser session.
#[cfg(desktop)]
static WEB_SESSION_WANTED: AtomicBool = AtomicBool::new(false);
/// True once the tray icon exists; without it, hiding the window would strand
/// the user with no way back, so close-to-tray must fall back to a real quit.
#[cfg(desktop)]
static TRAY_READY: AtomicBool = AtomicBool::new(false);
/// Id of the account whose folder `app_dir` resolves to.
///
/// `None` means "not known yet": either `setup()` has not run or the registry
/// has no accounts, in which case `app_dir` falls back to the legacy layout at
/// the root so an app that predates the registry keeps working.
static ACTIVE: Mutex<Option<String>> = Mutex::new(None);
/// Webview folder belonging to the account `account_add` is signing in.
///
/// The window that is about to be built picks it up and clears it, so the flag
/// lives only for the length of one `open_login_window` call. Inert off Windows,
/// where `account_add` refuses.
static PENDING_LOGIN_DIR: Mutex<Option<PathBuf>> = Mutex::new(None);
/// Id of that same account.
///
/// Kept beside the folder because the captured token has to be written into the
/// entry being added, not into the entry currently in use — otherwise "Add
/// account" would overwrite the token of the account it was started from.
static PENDING_LOGIN_ID: Mutex<Option<String>> = Mutex::new(None);

#[derive(Default)]
struct AppState {
    token: Mutex<Option<String>>,
    /// Cached so grade/notification calls don't re-fetch site info every time.
    userid: Mutex<Option<i64>>,
    /// Cookie header for the browser session the login window establishes.
    ///
    /// The web-service token is not enough for everything: removing a submission
    /// only exists as a `view.php?action=removesubmission` request guarded by a
    /// session key. Moodle keeps that session in a cookie, so the login window
    /// hands it over and it is kept for the life of the process.
    ///
    /// Mobile has no login window, so this stays empty there and the removal
    /// action is handed to the browser instead.
    web_cookies: Mutex<Option<String>>,
    /// Passport of the in-flight mobile login handshake.
    ///
    /// The token arrives through a custom URL scheme, so the app has to
    /// remember which passport it asked `launch.php` for; the reply's first
    /// segment is `md5(SITE + passport)` and that is how a forged deep link is
    /// told apart from a real one.
    #[cfg_attr(desktop, allow(dead_code))]
    passport: Mutex<Option<String>>,
}

/* -------------------------------------------------------------- settings */

#[derive(Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Settings {
    theme: String,
    /// Structural look (skip self::default_skin): modern, terminal, print, card.
    skin: String,
    auto_refresh: bool,
    pub(crate) refresh_minutes: u32,
    reduce_motion: bool,
    /// Include long-past deadlines in the calendar and dashboard.
    show_past_deadlines: bool,
    /// Modifier for the back/forward shortcuts: `alt`, `ctrl`, or `off`.
    nav_hotkeys: String,
    /// Reopen the last page, scrolled where it was left.
    remember_nav: bool,
    /// Generated theme: three seeds, three knobs, gradient, token overrides.
    /// Opaque to Rust — the frontend owns the shape and sanitises it on load.
    custom: Option<Value>,
    /// Window appearance (effect name, background image state). Opaque to Rust —
    /// the frontend owns the shape and sanitises it on load.
    appearance: Option<Value>,
    /// Desktop reminders, tray behaviour and autostart.
    pub(crate) notify: notify::NotifySettings,
}

fn default_skin() -> String {
    "modern".to_string()
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            theme: "everforest-dark".to_string(),
            skin: default_skin(),
            auto_refresh: true,
            refresh_minutes: 15,
            reduce_motion: false,
            show_past_deadlines: false,
            nav_hotkeys: "alt".to_string(),
            remember_nav: true,
            custom: None,
            appearance: None,
            notify: notify::NotifySettings::default(),
        }
    }
}

/* ----------------------------------------------------------------- utils */

pub(crate) fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Whether the passport saved at `started` may still finish a login at `now`.
///
/// Pulled out of `mobile::load_passport` so it can be tested: that module is
/// compiled only for Android, which `cargo test` on the host never builds.
///
/// Deliberately tolerant in both directions. A clock that jumped backwards
/// (`now < started`, e.g. a timezone fix or an NTP correction on the phone)
/// must not invalidate a login the user is in the middle of, so the difference
/// saturates at zero and counts as fresh. A clock that jumped far forward makes
/// the passport look expired, and the cost is one extra press of Login.
fn passport_is_live(started: u64, now: u64, ttl_secs: u64) -> bool {
    now.saturating_sub(started) <= ttl_secs
}

/// A one-shot random value, only used to make the launch URL unique.
fn make_passport() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = PASSPORT_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{nanos:x}{seq:x}")
}

/// Mozilla's root certificates, parsed once.
///
/// Mobile only: `reqwest`'s `rustls` feature would otherwise use
/// `rustls-platform-verifier`, whose Android backend panics unless a Kotlin
/// component we do not ship has been initialised. A compiled-in bundle needs
/// no JVM.
#[cfg(mobile)]
pub(crate) fn mobile_roots() -> Result<Vec<reqwest::Certificate>, String> {
    static ROOTS: std::sync::OnceLock<Result<Vec<reqwest::Certificate>, String>> =
        std::sync::OnceLock::new();
    ROOTS
        .get_or_init(|| {
            webpki_root_certs::TLS_SERVER_ROOT_CERTS
                .iter()
                .map(|der| reqwest::Certificate::from_der(der.as_ref()).map_err(|e| e.to_string()))
                .collect()
        })
        .clone()
}

fn client(no_redirect: bool) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder().timeout(HTTP_TIMEOUT);
    #[cfg(mobile)]
    {
        builder = builder.tls_certs_only(mobile_roots()?);
    }
    if no_redirect {
        builder = builder.redirect(reqwest::redirect::Policy::none());
    }
    builder.build().map_err(|e| e.to_string())
}

/// `reqwest::Error`'s `Display` is often just "error sending request for url (...)"
/// with no root cause. Walk the `source()` chain so we actually see why (TLS, DNS,
/// connect refused, etc).
fn describe_reqwest_error(e: &reqwest::Error) -> String {
    use std::error::Error as _;
    let mut msg = e.to_string();
    let mut src = e.source();
    while let Some(s) = src {
        msg.push_str(" -> ");
        msg.push_str(&s.to_string());
        src = s.source();
    }
    msg
}

pub(crate) fn current_token(app: &tauri::AppHandle) -> Option<String> {
    app.state::<AppState>().token.lock().unwrap().clone()
}

/// The signed-in user's Moodle id, fetched once and memoised.
async fn current_userid(app: &tauri::AppHandle) -> Result<i64, String> {
    if let Some(id) = *app.state::<AppState>().userid.lock().unwrap() {
        return Ok(id);
    }
    let info = rest_call(app, "core_webservice_get_site_info", &[]).await?;
    let id = info
        .get("userid")
        .and_then(|u| u.as_i64())
        .ok_or_else(|| "could not determine user id".to_string())?;
    *app.state::<AppState>().userid.lock().unwrap() = Some(id);
    Ok(id)
}

/// The app's own data root — `%APPDATA%\<identifier>` on Windows.
///
/// Everything account-scoped lives *under* this (`accounts\<id>\`); the registry
/// itself (`accounts.json`) sits directly here, so it is read and written through
/// this function and never through `app_dir`.
pub(crate) fn root_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("no app data dir: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Directory holding the data of the account in use.
///
/// This is the choke point every account-scoped path already goes through
/// (cache, settings, notify state, background image, SIAKAD), so resolving the
/// account here is what keeps two accounts' data apart.
///
/// A missing `ACTIVE` is not an error: it means the registry has no account yet
/// (first run, or migration has not happened), and the legacy root is used so
/// existing files are still found.
pub(crate) fn app_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let root = root_dir(app)?;
    let id = ACTIVE.lock().ok().and_then(|guard| guard.clone());
    let dir = match id {
        Some(id) => accounts::account_dir(&root, &id),
        None => match accounts::load(&root).accounts.first() {
            Some(account) => accounts::account_dir(&root, &account.id),
            None => root,
        },
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/* ------------------------------------------------------------- sessions */

/// Account whose data `app_dir` resolves to, with the same fallback order:
/// `ACTIVE`, then the registry's own `activeId`, then the first account.
fn resolved_account_id(app: &tauri::AppHandle) -> Option<String> {
    if let Some(id) = ACTIVE.lock().ok().and_then(|guard| guard.clone()) {
        return Some(id);
    }
    let root = root_dir(app).ok()?;
    let file = accounts::load(&root);
    accounts::active_id(&root).or_else(|| file.accounts.first().map(|a| a.id.clone()))
}

/// Id of the account a freshly captured token belongs to.
///
/// While "Add account" is signing in, the capture belongs to the account being
/// added — that is the whole point of opening it with its own profile — and only
/// falls back to the account in use for an ordinary sign-in.
fn token_target(app: &tauri::AppHandle) -> Option<String> {
    if let Some(id) = PENDING_LOGIN_ID.lock().ok().and_then(|guard| guard.clone()) {
        return Some(id);
    }
    resolved_account_id(app)
}

fn load_stored_token(app: &tauri::AppHandle) -> Option<String> {
    let id = token_target(app)?;
    let root = root_dir(app).ok()?;
    let file = accounts::load(&root);
    file.accounts
        .iter()
        .find(|a| a.id == id)
        .and_then(|a| a.token.clone())
}

/// Persists a token against the account it belongs to and reports which one.
fn save_token(app: &tauri::AppHandle, token: &str) -> Result<String, String> {
    let root = root_dir(app)?;
    let id = match token_target(app) {
        Some(id) => id,
        None => ensure_account(&root, app)?,
    };
    accounts::set_token(&root, &id, Some(token))?;
    Ok(id)
}

/// Site info for an explicit token, without touching the account in use.
///
/// While "Add account" signs in, the identity being fetched belongs to the
/// account *being added* while a different one is signed in. `rest_call` reads
/// `AppState.token` and expires the active account on a bad reply, so this path
/// cannot use it.
async fn site_info_for(token: &str) -> Result<Value, String> {
    let res = client(false)?
        .get(format!("{SITE}/webservice/rest/server.php"))
        .query(&[
            ("wstoken", token),
            ("wsfunction", "core_webservice_get_site_info"),
            ("moodlewsrestformat", "json"),
        ])
        .header("User-Agent", UA_MOBILE)
        .send()
        .await
        .map_err(|e| describe_reqwest_error(&e))?;
    let value: Value = res.json().await.map_err(|e| format!("bad json: {e}"))?;
    if value.get("errorcode").is_some() {
        return Err("could not read the account profile".to_string());
    }
    Ok(value)
}

/// Writes the account's identity into the registry and refreshes the list.
///
/// A migrated entry and a freshly added one both start with `email` and `userid`
/// empty; without this the account menu could only show a bare label, and two
/// students would look identical.
fn record_identity(app: &tauri::AppHandle, id: &str, info: &Value) {
    let Ok(root) = root_dir(app) else { return };
    let userid = info.get("userid").and_then(|v| v.as_i64());
    let email = info.get("email").and_then(|v| v.as_str());
    // This portal answers `email: ""`, so the name is what makes two accounts
    // distinguishable in the menu.
    let name = info.get("fullname").and_then(|v| v.as_str());
    match accounts::set_identity(&root, id, userid, email, name) {
        Ok(true) => {
            // Only the account in use owns the memoised id; the account being
            // added is not it yet.
            if resolved_account_id(app).as_deref() == Some(id) {
                *app.state::<AppState>().userid.lock().unwrap() = userid;
            }
            let _ = app.emit("accounts-changed", ());
        }
        Ok(false) => {}
        Err(e) => eprintln!("[leads] account identity: {e}"),
    }
}

/// Ids whose webview folder still exists, so a new account cannot be handed a
/// retired profile. Empty on a platform without isolated profiles.
fn retired_profiles(app: &tauri::AppHandle) -> Vec<String> {
    match app.path().app_local_data_dir() {
        Ok(local) => accounts::retired_ids(&local),
        Err(_) => Vec::new(),
    }
}

/// Creates the registry's first account when a token arrives before one exists.
///
/// A fresh installation has no account at all — the first sign-in is what
/// creates it — so there would be nowhere to put the token. It keeps the legacy
/// profile (`dataDirectory: null`), which is the folder that installation has
/// always used, so nothing has to be copied for it.
fn ensure_account(root: &std::path::Path, app: &tauri::AppHandle) -> Result<String, String> {
    let mut file = accounts::load(root);
    if let Some(existing) = file.accounts.first() {
        return Ok(existing.id.clone());
    }
    let id = accounts::new_id(&file, &retired_profiles(app));
    file.accounts.push(accounts::Account {
        id: id.clone(),
        label: "Main account".to_string(),
        name: None,
        email: None,
        userid: None,
        token: None,
        data_directory: None,
        saved_at: now_secs(),
    });
    file.active_id = Some(id.clone());
    accounts::save(root, &file)?;
    if let Ok(mut guard) = ACTIVE.lock() {
        *guard = Some(id.clone());
    }
    let _ = app.emit("accounts-changed", ());
    Ok(id)
}

fn clear_stored_token(app: &tauri::AppHandle) {
    // Always the account in use: this runs when *its* token was rejected or the
    // user signed out, and the pending "Add account" must not be touched.
    if let Some(id) = resolved_account_id(app) {
        if let Ok(root) = root_dir(app) {
            let _ = accounts::set_token(&root, &id, None);
        }
    }
}

/* --------------------------------------------------------------- settings */

fn settings_path(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    Ok(app_dir(app)?.join("settings.json"))
}

pub(crate) fn load_settings(app: &tauri::AppHandle) -> Settings {
    settings_path(app)
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

/* ----------------------------------------------------------------- cache */

/// Cache keys come from the frontend and may contain `:` (e.g. `contents:8178`),
/// which is not portable as a filename. Sanitise to a flat, safe name.
fn cache_file(app: &tauri::AppHandle, key: &str) -> Result<PathBuf, String> {
    let dir = app_dir(app)?.join("cache");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let safe: String = key
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    Ok(dir.join(format!("{safe}.json")))
}

/// Reads a cached payload for code that runs without the WebView.
///
/// Mobile reminders are built from the deadline cache on startup and after
/// every sync, so the scheduler must be able to read it without an `invoke`
/// round trip.
#[cfg_attr(not(mobile), allow(dead_code))]
pub(crate) fn cached_json(app: &tauri::AppHandle, key: &str) -> Option<Value> {
    let path = cache_file(app, key).ok()?;
    let text = std::fs::read_to_string(path).ok()?;
    let envelope: CacheEnvelope = serde_json::from_str(&text).ok()?;
    Some(envelope.data)
}

#[derive(Serialize, Deserialize)]
struct CacheEnvelope {
    at: u64,
    data: Value,
}

/* ---------------------------------------------------------------- tokens */

/// Decode a `%XX` escape (used by URL query strings).
fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
            if let Ok(byte) = u8::from_str_radix(hex, 16) {
                out.push(byte);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Splits a `<scheme>://token=<base64>` redirect into `(siteid, token)`.
///
/// Payload = base64( md5(wwwroot . passport) . ":::" . token . ":::" . privatetoken ).
/// The first segment identifies the site + passport the app asked for; the
/// middle one is the permanent web-service token.
///
/// The raw string is parsed on purpose: base64 is case-sensitive, so routing it
/// through `Url::parse` (which lowercases the host) would silently corrupt any
/// payload containing uppercase letters in the authority position.
fn parse_token_redirect(location: &str) -> Option<(String, String)> {
    let scheme_end = location.find("://")?;
    let scheme = &location[..scheme_end];
    if scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https") {
        return None;
    }
    let idx = location.find("token=")?;
    let raw = &location[idx + "token=".len()..];
    let raw = raw.split('&').next().unwrap_or(raw);
    let decoded = percent_decode(raw);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(decoded.trim())
        .ok()?;
    let payload = String::from_utf8(bytes).ok()?;
    let parts: Vec<&str> = payload.split(":::").collect();
    if parts.len() >= 2 && !parts[1].is_empty() {
        Some((parts[0].to_string(), parts[1].to_string()))
    } else {
        None
    }
}

/// Desktop: the login window is trusted, so the token is taken as-is.
#[cfg(desktop)]
fn extract_token(location: &str) -> Option<String> {
    parse_token_redirect(location).map(|(_, token)| token)
}

/// True while "Add account" is signing in, i.e. the login window belongs to an
/// account that is not the one in use.
fn adding_account() -> bool {
    PENDING_LOGIN_ID
        .lock()
        .map(|guard| guard.is_some())
        .unwrap_or(false)
}

/// Stores a freshly obtained token, persists it, and notifies the frontend.
///
/// A token already present is not a reason to stop: while "Add account" signs in,
/// the account in use keeps its own token and the new one still has to be
/// recorded. Only the account being added is left out of `AppState`, because
/// switching to it is a separate, explicit step.
fn store_token(app: &tauri::AppHandle, token: &str) -> Result<(), String> {
    // Already recorded for the account this window belongs to: the capture loop
    // runs every second, and re-emitting would make the frontend reload for
    // nothing.
    if load_stored_token(app).as_deref() == Some(token) {
        return Ok(());
    }
    let pending = adding_account();
    if !pending {
        *app.state::<AppState>().token.lock().unwrap() = Some(token.to_string());
    }
    let id = save_token(app, token)?;

    if pending {
        // The signed-in account is not the one in use, so no session started:
        // emitting `session-ready` would make the shell re-bootstrap against the
        // old token. Instead the account's own identity is filled in and the
        // list is refreshed, which is all the user sees until they switch.
        let app = app.clone();
        let token = token.to_string();
        tauri::async_runtime::spawn(async move {
            match site_info_for(&token).await {
                Ok(info) => record_identity(&app, &id, &info),
                Err(e) => eprintln!("[leads] new account profile: {e}"),
            }
            let _ = app.emit("accounts-changed", ());
        });
        return Ok(());
    }

    let _ = app.emit("session-ready", ());
    Ok(())
}

/// Whether a webview has left the sign-in pages behind.
///
/// Moodle hands out a session cookie on the very first visit, so cookie presence
/// proves nothing about being signed in. The URL does: while logging in the
/// window sits under `/login/` (or off-site, on the SSO host).
#[cfg(desktop)]
fn left_sign_in(url: &str) -> bool {
    url.starts_with(SITE)
        && !url.contains("/login/")
        && !url.contains("/auth/oauth2/")
        && !url.contains("testsession")
}

/// Reads cookies from the login webview and asks `launch.php` for a token.
///
/// This is the same exchange the official Moodle app performs: with an
/// authenticated session cookie, `launch.php` replies `302` and hands the app a
/// long-lived web-service token via the custom-scheme redirect.
#[cfg(desktop)]
async fn try_capture_token(app: &tauri::AppHandle, win: &WebviewWindow) -> Result<(), String> {
    let site: tauri::Url = SITE.parse().map_err(|e| format!("{e}"))?;
    let cookies = win.cookies_for_url(site).map_err(|e| e.to_string())?;
    if cookies.is_empty() {
        return Ok(());
    }
    let where_is = win.url().map(|u| u.to_string()).unwrap_or_default();
    if !left_sign_in(&where_is) {
        return Ok(());
    }
    let cookie_header = cookies
        .iter()
        .map(|c| format!("{}={}", c.name(), c.value()))
        .collect::<Vec<_>>()
        .join("; ");

    // Keep the browser session. It is what `view.php` needs for actions the web
    // service does not expose — removing a submission above all.
    //
    // Not while "Add account" runs: those cookies belong to the account being
    // added, and `web_cookies` is the one in use.
    if !adding_account() {
        *app.state::<AppState>().web_cookies.lock().unwrap() = Some(cookie_header.clone());
    }

    let have_token = current_token(app).is_some();

    if have_token && WEB_SESSION_WANTED.swap(false, Ordering::SeqCst) {
        // Opened just to refresh the session: signed in, so let it close.
        let _ = app.emit("web-session-ready", ());
        let _ = win.close();
        return Ok(());
    }

    // While "Add account" runs, the account in use already has a token and the
    // window still has to come back with the new account's one.
    if have_token && !adding_account() {
        return Ok(());
    }
    if CAPTURING.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    struct Guard;
    impl Drop for Guard {
        fn drop(&mut self) {
            CAPTURING.store(false, Ordering::SeqCst);
        }
    }
    let _guard = Guard;

    let passport = make_passport();
    let res = client(true)?
        .get(format!(
            "{SITE}/admin/tool/mobile/launch.php?service={MOBILE_SERVICE}&passport={passport}&urlscheme={URL_SCHEME}"
        ))
        .header("Cookie", &cookie_header)
        .header("User-Agent", UA_MOBILE)
        .send()
        .await
        .map_err(|e| describe_reqwest_error(&e))?;

    if !res.status().is_redirection() {
        return Ok(()); // not authenticated yet (or no redirect)
    }
    let location = res
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let Some(token) = extract_token(location) else {
        return Ok(());
    };

    store_token(app, &token)?;

    let _ = win.close();
    Ok(())
}

/// Captures cookies on every authenticated page load.
///
/// The loop cannot stop at "token exists": a window opened only for the browser
/// session already has a token, and closing itself is what signals success. It
/// also cannot give up early — a manual OneUPNVJ sign-in takes as long as the
/// person needs, so it watches for as long as the window is open.
#[cfg(desktop)]
fn spawn_capture(app: &tauri::AppHandle) {
    let Some(win) = app.get_webview_window("login") else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        for _ in 0..900 {
            if app.get_webview_window("login").is_none() {
                return;
            }
            if let Err(e) = try_capture_token(&app, &win).await {
                eprintln!("[leads] session capture: {e}");
            }
            tokio::time::sleep(Duration::from_millis(1000)).await;
        }
    });
}

/* ------------------------------------------------------------------- rest */

/// Calls a Moodle REST web-service function with the stored token.
async fn rest_call(
    app: &tauri::AppHandle,
    function: &str,
    params: &[(&str, String)],
) -> Result<Value, String> {
    rest_request(app, function, params, false).await
}

/// Same, but posts the parameters as a form body.
///
/// Quiz answer payloads carry one field per option and easily outgrow a URL, so
/// they are sent in the body instead of the query string.
async fn rest_post(
    app: &tauri::AppHandle,
    function: &str,
    params: &[(&str, String)],
) -> Result<Value, String> {
    rest_request(app, function, params, true).await
}

async fn rest_request(
    app: &tauri::AppHandle,
    function: &str,
    params: &[(&str, String)],
    post: bool,
) -> Result<Value, String> {
    let token = current_token(app).ok_or_else(|| "not_logged_in".to_string())?;
    let url = format!("{SITE}/webservice/rest/server.php");

    let request = if post {
        let mut form: Vec<(String, String)> = vec![
            ("wstoken".to_string(), token.clone()),
            ("wsfunction".to_string(), function.to_string()),
            ("moodlewsrestformat".to_string(), "json".to_string()),
        ];
        form.extend(params.iter().map(|(k, v)| (k.to_string(), v.clone())));

        // reqwest is built without its form feature, so the body is
        // percent-encoded exactly the way a browser would send it.
        let mut encoder =
            reqwest::Url::parse("http://body.invalid/").map_err(|e| e.to_string())?;
        encoder
            .query_pairs_mut()
            .extend_pairs(form.iter().map(|(k, v)| (k.as_str(), v.as_str())));
        let body = encoder.query().unwrap_or_default().to_string();

        client(false)?
            .post(url)
            .header("Content-Type", "application/x-www-form-urlencoded")
            .body(body)
    } else {
        let mut request = client(false)?.get(url).query(&[
            ("wstoken", token.as_str()),
            ("wsfunction", function),
            ("moodlewsrestformat", "json"),
        ]);
        for (key, value) in params {
            request = request.query(&[(key, value.as_str())]);
        }
        request
    };

    let res = request
        .header("User-Agent", UA_MOBILE)
        .send()
        .await
        .map_err(|e| describe_reqwest_error(&e))?;
    let value: Value = res.json().await.map_err(|e| format!("bad json: {e}"))?;

    if let Some(code) = value.get("errorcode").and_then(|c| c.as_str()) {
        if matches!(
            code,
            "invalidtoken" | "accessexception" | "servicerequireslogin"
        ) {
            *app.state::<AppState>().token.lock().unwrap() = None;
            *app.state::<AppState>().userid.lock().unwrap() = None;
            clear_stored_token(app);
            let _ = app.emit("session-expired", ());
            return Err("session_expired".to_string());
        }
        let message = value
            .get("message")
            .and_then(|m| m.as_str())
            .unwrap_or(code);
        // The code is prefixed so callers can turn expected conditions — a quiz
        // with review disabled, for instance — into ordinary page states
        // instead of surfacing an error. See `is_moodle_error`.
        return Err(format!("moodle error [{code}]: {message}"));
    }

    Ok(value)
}

/// True when an error string came from a specific Moodle error code.
fn is_moodle_error(err: &str, code: &str) -> bool {
    err.contains(&format!("[{code}]"))
}

/* --------------------------------------------------------------- commands */

/// Opens the OneUPNVJ SSO login window. On success the app receives a permanent
/// web-service token, so this is only ever needed when the token has expired.
///
/// Why the login page and not `launch.php?oauthsso=2`: Moodle's `oauthsso`
/// shortcut builds its `wantsurl` with `&amp;` separators, so when the OAuth2
/// round-trip returns, `launch.php` sees `amp;passport` and fails with
/// "A required parameter (passport) was missing". Going through the real login
/// page lets Moodle mint a valid sesskey and OAuth2 state itself.
///
/// On mobile there is no login window: Google refuses OAuth inside an embedded
/// webview, so the flow moves to the system browser and comes back as a deep
/// link. See `mobile::open_login`.
#[tauri::command]
async fn open_login(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    {
        open_login_window(&app, false)
    }
    #[cfg(mobile)]
    {
        mobile::open_login(&app)
    }
}

/// Opens the same login window, but only to refresh the browser session.
///
/// Needed when the token is still valid — that is why the window is not offered
/// by the usual path — yet a web-only action has to be performed.
///
/// Mobile has no browser session to refresh, so the action that needs one is
/// handed to the real browser instead.
#[tauri::command]
async fn open_web_session(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    {
        open_login_window(&app, true)
    }
    #[cfg(mobile)]
    {
        let _ = &app;
        Err("web_session_unsupported".to_string())
    }
}

/// Completes a mobile login handshake: `leads-upnvj://token=<base64>`.
///
/// Parsing and validation live in `mobile::complete_login`; desktop never calls
/// this because it receives the token inside the login window.
#[tauri::command]
async fn complete_login(app: tauri::AppHandle, url: String) -> Result<(), String> {
    #[cfg(mobile)]
    {
        mobile::complete_login(&app, &url)
    }
    #[cfg(desktop)]
    {
        let _ = (&app, &url);
        Err("complete_login is mobile-only".to_string())
    }
}

/// Second half of the mobile login: asks `launch.php` for the token.
///
/// Split from `open_login` because the site's `launch.php` refuses to answer
/// until the browser holds a Moodle session, and only the user can create one.
/// The app opens the login page, the user signs in with OneUPNVJ, and this runs
/// when they come back — by then the session exists and the reply is the deep
/// link `complete_login` expects.
#[tauri::command]
async fn request_login_token(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(mobile)]
    {
        mobile::open_token_request(&app)
    }
    #[cfg(desktop)]
    {
        let _ = &app;
        Err("request_login_token is mobile-only".to_string())
    }
}

/// Applies an account's webview profile to a manually built window.
///
/// Only Windows can give a webview its own user-data folder; elsewhere the
/// builder is returned untouched, so the feature compiles everywhere and simply
/// stays inert. Keeping the `cfg` here is what keeps the builder chain written
/// once.
fn apply_profile<'a, R: tauri::Runtime, M: tauri::Manager<R>>(
    builder: tauri::WebviewWindowBuilder<'a, R, M>,
    dir: Option<PathBuf>,
) -> tauri::WebviewWindowBuilder<'a, R, M> {
    #[cfg(windows)]
    {
        match dir {
            Some(dir) => builder.data_directory(dir),
            None => builder,
        }
    }
    #[cfg(not(windows))]
    {
        let _ = dir;
        builder
    }
}

/// Takes the webview folder `account_add` staged, if any.
#[cfg(desktop)]
fn take_pending_profile() -> Option<PathBuf> {
    PENDING_LOGIN_DIR.lock().ok().and_then(|mut guard| guard.take())
}

/// Webview folder belonging to the account in use.
///
/// `None` for the legacy account (and for builds without profiles), which is
/// also why no folder is created here: an account that inherited `EBWebView`
/// must keep using it.
pub(crate) fn active_profile_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    let root = root_dir(app).ok()?;
    let file = accounts::load(&root);
    let id = ACTIVE
        .lock()
        .ok()
        .and_then(|guard| guard.clone())
        .or_else(|| file.active_id.clone())
        .or_else(|| file.accounts.first().map(|a| a.id.clone()))?;
    let account = file.accounts.iter().find(|a| a.id == id)?;
    let local = app.path().app_local_data_dir().ok()?;
    accounts::webview_dir(&local, account)
}

#[cfg(desktop)]
fn open_login_window(app: &tauri::AppHandle, web_session: bool) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("login") {
        let _ = w.set_focus();
        return Ok(());
    }

    if web_session {
        WEB_SESSION_WANTED.store(true, Ordering::SeqCst);
    } else {
        // A normal login supersedes any stale session-only request.
        WEB_SESSION_WANTED.store(false, Ordering::SeqCst);
    }

    let url: tauri::Url = format!("{SITE}/login/index.php")
        .parse()
        .map_err(|e| format!("{e}"))?;

    let nav_app = app.clone();
    // An account being added opens with its own profile, which is what makes
    // Google show the account chooser instead of the last-used session.
    // Otherwise the window must use the *active* account's profile: with account
    // two or three in use, a plain re-login would otherwise open the legacy
    // folder and sign the user back into account one.
    let pending_account = PENDING_LOGIN_ID.lock().ok().and_then(|guard| guard.clone());
    let profile = take_pending_profile().or_else(|| active_profile_dir(app));
    let mut builder = WebviewWindowBuilder::new(app, "login", WebviewUrl::External(url));
    builder = apply_profile(builder, profile);
    let mut builder = builder
        .title("Login — LeADS")
        .inner_size(1024.0, 768.0)
        .user_agent(UA_BROWSER)
        .on_navigation(move |url| {
            // If Moodle ever hands us the token redirect directly, take it.
            if url.scheme() == URL_SCHEME {
                if let Some(token) = extract_token(url.as_str()) {
                    let app = nav_app.clone();
                    let win = app.get_webview_window("login");
                    tauri::async_runtime::spawn(async move {
                        if store_token(&app, &token).is_ok() {
                            if let Some(w) = win {
                                let _ = w.close();
                            }
                        }
                    });
                }
                return false;
            }
            // Any LeADS page that isn't the login flow means we're authenticated.
            if url.host_str() == Some("leads.upnvj.ac.id")
                && !url.path().starts_with("/login")
                && !url.path().starts_with("/auth/oauth2")
            {
                spawn_capture(&nav_app);
            }
            true
        })
        .on_page_load(|window, payload| {
            if let PageLoadEvent::Finished = payload.event() {
                let page_url = payload.url();
                let is_leads = page_url.host_str() == Some("leads.upnvj.ac.id");
                // Any authenticated LeADS page (not the login flow) is a capture trigger.
                if is_leads
                    && !page_url.path().starts_with("/login")
                    && !page_url.path().starts_with("/auth/oauth2")
                {
                    spawn_capture(&window.app_handle().clone());
                }
            }
        });

    #[cfg(desktop)]
    {
        builder = builder.center();
    }

    builder.build().map_err(|e| e.to_string())?;

    // The window belongs to an account being added: whichever way it ends, the
    // pending marker has to be released, or later token captures would keep
    // writing into that account.
    if let Some(id) = pending_account {
        if let Some(window) = app.get_webview_window("login") {
            let handle = app.clone();
            window.on_window_event(move |event| {
                if let tauri::WindowEvent::Destroyed = event {
                    settle_pending_login(&handle, &id);
                }
            });
        }
    }

    Ok(())
}

/// Releases the "Add account" marker when its window closes.
///
/// A sign-in that was cancelled leaves an entry with no token behind; it is
/// dropped so the list does not fill up with accounts nobody ever signed into.
/// One that succeeded keeps its token and is left alone.
#[cfg(desktop)]
fn settle_pending_login(app: &tauri::AppHandle, id: &str) {
    let still_pending = PENDING_LOGIN_ID
        .lock()
        .map(|mut guard| {
            if guard.as_deref() == Some(id) {
                *guard = None;
                true
            } else {
                false
            }
        })
        .unwrap_or(false);
    if !still_pending {
        return;
    }
    if let Ok(mut guard) = PENDING_LOGIN_DIR.lock() {
        *guard = None;
    }

    let Ok(root) = root_dir(app) else { return };
    let mut file = accounts::load(&root);
    let Some(account) = file.accounts.iter().find(|a| a.id == id) else {
        return;
    };
    if account.token.is_some() {
        return;
    }
    file.accounts.retain(|a| a.id != id);
    if accounts::save(&root, &file).is_ok() {
        let _ = app.emit("accounts-changed", ());
    }
}

#[tauri::command]
fn check_session(state: State<'_, AppState>) -> bool {
    state.token.lock().unwrap().is_some()
}

#[tauri::command]
fn logout(app: tauri::AppHandle) -> Result<(), String> {
    *app.state::<AppState>().token.lock().unwrap() = None;
    *app.state::<AppState>().userid.lock().unwrap() = None;
    clear_stored_token(&app);
    // Reminder memory belongs to the account: a different login must not inherit
    // the previous student's fired tiers or deadline snapshot.
    notify::reset_account(&app);
    // Same reasoning for SIAKAD: drop the captured session and its cache.
    siakad::reset(&app);
    Ok(())
}

/* --------------------------------------------------------------- accounts */

/// One row of the account list sent to the frontend.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountSummary {
    id: String,
    label: String,
    name: Option<String>,
    email: Option<String>,
    userid: Option<i64>,
    can_login: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountsListReply {
    active_id: Option<String>,
    can_login: bool,
    accounts: Vec<AccountSummary>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountsReply {
    active_id: Option<String>,
    accounts: Vec<AccountSummary>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AccountsOnlyReply {
    accounts: Vec<AccountSummary>,
}

/// Platforms where the account list can grow.
///
/// The frontend hides every "Add account" control from this single value, so
/// the rule lives in one place. Windows opens a second login window, each with
/// its own webview profile. Android has neither a second webview nor a profile:
/// the new entry is made active and the browser handshake (`complete_login`)
/// fills in its token.
fn can_add_accounts() -> bool {
    cfg!(any(windows, mobile))
}

fn account_summaries(file: &accounts::AccountsFile) -> Vec<AccountSummary> {
    file.accounts
        .iter()
        .map(|a| AccountSummary {
            id: a.id.clone(),
            label: a.label.clone(),
            name: a.name.clone(),
            email: a.email.clone(),
            userid: a.userid,
            can_login: can_add_accounts(),
        })
        .collect()
}

/// Trims a label the user typed and refuses to store an empty one.
fn clean_label(label: &str, fallback: &str) -> String {
    let trimmed = label.trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.chars().take(60).collect()
    }
}

#[tauri::command]
fn accounts_list(app: tauri::AppHandle) -> Result<AccountsListReply, String> {
    let root = root_dir(&app)?;
    // The menu is what has to tell two accounts apart, and a warm profile cache
    // means `fetch_profile` may not have run since the upgrade. Backfilling here
    // costs nothing once the fields are filled: an account with a name and a
    // userid is skipped without touching the disk.
    if let Err(e) = accounts::backfill_identities(&root) {
        eprintln!("[leads] account identity backfill: {e}");
    }
    let file = accounts::load(&root);
    let active = resolved_account_id(&app);
    Ok(AccountsListReply {
        active_id: active,
        can_login: can_add_accounts(),
        accounts: account_summaries(&file),
    })
}

/// Registers a new account and opens the sign-in window with a fresh profile.
///
/// The profile is what matters: sharing one would make Google reuse the last
/// session instead of offering the account chooser, so the new window is given
/// its own user-data folder. The first account keeps the inherited folder, which
/// is why no folder is created for it.
#[tauri::command]
fn account_add(app: tauri::AppHandle, label: Option<String>) -> Result<Value, String> {
    if !can_add_accounts() {
        return Err("unsupported_platform".to_string());
    }

    #[cfg(desktop)]
    {
        let root = root_dir(&app)?;
        let mut file = accounts::load(&root);

        // A login window still open is signed into the account in use, so it
        // cannot be reused for the new profile: settle it first, which drops its
        // entry when it never got a token. Otherwise every cancelled attempt
        // would leave an account behind and eat into the three-account cap.
        if let Some(previous) = PENDING_LOGIN_ID.lock().ok().and_then(|guard| guard.clone()) {
            settle_pending_login(&app, &previous);
            file = accounts::load(&root);
        }

        if file.accounts.len() >= accounts::MAX_ACCOUNTS {
            return Err("max_accounts".to_string());
        }

        let id = accounts::new_id(&file, &retired_profiles(&app));
        let fallback = format!("Account {}", file.accounts.len() + 1);
        let label = clean_label(label.as_deref().unwrap_or(""), &fallback);

        // Accounts after the first get their own webview profile; the first one
        // inherits the folder the app has always used.
        let profile = if file.accounts.is_empty() {
            None
        } else {
            let dir = app
                .path()
                .app_local_data_dir()
                .map_err(|e| format!("no local data dir: {e}"))?
                .join("accounts")
                .join(&id)
                .join("webview");
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            Some(dir)
        };

        file.accounts.push(accounts::Account {
            id: id.clone(),
            label,
            name: None,
            email: None,
            userid: None,
            token: None,
            data_directory: profile
                .as_ref()
                .map(|p| p.to_string_lossy().to_string()),
            saved_at: now_secs(),
        });
        accounts::save(&root, &file)?;

        if let Ok(mut guard) = PENDING_LOGIN_ID.lock() {
            *guard = Some(id.clone());
        }
        if let Ok(mut guard) = PENDING_LOGIN_DIR.lock() {
            *guard = profile;
        }

        // A login window already open was built for the account in use, so it
        // would sign into the wrong profile; it has to go before the new one.
        if let Some(w) = app.get_webview_window("login") {
            let _ = w.close();
        }

        // The entry must not outlive a window that never opened: no `Destroyed`
        // event will arrive to settle it, so it would sit in the list forever.
        if let Err(e) = open_login_window(&app, false) {
            if let Ok(mut guard) = PENDING_LOGIN_ID.lock() {
                *guard = None;
            }
            if let Ok(mut guard) = PENDING_LOGIN_DIR.lock() {
                *guard = None;
            }
            let mut file = accounts::load(&root);
            file.accounts.retain(|a| a.id != id);
            let _ = accounts::save(&root, &file);
            return Err(e);
        }
        let _ = app.emit("accounts-changed", ());
        Ok(serde_json::json!({ "id": id }))
    }
    #[cfg(mobile)]
    {
        // Android has no second webview to log in with: the handshake runs in
        // the system browser and comes back as a deep link. So the entry is
        // created and made active right away, and `complete_login` stores the
        // token against it because `app_dir` (and the passport file with it)
        // already follows the new account.
        let root = root_dir(&app)?;
        let mut file = accounts::load(&root);
        if file.accounts.len() >= accounts::MAX_ACCOUNTS {
            return Err("max_accounts".to_string());
        }

        let id = accounts::new_id(&file, &[]);
        let fallback = format!("Account {}", file.accounts.len() + 1);
        let label = clean_label(label.as_deref().unwrap_or(""), &fallback);

        file.accounts.push(accounts::Account {
            id: id.clone(),
            label,
            name: None,
            email: None,
            userid: None,
            token: None,
            // One webview, one browser session: there is no per-account profile
            // to point at. Kept `None` so nothing tries to open a folder that
            // belongs to the desktop layout.
            data_directory: None,
            saved_at: now_secs(),
        });
        accounts::save(&root, &file)?;

        // Drop the departing account's in-process session, exactly like a
        // switch, so nothing of theirs is attributed to the new entry.
        *app.state::<AppState>().token.lock().unwrap() = None;
        *app.state::<AppState>().userid.lock().unwrap() = None;
        *app.state::<AppState>().web_cookies.lock().unwrap() = None;
        if let Ok(mut guard) = ACTIVE.lock() {
            *guard = Some(id.clone());
        }
        accounts::set_active(&root, Some(&id))?;
        if let Some(state) = app.try_state::<siakad::SiakadState>() {
            state.clear_session();
        }
        // The previous account's alarms must not survive a switch to an empty
        // one; `apply_schedule` cancels them when the new cache has nothing.
        notify::mobile_reschedule_soon(&app);
        let _ = app.emit("accounts-changed", ());
        Ok(serde_json::json!({ "id": id, "needsLogin": true }))
    }
}

/// Makes another account the one in use.
///
/// Only *in-process* state is dropped — the token, the memoised userid, the
/// Moodle cookie header and the SIAKAD cookie header. Disk state is never
/// touched here: each account owns its own folder, and a reminder marked done
/// or a cached transcript is the account's data, not leftover session. This is
/// why it does not reuse `logout`, which is a genuine sign-out and deletes the
/// active account's reminder state and cached pages.
#[tauri::command]
fn account_switch(app: tauri::AppHandle, id: String) -> Result<Value, String> {
    let root = root_dir(&app)?;
    let file = accounts::load(&root);
    let account = file
        .accounts
        .iter()
        .find(|a| a.id == id)
        .cloned()
        .ok_or_else(|| "unknown_account".to_string())?;

    // The in-process session belongs to the account being left, so it is
    // dropped unconditionally — but the *disk* state of either account must
    // survive: a reminder marked done and a SIAKAD cache are that student's
    // data. Only the captured cookies and the memoised userid live in memory,
    // so those are what is cleared here.
    *app.state::<AppState>().web_cookies.lock().unwrap() = None;

    *app.state::<AppState>().token.lock().unwrap() = account.token.clone();
    *app.state::<AppState>().userid.lock().unwrap() = account.userid;
    if let Ok(mut guard) = ACTIVE.lock() {
        *guard = Some(account.id.clone());
    }

    accounts::set_active(&root, Some(&account.id))?;
    // SIAKAD's cookie header is in-process only; `siakad::reset` would also wipe
    // the departing account's cached pages, so the memory is cleared directly.
    if let Some(state) = app.try_state::<siakad::SiakadState>() {
        state.clear_session();
    }
    // The OS holds the previous account's alarms. Rebuild them from the new
    // account's own deadline cache, or drop them if it has none yet.
    #[cfg(mobile)]
    notify::mobile_reschedule_soon(&app);
    let _ = app.emit("accounts-changed", ());
    Ok(serde_json::json!({ "activeId": account.id }))
}

/// Drops an account and its academic data.
///
/// The webview profile is deliberately kept: it still remembers the Google
/// accounts used for it, so signing the same account back in needs no chooser.
#[tauri::command]
fn account_forget(app: tauri::AppHandle, id: String) -> Result<AccountsReply, String> {
    let root = root_dir(&app)?;
    let mut file = accounts::load(&root);
    let active_now = ACTIVE
        .lock()
        .ok()
        .and_then(|guard| guard.clone())
        .or_else(|| file.active_id.clone());
    let was_active = active_now.as_deref() == Some(id.as_str());

    let before = file.accounts.len();
    file.accounts.retain(|a| a.id != id);
    if file.accounts.len() == before {
        return Err("unknown_account".to_string());
    }

    // The account in use has to be replaced, because its data just went away;
    // otherwise the current one stays and only the entry is gone.
    let next = if was_active {
        file.accounts.first().map(|a| a.id.clone())
    } else {
        active_now.clone()
    };
    if file.active_id.as_deref() == Some(id.as_str()) {
        file.active_id = next.clone();
    }
    accounts::save(&root, &file)?;

    // Academic data goes; `accounts\<id>\webview` lives under local app data and
    // is untouched by this.
    let dir = accounts::account_dir(&root, &id);
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    }

    if was_active {
        // The forgotten account is gone; the one taking its place has its own
        // stored token, and installing it here is what lets the reloaded page
        // come back signed in instead of showing the login screen.
        let next_account = next
            .as_ref()
            .and_then(|nid| file.accounts.iter().find(|a| &a.id == nid))
            .cloned();
        *app.state::<AppState>().token.lock().unwrap() =
            next_account.as_ref().and_then(|a| a.token.clone());
        *app.state::<AppState>().userid.lock().unwrap() = next_account.as_ref().and_then(|a| a.userid);
        *app.state::<AppState>().web_cookies.lock().unwrap() = None;
        if let Ok(mut guard) = ACTIVE.lock() {
            *guard = next.clone();
        }
        // The forgotten account's folder is already gone, so nothing of it is
        // left to clear on disk. `notify::reset_account` and `siakad::reset`
        // would instead target whichever account is active *now*, deleting the
        // new one's reminder state and cached pages.
        if let Some(state) = app.try_state::<siakad::SiakadState>() {
            state.clear_session();
        }
        notify::emit_reset(&app);
        // The alarms under the OS still point at the forgotten account's
        // deadlines. Re-arm from whichever account is active now.
        #[cfg(mobile)]
        notify::mobile_reschedule_soon(&app);
    }

    let _ = accounts::set_active(&root, next.as_deref());
    let _ = app.emit("accounts-changed", ());
    Ok(AccountsReply {
        active_id: next,
        accounts: account_summaries(&file),
    })
}

/// Renames an account. The id stays as it is, so folders and the active pointer
/// never have to move.
#[tauri::command]
fn account_rename(
    app: tauri::AppHandle,
    id: String,
    label: String,
) -> Result<AccountsOnlyReply, String> {
    let root = root_dir(&app)?;
    let mut file = accounts::load(&root);
    let account = file
        .accounts
        .iter_mut()
        .find(|a| a.id == id)
        .ok_or_else(|| "unknown_account".to_string())?;
    account.label = clean_label(&label, &account.label);
    accounts::save(&root, &file)?;
    let _ = app.emit("accounts-changed", ());
    Ok(AccountsOnlyReply {
        accounts: account_summaries(&file),
    })
}

#[tauri::command]
fn get_settings(app: tauri::AppHandle) -> Settings {
    load_settings(&app)
}

/// `autostart` only means something to the Windows Run key. The value is still
/// written on every platform so the settings file stays identical, but the
/// registry side effect belongs to desktop alone.
#[tauri::command]
fn set_settings(app: tauri::AppHandle, settings: Settings) -> Result<(), String> {
    // Only touch the registry when the switch actually changes; every theme or
    // skin click also lands here.
    let previous = load_settings(&app);
    let path = settings_path(&app)?;
    let text = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| e.to_string())?;
    #[cfg(desktop)]
    if previous.notify.autostart != settings.notify.autostart {
        notify::apply_autostart(settings.notify.autostart);
    }
    #[cfg(mobile)]
    {
        // Mobile reminders are alarms already handed to the OS, so a tier or
        // clock edit has to rebuild them. Theme and skin clicks write this same
        // struct; comparing the notify block first keeps those cheap.
        let before = serde_json::to_string(&previous.notify).unwrap_or_default();
        let after = serde_json::to_string(&settings.notify).unwrap_or_default();
        if before != after {
            notify::mobile_reschedule_soon(&app);
        }
    }
    Ok(())
}

/// Reads a cached JSON payload. Returns null when absent or unreadable.
#[tauri::command]
fn cache_read(app: tauri::AppHandle, key: String) -> Option<CacheEnvelope> {
    let path = cache_file(&app, &key).ok()?;
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

#[tauri::command]
fn cache_write(app: tauri::AppHandle, key: String, data: Value) -> Result<(), String> {
    let path = cache_file(&app, &key)?;
    let envelope = CacheEnvelope {
        at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0),
        data,
    };
    let text = serde_json::to_string(&envelope).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| e.to_string())?;
    // The deadline cache is what mobile reminders are scheduled from, so a
    // fresh sync has to re-arm the OS. Other keys are irrelevant here.
    #[cfg(mobile)]
    if key == "deadlines" {
        notify::mobile_reschedule_soon(&app);
    }
    Ok(())
}

/// Removes one cached payload.
///
/// Needed when a cached list is known to be wrong — the attempt list after a
/// quiz is submitted, for instance. `cache_clear` would drop everything.
#[tauri::command]
fn cache_forget(app: tauri::AppHandle, key: String) -> Result<(), String> {
    let path = cache_file(&app, &key)?;
    if path.exists() {
        std::fs::remove_file(path).map_err(|e| e.to_string())?;
    }
    // Forgetting the deadline list has to disarm the alarms that came from it.
    #[cfg(mobile)]
    if key == "deadlines" {
        notify::mobile_reschedule_soon(&app);
    }
    Ok(())
}

#[tauri::command]
fn cache_clear(app: tauri::AppHandle) -> Result<(), String> {
    let dir = app_dir(&app)?.join("cache");
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    // No cache means no deadlines to remind about. Cancel rather than
    // reschedule: the directory this read from is gone.
    #[cfg(mobile)]
    notify::mobile_cancel_all(&app);
    Ok(())
}

#[tauri::command]
fn open_external(app: tauri::AppHandle, url: String) -> Result<(), String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("refusing to open a non-http(s) url".to_string());
    }
    app.opener()
        .open_url(url, None::<String>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn fetch_profile(app: tauri::AppHandle) -> Result<Value, String> {
    let info = rest_call(&app, "core_webservice_get_site_info", &[]).await?;
    // Remember who this account is. A migrated entry, and the one created by the
    // first sign-in, start with no email or userid; the account list would then
    // show two identical labels and nothing to tell them apart.
    if let Some(id) = resolved_account_id(&app) {
        record_identity(&app, &id, &info);
    }
    Ok(serde_json::json!({
        "userid": info.get("userid"),
        "username": info.get("username"),
        "fullname": info.get("fullname"),
        "firstname": info.get("firstname"),
        "lastname": info.get("lastname"),
        "email": info.get("email"),
        "userpictureurl": info.get("userpictureurl"),
        "sitename": info.get("sitename"),
    }))
}

#[tauri::command]
async fn fetch_courses(app: tauri::AppHandle) -> Result<Value, String> {
    let data = rest_call(
        &app,
        "core_course_get_enrolled_courses_by_timeline_classification",
        &[
            ("classification", "all".to_string()),
            ("limit", "100".to_string()),
            ("offset", "0".to_string()),
        ],
    )
    .await?;
    Ok(data.get("courses").cloned().unwrap_or(Value::Array(vec![])))
}

#[tauri::command]
async fn fetch_deadlines(app: tauri::AppHandle, include_past: Option<bool>) -> Result<Value, String> {
    deadlines_json(&app, include_past.unwrap_or(false)).await
}

/// Every assignment in the caller's courses, including the ones already handed
/// in.
///
/// The calendar feed is `core_calendar_get_action_events_by_timesort`, and
/// Moodle removes an assignment from it the moment the submission is final:
/// `mod_assign_core_calendar_provide_event_action` returns `null` for a
/// submitted assignment, so the event disappears from the Dashboard entirely.
/// The event is gone, not merely flagged, and no amount of frontend work can
/// bring back a row the server never sends.
///
/// `mod_assign_get_assignments` is not filtered that way. It returns every
/// assignment the caller can see, with `cmid`, `duedate`, `allowsubmissionsfromdate`
/// and the intro text. Diffing it against the action feed is what recovers the
/// submitted rows: an assignment that exists, is open, and is *not* in the
/// action feed is one Moodle no longer considers actionable.
///
/// Two calls: the enrolled-course list (for ids and full names) and the
/// assignments themselves. Both are cached by the caller for ten minutes.
#[tauri::command]
async fn fetch_assignments(app: tauri::AppHandle) -> Result<Value, String> {
    let courses = rest_call(
        &app,
        "core_course_get_enrolled_courses_by_timeline_classification",
        &[
            ("classification", "all".to_string()),
            ("limit", "100".to_string()),
            ("offset", "0".to_string()),
        ],
    )
    .await?;

    let mut names: std::collections::HashMap<i64, String> = Default::default();
    let mut keys: Vec<String> = Vec::new();
    let mut ids: Vec<String> = Vec::new();
    if let Some(list) = courses.get("courses").and_then(|c| c.as_array()) {
        for (index, course) in list.iter().enumerate() {
            let Some(id) = course.get("id").and_then(|v| v.as_i64()) else {
                continue;
            };
            let fullname = course
                .get("fullname")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            names.insert(id, fullname);
            keys.push(format!("courseids[{index}]"));
            ids.push(id.to_string());
        }
    }
    if keys.is_empty() {
        return Ok(Value::Array(vec![]));
    }
    let params: Vec<(&str, String)> = keys
        .iter()
        .map(|k| k.as_str())
        .zip(ids.iter().cloned())
        .collect();

    let data = rest_call(&app, "mod_assign_get_assignments", &params).await?;
    let mut out = Vec::new();
    if let Some(courses) = data.get("courses").and_then(|c| c.as_array()) {
        for course in courses {
            let courseid = course.get("id").and_then(|v| v.as_i64()).unwrap_or(0);
            let fullname = names.get(&courseid).cloned().unwrap_or_default();
            let Some(assignments) = course.get("assignments").and_then(|a| a.as_array()) else {
                continue;
            };
            for assignment in assignments {
                out.push(serde_json::json!({
                    "cmid": assignment.get("cmid").and_then(|v| v.as_i64()).unwrap_or(0),
                    "instance": assignment.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
                    "courseid": courseid,
                    "course": fullname,
                    "name": assignment.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                    "duedate": assignment.get("duedate").and_then(|v| v.as_i64()).unwrap_or(0),
                    "allowsubmissionsfromdate": assignment
                        .get("allowsubmissionsfromdate")
                        .and_then(|v| v.as_i64())
                        .unwrap_or(0),
                    "cutoffdate": assignment.get("cutoffdate").and_then(|v| v.as_i64()).unwrap_or(0),
                    "intro": assignment.get("intro").and_then(|v| v.as_str()).unwrap_or(""),
                    "introformat": assignment.get("introformat").and_then(|v| v.as_i64()).unwrap_or(0),
                }));
            }
        }
    }
    Ok(Value::Array(out))
}

/// Every calendar event in the caller's courses, including the ones Moodle
/// dropped from the action feed.
///
/// This is the cheap counterpart of `fetch_assignments`: one request for the
/// whole window (~1.4 s, ~28 KB) instead of one per course (~34 s, ~830 KB).
/// It returns plain events, so a completed assignment is still there with its
/// due date and intro; the frontend diffs it against the action feed to know
/// which rows are finished.
///
/// Course ids come from the cached course list, so this adds no extra round
/// trip. Without that cache the command returns nothing and the Calendar simply
/// keeps showing the action feed.
///
/// Plain events carry no `cmid`, only the activity `instance`, so a recovered
/// row links to its course page rather than straight to the activity.
#[tauri::command]
async fn fetch_calendar_events(
    app: tauri::AppHandle,
    include_past: Option<bool>,
) -> Result<Value, String> {
    let now = now_secs() as i64;
    // The server cost grows with the window: 45 days answers in ~1 s, a year in
    // ~5 s, three years in 20-40 s. Three years would blow the 30 s HTTP
    // timeout, so recovery stops at a year even when "Show past" is on. Older
    // months still show the action feed, just without recovered rows.
    let back_days = if include_past.unwrap_or(false) {
        CALENDAR_EVENTS_DAYS_BACK
    } else {
        DEADLINE_DAYS_BACK
    };
    let from = (now - back_days * 86_400).max(0);
    let to = now + DEADLINE_DAYS_FORWARD * 86_400;

    let courses = cached_json(&app, "courses").unwrap_or(Value::Array(vec![]));
    let mut names: std::collections::HashMap<i64, String> = Default::default();
    let mut keys: Vec<String> = Vec::new();
    let mut ids: Vec<String> = Vec::new();
    if let Some(list) = courses.as_array() {
        for (index, course) in list.iter().enumerate() {
            let Some(id) = course.get("id").and_then(|v| v.as_i64()) else {
                continue;
            };
            names.insert(
                id,
                course
                    .get("fullname")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
            );
            keys.push(format!("events[courseids][{index}]"));
            ids.push(id.to_string());
        }
    }
    if keys.is_empty() {
        return Ok(Value::Array(vec![]));
    }

    let mut params: Vec<(&str, String)> = keys
        .iter()
        .map(|k| k.as_str())
        .zip(ids.iter().cloned())
        .collect();
    params.push(("options[timestart]", from.to_string()));
    params.push(("options[timeend]", to.to_string()));
    params.push(("options[userevents]", "0".to_string()));
    params.push(("options[siteevents]", "0".to_string()));

    let data = rest_call(&app, "core_calendar_get_calendar_events", &params).await?;
    let mut out = Vec::new();
    // Moodle returns `events` as a list here, but older builds and some proxies
    // hand back an object keyed by event id. Accept both rather than silently
    // returning nothing.
    let events: Vec<&Value> = match data.get("events") {
        Some(Value::Array(list)) => list.iter().collect(),
        Some(Value::Object(map)) => map.values().collect(),
        _ => Vec::new(),
    };
    for event in events {
        let module = event.get("modulename").and_then(|v| v.as_str()).unwrap_or("");
        // Course-level and user events have no module; the Calendar only
        // recovers activity rows, so they are not interesting here.
        if module.is_empty() {
            continue;
        }
        let courseid = event.get("courseid").and_then(|v| v.as_i64()).unwrap_or(0);
        out.push(serde_json::json!({
            "id": event.get("id").and_then(|v| v.as_i64()).unwrap_or(0),
            "instance": event.get("instance").and_then(|v| v.as_i64()).unwrap_or(0),
            "courseid": courseid,
            "course": names.get(&courseid).cloned().unwrap_or_default(),
            "modulename": module,
            "eventtype": event.get("eventtype").and_then(|v| v.as_str()).unwrap_or(""),
            "name": event.get("name").and_then(|v| v.as_str()).unwrap_or(""),
            "timestart": event.get("timestart").and_then(|v| v.as_i64()).unwrap_or(0),
            "description": event.get("description").and_then(|v| v.as_str()).unwrap_or(""),
        }));
    }
    Ok(Value::Array(out))
}
pub(crate) async fn deadlines_json(
    app: &tauri::AppHandle,
    include_past: bool,
) -> Result<Value, String> {
    let now = now_secs() as i64;
    let back_days = if include_past {
        DEADLINE_DAYS_BACK_HISTORY
    } else {
        DEADLINE_DAYS_BACK
    };
    let from = (now - back_days * 86_400).max(0);
    let to = now + DEADLINE_DAYS_FORWARD * 86_400;

    let mut events: Vec<Value> = Vec::new();
    let mut after: Option<i64> = None;

    // Moodle caps a page at 50 events, so walk forward with `aftereventid`.
    for _ in 0..DEADLINE_MAX_PAGES {
        let mut params: Vec<(&str, String)> = vec![
            ("limitnum", DEADLINE_PAGE_SIZE.to_string()),
            ("timesortfrom", from.to_string()),
            ("timesortto", to.to_string()),
        ];
        if let Some(id) = after {
            params.push(("aftereventid", id.to_string()));
        }

        let data = rest_call(
            app,
            "core_calendar_get_action_events_by_timesort",
            &params,
        )
        .await?;

        let page = data
            .get("events")
            .and_then(|e| e.as_array())
            .cloned()
            .unwrap_or_default();
        let received = page.len();
        let last_id = page.last().and_then(|e| e.get("id")).and_then(|i| i.as_i64());
        events.extend(page);

        // A short page means we've reached the end of the window.
        if received < DEADLINE_PAGE_SIZE as usize {
            break;
        }
        match last_id {
            Some(id) => after = Some(id),
            None => break,
        }
    }

    // Newest first is what every view wants; sort defensively.
    events.sort_by_key(|e| {
        e.get("timesort")
            .and_then(|t| t.as_i64())
            .unwrap_or(0)
    });

    Ok(Value::Array(events))
}

#[tauri::command]
async fn fetch_course_contents(app: tauri::AppHandle, courseid: i64) -> Result<Value, String> {
    rest_call(
        &app,
        "core_course_get_contents",
        &[("courseid", courseid.to_string())],
    )
    .await
}

/// Trims `core_completion_get_activities_completion_status` down to what the
/// list needs.
///
/// The raw payload is a record per module carrying `modname`, `instance`,
/// `overrideby` and a `details` tree of rule descriptions — none of it is shown
/// and all of it is noise here. What rests is the module id plus the four flags
/// that decide whether a control is offered and what it says. `state` 0 is
/// incomplete, 1 complete, 2 complete pass, 3 complete fail; the distinctions
/// are kept as-is rather than folded into a boolean, because failing an
/// activity is still "done" in Moodle's eyes but is not "passed".
fn completion_statuses(payload: &Value) -> Value {
    let statuses = payload
        .get("statuses")
        .and_then(|s| s.as_array())
        .map(|list| {
            list.iter()
                .map(|entry| {
                    serde_json::json!({
                        "cmid": entry.get("cmid").and_then(|v| v.as_i64()).unwrap_or(0),
                        "state": entry.get("state").and_then(|v| v.as_i64()).unwrap_or(0),
                        "hascompletion": entry
                            .get("hascompletion")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false),
                        "isautomatic": entry
                            .get("isautomatic")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false),
                        "istrackeduser": entry
                            .get("istrackeduser")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false),
                    })
                })
                .collect::<Vec<Value>>()
        })
        .unwrap_or_default();
    Value::Array(statuses)
}

/// The signed-in user's completion state for every activity in one course.
///
/// This is the source of truth for "done". `completion` on a module returned by
/// `core_course_get_contents` is the *tracking mode* column of `course_modules`
/// (0 none, 1 manual, 2 automatic) — not the user's state — so reading it as a
/// state makes every tracked activity look complete. The user's state only
/// comes from this call.
///
/// It is a plain read, so it goes through `rest_call`; the payload is mapped
/// down by `completion_statuses` before it leaves the backend.
///
/// The command returns an envelope — `{ "statuses": [...] }` — not the bare
/// array. That shape is the frontend contract: `app/src/lib/api.ts` declares
/// the result as `{ statuses: ActivityCompletion[] }` and every activity page
/// reads `data.statuses`. Do not "simplify" this back to the bare array from
/// `completion_statuses`, or those pages fail with a TypeError. The array is
/// wrapped here, at the command boundary only; `completion_statuses` itself
/// stays a bare array so its own callers and tests keep their contract.
#[tauri::command]
async fn fetch_course_completion(app: tauri::AppHandle, courseid: i64) -> Result<Value, String> {
    let payload = rest_call(
        &app,
        "core_completion_get_activities_completion_status",
        &[("courseid", courseid.to_string())],
    )
    .await?;
    let statuses = completion_statuses(&payload);
    Ok(serde_json::json!({ "statuses": statuses }))
}

/// Reads one module's completion state out of a module record returned by
/// `core_course_get_contents`.
///
/// The record carries `completiondata: { state, timecompleted, ... }`. Values
/// are 0 incomplete, 1 complete, 2 complete-pass, 3 complete-fail; they are kept
/// as-is rather than folded into a boolean, because a failed activity is still
/// "done" in Moodle's eyes but is not "passed".
///
/// The source matters: `core_completion_get_activities_completion_status` skips
/// modules with `!$activity->uservisible`, so an activity gated behind another
/// one (the exact case this command exists for) is absent from that report and
/// would always read back as 0. `core_course_get_contents` returns the module
/// record regardless of visibility — it only omits that module's `contents` —
/// so it is the only read that can report the truth for a gated module.
///
/// A record without `completiondata` (no tracking, or a site that omits it)
/// reads as 0: the visit already happened, so that is "not shown as complete"
/// rather than an error. A non-numeric state degrades the same way.
fn module_completion_state(module: &Value) -> i64 {
    module
        .get("completiondata")
        .and_then(|c| c.get("state"))
        .and_then(|s| s.as_i64())
        .unwrap_or(0)
}

/// Marks a view-tracked activity complete by loading its page.
///
/// The web service cannot do this: `course/togglecompletion.php` rejects
/// anything that is not `COMPLETION_TRACKING_MANUAL` with `cannotmanualctrack`,
/// so the manual-completion command is a dead end for modules Moodle completes
/// on a view. The only remaining path is the one a browser takes — request the
/// module's view page and let `completion_info::set_module_viewed()` fire
/// during that request. No `sesskey` and no POST: this is a plain GET, and
/// inventing a POST here would be claiming a contract Moodle does not have.
///
/// That makes the action one-way. A view cannot be un-viewed, so there is no
/// `completed: bool` to invert it with; the command reports where the visit
/// left the user instead of taking an instruction.
///
/// The cookie comes from the login window. When it is missing or stale the
/// command answers `needs_login`, because the login page returns 200 and would
/// otherwise look like a completed visit.
#[tauri::command]
async fn mark_activity_viewed(
    app: tauri::AppHandle,
    courseid: i64,
    cmid: i64,
) -> Result<Value, String> {
    // Mobile holds no browser session in-process, so there is nothing to send
    // the visit with. The phone must open the link in its own browser, where
    // the user is already signed in — the page turns this into "open in
    // browser" rather than pretending the activity was marked.
    #[cfg(mobile)]
    {
        let _ = (&app, courseid, cmid);
        return Err("view_requires_browser".to_string());
    }

    #[cfg(desktop)]
    {
        let module = find_module(&app, courseid, cmid).await?;
        let url = module
            .get("url")
            .and_then(|u| u.as_str())
            .filter(|u| !u.trim().is_empty())
            .ok_or_else(|| "this activity has no page to open".to_string())?
            .to_string();

        let cookies = app.state::<AppState>().web_cookies.lock().unwrap().clone();
        let Some(cookies) = cookies else {
            return Err(NEEDS_LOGIN.to_string());
        };

        let page = client(false)?
            .get(&url)
            .header("Cookie", &cookies)
            .header("User-Agent", UA_BROWSER)
            .send()
            .await
            .map_err(|e| describe_reqwest_error(&e))?;
        let status = page.status();
        if status.is_server_error() {
            return Err(format!("Moodle returned HTTP {status} while loading the page"));
        }
        let html = page.text().await.map_err(|e| describe_reqwest_error(&e))?;
        if html.contains("logintoken") {
            // The session expired: the request above bounced to the login form,
            // which answers 200, so the visit never reached the activity.
            *app.state::<AppState>().web_cookies.lock().unwrap() = None;
            return Err(NEEDS_LOGIN.to_string());
        }

        // The load above is the completion. Re-read the module record afterwards
        // rather than trusting the page's own rendering.
        //
        // This is a deliberate second `find_module`, not a reuse of `module`
        // from the top: that one was read *before* the GET, so its state is the
        // state we were trying to change. Only a read after the visit can say
        // whether the visit took.
        //
        // A module that is genuinely gone from the course falls back to 0 — the
        // visit already happened, so that is not an error. Transport and session
        // failures are not swallowed: `NEEDS_LOGIN` and every other
        // `core_course_get_contents` error still propagate.
        let state = match find_module(&app, courseid, cmid).await {
            Ok(after) => module_completion_state(&after),
            Err(err) if err == NEEDS_LOGIN => return Err(err),
            Err(_) => 0,
        };

        // `viewed` answers "how do I know the load actually worked?" — the GET
        // returned a real page and the visit moved the state. When it did not,
        // `state` still says 0 and the caller can tell that apart from a visit
        // that was never attempted. It is additive; `state` keeps its meaning.
        Ok(serde_json::json!({
            "state": state,
            "viewed": matches!(state, 1 | 2),
        }))
    }
}

/// Marks one activity done (or not done) on the user's behalf.
///
/// Sent as a POST because it writes. It only succeeds for activities whose
/// tracking mode is manual; automatic completion is computed from the activity
/// itself and the server refuses with `cannotmanualctrack`. The
/// `moodle/course:togglecompletion` capability is checked by Moodle too. Both
/// are left to the server: the list offers the action only where the read
/// reported `istrackeduser` and no `isautomatic`, and a refusal here is the
/// final word.
#[tauri::command]
async fn mark_activity_done(
    app: tauri::AppHandle,
    cmid: i64,
    completed: bool,
) -> Result<Value, String> {
    let payload = rest_post(
        &app,
        "core_completion_update_activity_completion_status_manually",
        &[
            ("cmid", cmid.to_string()),
            // PARAM_BOOL: Moodle accepts 1/0 as well as true/false.
            ("completed", if completed { "1" } else { "0" }.to_string()),
        ],
    )
    .await?;
    Ok(serde_json::json!({
        "status": payload.get("status").and_then(|s| s.as_bool()).unwrap_or(false),
    }))
}

/// Body of a `page` activity.
///
/// `core_course_get_contents` only carries the module record, not the HTML, so
/// the page itself comes from `mod_page_get_pages_by_courses`. The payload's
/// `content` still contains `@@PLUGINFILE@@` placeholders; resolving those is
/// the renderer's job because `module.contents` holds the matching file URLs.
#[tauri::command]
async fn fetch_page(app: tauri::AppHandle, courseid: i64, cmid: i64) -> Result<Value, String> {
    let module = find_module(&app, courseid, cmid).await?;
    let data = rest_call(
        &app,
        "mod_page_get_pages_by_courses",
        &[("courseids[0]", courseid.to_string())],
    )
    .await?;
    let pages = data.get("pages").cloned().unwrap_or(Value::Array(vec![]));
    let mut page = find_by_coursemodule(&pages, cmid).cloned();
    if page.is_none() {
        // Some sites omit `coursemodule` from the payload; `instance` on the
        // module record is the same activity id as `id` on the page record.
        let instance = module.get("instance").and_then(|i| i.as_i64());
        page = pages.as_array().and_then(|list| {
            list.iter()
                .find(|p| p.get("id").and_then(|i| i.as_i64()) == instance)
                .cloned()
        });
    }
    let page = page.ok_or_else(|| "page not found in this course".to_string())?;
    Ok(serde_json::json!({ "module": module, "page": page }))
}

/// Target of a `url` activity.
///
/// The link itself is a website, so it still opens in the browser; this command
/// exists to show its name, description and address instead of a blind bounce.
#[tauri::command]
async fn fetch_url(app: tauri::AppHandle, courseid: i64, cmid: i64) -> Result<Value, String> {
    let module = find_module(&app, courseid, cmid).await?;
    let data = rest_call(
        &app,
        "mod_url_get_urls_by_courses",
        &[("courseids[0]", courseid.to_string())],
    )
    .await?;
    let urls = data.get("urls").cloned().unwrap_or(Value::Array(vec![]));
    let mut url = find_by_coursemodule(&urls, cmid).cloned();
    if url.is_none() {
        let instance = module.get("instance").and_then(|i| i.as_i64());
        url = urls.as_array().and_then(|list| {
            list.iter()
                .find(|u| u.get("id").and_then(|i| i.as_i64()) == instance)
                .cloned()
        });
    }
    let url = url.ok_or_else(|| "link not found in this course".to_string())?;
    Ok(serde_json::json!({ "module": module, "url": url }))
}

/* ------------------------------------------------------------- activities */

/// Finds one course module by its course-module id, then returns the raw module
/// record (which carries `instance` — the activity id each mod_* API needs).
async fn find_module(app: &tauri::AppHandle, courseid: i64, cmid: i64) -> Result<Value, String> {
    let sections = rest_call(
        app,
        "core_course_get_contents",
        &[("courseid", courseid.to_string())],
    )
    .await?;
    let sections = sections.as_array().cloned().unwrap_or_default();
    for section in sections {
        if let Some(modules) = section.get("modules").and_then(|m| m.as_array()) {
            for m in modules {
                if m.get("id").and_then(|i| i.as_i64()) == Some(cmid) {
                    return Ok(m.clone());
                }
            }
        }
    }
    Err("activity not found in this course".to_string())
}

/// Picks the record whose `coursemodule` matches a course-module id.
///
/// `mod_*_get_*_by_courses` returns every instance in the course. Note that
/// `instance`/`id` on those records is the *activity* id, not the course-module
/// id the route carries, so `coursemodule` is the only safe join key.
fn find_by_coursemodule<'a>(list: &'a Value, cmid: i64) -> Option<&'a Value> {
    list.as_array()?
        .iter()
        .find(|item| item.get("coursemodule").and_then(|i| i.as_i64()) == Some(cmid))
}

/// Full assignment detail plus the caller's submission state.
///
/// `mod_assign_get_assignments` deliberately omits assignments the caller
/// cannot submit (group restrictions, hidden-by-availability). In this course
/// it returned 12 of 27. The course-module record always carries `dates` and
/// `customdata` (due/open dates), so we fall back to those rather than showing
/// the student an error for an activity they can plainly see.
#[tauri::command]
async fn fetch_assignment(
    app: tauri::AppHandle,
    courseid: i64,
    cmid: i64,
) -> Result<Value, String> {
    let module = find_module(&app, courseid, cmid).await?;
    let assignid = module.get("instance").and_then(|i| i.as_i64());

    // Best-effort: the rich record, when the API is willing to return it.
    let assignment = match assignid {
        Some(id) => rest_call(
            &app,
            "mod_assign_get_assignments",
            &[("courseids[0]", courseid.to_string())],
        )
        .await
        .ok()
        .and_then(|v| {
            v.get("courses")
                .and_then(|c| c.as_array())
                .and_then(|c| c.first())
                .and_then(|c| c.get("assignments"))
                .and_then(|a| a.as_array())
                .and_then(|a| {
                    a.iter()
                        .find(|x| x.get("id").and_then(|i| i.as_i64()) == Some(id))
                        .cloned()
                })
        }),
        None => None,
    };

    let status = match assignid {
        Some(id) => rest_call(
            &app,
            "mod_assign_get_submission_status",
            &[("assignid", id.to_string())],
        )
        .await
        .ok(),
        None => None,
    };

    Ok(serde_json::json!({
        "module": module,
        "assignment": assignment,
        "status": status,
    }))
}

/// Quiz definition plus the caller's attempts.
///
/// `mod_quiz_get_quizzes_by_courses` can omit quizzes the caller can't access,
/// so the course-module record is used as the primary source and the rich
/// record is merged in when available.
#[tauri::command]
async fn fetch_quiz(app: tauri::AppHandle, courseid: i64, cmid: i64) -> Result<Value, String> {
    let module = find_module(&app, courseid, cmid).await?;
    let quizid = module.get("instance").and_then(|i| i.as_i64());

    let quiz = match quizid {
        Some(id) => rest_call(
            &app,
            "mod_quiz_get_quizzes_by_courses",
            &[("courseids[0]", courseid.to_string())],
        )
        .await
        .ok()
        .and_then(|v| {
            v.get("quizzes")
                .and_then(|q| q.as_array())
                .and_then(|q| {
                    q.iter()
                        .find(|x| x.get("id").and_then(|i| i.as_i64()) == Some(id))
                        .cloned()
                })
        }),
        None => None,
    };

    let attempts = match quizid {
        Some(id) => rest_call(
            &app,
            "mod_quiz_get_user_attempts",
            &[("quizid", id.to_string()), ("status", "all".to_string())],
        )
        .await
        .ok(),
        None => None,
    };

    Ok(serde_json::json!({
        "module": module,
        "quiz": quiz,
        "attempts": attempts,
    }))
}

/// Question-by-question review of one finished attempt.
///
/// `mod_quiz_get_attempt_review` renders every question to HTML, including the
/// answer rows and an `.outcome` block — which is where the answer key actually
/// lives on this site. The JSON field `rightanswer` is never populated, but
/// the markup carries `.rightanswer` and `.correct` classes, so the review page
/// shows the key without any extra call.
///
/// Quizzes can have review switched off; Moodle then answers with `noreview`.
/// That is an ordinary state rather than a failure, so it is returned as a
/// tagged result the page can explain instead of an error banner.
///
/// The markup is handed back untouched: the frontend strips scripts and inputs
/// before display, and caching the raw payload keeps the stored copy token-free.
#[tauri::command]
async fn fetch_quiz_review(app: tauri::AppHandle, attemptid: i64) -> Result<Value, String> {
    match rest_call(
        &app,
        "mod_quiz_get_attempt_review",
        &[("attemptid", attemptid.to_string())],
    )
    .await
    {
        Ok(review) => Ok(serde_json::json!({ "ok": true, "review": review })),
        Err(e) if is_moodle_error(&e, "noreview") => {
            Ok(serde_json::json!({ "ok": false, "reason": "noreview" }))
        }
        Err(e) => Err(e),
    }
}

/* ------------------------------------------------------- quiz attempts */

/// Whether the caller may start an attempt right now.
///
/// `preventnewattemptreasons` is empty when starting is allowed; `isfinished`
/// means the attempt allowance is used up.
#[tauri::command]
async fn quiz_access(app: tauri::AppHandle, quizid: i64) -> Result<Value, String> {
    rest_call(
        &app,
        "mod_quiz_get_attempt_access_information",
        &[("quizid", quizid.to_string())],
    )
    .await
}

/// Adds the quiz password as preflight data when the student has entered one.
fn with_quiz_password(password: Option<String>, params: &mut Vec<(String, String)>) {
    let Some(pw) = password.filter(|p| !p.trim().is_empty()) else {
        return;
    };
    params.push(("preflightdata[0][name]".to_string(), "quizpassword".to_string()));
    params.push(("preflightdata[0][value]".to_string(), pw));
}

/// Starts a new attempt.
///
/// A quiz can be password-protected. Moodle then refuses with
/// `nopreflightcheckdata` unless the password travels as preflight data, so the
/// frontend can retry with one.
#[tauri::command]
async fn quiz_start_attempt(
    app: tauri::AppHandle,
    quizid: i64,
    password: Option<String>,
) -> Result<Value, String> {
    let mut params: Vec<(String, String)> = vec![("quizid".to_string(), quizid.to_string())];
    with_quiz_password(password, &mut params);
    let refs: Vec<(&str, String)> = params.iter().map(|(k, v)| (k.as_str(), v.clone())).collect();
    rest_post(&app, "mod_quiz_start_attempt", &refs).await
}

/// One page of an in-progress attempt.
///
/// `nextpage` is -1 on the last page, so the frontend walks pages until then
/// and ends up holding every question at once.
#[tauri::command]
async fn quiz_attempt_data(
    app: tauri::AppHandle,
    attemptid: i64,
    page: i64,
    password: Option<String>,
) -> Result<Value, String> {
    let mut params: Vec<(String, String)> = vec![
        ("attemptid".to_string(), attemptid.to_string()),
        ("page".to_string(), page.to_string()),
    ];
    with_quiz_password(password, &mut params);
    let refs: Vec<(&str, String)> = params.iter().map(|(k, v)| (k.as_str(), v.clone())).collect();
    rest_post(&app, "mod_quiz_get_attempt_data", &refs).await
}

/// Submits answers, either as a save or as the final submission.
///
/// Both cases go through `mod_quiz_process_attempt`: its non-finishing branch
/// stores a real step, which is the only way the sequence check advances. That
/// advance is exactly one per question whose answer actually changed, so the
/// frontend can keep its local counters in step. (`mod_quiz_save_attempt` writes
/// an auto-save step instead, and those do not count the same way.)
///
/// `data` is the list of `{name, value}` pairs harvested from the question
/// markup — Moodle names them `q<usageid>:<slot>_answer` and
/// `q<usageid>:<slot>:sequencecheck`.
#[tauri::command]
async fn quiz_process_attempt(
    app: tauri::AppHandle,
    attemptid: i64,
    data: Vec<Value>,
    finish: bool,
    timeup: bool,
    password: Option<String>,
) -> Result<Value, String> {
    let mut params: Vec<(String, String)> = vec![
        ("attemptid".to_string(), attemptid.to_string()),
        (
            "finishattempt".to_string(),
            if finish { "1" } else { "0" }.to_string(),
        ),
        (
            "timeup".to_string(),
            if timeup { "1" } else { "0" }.to_string(),
        ),
    ];

    for (i, item) in data.iter().enumerate() {
        let Some(name) = item.get("name").and_then(|v| v.as_str()) else {
            continue;
        };
        let value = match item.get("value") {
            Some(Value::String(s)) => s.clone(),
            Some(other) => other.to_string(),
            None => String::new(),
        };
        params.push((format!("data[{i}][name]"), name.to_string()));
        params.push((format!("data[{i}][value]"), value));
    }

    with_quiz_password(password, &mut params);
    let refs: Vec<(&str, String)> = params.iter().map(|(k, v)| (k.as_str(), v.clone())).collect();
    rest_post(&app, "mod_quiz_process_attempt", &refs).await
}

/* ------------------------------------------------- assignment submission */

/// Drops anything that cannot live in a Moodle file name, and refuses to be
/// empty. Moodle applies its own cleaning too, but a name it would silently
/// change is a name the file list then fails to match.
fn sanitise_filename(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("file");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"|?*".contains(c) || c == '/' || c == '\\' {
                '-'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').to_string();
    if trimmed.is_empty() {
        "file".to_string()
    } else {
        trimmed.chars().take(180).collect()
    }
}

/// Puts one file into a draft area, returning the area's itemid.
///
/// There is no web-service function for this — `core_files_upload` is not
/// enabled on this site — so the `webservice/upload.php` endpoint is used, which
/// is what the official app does too. It speaks multipart and answers with the
/// stored file records; the important part of the reply is `itemid`.
///
/// An `itemid` of 0 creates a fresh draft area; every later upload carrying that
/// id appends to it. A whole submission is assembled that way, then handed over
/// to `mod_assign_save_submission` in one go.
async fn upload_draft_file(
    token: &str,
    itemid: i64,
    name: &str,
    bytes: Vec<u8>,
) -> Result<i64, String> {
    let safe = sanitise_filename(name);

    let form = reqwest::multipart::Form::new()
        .text("token", token.to_string())
        .text("filearea", "draft")
        .text("component", "user")
        .text("filepath", "/")
        .text("itemid", itemid.to_string())
        .text("filename", safe.clone())
        .part(
            "file_1",
            reqwest::multipart::Part::bytes(bytes).file_name(safe.clone()),
        );

    let res = client(false)?
        .post(format!("{SITE}/webservice/upload.php"))
        .header("User-Agent", UA_MOBILE)
        .multipart(form)
        .send()
        .await
        .map_err(|e| describe_reqwest_error(&e))?;

    let status = res.status();
    let body = res.text().await.map_err(|e| e.to_string())?;
    let value: Value = serde_json::from_str(&body).map_err(|_| {
        format!(
            "upload failed: HTTP {status}: {}",
            body.chars().take(200).collect::<String>()
        )
    })?;

    if let Some(err) = value.get("error").and_then(|e| e.as_str()) {
        return Err(format!("upload rejected: {err}"));
    }

    value
        .as_array()
        .and_then(|a| a.first())
        .and_then(|f| f.get("itemid"))
        .and_then(|i| i.as_i64())
        .ok_or_else(|| format!("upload returned no itemid: {body}"))
}

/// Mime type for the extensions this app produces and receives.
///
/// A table instead of a `mime_guess` dependency: the app writes zip, json, pdf
/// and office files and students pick from a phone's Downloads/Drive, and a
/// wrong-but-plausible type is worse than `application/octet-stream` because
/// `ACTION_VIEW` then opens the wrong viewer with no error. Only the mobile
/// share path asks — desktop hands the path to the shell — but it lives here so
/// it compiles and is tested on the desktop suite too.
#[cfg_attr(desktop, allow(dead_code))]
fn mime_for(path: &str) -> &'static str {
    let ext = path
        .rsplit_once('.')
        .map(|(_, e)| e)
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "pdf" => "application/pdf",
        "json" => "application/json",
        "txt" | "log" => "text/plain",
        "csv" => "text/csv",
        // Android matches the type string verbatim, and many file managers
        // install handlers for the non-standard `text/xml` rather than the
        // registered `application/xml`.
        "xml" => "text/xml",
        "zip" => "application/zip",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "heic" => "image/heic",
        "mp4" => "video/mp4",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "odt" => "application/vnd.oasis.opendocument.text",
        "ods" => "application/vnd.oasis.opendocument.spreadsheet",
        "odp" => "application/vnd.oasis.opendocument.presentation",
        "rtf" => "application/rtf",
        _ => "application/octet-stream",
    }
}

/// A file name for the cache copy of a picked `content://` URI.
///
/// The last path segment of a document URI is an opaque id that often carries a
/// colon or a percent-encoded slash (`…/document/primary%3ADownload%2Fx.pdf`).
/// Both are decoded one step *before* the separator check, so the id becomes a
/// readable `primary-Download-x.pdf` rather than a name with `%2F` in it — and
/// still cannot introduce a directory separator, because decoding happens once
/// and the `-` substitution happens after.
#[cfg_attr(desktop, allow(dead_code))]
fn cache_name_for(uri: &str, fallback_ext: &str) -> String {
    let without_query = uri.split(['?', '#']).next().unwrap_or("");
    // Everything after `scheme://` — the authority is not a file name, so a
    // URI with no path keeps nothing.
    let path = without_query
        .split_once("://")
        .map(|(_, rest)| rest)
        .and_then(|rest| rest.split_once('/'))
        .map(|(_, path)| path)
        .unwrap_or("");
    let segment = path
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or("");
    // `primary:Download/x.pdf` → `x.pdf`.
    let segment = segment.rsplit(':').next().unwrap_or(segment);

    let cleaned: String = percent_decode(segment)
        .chars()
        .map(|c| if c.is_control() || "<>:\"|?*\\/".contains(c) { '-' } else { c })
        .collect();
    let cleaned = cleaned.trim().trim_matches('.');

    if cleaned.is_empty() {
        return format!("picked.{fallback_ext}");
    }
    if cleaned.rsplit_once('.').is_some() {
        cleaned.to_string()
    } else {
        format!("{cleaned}-picked.{fallback_ext}")
    }
}

/// Opens the native picker and returns what was chosen, with names and sizes.
///
/// The page needs the sizes to enforce the assignment's own limit — Moodle only
/// tells us `maxsubmissionsizebytes` after the fact, and a rejected upload wastes
/// the student's time. Returning the path lets the upload happen in Rust, where
/// the file never has to be base64'd through the IPC boundary.
///
/// On Android the picker answers with a `content://` URI, never a path:
/// `FilePath::into_path` returns `Err` for it. The two arms below are separate
/// on purpose — a silent `continue` here is what made every mobile pick come
/// back as an empty list.
#[tauri::command]
async fn pick_submission_files(app: tauri::AppHandle) -> Result<Value, String> {
    use tauri_plugin_dialog::DialogExt;

    let picked = app
        .dialog()
        .file()
        .set_title("Choose files to submit")
        .blocking_pick_files();

    let mut files: Vec<Value> = Vec::new();
    for entry in picked.unwrap_or_default() {
        let path = match entry {
            tauri_plugin_dialog::FilePath::Path(path) => path,
            tauri_plugin_dialog::FilePath::Url(url) => {
                // Desktop never takes this arm — the picker returns paths. A
                // `file:` URL is still a path in disguise, so unwrap that one
                // before falling through to the mobile copy.
                let uri = url.as_str();
                if let Some(rest) = uri.strip_prefix("file://") {
                    // `file:///path` — the authority part is empty on every
                    // desktop URL the dialog produces.
                    PathBuf::from(percent_decode(rest.trim_start_matches('/')))
                } else {
                    #[cfg(mobile)]
                    {
                        let dir = app
                            .path()
                            .app_cache_dir()
                            .map_err(|e| format!("no cache dir: {e}"))?
                            .join("picked");
                        let name = cache_name_for(uri, "bin");
                        mobile::copy_content_uri(uri, &name, &dir)
                            .map_err(|e| format!("{name}: {e}"))?
                    }
                    #[cfg(desktop)]
                    {
                        return Err(format!("unsupported file picker result: {uri}"));
                    }
                }
            }
        };

        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file")
            .to_string();
        let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        files.push(serde_json::json!({
            "path": path.to_string_lossy(),
            "name": name,
            "size": size,
        }));
    }

    Ok(Value::Array(files))
}

/// Uploads local files into a draft area for a submission.
///
/// `itemid` 0 starts a new area. The reply carries the id the frontend must keep
/// for `assign_save_submission`; further calls with that id add to the same area.
#[tauri::command]
async fn assign_upload_files(
    app: tauri::AppHandle,
    itemid: i64,
    paths: Vec<String>,
) -> Result<Value, String> {
    if paths.is_empty() {
        return Err("no files given".to_string());
    }
    let token = current_token(&app).ok_or_else(|| "not_logged_in".to_string())?;
    let mut draft = itemid;

    for path in &paths {
        let source = PathBuf::from(path);
        let name = source
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| format!("{path} has no file name"))?;
        let bytes = std::fs::read(&source).map_err(|e| format!("{name}: {e}"))?;
        draft = upload_draft_file(&token, draft, name, bytes).await?;
    }

    Ok(serde_json::json!({ "itemid": draft }))
}

/// Copies files that are already attached to a submission into a fresh draft.
///
/// Editing a submission means handing Moodle a *new* draft area, because
/// `save_submission` moves files out of the draft rather than editing the
/// submission's own file area. The files that stay therefore have to be
/// downloaded and put back — which is exactly what the official app does.
#[tauri::command]
async fn assign_copy_submission_files(
    app: tauri::AppHandle,
    itemid: i64,
    files: Vec<Value>,
) -> Result<Value, String> {
    let token = current_token(&app).ok_or_else(|| "not_logged_in".to_string())?;
    let mut draft = itemid;
    let mut copied: Vec<Value> = Vec::new();
    let mut failed: Vec<Value> = Vec::new();

    for file in &files {
        let name = file
            .get("filename")
            .and_then(|f| f.as_str())
            .unwrap_or("file");
        let url = match file.get("fileurl").and_then(|u| u.as_str()) {
            Some(u) if !u.is_empty() => u,
            _ => {
                failed.push(serde_json::json!({ "filename": name, "reason": "no url" }));
                continue;
            }
        };

        let mut parsed = match reqwest::Url::parse(url) {
            Ok(u) => u,
            Err(e) => {
                failed.push(serde_json::json!({ "filename": name, "reason": e.to_string() }));
                continue;
            }
        };
        parsed.query_pairs_mut().append_pair("token", &token);

        let res = client(false)?
            .get(parsed)
            .header("User-Agent", UA_MOBILE)
            .send()
            .await;
        let bytes = match res {
            Ok(r) if r.status().is_success() => match r.bytes().await {
                Ok(b) => b.to_vec(),
                Err(e) => {
                    failed.push(serde_json::json!({ "filename": name, "reason": e.to_string() }));
                    continue;
                }
            },
            Ok(r) => {
                failed.push(
                    serde_json::json!({ "filename": name, "reason": format!("HTTP {}", r.status()) }),
                );
                continue;
            }
            Err(e) => {
                failed.push(
                    serde_json::json!({ "filename": name, "reason": describe_reqwest_error(&e) }),
                );
                continue;
            }
        };

        match upload_draft_file(&token, draft, name, bytes).await {
            Ok(id) => {
                draft = id;
                copied.push(serde_json::json!({ "filename": name, "itemid": id }));
            }
            Err(e) => failed.push(serde_json::json!({ "filename": name, "reason": e })),
        }
    }

    Ok(serde_json::json!({
        "itemid": draft,
        "copied": copied,
        "failed": failed,
    }))
}

/// Asks for a fresh, empty draft area id.
///
/// `save_submission` always consumes a draft area; there is no "delete these
/// files" call. Removing files therefore means saving an empty draft, which
/// makes `file_save_draft_area_files` delete every saved file that is not in
/// it. Moodle's own form always allocates a real draft id for that instead of
/// reusing 0, and 0 is not guaranteed to be empty forever, so ask for one.
#[tauri::command]
async fn assign_empty_draft(app: tauri::AppHandle) -> Result<Value, String> {
    let draft = rest_post(&app, "core_files_get_unused_draft_itemid", &[]).await?;
    let itemid = draft
        .get("itemid")
        .and_then(|i| i.as_i64())
        .ok_or_else(|| "Moodle did not return a draft id".to_string())?;
    Ok(serde_json::json!({ "itemid": itemid }))
}

/// Turns a Moodle warning list into an error.
///
/// These functions report failure as a 200 with `warnings`, not as an
/// exception — `couldnotsavesubmission` is exactly how a rejected draft looks.
/// Treating that as success would tell the student their work is in when it is
/// not, so it is promoted to an error here. `item` carries the real reason
/// ("Nothing was submitted"), while `message` is the same generic sentence for
/// every failure, so `item` is preferred when present.
fn assign_result(value: Value) -> Result<Value, String> {
    let messages: Vec<String> = value
        .get("warnings")
        .and_then(|w| w.as_array())
        .map(|list| {
            list.iter()
                .filter_map(|w| {
                    w.get("item")
                        .and_then(|i| i.as_str())
                        .or_else(|| w.get("message").and_then(|m| m.as_str()))
                })
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    if messages.is_empty() {
        Ok(value)
    } else {
        Err(messages.join(" · "))
    }
}

/// Saves the submission's files and/or online text.
///
/// `files_itemid` comes from `assign_upload_files` (or 0 for no files at all);
/// `text` is the online-text body, sent as HTML because that is what Moodle's
/// editor always stores.
///
/// This cannot delete a submission. `assign::save_submission` checks
/// `new_submission_empty()` *before* any plugin runs and refuses with
/// `submissionempty`, so an empty save changes nothing at all. What it can do
/// is drop *some* files: saving a draft that lacks them leaves them out, and
/// `file_save_draft_area_files` then deletes them — as long as the submission
/// still has a file or some text left.
#[tauri::command]
async fn assign_save_submission(
    app: tauri::AppHandle,
    assignid: i64,
    files_itemid: Option<i64>,
    text: Option<String>,
    text_format: Option<i64>,
) -> Result<Value, String> {
    let mut params: Vec<(String, String)> = vec![("assignmentid".to_string(), assignid.to_string())];

    if let Some(itemid) = files_itemid {
        params.push(("plugindata[files_filemanager]".to_string(), itemid.to_string()));
    }

    if let Some(body) = text {
        params.push(("plugindata[onlinetext_editor][text]".to_string(), body));
        params.push((
            "plugindata[onlinetext_editor][format]".to_string(),
            text_format.unwrap_or(1).to_string(),
        ));
        params.push(("plugindata[onlinetext_editor][itemid]".to_string(), "0".to_string()));
    }

    let refs: Vec<(&str, String)> = params.iter().map(|(k, v)| (k.as_str(), v.clone())).collect();
    assign_result(rest_post(&app, "mod_assign_save_submission", &refs).await?)
}

/// Hands the saved draft in as the final submission.
///
/// `acceptsubmissionstatement` is the checkbox some assignments require before
/// they will accept anything; passing it here is the same as ticking it.
#[tauri::command]
async fn assign_submit_for_grading(
    app: tauri::AppHandle,
    assignid: i64,
    accept_statement: bool,
) -> Result<Value, String> {
    rest_post(
        &app,
        "mod_assign_submit_for_grading",
        &[
            ("assignmentid", assignid.to_string()),
            (
                "acceptsubmissionstatement",
                if accept_statement { "1" } else { "0" }.to_string(),
            ),
        ],
    )
    .await
    .and_then(assign_result)
}

/// The comment-context parameters shared by reading and writing.
///
/// Submission comments live in Moodle's comment subsystem, keyed by the
/// course-module's *context* (`contextlevel=module, instanceid=<cmid>`), not by
/// the assignment id — `mod_assign_get_submission_status` never returns them.
/// `component`/`area` name the assignsubmission_comments plugin's own store.
fn comment_params(cmid: i64, submissionid: i64) -> Vec<(&'static str, String)> {
    vec![
        ("contextlevel", String::from("module")),
        ("instanceid", cmid.to_string()),
        ("component", String::from("assignsubmission_comments")),
        ("itemid", submissionid.to_string()),
        ("area", String::from("submission_comments")),
    ]
}

/// The read call: the shared context plus paging and order.
///
/// `perpage` is deliberately absent. `core_comment_get_comments` has no such
/// parameter — it pages with `page` alone and reports the site's page size as
/// `perpage` in the reply — and Moodle rejects unknown keys outright with
/// `invalidparameter`, so sending one failed every read.
fn comment_read_params(cmid: i64, submissionid: i64) -> Vec<(&'static str, String)> {
    let mut params = comment_params(cmid, submissionid);
    params.push(("page", String::from("0")));
    params.push(("sortdirection", String::from("DESC")));
    params
}

/// The write call: the same context, wrapped in the array core expects.
///
/// Core has no singular `core_comment_add_comment`; the web service is
/// `core_comment_add_comments`, which takes a list of comment structures, so
/// every field is prefixed with `comments[0]`. `content` is plain text — the
/// manager stores it as FORMAT_MOODLE, which escapes markup and keeps the line
/// breaks the student typed, so HTML would be printed literally.
fn comment_write_params(cmid: i64, submissionid: i64, text: &str) -> Vec<(String, String)> {
    let mut params: Vec<(String, String)> = comment_params(cmid, submissionid)
        .into_iter()
        .map(|(k, v)| (format!("comments[0][{k}]"), v))
        .collect();
    params.push(("comments[0][content]".to_string(), text.to_string()));
    params
}

/// The delete call: one id, no structure around it.
///
/// `core_comment_delete_comments` takes `comments` as a plain list of ids, not
/// as an array of structures the way `core_comment_add_comments` does, so the
/// prefix stops at the index — `comments[0]` — and there is deliberately no
/// `[key]` segment after it. Sending `comments[0][id]` is rejected as an
/// invalid parameter. Nothing else travels: Moodle loads the stored row and
/// derives context, component, itemid and area from it.
fn comment_delete_params(commentid: i64) -> Vec<(String, String)> {
    vec![("comments[0]".to_string(), commentid.to_string())]
}

/// The comment thread on one submission, newest first.
///
/// The payload is returned untouched (`count`, `perpage`, `canpost`,
/// `comments`); the page renders the list and lets Moodle decide whether the
/// composer is offered. Each comment carries a `delete` flag, which is the only
/// thing that tells the page whether a remove action may be offered.
#[tauri::command]
async fn assign_comments(
    app: tauri::AppHandle,
    cmid: i64,
    submissionid: i64,
) -> Result<Value, String> {
    let params = comment_read_params(cmid, submissionid);
    rest_call(&app, "core_comment_get_comments", &params).await
}

/// Posts one comment to a submission and returns what Moodle stored.
///
/// Sent as a POST because the body is free-form text. The reply is a one-item
/// list, unwrapped here so callers always see a single comment object.
#[tauri::command]
async fn assign_add_comment(
    app: tauri::AppHandle,
    cmid: i64,
    submissionid: i64,
    text: String,
) -> Result<Value, String> {
    let params = comment_write_params(cmid, submissionid, &text);
    let refs: Vec<(&str, String)> = params.iter().map(|(k, v)| (k.as_str(), v.clone())).collect();
    let created = rest_post(&app, "core_comment_add_comments", &refs).await?;
    Ok(created
        .as_array()
        .and_then(|list| list.first())
        .cloned()
        .unwrap_or(Value::Null))
}

/// Deletes one comment from a submission.
///
/// Takes only the comment id because Moodle derives context, component, itemid
/// and area from the stored row — no extra parameters are needed or accepted.
/// It is a POST because it writes, the same as the other comment commands. The
/// reply is a warnings array that is empty on success.
///
/// Moodle re-checks `can_delete` for every id and refuses the whole batch with
/// `nopermissiontodelentry` before deleting anything, so nothing here guards
/// the permission: the UI shows the action only where the read reported
/// `delete: true`, and the server has the final word.
#[tauri::command]
async fn assign_delete_comment(
    app: tauri::AppHandle,
    commentid: i64,
) -> Result<Value, String> {
    let params = comment_delete_params(commentid);
    let refs: Vec<(&str, String)> = params.iter().map(|(k, v)| (k.as_str(), v.clone())).collect();
    rest_post(&app, "core_comment_delete_comments", &refs).await
}

/// Returned when the browser session is missing or has gone stale.
pub(crate) const NEEDS_LOGIN: &str = "needs_login";

/// Reads Moodle's session key out of a rendered page.
///
/// Every page carries it in `M.cfg` as JSON; the form/link copies are fallbacks
/// for pages that render before `M.cfg` (rare, but cheap to cover).
fn extract_sesskey(html: &str) -> Option<String> {
    for needle in ["\"sesskey\":\"", "name=\"sesskey\" value=\"", "sesskey="] {
        if let Some(at) = html.find(needle) {
            let rest = &html[at + needle.len()..];
            let end = rest
                .find(|c: char| !c.is_ascii_alphanumeric())
                .unwrap_or(rest.len());
            // Moodle uses 10-character keys; anything much shorter is not one.
            if end >= 8 {
                return Some(rest[..end].to_string());
            }
        }
    }
    None
}

/// True when a submission status carries no files and no online text.
///
/// After a removal Moodle still reports a submission record, just an empty one,
/// so emptiness — not the presence of a record — is what proves it worked.
fn submission_has_content(status: &Value) -> bool {
    let Some(last) = status.get("lastattempt") else {
        return false;
    };
    let Some(submission) = last.get("submission") else {
        return false;
    };

    let has_files = submission
        .get("plugins")
        .and_then(|p| p.as_array())
        .map(|plugins| {
            plugins.iter().any(|plugin| {
                plugin
                    .get("fileareas")
                    .and_then(|a| a.as_array())
                    .map(|areas| {
                        areas.iter().any(|area| {
                            area.get("files")
                                .and_then(|f| f.as_array())
                                .map(|files| !files.is_empty())
                                .unwrap_or(false)
                        })
                    })
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false);

    let has_text = submission
        .get("plugins")
        .and_then(|p| p.as_array())
        .map(|plugins| {
            plugins.iter().any(|plugin| {
                plugin
                    .get("editorfields")
                    .and_then(|e| e.as_array())
                    .map(|fields| {
                        fields.iter().any(|field| {
                            field
                                .get("text")
                                .and_then(|t| t.as_str())
                                .map(|t| !t.trim().is_empty())
                                .unwrap_or(false)
                        })
                    })
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false);

    has_files || has_text
}

/// Removes the submission through Moodle's own web form.
///
/// The web-service cannot do this: `assign::save_submission` refuses an empty
/// submission before any plugin runs, so "saving nothing" is not a delete. The
/// button on the assignment page posts to
/// `view.php?action=removesubmission`, which calls `require_sesskey()` and then
/// `assign::remove_submission()` — the only code path that actually deletes it.
///
/// The token does not authorise that request; it needs the browser session
/// cookie, which the login window already produces. When it is missing the
/// command answers `needs_login` so the page can ask for a sign-in instead of
/// pretending the removal failed for another reason.
#[tauri::command]
async fn assign_remove_submission(
    app: tauri::AppHandle,
    cmid: i64,
    assignid: i64,
) -> Result<Value, String> {
    // Mobile never holds a browser session, so this action cannot be performed
    // in-app. The page turns this into "open in browser" rather than pretending
    // the removal failed.
    #[cfg(mobile)]
    {
        let _ = (&app, cmid, assignid);
        return Err("remove_requires_browser".to_string());
    }

    #[cfg(desktop)]
    {
    let cookies = app.state::<AppState>().web_cookies.lock().unwrap().clone();
    let Some(cookies) = cookies else {
        return Err(NEEDS_LOGIN.to_string());
    };
    let userid = current_userid(&app).await?;

    let page = client(false)?
        .get(format!("{SITE}/mod/assign/view.php?id={cmid}"))
        .header("Cookie", &cookies)
        .header("User-Agent", UA_BROWSER)
        .send()
        .await
        .map_err(|e| describe_reqwest_error(&e))?;
    let html = page.text().await.map_err(|e| describe_reqwest_error(&e))?;
    if html.contains("logintoken") {
        // The session expired: everything below would just bounce to the login
        // page, which answers 200 and would look like success.
        *app.state::<AppState>().web_cookies.lock().unwrap() = None;
        return Err(NEEDS_LOGIN.to_string());
    }
    let sesskey = extract_sesskey(&html).ok_or_else(|| NEEDS_LOGIN.to_string())?;

    let res = client(false)?
        .get(format!("{SITE}/mod/assign/view.php"))
        .query(&[
            ("id", cmid.to_string()),
            ("action", "removesubmission".to_string()),
            ("userid", userid.to_string()),
            ("sesskey", sesskey),
        ])
        .header("Cookie", &cookies)
        .header("User-Agent", UA_BROWSER)
        .send()
        .await
        .map_err(|e| describe_reqwest_error(&e))?;

    let status = res.status();
    if status.is_server_error() {
        return Err(format!("Moodle returned HTTP {status} while removing"));
    }

    // A bad session key renders an error page with a 200, so the request's own
    // status proves nothing. Ask the web service what actually remains.
    let after = rest_post(
        &app,
        "mod_assign_get_submission_status",
        &[("assignid", assignid.to_string())],
    )
    .await?;
    if submission_has_content(&after) {
        return Err("Moodle did not remove the submission".to_string());
    }

    Ok(serde_json::json!({ "ok": true, "status": status.as_u16() }))
    }
}

/// Forum metadata plus its discussions.
#[tauri::command]
async fn fetch_forum(app: tauri::AppHandle, courseid: i64, cmid: i64) -> Result<Value, String> {
    let module = find_module(&app, courseid, cmid).await?;

    let forum = rest_call(
        &app,
        "mod_forum_get_forums_by_courses",
        &[("courseids[0]", courseid.to_string())],
    )
    .await
    .ok()
    .and_then(|v| {
        v.as_array().and_then(|f| {
            f.iter()
                .find(|x| x.get("cmid").and_then(|i| i.as_i64()) == Some(cmid))
                .cloned()
        })
    });

    let discussions = match forum.as_ref().and_then(|f| f.get("id")).and_then(|i| i.as_i64()) {
        Some(forumid) => rest_call(
            &app,
            "mod_forum_get_forum_discussions_paginated",
            &[
                ("forumid", forumid.to_string()),
                ("page", "0".to_string()),
                ("perpage", "30".to_string()),
            ],
        )
        .await
        .ok()
        .and_then(|v| v.get("discussions").cloned())
        .unwrap_or(Value::Array(vec![])),
        None => Value::Array(vec![]),
    };

    Ok(serde_json::json!({
        "module": module,
        "forum": forum,
        "discussions": discussions,
    }))
}

/// Posts within one forum discussion.
#[tauri::command]
async fn fetch_discussion_posts(
    app: tauri::AppHandle,
    discussionid: i64,
) -> Result<Value, String> {
    let data = rest_call(
        &app,
        "mod_forum_get_discussion_posts",
        &[("discussionid", discussionid.to_string())],
    )
    .await?;
    Ok(data.get("posts").cloned().unwrap_or(Value::Array(vec![])))
}

/// Folder/file metadata for `resource` and `folder` activities.
#[tauri::command]
async fn fetch_files(
    app: tauri::AppHandle,
    courseid: i64,
    cmid: i64,
    kind: String,
) -> Result<Value, String> {
    let module = find_module(&app, courseid, cmid).await?;

    let files = if kind == "folder" {
        let data = rest_call(
            &app,
            "mod_folder_get_folders_by_courses",
            &[("courseids[0]", courseid.to_string())],
        )
        .await?;
        data.get("folders")
            .and_then(|f| f.as_array())
            .and_then(|f| {
                f.iter()
                    .find(|x| x.get("coursemodule").and_then(|i| i.as_i64()) == Some(cmid))
            })
            .and_then(|f| f.get("files"))
            .cloned()
            .unwrap_or(Value::Array(vec![]))
    } else {
        let data = rest_call(
            &app,
            "mod_resource_get_resources_by_courses",
            &[("courseids[0]", courseid.to_string())],
        )
        .await?;
        data.get("resources")
            .and_then(|r| r.as_array())
            .and_then(|r| {
                r.iter()
                    .find(|x| x.get("coursemodule").and_then(|i| i.as_i64()) == Some(cmid))
            })
            .and_then(|r| r.get("contentfiles"))
            .cloned()
            .unwrap_or(Value::Array(vec![]))
    };

    Ok(serde_json::json!({ "module": module, "files": files }))
}

/// Downloads a Moodle pluginfile into the OS temp directory and returns its path.
///
/// Moodle serves pluginfile URLs to web-service clients only when the token is
/// appended, so the download has to happen here rather than in the webview.
#[tauri::command]
async fn download_file(app: tauri::AppHandle, url: String, filename: String) -> Result<String, String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("refusing to download a non-http(s) url".to_string());
    }
    let token = current_token(&app).ok_or_else(|| "not_logged_in".to_string())?;

    let mut parsed = reqwest::Url::parse(&url).map_err(|e| e.to_string())?;
    parsed.query_pairs_mut().append_pair("token", &token);

    let res = client(false)?
        .get(parsed)
        .header("User-Agent", UA_MOBILE)
        .send()
        .await
        .map_err(|e| describe_reqwest_error(&e))?;

    if !res.status().is_success() {
        return Err(format!("download failed: HTTP {}", res.status()));
    }

    let bytes = res
        .bytes()
        .await
        .map_err(|e| format!("could not read body: {e}"))?;

    // Keep only the basename; never let a caller write outside the temp dir.
    let safe = filename
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("download")
        .chars()
        .map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c })
        .collect::<String>();

    // Desktop has a real temp dir; Android does not hand one to the app, so the
    // cache directory (already scoped to the app) is the mobile equivalent.
    #[cfg(desktop)]
    let dir = std::env::temp_dir().join("leads-downloads");
    #[cfg(mobile)]
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("no cache dir: {e}"))?
        .join("downloads");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(if safe.trim().is_empty() { "download".to_string() } else { safe });
    std::fs::write(&path, &bytes).map_err(|e| e.to_string())?;

    Ok(path.to_string_lossy().to_string())
}

/// What became of an export: the file was written, or the student closed the
/// picker. A cancel is a normal outcome, not an error — an `Err` here means the
/// write itself failed.
#[derive(Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
enum SaveOutcome {
    Saved { path: String },
    Cancelled,
}

/// Writes a text file the student asked for — a quiz sheet — after letting
/// them choose where it goes.
///
/// Desktop opens the native save dialog, starting in Downloads. Mobile has no
/// save dialog, so the export lands in the app cache and the UI offers it
/// through the share sheet.
#[tauri::command]
async fn save_text_file(
    app: tauri::AppHandle,
    filename: String,
    contents: String,
) -> Result<SaveOutcome, String> {
    // Keep only the basename: a caller must never pick the directory. The
    // result seeds the dialog's file name, so it cannot escape the folder the
    // student chooses either.
    let safe = filename
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("export.json")
        .chars()
        .map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '-' } else { c })
        .collect::<String>();
    let name = if safe.trim().is_empty() {
        "export.json".to_string()
    } else {
        safe
    };

    // Desktop: the student picks the target. Cancelling writes nothing and
    // returns `Cancelled` so the UI can stay quiet instead of reporting a
    // failure.
    #[cfg(desktop)]
    {
        use tauri_plugin_dialog::DialogExt;

        // Start in Downloads\LeADS where earlier exports were collected; fall
        // back the same way the silent writer used to when there is no
        // Downloads folder.
        let dir = match app.path().download_dir() {
            Ok(d) => d.join("LeADS"),
            Err(_) => app_dir(&app)
                .map(|d| d.join("exports"))
                .unwrap_or_else(|_| std::env::temp_dir()),
        };

        let chosen = app
            .dialog()
            .file()
            .set_title("Save export")
            .set_file_name(name)
            .add_filter("JSON", &["json"])
            .set_directory(&dir)
            .blocking_save_file();

        let Some(entry) = chosen else {
            return Ok(SaveOutcome::Cancelled);
        };

        let path = match entry {
            tauri_plugin_dialog::FilePath::Path(path) => path,
            tauri_plugin_dialog::FilePath::Url(url) => {
                // Desktop never takes this arm — the save dialog returns paths.
                // A `file:` URL is still a path in disguise, so unwrap that one.
                let uri = url.as_str();
                match uri.strip_prefix("file://") {
                    // `file:///path` — the authority part is empty on every
                    // desktop URL the dialog produces.
                    Some(rest) => PathBuf::from(percent_decode(rest.trim_start_matches('/'))),
                    None => return Err(format!("unsupported save dialog result: {uri}")),
                }
            }
        };

        // The student may have pointed at a folder that is gone; make it first
        // so the write fails for a real reason at most once.
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(&path, contents).map_err(|e| e.to_string())?;
        Ok(SaveOutcome::Saved {
            path: path.to_string_lossy().to_string(),
        })
    }

    // Mobile has no save dialog and no Downloads folder it may write to, so the
    // export lands in the app cache and the UI offers it through the share
    // sheet.
    #[cfg(mobile)]
    {
        let dir = app
            .path()
            .app_cache_dir()
            .map_err(|e| format!("no cache dir: {e}"))?
            .join("exports");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

        let path = dir.join(name);
        std::fs::write(&path, contents).map_err(|e| e.to_string())?;
        Ok(SaveOutcome::Saved {
            path: path.to_string_lossy().to_string(),
        })
    }
}

/// Opens a previously downloaded file with the OS default application.
///
/// Desktop hands the path to the shell. Mobile has no "default application" for
/// an arbitrary path — Android needs a `content://` URI from a FileProvider —
/// so the mobile branch goes through `mobile::share_file`, which mints the URI
/// and starts `ACTION_VIEW`, falling back to the share sheet.
#[tauri::command]
fn open_path(app: tauri::AppHandle, path: String) -> Result<(), String> {
    #[cfg(desktop)]
    {
        app.opener()
            .open_path(path, None::<String>)
            .map_err(|e| e.to_string())
    }
    #[cfg(mobile)]
    {
        let _ = &app;
        mobile::share_file(&path)
    }
}

#[tauri::command]
async fn fetch_grades_overview(app: tauri::AppHandle) -> Result<Value, String> {
    let data = rest_call(&app, "gradereport_overview_get_course_grades", &[]).await?;
    Ok(data.get("grades").cloned().unwrap_or(Value::Array(vec![])))
}

#[tauri::command]
async fn fetch_grade_items(app: tauri::AppHandle, courseid: i64) -> Result<Value, String> {
    let userid = current_userid(&app).await?;
    let data = rest_call(
        &app,
        "gradereport_user_get_grade_items",
        &[
            ("courseid", courseid.to_string()),
            ("userid", userid.to_string()),
        ],
    )
    .await?;
    // Flatten the single-user wrapper into just the grade items.
    let items = data
        .get("usergrades")
        .and_then(|u| u.get(0))
        .and_then(|g| g.get("gradeitems"))
        .cloned()
        .unwrap_or(Value::Array(vec![]));
    Ok(items)
}

/// Recently visited activities.
///
/// Each record carries `cmid`, `courseid` and `modname`, which is exactly what
/// the in-app activity routes need — no second lookup is required to build a
/// working link.
#[tauri::command]
async fn fetch_recent_items(app: tauri::AppHandle) -> Result<Value, String> {
    let data = rest_call(&app, "block_recentlyaccesseditems_get_recent_items", &[]).await?;
    // The block returns a bare array; guard against an error object sneaking in.
    Ok(if data.is_array() {
        data
    } else {
        Value::Array(vec![])
    })
}

#[tauri::command]
async fn fetch_notifications(app: tauri::AppHandle) -> Result<Value, String> {
    notifications_json(&app).await
}

/// Also used by the scheduler: new Moodle messages become desktop toasts.
pub(crate) async fn notifications_json(app: &tauri::AppHandle) -> Result<Value, String> {
    let userid = current_userid(app).await?;

    let mut params: BTreeMap<&str, String> = BTreeMap::new();
    params.insert("useridto", userid.to_string());
    params.insert("limit", "30".to_string());
    params.insert("offset", "0".to_string());
    let data = rest_call(
        app,
        "message_popup_get_popup_notifications",
        &params
            .iter()
            .map(|(k, v)| (*k, v.clone()))
            .collect::<Vec<_>>(),
    )
    .await?;
    Ok(data
        .get("notifications")
        .cloned()
        .unwrap_or(Value::Array(vec![])))
}

/// Tray entry point. Closing the window keeps the app alive here, so the tray
/// must always offer a way back and a way to really quit.
#[cfg(desktop)]
fn build_tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open LeADS", true, None::<&str>)?;
    let pause = MenuItem::with_id(app, "pause", "Pause reminders (1 hour)", true, None::<&str>)?;
    let resume = MenuItem::with_id(app, "resume", "Resume reminders", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit LeADS", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &open,
            &PredefinedMenuItem::separator(app)?,
            &pause,
            &resume,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;

    let mut builder = TrayIconBuilder::with_id("leads")
        .tooltip("LeADS")
        .menu(&menu)
        // Left click opens the app; the menu stays on right click.
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => notify::focus_window(app),
            "pause" => notify::notify_pause(app.clone(), 60),
            "resume" => notify::notify_resume(app.clone()),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                notify::focus_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Single instance must be the first plugin on desktop: the second process
    // should exit before it opens a window, loads a token, or starts a
    // scheduler. Mobile has no such concept.
    #[cfg(desktop)]
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if !args.iter().any(|arg| arg == "--hidden") {
                notify::focus_window(app);
            }
        }));
    #[cfg(mobile)]
    let builder = tauri::Builder::default();

    let builder = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_notification::init())
        .manage(AppState::default())
        // Separate from AppState: a SIAKAD expiry must not look like a Moodle
        // logout, and vice versa.
        .manage(siakad::SiakadState::default());

    // Dev-only MCP bridge used by @hypothesi/tauri-mcp-server for UI automation
    // and IPC inspection. Bound to localhost so only this machine can drive the
    // webview, and compiled out of release builds entirely.
    #[cfg(all(debug_assertions, desktop))]
    let builder = builder.plugin(
        tauri_plugin_mcp_bridge::Builder::new()
            .bind_address("127.0.0.1")
            .build(),
    );

    builder
        .setup(|app| {
            let handle = app.handle().clone();
            // Bring an installation that predates the registry onto the
            // per-account layout. A failure here must not stop the app: the old
            // files are untouched, so it simply keeps running as it did before.
            if let Ok(root) = root_dir(&handle) {
                if let Err(e) = accounts::migrate(&root) {
                    eprintln!("[leads] account migration: {e}");
                }
                // The account in use has to be known before any window is built:
                // `app_dir` resolves every account-scoped path through it.
                let file = accounts::load(&root);
                let id = accounts::active_id(&root)
                    .or_else(|| file.accounts.first().map(|a| a.id.clone()));
                if let Ok(mut guard) = ACTIVE.lock() {
                    *guard = id.clone();
                }
                if let Some(account) = id.and_then(|id| file.accounts.iter().find(|a| a.id == id)) {
                    *handle.state::<AppState>().userid.lock().unwrap() = account.userid;
                }
            }
            if let Some(token) = load_stored_token(&handle) {
                *handle.state::<AppState>().token.lock().unwrap() = Some(token);
            }
            let settings = load_settings(&handle);

            #[cfg(desktop)]
            {
                // Desktop reminders: identity, autostart, tray, scheduler.
                notify::register_aumid();
                notify::apply_autostart(settings.notify.autostart);
                TRAY_READY.store(build_tray(&handle).is_ok(), Ordering::SeqCst);
                notify::spawn(handle.clone());
                // Launched by the Run key: stay quietly in the tray.
                if TRAY_READY.load(Ordering::SeqCst) && std::env::args().any(|arg| arg == "--hidden") {
                    if let Some(window) = handle.get_webview_window("main") {
                        let _ = window.hide();
                    }
                }
            }

            #[cfg(mobile)]
            {
                // The reminder loop is desktop-only; Android rebuilds the OS
                // alarm schedule from the deadline cache instead.
                let _ = &settings;
                notify::spawn(handle.clone());
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(desktop)]
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // Only the main window is a tray resident; the login window
                // must still close normally.
                if window.label() == "main"
                    && TRAY_READY.load(Ordering::SeqCst)
                    && load_settings(window.app_handle()).notify.keep_in_tray
                {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            #[cfg(mobile)]
            let _ = (window, event);
        })
        .invoke_handler(tauri::generate_handler![
            open_login,
            open_web_session,
            complete_login,
            request_login_token,
            check_session,
            logout,
            accounts_list,
            account_add,
            account_switch,
            account_forget,
            account_rename,
            get_settings,
            set_settings,
            cache_read,
            cache_write,
            cache_forget,
            cache_clear,
            open_external,
            fetch_profile,
            fetch_courses,
            fetch_deadlines,
            fetch_assignments,
            fetch_calendar_events,
            fetch_course_contents,
            fetch_course_completion,
            mark_activity_viewed,
            mark_activity_done,
            fetch_page,
            fetch_url,
            fetch_assignment,
            pick_submission_files,
            assign_upload_files,
            assign_copy_submission_files,
            assign_empty_draft,
            assign_save_submission,
            assign_submit_for_grading,
            assign_remove_submission,
            assign_comments,
            assign_add_comment,
            assign_delete_comment,
            fetch_quiz,
            fetch_quiz_review,
            quiz_access,
            quiz_start_attempt,
            quiz_attempt_data,
            quiz_process_attempt,
            fetch_forum,
            fetch_discussion_posts,
            fetch_files,
            download_file,
            save_text_file,
            open_path,
            fetch_grades_overview,
            fetch_grade_items,
            fetch_recent_items,
            fetch_notifications,
            notify::notify_state,
            notify::notify_test,
            notify::notify_pause,
            notify::notify_resume,
            notify::notify_mark_seen,
            notify::notify_mark_done,
            notify::notify_status,
            notify::notify_reschedule,
            notify::notify_permission,
            siakad::siakad_login,
            siakad::siakad_status,
            siakad::siakad_courses,
            siakad::siakad_fees,
            siakad::siakad_transcript,
            siakad::siakad_krs,
            siakad::siakad_edom,
            siakad::siakad_forget,
            appearance::pick_background_image,
            appearance::get_background_image,
            appearance::clear_background_image,
            appearance::set_window_effect
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mime_covers_what_the_app_writes_and_reads() {
        assert_eq!(mime_for("/cache/downloads/sheet.pdf"), "application/pdf");
        assert_eq!(mime_for("/cache/exports/quiz.JSON"), "application/json");
        assert_eq!(
            mime_for("a/b/report.docx"),
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        );
        assert_eq!(mime_for("archive.ZIP"), "application/zip");
        assert_eq!(mime_for("photo.jpeg"), "image/jpeg");
    }

    #[test]
    fn mime_falls_back_to_octet_stream() {
        assert_eq!(mime_for("notes"), "application/octet-stream");
        assert_eq!(mime_for(""), "application/octet-stream");
        assert_eq!(mime_for("weird.qqq"), "application/octet-stream");
        // A trailing dot is not an extension.
        assert_eq!(mime_for("name."), "application/octet-stream");
    }

    #[test]
    fn cache_name_keeps_a_real_extension() {
        let uri = "content://com.android.providers.downloads.documents/document/primary%3ADownload%2Fnotes.pdf";
        assert_eq!(cache_name_for(uri, "bin"), "primary-Download-notes.pdf");
    }

    #[test]
    fn cache_name_adds_an_extension_when_the_id_has_none() {
        // The Drive provider hands back an opaque document id.
        assert_eq!(
            cache_name_for("content://com.google.android.apps.docs.storage/x/abc123", "bin"),
            "abc123-picked.bin"
        );
    }

    #[test]
    fn cache_name_strips_query_and_bad_chars() {
        assert_eq!(
            cache_name_for("content://p/x/My<File>.docx?rev=2", "bin"),
            "My-File-.docx"
        );
        assert_eq!(cache_name_for("content://p/x/", "bin"), "x-picked.bin");
        // `content://p/` has no path segment at all — the authority is not one.
        assert_eq!(cache_name_for("content://p/", "txt"), "picked.txt");
        assert_eq!(cache_name_for("", "txt"), "picked.txt");
    }

    #[test]
    fn cache_name_never_escapes_the_directory() {
        // `..` and dots-only names cannot become a parent reference.
        assert_eq!(cache_name_for("content://p/x/..", "bin"), "picked.bin");
        assert_eq!(cache_name_for("content://p/x/.", "bin"), "picked.bin");
    }

    /// Real payload captured from launch.php:
    /// base64( md5(wwwroot.passport) ::: token ::: privatetoken )
    fn sample_payload() -> String {
        let md5id = "0123456789abcdef0123456789abcdef";
        let token = "fedcba9876543210fedcba9876543210";
        let privatetoken = "FAKEzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz";
        let raw = format!("{md5id}:::{token}:::{privatetoken}");
        base64::engine::general_purpose::STANDARD.encode(raw)
    }

    #[test]
    fn extracts_middle_segment_as_token() {
        let location = format!("moodlemobile://token={}", sample_payload());
        assert_eq!(
            extract_token(&location).as_deref(),
            Some("fedcba9876543210fedcba9876543210")
        );
    }

    #[test]
    fn ignores_http_redirects() {
        assert_eq!(extract_token("https://leads.upnvj.ac.id/login/index.php"), None);
        assert_eq!(extract_token("https://leads.upnvj.ac.id/admin/tool/mobile/launch.php"), None);
    }

    #[test]
    fn handles_percent_encoded_payload() {
        let encoded: String = sample_payload()
            .chars()
            .map(|c| {
                if c == '+' || c == '/' || c == '=' {
                    format!("%{:02X}", c as u8)
                } else {
                    c.to_string()
                }
            })
            .collect();
        let location = format!("moodlemobile://token={encoded}");
        assert_eq!(
            extract_token(&location).as_deref(),
            Some("fedcba9876543210fedcba9876543210")
        );
    }

    #[test]
    fn rejects_malformed_payloads() {
        assert_eq!(extract_token("moodlemobile://token=not_base64!!!"), None);
        // valid base64 but only one segment
        let one = base64::engine::general_purpose::STANDARD.encode("onlyone");
        assert_eq!(extract_token(&format!("moodlemobile://token={one}")), None);
    }

    #[test]
    fn percent_decode_roundtrip() {
        assert_eq!(percent_decode("a%2Bb%2Fc%3D"), "a+b/c=");
        assert_eq!(percent_decode("plain"), "plain");
    }

    #[test]
    fn passport_is_unique() {
        let a = make_passport();
        let b = make_passport();
        assert_ne!(a, b);
    }

    #[test]
    fn reads_sesskey_from_page_config() {
        let html = r#"<script>M.cfg = {"wwwroot":"https://leads.upnvj.ac.id","sesskey":"Ab3dE6gH9j","lang":"en"};</script>"#;
        assert_eq!(extract_sesskey(html).as_deref(), Some("Ab3dE6gH9j"));
    }

    #[test]
    fn reads_sesskey_from_form_when_config_is_absent() {
        let html = r#"<form><input type="hidden" name="sesskey" value="Zx81QwErTy" /></form>"#;
        assert_eq!(extract_sesskey(html).as_deref(), Some("Zx81QwErTy"));
    }

    #[test]
    fn ignores_short_or_missing_sesskey() {
        assert_eq!(extract_sesskey("<p>nothing here</p>"), None);
        // `sesskey=` in a query string is not a session key on its own.
        assert_eq!(extract_sesskey("href=\"?sesskey=ab\""), None);
    }

    /// Shape reported by the site right after a removal: the record survives,
    /// the content does not.
    #[test]
    fn empty_submission_has_no_content() {
        let status: Value = serde_json::from_str(
            r#"{"lastattempt":{"submission":{"id":2314828,"status":"new","plugins":[
                {"type":"file","fileareas":[{"area":"submission_files","files":[]}]},
                {"type":"comments"}]}}}"#,
        )
        .unwrap();
        assert!(!submission_has_content(&status));
    }

    #[test]
    fn file_keeps_submission_alive() {
        let status: Value = serde_json::from_str(
            r#"{"lastattempt":{"submission":{"status":"submitted","plugins":[
                {"type":"file","fileareas":[{"area":"submission_files","files":[{"filename":"a.txt"}]}]}]}}}"#,
        )
        .unwrap();
        assert!(submission_has_content(&status));
    }

    #[test]
    fn online_text_keeps_submission_alive() {
        let status: Value = serde_json::from_str(
            r#"{"lastattempt":{"submission":{"status":"submitted","plugins":[
                {"type":"onlinetext","editorfields":[{"name":"onlinetext","text":"<p>hi</p>"}]}]}}}"#,
        )
        .unwrap();
        assert!(submission_has_content(&status));
    }

    #[test]
    fn no_attempt_is_treated_as_empty() {
        let status: Value = serde_json::from_str(r#"{"lastattempt":{}}"#).unwrap();
        assert!(!submission_has_content(&status));
    }

    /// The session cookie exists before signing in, so the URL has to decide.
    #[test]
    fn sign_in_pages_do_not_count_as_a_session() {
        assert!(!left_sign_in("https://leads.upnvj.ac.id/login/index.php"));
        assert!(!left_sign_in("https://leads.upnvj.ac.id/login/index.php?testsession=12"));
        assert!(!left_sign_in("https://leads.upnvj.ac.id/auth/oauth2/login.php?id=2"));
        assert!(!left_sign_in("https://sso.upnvj.ac.id/sso/login"));
        assert!(!left_sign_in("http://localhost:1420/"));
    }

    #[test]
    fn signed_in_pages_count_as_a_session() {
        assert!(left_sign_in("https://leads.upnvj.ac.id/my/"));
        assert!(left_sign_in("https://leads.upnvj.ac.id/mod/assign/view.php?id=316917"));
        assert!(left_sign_in("https://leads.upnvj.ac.id/course/view.php?id=9077"));
    }

    #[test]
    fn settings_default_is_everforest() {
        let s = Settings::default();
        assert_eq!(s.theme, "everforest-dark");
        assert_eq!(s.skin, "modern");
        assert!(s.auto_refresh);
    }

    /// Account ids must be usable as folder names unchanged: `app_dir` builds a
    /// path straight from one, and a rename must never move a folder.
    #[test]
    fn labels_are_trimmed_and_never_empty() {
        assert_eq!(clean_label("  Study  ", "Account 2"), "Study");
        assert_eq!(clean_label("   ", "Account 2"), "Account 2");
        assert_eq!(clean_label("", "Account 3"), "Account 3");
        let long = "x".repeat(120);
        assert!(clean_label(&long, "fallback").chars().count() <= 60);
    }

    /// Off Windows the feature is hidden, and the value the frontend reads has
    /// to say so in one place.
    #[test]
    fn platform_support_follows_the_windows_check() {
        assert_eq!(can_add_accounts(), cfg!(windows));
    }

    /// `account_summaries` is what the frontend renders, so the camelCase field
    /// names are the contract with `api.ts`.
    #[test]
    fn account_summaries_are_camel_case() {
        let file = accounts::AccountsFile {
            schema: accounts::SCHEMA,
            active_id: Some("u27535".to_string()),
            accounts: vec![accounts::Account {
                id: "u27535".to_string(),
                label: "Main".to_string(),
                name: Some("A Student".to_string()),
                email: Some("a@example.invalid".to_string()),
                userid: Some(27535),
                token: Some("secret".to_string()),
                data_directory: None,
                saved_at: 1,
            }],
        };
        let rows = account_summaries(&file);
        assert_eq!(rows.len(), 1);
        let json = serde_json::to_string(&rows[0]).unwrap();
        assert!(json.contains("\"canLogin\""));
        assert!(json.contains("\"userid\""));
        // The token is a credential and has no business reaching the frontend.
        assert!(!json.contains("secret"));
    }

    /// While "Add account" runs the login window belongs to the new account, so
    /// the token it captures must land in that entry — the flag is what
    /// `store_token` consults, and it has to survive the whole window lifetime.
    #[test]
    fn the_pending_marker_holds_an_id_until_it_is_cleared() {
        let guard = PENDING_LOGIN_ID.lock().unwrap();
        let before = guard.clone();
        drop(guard);

        *PENDING_LOGIN_ID.lock().unwrap() = Some("u9".to_string());
        assert!(adding_account());
        *PENDING_LOGIN_ID.lock().unwrap() = before;
    }

    /// The registry is the only home of a token, so writing and clearing one
    /// has to work per account and leave the others alone.
    #[test]
    fn tokens_are_stored_per_account() {
        let dir = std::env::temp_dir().join(format!("leads-accounts-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let file = accounts::AccountsFile {
            schema: accounts::SCHEMA,
            active_id: Some("u1".to_string()),
            accounts: vec![
                accounts::Account {
                    id: "u1".to_string(),
                    label: "One".to_string(),
                    name: None,
                    email: None,
                    userid: Some(1),
                    token: Some("t1".to_string()),
                    data_directory: None,
                    saved_at: 1,
                },
                accounts::Account {
                    id: "u2".to_string(),
                    label: "Two".to_string(),
                    name: None,
                    email: None,
                    userid: Some(2),
                    token: None,
                    data_directory: Some("profiles/u2".to_string()),
                    saved_at: 2,
                },
            ],
        };
        accounts::save(&dir, &file).unwrap();

        accounts::set_token(&dir, "u2", Some("t2")).unwrap();
        let after = accounts::load(&dir);
        assert_eq!(after.accounts[1].token.as_deref(), Some("t2"));
        assert_eq!(after.accounts[0].token.as_deref(), Some("t1"));

        accounts::set_token(&dir, "u2", None).unwrap();
        assert_eq!(accounts::load(&dir).accounts[1].token, None);
        assert_eq!(accounts::load(&dir).accounts[0].token.as_deref(), Some("t1"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn settings_roundtrip_is_camel_case() {
        let s = Settings {
            theme: "nord".into(),
            skin: "terminal".into(),
            auto_refresh: false,
            refresh_minutes: 30,
            reduce_motion: true,
            show_past_deadlines: true,
            nav_hotkeys: "ctrl".into(),
            remember_nav: false,
            custom: None,
            appearance: None,
            notify: crate::notify::NotifySettings::default(),
        };
        let json = serde_json::to_string(&s).unwrap();
        assert!(json.contains("autoRefresh"));
        assert!(json.contains("refreshMinutes"));
        assert!(json.contains("showPastDeadlines"));
        assert!(json.contains("navHotkeys"));
        let back: Settings = serde_json::from_str(&json).unwrap();
        assert_eq!(back.theme, "nord");
        assert_eq!(back.skin, "terminal");
        assert_eq!(back.refresh_minutes, 30);
        assert!(back.show_past_deadlines);
        assert_eq!(back.nav_hotkeys, "ctrl");
        assert!(!back.remember_nav);
    }

    /// Old settings files (before `showPastDeadlines`) must still deserialize.
    #[test]
    fn settings_tolerates_missing_fields() {
        let back: Settings = serde_json::from_str(r#"{"theme":"gruvbox"}"#).unwrap();
        assert_eq!(back.theme, "gruvbox");
        assert_eq!(back.skin, "modern");
        assert!(!back.show_past_deadlines);
        assert_eq!(back.refresh_minutes, 15);
        assert_eq!(back.nav_hotkeys, "alt");
        assert!(back.remember_nav);
    }

    /// Cache keys like `contents:8178` must map to a portable filename, and two
    /// distinct keys must never collide.
    #[test]
    fn cache_keys_sanitise_without_colliding() {
        let sanitise = |key: &str| -> String {
            key.chars()
                .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
                .collect()
        };
        assert_eq!(sanitise("contents:8178"), "contents_8178");
        assert_eq!(sanitise("deadlines"), "deadlines");
        assert_eq!(sanitise("deadlines:past"), "deadlines_past");
        assert_eq!(sanitise("grades:8178"), "grades_8178");
        assert_ne!(sanitise("contents:8178"), sanitise("contents:8179"));
        assert_ne!(sanitise("deadlines"), sanitise("deadlines:past"));
    }

    /// The activity id (`id`) is not the course-module id (`coursemodule`);
    /// joining on the wrong one returns the previous activity's content.
    #[test]
    fn coursemodule_join_uses_cmid_not_instance() {
        let list = serde_json::json!([
            { "id": 7001, "coursemodule": 111, "name": "First" },
            { "id": 7002, "coursemodule": 222, "name": "Second" }
        ]);
        assert_eq!(
            find_by_coursemodule(&list, 222).and_then(|v| v.get("name")),
            Some(&serde_json::json!("Second"))
        );
        assert!(find_by_coursemodule(&list, 7001).is_none());
        assert!(find_by_coursemodule(&serde_json::json!([]), 222).is_none());
    }

    /// The shared params are the comment context: the course-module's context,
    /// plus the assignsubmission_comments component/area and the submission id.
    #[test]
    fn comment_params_carry_the_module_context() {
        let p = comment_params(123, 456);
        assert_eq!(
            p,
            vec![
                ("contextlevel", String::from("module")),
                ("instanceid", String::from("123")),
                ("component", String::from("assignsubmission_comments")),
                ("itemid", String::from("456")),
                ("area", String::from("submission_comments")),
            ]
        );
    }

    /// Reading must not send `perpage`: Moodle declares no such parameter and
    /// rejects the whole call with `invalidparameter` when it is present.
    #[test]
    fn comment_read_params_send_no_perpage() {
        let p = comment_read_params(123, 456);
        assert_eq!(p.len(), 7);
        assert!(p.iter().all(|(k, _)| *k != "perpage"));
        assert_eq!(
            p.last(),
            Some(&("sortdirection", String::from("DESC")))
        );
    }

    /// `core_comment_add_comments` takes an array, so every field is prefixed
    /// and the content is plain text — the store applies FORMAT_MOODLE itself.
    #[test]
    fn comment_write_params_wrap_the_comment_in_an_array() {
        let p = comment_write_params(123, 456, "line one\nline two");
        let keys: Vec<&str> = p.iter().map(|(k, _)| k.as_str()).collect();
        assert_eq!(
            keys,
            vec![
                "comments[0][contextlevel]",
                "comments[0][instanceid]",
                "comments[0][component]",
                "comments[0][itemid]",
                "comments[0][area]",
                "comments[0][content]",
            ]
        );
        assert_eq!(
            p.last(),
            Some(&(
                "comments[0][content]".to_string(),
                String::from("line one\nline two")
            ))
        );
        // A `format` field is not part of the web-service; sending one fails.
        assert!(keys.iter().all(|k| !k.ends_with("[format]")));
    }

    /// `comments` is a list of bare ids here, not structures: the prefix stops
    /// at the index and there is no `[key]` segment. Sending `comments[0][id]`
    /// is rejected as an invalid parameter.
    #[test]
    fn comment_delete_params_send_one_bare_id() {
        assert_eq!(
            comment_delete_params(42),
            vec![("comments[0]".to_string(), String::from("42"))]
        );
        let keys: Vec<String> = comment_delete_params(7).into_iter().map(|(k, _)| k).collect();
        assert_eq!(keys, vec![String::from("comments[0]")]);
        assert_eq!(
            comment_delete_params(8).first().map(|(_, v)| v.as_str()),
            Some("8"),
            "the value is the comment id, not the submission or module id"
        );
    }

    /// A payload with mixed states: an untouched activity, a manual one already
    /// done, and an automatically tracked one that the student failed.
    #[test]
    fn completion_statuses_keep_the_users_state_and_flags() {
        let payload: Value = serde_json::from_str(
            r#"{"statuses":[
                {"cmid":101,"modname":"page","instance":5,"state":0,"timecompleted":0,
                 "tracking":1,"overrideby":null,"valueused":false,
                 "hascompletion":true,"isautomatic":false,"istrackeduser":true,"uservisible":true,
                 "details":[{"rulename":"completionview","rulevalue":{"status":0,"description":"View"}}]},
                {"cmid":102,"modname":"assign","instance":9,"state":1,"timecompleted":1712345678,
                 "tracking":1,"hascompletion":true,"isautomatic":false,"istrackeduser":true},
                {"cmid":103,"modname":"quiz","instance":11,"state":3,"timecompleted":1712345679,
                 "tracking":2,"hascompletion":true,"isautomatic":true,"istrackeduser":true}
            ],"warnings":[]}"#,
        )
        .unwrap();

        let mapped = completion_statuses(&payload);
        let list = mapped.as_array().expect("an array");
        assert_eq!(list.len(), 3);

        assert_eq!(list[0].get("cmid").and_then(|v| v.as_i64()), Some(101));
        assert_eq!(list[0].get("state").and_then(|v| v.as_i64()), Some(0));
        assert_eq!(
            list[0].get("hascompletion").and_then(|v| v.as_bool()),
            Some(true)
        );
        assert_eq!(list[0].get("isautomatic").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(
            list[0].get("istrackeduser").and_then(|v| v.as_bool()),
            Some(true)
        );

        assert_eq!(list[1].get("state").and_then(|v| v.as_i64()), Some(1));
        assert_eq!(list[2].get("state").and_then(|v| v.as_i64()), Some(3));
        assert_eq!(list[2].get("isautomatic").and_then(|v| v.as_bool()), Some(true));

        // Nothing beyond the contract travels to the frontend.
        for entry in list {
            let keys: Vec<&String> = entry.as_object().expect("an object").keys().collect();
            assert_eq!(keys.len(), 5, "unexpected field in {entry}");
            for hidden in ["modname", "instance", "details", "overrideby", "tracking"] {
                assert!(entry.get(hidden).is_none(), "{hidden} leaked");
            }
        }
    }

    /// A course with no tracked activities comes back without the key at all;
    /// that means "nothing done", not a failure.
    #[test]
    fn completion_statuses_default_to_empty_without_a_statuses_key() {
        let payload: Value = serde_json::from_str(r#"{"warnings":[]}"#).unwrap();
        assert_eq!(completion_statuses(&payload), Value::Array(vec![]));
        assert_eq!(completion_statuses(&Value::Null), Value::Array(vec![]));
    }

    /// An entry with no tracking flags is inert: every bool reads `false`, so
    /// the list does not offer a toggle it cannot honour.
    #[test]
    fn completion_statuses_default_missing_flags_to_false() {
        let payload: Value =
            serde_json::from_str(r#"{"statuses":[{"cmid":7,"state":1}]}"#).unwrap();
        let mapped = completion_statuses(&payload);
        let entry = &mapped.as_array().expect("an array")[0];
        assert_eq!(entry.get("cmid").and_then(|v| v.as_i64()), Some(7));
        assert_eq!(entry.get("state").and_then(|v| v.as_i64()), Some(1));
        assert_eq!(entry.get("hascompletion").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(entry.get("isautomatic").and_then(|v| v.as_bool()), Some(false));
        assert_eq!(entry.get("istrackeduser").and_then(|v| v.as_bool()), Some(false));
    }

    /// Failing an activity (3) is a distinct state, not "incomplete" (0) and not
    /// "passed" (2): the list prints it differently, so it must survive intact.
    #[test]
    fn completion_statuses_keep_state_three_as_three() {
        let payload: Value = serde_json::from_str(
            r#"{"statuses":[{"cmid":55,"state":3,"hascompletion":true,"isautomatic":false,"istrackeduser":true}]}"#,
        )
        .unwrap();
        let mapped = completion_statuses(&payload);
        assert_eq!(
            mapped.as_array().expect("an array")[0]
                .get("state")
                .and_then(|v| v.as_i64()),
            Some(3)
        );
    }

    /// The module record carries `completiondata` regardless of `uservisible`;
    /// gated modules are the whole reason this path exists. The states stay
    /// distinct, and `completion` (the tracking mode) must not be read as one.
    #[test]
    fn module_completion_state_reads_the_module_record() {
        let complete: Value = serde_json::from_str(
            r#"{"id":101,"modname":"page","visible":1,"uservisible":false,
                "completiondata":{"state":1,"timecompleted":1700000000,"overrideby":null}}"#,
        )
        .unwrap();
        assert_eq!(module_completion_state(&complete), 1);

        let passed: Value =
            serde_json::from_str(r#"{"id":102,"modname":"quiz","completiondata":{"state":2}}"#)
                .unwrap();
        assert_eq!(module_completion_state(&passed), 2);

        let failed: Value =
            serde_json::from_str(r#"{"id":103,"modname":"quiz","completiondata":{"state":3}}"#)
                .unwrap();
        assert_eq!(module_completion_state(&failed), 3);

        let tracking_mode: Value =
            serde_json::from_str(r#"{"id":104,"modname":"assignment","completion":2}"#).unwrap();
        assert_eq!(module_completion_state(&tracking_mode), 0);
    }

    /// A module without `completiondata` has no tracked completion. The visit
    /// still happened, so that reads as incomplete rather than an error.
    #[test]
    fn module_completion_state_defaults_missing_data_to_zero() {
        let untracked: Value =
            serde_json::from_str(r#"{"id":101,"modname":"label","completion":0}"#).unwrap();
        assert_eq!(module_completion_state(&untracked), 0);
        assert_eq!(module_completion_state(&Value::Null), 0);
        assert_eq!(
            module_completion_state(&serde_json::json!({"completiondata":{}})),
            0
        );
    }

    /// A malformed state degrades to 0 instead of poisoning the whole answer;
    /// one bad field must not hide the visit.
    #[test]
    fn module_completion_state_ignores_a_non_numeric_state() {
        let stringy: Value =
            serde_json::from_str(r#"{"id":101,"completiondata":{"state":"1"}}"#).unwrap();
        assert_eq!(module_completion_state(&stringy), 0);
        let null_data: Value =
            serde_json::from_str(r#"{"id":101,"completiondata":null}"#).unwrap();
        assert_eq!(module_completion_state(&null_data), 0);
    }

    /// The mobile login used to keep its passport in memory, so the deep link
    /// arriving after Android had killed the process could not be verified and
    /// a finished login was thrown away. It is on disk now, and the clock rule
    /// below is what decides whether that copy still counts.
    #[test]
    fn passport_ttl_boundaries() {
        let ttl = 15 * 60;
        let started = 1_700_000_000;
        assert!(passport_is_live(started, started, ttl), "same second");
        assert!(
            passport_is_live(started, started + ttl, ttl),
            "the last second still counts"
        );
        assert!(
            !passport_is_live(started, started + ttl + 1, ttl),
            "one second past the ttl is dead"
        );
        assert!(
            !passport_is_live(started, started + 86_400, ttl),
            "a passport from yesterday cannot answer today"
        );
    }

    /// A phone whose clock was corrected backwards while the user was in the
    /// browser must not lose the login it is in the middle of; the subtraction
    /// saturates rather than wrapping into a huge age.
    #[test]
    fn passport_survives_a_backwards_clock() {
        let ttl = 15 * 60;
        let started = 1_700_000_000;
        assert!(passport_is_live(started, started - 3_600, ttl));
        assert!(passport_is_live(started, 0, ttl), "epoch reset stays live");
    }
}
