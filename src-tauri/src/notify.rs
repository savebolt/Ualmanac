//! Desktop reminders.
//!
//! A small scheduler that lives in the Rust side of the app, so it keeps
//! running while the window is minimised, hidden in the tray, or showing a
//! completely unrelated page. The WebView is never involved in deciding when a
//! reminder is due; it only displays the history and edits the settings.
//!
//! Rules live in `Architecture/Notifications.md` in the vault. The short
//! version:
//!
//! - `week`, `day3`, `day1` are grouped into one digest at `digestAt` (08:00).
//! - `h12` … `m5` are individual toasts before the deadline.
//! - a fired reminder is remembered as `key:timesort:tier`, so rescheduling a
//!   deadline re-arms every tier while a restart never repeats one.
//! - after a long sleep only the newest missed tier is shown; older ones are
//!   marked silently so the user does not get a week of stale toasts.
//! - logging out drops the state file: deadlines belong to the account, not to
//!   the device.

use std::path::PathBuf;

use chrono::{Local, TimeZone, Timelike};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use std::collections::HashSet;
#[cfg(desktop)]
use std::collections::HashMap;
#[cfg(desktop)]
use std::time::Duration;
#[cfg(desktop)]
use tauri::Manager;

use crate::{app_dir, load_settings, now_secs};

#[cfg(desktop)]
use crate::{current_token, deadlines_json, notifications_json};

#[cfg(desktop)]
pub const AUMID: &str = "id.ac.upnvj.leads.app";

/// Every tier the scheduler understands, in the order the settings page shows.
pub const TIERS: [&str; 10] = [
    "week", "day3", "day1", "h12", "h6", "h3", "h1", "m30", "m15", "m5",
];

const STATE_FILE: &str = "notify-state.json";
const MAX_LOG: usize = 100;
const MAX_FIRED: usize = 800;
const MAX_SEEN: usize = 200;

/* ------------------------------------------------------------- settings */

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct NotifyEvents {
    pub new_deadline: bool,
    pub changed_deadline: bool,
    pub moodle_notification: bool,
    pub session_expired: bool,
    pub sync_failed: bool,
}

impl Default for NotifyEvents {
    fn default() -> Self {
        Self {
            new_deadline: true,
            changed_deadline: true,
            moodle_notification: true,
            session_expired: true,
            sync_failed: false,
        }
    }
}

/// How Android should announce a reminder.
///
/// Each mode maps to its own channel because Android lets the student change a
/// channel's importance in system settings, and a channel's importance can
/// never be changed by the app after creation.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NotifyDelivery {
    /// Heads-up banner plus sound.
    Popup,
    /// Sound and a shade entry, without a banner.
    #[default]
    Sound,
    /// Shade entry only.
    Silent,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct NotifySettings {
    pub enabled: bool,
    /// Which reminder tiers are active. `week`/`day3`/`day1` are digest tiers.
    pub tiers: Vec<String>,
    /// Local `HH:MM` at which the day-granularity digest is sent.
    pub digest_at: String,
    pub quiet_start: String,
    pub quiet_end: String,
    pub events: NotifyEvents,
    /// Android only: pop-up, sound, or silent delivery.
    pub delivery: NotifyDelivery,
    /// Android only: keep the next deadline as an ongoing notification.
    pub pinned: bool,
    /// Closing the window hides it to the tray instead of quitting.
    pub keep_in_tray: bool,
    /// Register the exe in HKCU\...\Run so reminders run without opening the app.
    pub autostart: bool,
}

impl Default for NotifySettings {
    fn default() -> Self {
        Self {
            enabled: true,
            tiers: vec![
                "week".into(),
                "day1".into(),
                "h3".into(),
                "h1".into(),
                "m15".into(),
            ],
            digest_at: "08:00".into(),
            quiet_start: "21:00".into(),
            quiet_end: "07:00".into(),
            events: NotifyEvents::default(),
            delivery: NotifyDelivery::Sound,
            pinned: false,
            keep_in_tray: true,
            // Must match `DEFAULT_NOTIFY.autostart` in the frontend, or a fresh
            // profile shows the switch ON while the backend believes OFF.
            autostart: true,
        }
    }
}

impl NotifySettings {
    fn tier_enabled(&self, tier: &str) -> bool {
        self.tiers.iter().any(|t| t == tier)
    }
}

/* ---------------------------------------------------------------- state */

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SnapshotItem {
    pub key: String,
    pub name: String,
    pub course: String,
    pub due: i64,
    pub target: String,
}

impl Default for SnapshotItem {
    fn default() -> Self {
        Self {
            key: String::new(),
            name: String::new(),
            course: String::new(),
            due: 0,
            target: "/calendar".into(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct LogEntry {
    pub at: u64,
    pub kind: String,
    pub title: String,
    pub body: String,
    pub target: String,
}

impl Default for LogEntry {
    fn default() -> Self {
        Self {
            at: 0,
            kind: "deadline".into(),
            title: String::new(),
            body: String::new(),
            target: "/calendar".into(),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct NotifyState {
    pub version: u32,
    /// Last successful deadline fetch (epoch seconds).
    pub last_sync: u64,
    pub last_moodle_sync: u64,
    pub paused_until: u64,
    pub failures: u32,
    /// `key:timesort:tier` values already delivered (or deliberately skipped).
    pub fired: Vec<String>,
    pub snapshot: Vec<SnapshotItem>,
    pub seen_moodle: Vec<i64>,
    /// Deadline keys the student marked as done locally.
    pub done: Vec<String>,
    /// Log entries newer than this count as unread.
    pub read_at: u64,
    pub log: Vec<LogEntry>,
    pub last_error_notified: u64,
    pub toast_ok: Option<bool>,
    pub toast_error: Option<String>,
}

impl Default for NotifyState {
    fn default() -> Self {
        Self {
            version: 1,
            last_sync: 0,
            last_moodle_sync: 0,
            paused_until: 0,
            failures: 0,
            fired: Vec::new(),
            snapshot: Vec::new(),
            seen_moodle: Vec::new(),
            done: Vec::new(),
            read_at: 0,
            log: Vec::new(),
            last_error_notified: 0,
            toast_ok: None,
            toast_error: None,
        }
    }
}

fn state_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_dir(app)?.join(STATE_FILE))
}

fn load_state(app: &AppHandle) -> NotifyState {
    let Ok(path) = state_path(app) else {
        return NotifyState::default();
    };
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<NotifyState>(&text).ok())
        .unwrap_or_default()
}

fn save_state(app: &AppHandle, state: &NotifyState) {
    let Ok(path) = state_path(app) else { return };
    let Ok(text) = serde_json::to_string_pretty(state) else {
        return;
    };
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, text).is_ok() {
        let _ = std::fs::rename(&tmp, &path);
    }
}

fn emit_changed(app: &AppHandle) {
    let _ = app.emit("notify:changed", ());
}

/// Drops account-specific reminder memory. Settings stay: they describe the
/// device, not the person logged in.
pub fn reset_account(app: &AppHandle) {
    if let Ok(path) = state_path(app) {
        let _ = std::fs::remove_file(path);
    }
    // The deadlines belonged to the account that just signed out. Leaving the
    // alarms armed would remind the next student about them.
    #[cfg(mobile)]
    mobile_cancel_all(app);
    emit_changed(app);
}

/// Tells the UI the reminder state changed, without deleting anything.
///
/// `reset_account` deletes the file of whichever account is active at that
/// moment. After a switch or a forget, that would be the *new* account, whose
/// reminder memory is its own. This only refreshes the view.
pub fn emit_reset(app: &AppHandle) {
    emit_changed(app);
}

/* --------------------------------------------------------------- tray etc */

/// HKCU AUMID registration. Portable builds have no Start Menu shortcut, and
/// Windows may refuse to show a toast for an unknown AppUserModelID; this key
/// is enough on current Windows builds and needs no admin rights.
#[cfg(desktop)]
pub fn register_aumid() {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let key = format!(r"HKCU\Software\Classes\AppUserModelId\{AUMID}");
        let _ = std::process::Command::new("reg")
            .creation_flags(CREATE_NO_WINDOW)
            .args([
                "add",
                &key,
                "/v",
                "DisplayName",
                "/t",
                "REG_SZ",
                "/d",
                "LeADS",
                "/f",
            ])
            .status();
    }
}

/// Adds or removes the current exe from the per-user Run key.
#[cfg(desktop)]
pub fn apply_autostart(enabled: bool) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let exe = std::env::current_exe()
            .map(|p| p.display().to_string())
            .unwrap_or_default();
        if exe.is_empty() {
            return;
        }
        let run_key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
        if enabled {
            // No `--hidden`: starting with Windows is the student's choice to
            // see LeADS, so the window opens. `--hidden` stays available for a
            // shortcut that deliberately wants a tray-only launch.
            let target = format!("\"{exe}\"");
            let _ = std::process::Command::new("reg")
                .creation_flags(CREATE_NO_WINDOW)
                .args([
                    "add",
                    run_key,
                    "/v",
                    "LeADS",
                    "/t",
                    "REG_SZ",
                    "/d",
                    &target,
                    "/f",
                ])
                .status();
        } else {
            let _ = std::process::Command::new("reg")
                .creation_flags(CREATE_NO_WINDOW)
                .args(["delete", run_key, "/v", "LeADS", "/f"])
                .status();
        }
    }
    #[cfg(not(windows))]
    let _ = enabled;
}

/* -------------------------------------------------------------- toasts */

/// Brings the main window back from the tray, minimised, or unfocused.
#[cfg(desktop)]
pub(crate) fn focus_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Shows a native toast. Returns an error instead of swallowing it, so the
/// caller can leave a trace and the UI can show the in-app fallback.
#[cfg(desktop)]
fn show_toast(app: &AppHandle, title: &str, body: &str, target: &str) -> Result<(), String> {
    let mut notification = notify_rust::Notification::new();
    notification.summary(title).body(body);
    #[cfg(windows)]
    notification.app_id(AUMID);

    let handle = notification
        .show()
        .map_err(|e| format!("could not show toast: {e}"))?;

    let app = app.clone();
    let target = target.to_string();
    std::thread::spawn(move || {
        let _ = handle.wait_for_response(|response: &notify_rust::NotificationResponse| {
            if matches!(response, notify_rust::NotificationResponse::Default) {
                focus_window(&app);
                let _ = app.emit("notify:open", target.clone());
            }
        });
    });
    Ok(())
}

/// Mobile toasts go through the notification plugin, which is the only path
/// that reaches the Android/iOS notification centre. Scheduled reminders are
/// armed separately in `apply_schedule`.
#[cfg(mobile)]
fn show_toast(_app: &AppHandle, title: &str, body: &str, _target: &str) -> Result<(), String> {
    use tauri_plugin_notification::NotificationExt;
    let settings = load_settings(_app);
    ensure_channels(_app)?;
    _app.notification()
        .builder()
        .channel_id(delivery_channel(settings.notify.delivery))
        .title(title)
        .body(body)
        .show()
        .map_err(|e| format!("could not show notification: {e}"))
}

/// Sends and records a toast. A failure is recorded, not retried forever.
fn deliver(app: &AppHandle, state: &mut NotifyState, entry: LogEntry) -> bool {
    match show_toast(app, &entry.title, &entry.body, &entry.target) {
        Ok(()) => {
            state.toast_ok = Some(true);
            state.toast_error = None;
        }
        Err(error) => {
            state.toast_ok = Some(false);
            state.toast_error = Some(error.clone());
            eprintln!("[notify] {error}");
            // The WebView is still a usable surface; show the same text there.
            let _ = app.emit(
                "notify:fallback",
                json!({ "title": entry.title, "body": entry.body, "target": entry.target }),
            );
        }
    }
    state.log.push(entry);
    if state.log.len() > MAX_LOG {
        let drop = state.log.len() - MAX_LOG;
        state.log.drain(0..drop);
    }
    true
}

/* --------------------------------------------------------------- ticking */

/// Desktop scheduler: a 60-second loop in this process.
#[cfg(desktop)]
pub fn spawn(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        // Let the window and the stored token settle first.
        tokio::time::sleep(Duration::from_secs(6)).await;
        loop {
            if let Err(error) = tick(&app).await {
                eprintln!("[notify] tick failed: {error}");
            }
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
    });
}

#[cfg(mobile)]
pub fn spawn(app: AppHandle) {
    // Mobile has no long-lived process to tick every minute. Instead the OS
    // holds the alarms: rebuild them once the account and the token have
    // settled, then again whenever the deadline cache or the settings change.
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(6)).await;
        if let Err(error) = apply_schedule(&app) {
            eprintln!("[notify] startup reschedule failed: {error}");
        }
    });
}

#[cfg(desktop)]
async fn tick(app: &AppHandle) -> Result<(), String> {
    let settings = load_settings(app);
    if !settings.notify.enabled || current_token(app).is_none() {
        return Ok(());
    }

    let mut state = load_state(app);
    let now = now_secs();

    if state.paused_until > now {
        return Ok(());
    }

    let refresh_secs = (settings.refresh_minutes.max(5) as u64) * 60;
    // A snapshot may legitimately be empty (no upcoming deadlines); only the
    // first tick and the refresh interval should trigger a network call.
    if state.last_sync == 0 || now.saturating_sub(state.last_sync) >= refresh_secs {
        match deadlines_json(app, false).await {
            Ok(value) => {
                let items = snapshot_from(&value, now as i64);
                if !state.snapshot.is_empty() && now.saturating_sub(state.last_sync) < 86_400 {
                    announce_changes(app, &mut state, &settings, &items, now);
                }
                state.snapshot = items;
                state.last_sync = now;
                state.failures = 0;
            }
            Err(error) => {
                state.failures = state.failures.saturating_add(1);
                maybe_report_error(app, &mut state, &settings, &error, now);
            }
        }
    }

    if settings.notify.events.moodle_notification
        && now.saturating_sub(state.last_moodle_sync) >= 300
    {
        match notifications_json(app).await {
            Ok(value) => {
                announce_moodle(app, &mut state, &value, now);
                state.last_moodle_sync = now;
            }
            Err(error) => eprintln!("[notify] notifications: {error}"),
        }
    }

    remind(app, &mut state, &settings, now);

    // Keep only what is still relevant, so the file cannot grow forever.
    let live: HashSet<String> = state.snapshot.iter().map(|s| s.key.clone()).collect();
    state.done.retain(|key| live.contains(key));
    state.fired.retain(|entry| live.iter().any(|key| entry.starts_with(&format!("{key}:"))));
    if state.fired.len() > MAX_FIRED {
        let drop = state.fired.len() - MAX_FIRED;
        state.fired.drain(0..drop);
    }

    save_state(app, &state);
    emit_changed(app);
    Ok(())
}

/* ------------------------------------------------------------ deadlines */

fn cmid_from(url: &str) -> Option<i64> {
    let query = url.split('?').nth(1)?;
    for pair in query.split('&') {
        if let Some(value) = pair.strip_prefix("id=") {
            if let Ok(id) = value.parse::<i64>() {
                return Some(id);
            }
        }
    }
    None
}

fn short_course(full: &str) -> String {
    full.split('|')
        .next_back()
        .unwrap_or(full)
        .trim()
        .to_string()
}

fn clean_name(raw: &str) -> String {
    let mut name = raw.trim().to_string();
    for suffix in [" is due", " is overdue", " closes", " opens"] {
        if let Some(stripped) = name.strip_suffix(suffix) {
            name = stripped.trim().to_string();
        }
    }
    name
}

fn snapshot_from(value: &Value, now: i64) -> Vec<SnapshotItem> {
    let mut out = Vec::new();
    let Some(events) = value.as_array() else {
        return out;
    };
    for event in events {
        let due = event.get("timesort").and_then(|v| v.as_i64()).unwrap_or(0);
        if due <= 0 || due < now - 3600 {
            continue;
        }
        let module = event
            .get("modulename")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let course_id = event
            .get("course")
            .and_then(|c| c.get("id"))
            .and_then(|v| v.as_i64())
            .unwrap_or(0);
        let course = event
            .get("course")
            .and_then(|c| c.get("fullname"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let url = event.get("url").and_then(|v| v.as_str()).unwrap_or("");
        let cmid = cmid_from(url).or_else(|| {
            event
                .get("instance")
                .and_then(|v| v.as_i64())
                .filter(|_| !module.is_empty())
        });
        let key = match (cmid, course_id) {
            (Some(cmid), course) if !module.is_empty() => {
                format!("{module}:{course}:{cmid}")
            }
            _ => format!(
                "event:{}",
                event.get("id").and_then(|v| v.as_i64()).unwrap_or(0)
            ),
        };
        let name = event
            .get("name")
            .and_then(|v| v.as_str())
            .map(clean_name)
            .filter(|n| !n.is_empty())
            .or_else(|| {
                event
                    .get("action")
                    .and_then(|a| a.get("name"))
                    .and_then(|v| v.as_str())
                    .map(str::to_string)
            })
            .unwrap_or_else(|| "Deadline".to_string());
        let target = match (module.as_str(), cmid) {
            ("assign" | "quiz" | "forum" | "files", Some(cmid)) if course_id > 0 => {
                format!("/activity/{module}/{course_id}/{cmid}")
            }
            _ => "/calendar".to_string(),
        };
        out.push(SnapshotItem {
            key,
            name,
            course: short_course(&course),
            due,
            target,
        });
    }
    out.sort_by_key(|item| item.due);
    out
}

#[cfg(desktop)]
fn announce_changes(
    app: &AppHandle,
    state: &mut NotifyState,
    settings: &crate::Settings,
    items: &[SnapshotItem],
    now: u64,
) {
    if !settings.notify.events.new_deadline && !settings.notify.events.changed_deadline {
        return;
    }
    // Own the previous due times: `deliver` needs `state` mutably below.
    let previous: HashMap<String, i64> = state
        .snapshot
        .iter()
        .map(|s| (s.key.clone(), s.due))
        .collect();
    let mut sent = 0;
    for item in items {
        if sent >= 2 {
            break;
        }
        let Some(old_due) = previous.get(item.key.as_str()) else {
            if settings.notify.events.new_deadline && item.due as u64 > now {
                let entry = LogEntry {
                    at: now,
                    kind: "new".into(),
                    title: "New deadline".into(),
                    body: format!(
                        "{} · {}\n{}",
                        item.course,
                        item.name,
                        when_label(item.due)
                    ),
                    target: item.target.clone(),
                };
                deliver(app, state, entry);
                sent += 1;
            }
            continue;
        };
        if settings.notify.events.changed_deadline && *old_due != item.due && item.due as u64 > now {
            let entry = LogEntry {
                at: now,
                kind: "changed".into(),
                title: "Deadline changed".into(),
                body: format!(
                    "{} · {}\n{} → {}",
                    item.course,
                    item.name,
                    when_label(*old_due),
                    when_label(item.due)
                ),
                target: item.target.clone(),
            };
            deliver(app, state, entry);
            sent += 1;
        }
    }
}

#[cfg(desktop)]
fn maybe_report_error(
    app: &AppHandle,
    state: &mut NotifyState,
    settings: &crate::Settings,
    error: &str,
    now: u64,
) {
    let lower = error.to_lowercase();
    let session = lower.contains("invalid token")
        || lower.contains("invalidtoken")
        || lower.contains("access exception")
        || lower.contains("accessexception")
        || lower.contains("session expired")
        || lower.contains("not logged in");
    if session && settings.notify.events.session_expired
        && now.saturating_sub(state.last_error_notified) > 86_400
    {
        state.last_error_notified = now;
        deliver(
            app,
            state,
            LogEntry {
                at: now,
                kind: "session".into(),
                title: "Moodle session expired".into(),
                body: "Reminders stop until you sign in to LeADS again.".into(),
                target: "/".into(),
            },
        );
        return;
    }
    if settings.notify.events.sync_failed
        && state.failures >= 3
        && now.saturating_sub(state.last_error_notified) > 21_600
    {
        state.last_error_notified = now;
        deliver(
            app,
            state,
            LogEntry {
                at: now,
                kind: "sync".into(),
                title: "Sync failed".into(),
                body: "LeADS could not reach Moodle. Cached data is still in use.".into(),
                target: "/".into(),
            },
        );
    }
}

/* -------------------------------------------------------------- reminders */

fn parse_hhmm(value: &str) -> Option<(u32, u32)> {
    let (h, m) = value.split_once(':')?;
    let h: u32 = h.trim().parse().ok()?;
    let m: u32 = m.trim().parse().ok()?;
    if h > 23 || m > 59 {
        return None;
    }
    Some((h, m))
}

fn morning_time(due: i64, days_back: i64, at: &str) -> Option<i64> {
    let (hour, minute) = parse_hhmm(at)?;
    let due_dt = Local.timestamp_opt(due, 0).single()?;
    let date = due_dt.date_naive() - chrono::Duration::days(days_back);
    let naive = date.and_hms_opt(hour, minute, 0)?;
    Local
        .from_local_datetime(&naive)
        .single()
        .map(|dt| dt.timestamp())
}

fn tier_time(tier: &str, due: i64, digest_at: &str) -> Option<i64> {
    match tier {
        "week" => morning_time(due, 7, digest_at),
        "day3" => morning_time(due, 3, digest_at),
        "day1" => morning_time(due, 1, digest_at),
        "h12" => Some(due - 12 * 3600),
        "h6" => Some(due - 6 * 3600),
        "h3" => Some(due - 3 * 3600),
        "h1" => Some(due - 3600),
        "m30" => Some(due - 1800),
        "m15" => Some(due - 900),
        "m5" => Some(due - 300),
        _ => None,
    }
}

fn is_morning(tier: &str) -> bool {
    matches!(tier, "week" | "day3" | "day1")
}

/// True inside the quiet window. A window that crosses midnight (21:00–07:00)
/// is the normal case, so both orders are handled.
fn in_quiet(now: i64, start: &str, end: &str) -> bool {
    let (Some((sh, sm)), Some((eh, em))) = (parse_hhmm(start), parse_hhmm(end)) else {
        return false;
    };
    let start = sh as i64 * 60 + sm as i64;
    let end = eh as i64 * 60 + em as i64;
    if start == end {
        return false;
    }
    let Some(dt) = Local.timestamp_opt(now, 0).single() else {
        return false;
    };
    let mins = dt.hour() as i64 * 60 + dt.minute() as i64;
    if start < end {
        mins >= start && mins < end
    } else {
        mins >= start || mins < end
    }
}

fn clock(due: i64) -> String {
    Local
        .timestamp_opt(due, 0)
        .single()
        .map(|dt| dt.format("%H:%M").to_string())
        .unwrap_or_else(|| "--:--".into())
}

fn when_label(due: i64) -> String {
    let now = now_secs() as i64;
    let diff = due - now;
    let mins = diff / 60;
    if diff <= 0 {
        return "already past".into();
    }
    let day = Local
        .timestamp_opt(due, 0)
        .single()
        .map(|dt| dt.format("%a, %d %b").to_string())
        .unwrap_or_default();
    if mins < 60 {
        format!("{mins} min left")
    } else if mins < 24 * 60 {
        format!("{} hr left", mins / 60)
    } else {
        format!("{day} · {}", clock(due))
    }
}

struct Candidate {
    item: SnapshotItem,
    tier: String,
    send: i64,
}

#[cfg(desktop)]
fn remind(app: &AppHandle, state: &mut NotifyState, settings: &crate::Settings, now: u64) {
    let notify = &settings.notify;
    let now_i = now as i64;
    let mut candidates: Vec<Candidate> = Vec::new();

    for item in &state.snapshot {
        if item.due <= now_i {
            continue;
        }
        if state.done.iter().any(|key| key == &item.key) {
            continue;
        }
        for tier in TIERS {
            if !notify.tier_enabled(tier) {
                continue;
            }
            let Some(send) = tier_time(tier, item.due, &notify.digest_at) else {
                continue;
            };
            if send > now_i {
                continue;
            }
            let fired_key = format!("{}:{}:{}", item.key, item.due, tier);
            if state.fired.iter().any(|entry| entry == &fired_key) {
                continue;
            }
            let age = now_i - send;
            let window = if is_morning(tier) { 21_600 } else { 5_400 };
            if age > window {
                // Too old to be useful; remember it so it never fires later.
                state.fired.push(fired_key);
                continue;
            }
            candidates.push(Candidate {
                item: item.clone(),
                tier: tier.to_string(),
                send,
            });
        }
    }

    candidates.sort_by(|a, b| b.send.cmp(&a.send));

    // Quiet hours are still "handled": the tiers are marked so the user does
    // not get a pile of stale toasts at 07:00.
    if in_quiet(now_i, &notify.quiet_start, &notify.quiet_end) {
        for candidate in &candidates {
            state
                .fired
                .push(format!("{}:{}:{}", candidate.item.key, candidate.item.due, candidate.tier));
        }
        return;
    }

    let mut morning: Vec<&Candidate> = candidates.iter().filter(|c| is_morning(&c.tier)).collect();
    let exact: Vec<&Candidate> = candidates
        .iter()
        .filter(|c| !is_morning(&c.tier))
        .collect();

    for candidate in &candidates {
        state
            .fired
            .push(format!("{}:{}:{}", candidate.item.key, candidate.item.due, candidate.tier));
    }

    let mut sent = 0;

    if !exact.is_empty() && sent < 3 {
        for candidate in exact.iter().take(2) {
            let entry = LogEntry {
                at: now,
                kind: "deadline".into(),
                title: candidate.item.name.clone(),
                body: format!(
                    "{} · due {} ({}).",
                    candidate.item.course,
                    when_label(candidate.item.due),
                    clock(candidate.item.due)
                ),
                target: candidate.item.target.clone(),
            };
            deliver(app, state, entry);
            sent += 1;
        }
        if exact.len() > 2 && sent < 3 {
            let extra = exact.len() - 2;
            let entry = LogEntry {
                at: now,
                kind: "deadline".into(),
                title: format!("{extra} more deadlines coming up"),
                body: "Open Calendar to see all of them.".into(),
                target: "/calendar".into(),
            };
            deliver(app, state, entry);
            sent += 1;
        }
    }

    if !morning.is_empty() && sent < 3 {
        morning.sort_by_key(|c| c.item.due);
        let mut lines: Vec<String> = Vec::new();
        for candidate in morning.iter().take(4) {
            lines.push(format!(
                "{} · {} ({})",
                candidate.item.course,
                candidate.item.name,
                when_label(candidate.item.due)
            ));
        }
        if morning.len() > 4 {
            lines.push(format!("and {} more", morning.len() - 4));
        }
        let title = format!("{} upcoming deadlines", morning.len());
        deliver(
            app,
            state,
            LogEntry {
                at: now,
                kind: "digest".into(),
                title,
                body: lines.join("\n"),
                target: "/calendar".into(),
            },
        );
    }
}

/* ----------------------------------------------------- mobile scheduling */

/// One reminder that has been worked out, but not yet handed to the OS.
#[cfg(any(mobile, test))]
pub(crate) struct Planned {
    pub id: i32,
    pub at: i64,
    pub title: String,
    pub body: String,
    pub target: String,
}

/// Stable, positive notification id.
///
/// Android uses it as the PendingIntent request code, so re-scheduling the same
/// deadline replaces its alarm instead of stacking a second one. FNV-1a keeps
/// the id stable across runs without pulling in a hashing dependency.
#[cfg(any(mobile, test))]
fn reminder_id(seed: &str) -> i32 {
    let mut hash: u32 = 0x811c_9dc5;
    for byte in seed.as_bytes() {
        hash ^= u32::from(*byte);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    let id = ((hash & 0x7fff_ffff) as i32).max(1);
    // The ongoing card has a reserved id; a hash landing on it would make the
    // two replace each other.
    if id == PINNED_ID { 1 } else { id }
}

/// A due label that does not depend on "now".
///
/// A scheduled notification is composed hours or days before it is shown, so
/// `when_label` would freeze a countdown that is wrong by the time it arrives.
#[cfg(any(mobile, test))]
fn due_label(due: i64) -> String {
    Local
        .timestamp_opt(due, 0)
        .single()
        .map(|dt| dt.format("%a, %d %b · %H:%M").to_string())
        .unwrap_or_else(|| "--:--".into())
}

/// How many alarms the OS is asked to hold. Android is comfortable with dozens;
/// a whole semester at every tier is not worth the wakeups.
#[cfg(any(mobile, test))]
const MAX_SCHEDULED: usize = 64;

/// Android channel ids. The importance is fixed when a channel is first
/// created, so each delivery mode gets its own id instead of editing one.
#[cfg(mobile)]
const CHANNEL_POPUP: &str = "leads-deadlines-popup";
#[cfg(mobile)]
const CHANNEL_SOUND: &str = "leads-deadlines-sound";
#[cfg(mobile)]
const CHANNEL_SILENT: &str = "leads-deadlines-silent";
/// Default importance with the sound removed: the main shade list, not the
/// "Silent notifications" drawer. `mobile::ensure_pinned_channel` makes it.
#[cfg(mobile)]
const CHANNEL_PINNED: &str = "leads-next-deadline";
/// Low-importance channel earlier builds used for the same card. Deleted on
/// the next schedule so the system channel list does not keep a dead entry.
#[cfg(target_os = "android")]
const CHANNEL_PINNED_OLD: &str = "leads-pinned";

/// The single ongoing notification that keeps the next deadline in the shade.
/// Reminder ids are hashes; this one is fixed so an update replaces the card.
#[cfg(any(mobile, test))]
const PINNED_ID: i32 = 0x7f00_0001;

/// The channel a delivery mode posts to.
#[cfg(mobile)]
fn delivery_channel(delivery: NotifyDelivery) -> &'static str {
    match delivery {
        NotifyDelivery::Popup => CHANNEL_POPUP,
        NotifyDelivery::Sound => CHANNEL_SOUND,
        NotifyDelivery::Silent => CHANNEL_SILENT,
    }
}

/// A short stable name used in notification ids, so switching delivery mode
/// makes the old alarms stale rather than leaving them on the previous channel.
#[cfg(any(mobile, test))]
fn delivery_key(delivery: NotifyDelivery) -> &'static str {
    match delivery {
        NotifyDelivery::Popup => "popup",
        NotifyDelivery::Sound => "sound",
        NotifyDelivery::Silent => "silent",
    }
}

/// Creates the app's channels once per install.
///
/// Android ignores a second `createNotificationChannel` for an existing id, so
/// this is safe to call before every schedule. It has to happen before the
/// first notification: the plugin rejects a notification whose channel is
/// missing.
#[cfg(target_os = "android")]
fn ensure_channels(app: &AppHandle) -> Result<(), String> {
    use tauri_plugin_notification::{Channel, Importance, NotificationExt};

    let notifications = app.notification();
    let channels = [
        Channel::builder(CHANNEL_POPUP, "Deadline reminders · pop-up")
            .description("Heads-up banner and sound.")
            .importance(Importance::High)
            .vibration(true)
            .build(),
        Channel::builder(CHANNEL_SOUND, "Deadline reminders · sound")
            .description("Notification shade entry with sound.")
            .importance(Importance::Default)
            .vibration(true)
            .build(),
        Channel::builder(CHANNEL_SILENT, "Deadline reminders · silent")
            .description("Notification shade entry without sound or a banner.")
            .importance(Importance::Low)
            .build(),
    ];
    for channel in channels {
        notifications
            .create_channel(channel)
            .map_err(|e| format!("could not create a notification channel: {e}"))?;
    }
    // The plugin's Channel model cannot express "default importance, no sound",
    // so the ongoing card's channel is built through the platform API instead.
    crate::mobile::ensure_pinned_channel(CHANNEL_PINNED, CHANNEL_PINNED_OLD)?;
    Ok(())
}

/// iOS has neither Android channels nor an ongoing notification concept.
#[cfg(all(mobile, not(target_os = "android")))]
fn ensure_channels(_app: &AppHandle) -> Result<(), String> {
    Ok(())
}

/// Turns cached deadlines into the reminders the OS should deliver while the
/// app is not running.
///
/// This is the mobile counterpart of `remind`, with one difference: it plans
/// ahead instead of reacting to a tick. Exact tiers become one notification
/// each; the `week`/`day3`/`day1` tiers collapse into one morning digest per
/// slot, the same shape the desktop scheduler sends.
#[cfg(any(mobile, test))]
pub(crate) fn plan_reminders(
    items: &[SnapshotItem],
    notify: &NotifySettings,
    done: &[String],
    now: i64,
) -> Vec<Planned> {
    if !notify.enabled {
        return Vec::new();
    }

    let mut planned: Vec<Planned> = Vec::new();
    let mut digests: std::collections::BTreeMap<i64, Vec<&SnapshotItem>> = Default::default();

    for item in items {
        if item.due <= now || done.iter().any(|key| key == &item.key) {
            continue;
        }
        for tier in TIERS {
            if !notify.tier_enabled(tier) {
                continue;
            }
            let Some(at) = tier_time(tier, item.due, &notify.digest_at) else {
                continue;
            };
            // A reminder that already passed, or one the quiet window would
            // swallow, is not scheduled at all. Desktop bakes it into `fired`;
            // here there is nothing to remember.
            if at <= now || in_quiet(at, &notify.quiet_start, &notify.quiet_end) {
                continue;
            }
            if is_morning(tier) {
                digests.entry(at).or_default().push(item);
            } else {
                planned.push(Planned {
                    id: reminder_id(&format!(
                        "{}:{}:{tier}:{}",
                        item.key,
                        item.due,
                        delivery_key(notify.delivery)
                    )),
                    at,
                    title: item.name.clone(),
                    body: format!(
                        "{} · due {} ({}).",
                        item.course,
                        due_label(item.due),
                        clock(item.due)
                    ),
                    target: item.target.clone(),
                });
            }
        }
    }

    for (at, group) in digests {
        let mut seen: HashSet<&str> = HashSet::new();
        let mut unique: Vec<&SnapshotItem> = Vec::new();
        for item in group {
            if seen.insert(item.key.as_str()) {
                unique.push(item);
            }
        }
        unique.sort_by_key(|item| item.due);
        if unique.is_empty() {
            continue;
        }
        let count = unique.len();
        let mut lines: Vec<String> = unique
            .iter()
            .take(4)
            .map(|item| format!("{} · {} ({})", item.course, item.name, due_label(item.due)))
            .collect();
        if count > 4 {
            lines.push(format!("and {} more", count - 4));
        }
        planned.push(Planned {
            id: reminder_id(&format!(
                "digest:{at}:{}",
                delivery_key(notify.delivery)
            )),
            at,
            title: format!("{count} upcoming deadlines"),
            body: lines.join("\n"),
            target: "/calendar".into(),
        });
    }

    planned.sort_by_key(|reminder| reminder.at);
    planned.truncate(MAX_SCHEDULED);
    planned
}

/// Replaces the OS schedule with one built from the cached deadline list.
///
/// Nothing here touches the network: the cache written by `cache_write` is the
/// source, which is what lets reminders survive a cold start with no signal.
///
/// It is a reconciliation rather than a rebuild. Android's `cancel` also
/// dismisses a delivered notification from the tray, so a blanket
/// `cancel_all()` on every cache sync would make reminders vanish minutes after
/// they arrived. Alarms that already fired are therefore left alone; only
/// future ones that are missing or whose text moved are replaced.
#[cfg(mobile)]
fn apply_schedule(app: &AppHandle) -> Result<usize, String> {
    use tauri_plugin_notification::{NotificationExt, Schedule};

    let settings = load_settings(app);
    let notifications = app.notification();

    // A signed-out account keeps its cache on disk, but its deadlines are no
    // longer the device's business. The desktop tick makes the same check.
    if crate::current_token(app).is_none() {
        cancel_upcoming(app);
        cancel_pinned(app);
        return Ok(0);
    }

    if !settings.notify.enabled {
        cancel_upcoming(app);
        cancel_pinned(app);
        return Ok(0);
    }

    let state = load_state(app);
    let now = now_secs() as i64;
    if state.paused_until as i64 > now {
        cancel_upcoming(app);
        cancel_pinned(app);
        return Ok(0);
    }

    let Some(value) = crate::cached_json(app, "deadlines") else {
        cancel_upcoming(app);
        cancel_pinned(app);
        return Ok(0);
    };
    let items = snapshot_from(&value, now);
    let planned = plan_reminders(&items, &settings.notify, &state.done, now);
    ensure_channels(app)?;

    // Which of the alarms already under the OS can be kept as they are.
    let mut keep: HashSet<i32> = HashSet::new();
    let mut stale: Vec<i32> = Vec::new();
    for entry in notifications.pending().unwrap_or_default() {
        let at = match entry.schedule() {
            Schedule::At { date, .. } => date.unix_timestamp(),
            _ => continue,
        };
        // Already delivered and sitting in the tray: not ours to remove.
        if at <= now {
            continue;
        }
        let same = planned.iter().any(|reminder| {
            reminder.id == entry.id()
                && reminder.at == at
                && Some(reminder.title.as_str()) == entry.title()
                && Some(reminder.body.as_str()) == entry.body()
        });
        if same {
            keep.insert(entry.id());
        } else {
            stale.push(entry.id());
        }
    }
    if !stale.is_empty() {
        let _ = notifications.cancel(stale);
    }

    let mut scheduled = 0usize;
    for reminder in planned {
        if keep.contains(&reminder.id) {
            scheduled += 1;
            continue;
        }
        let Ok(date) = time::OffsetDateTime::from_unix_timestamp(reminder.at) else {
            continue;
        };
        let result = notifications
            .builder()
            .id(reminder.id)
            .channel_id(delivery_channel(settings.notify.delivery))
            .title(reminder.title)
            .body(reminder.body)
            .extra("target", reminder.target)
            .schedule(Schedule::At {
                date,
                repeating: false,
                allow_while_idle: true,
            })
            .show();
        match result {
            Ok(()) => scheduled += 1,
            Err(error) => eprintln!("[notify] schedule failed: {error}"),
        }
    }
    update_pinned(app, &settings.notify, &items, &state, now);
    Ok(scheduled)
}

/// Cancels only alarms that have not fired yet.
///
/// Pause, a settings edit or an empty cache must silence the future without
/// clearing the reminders already in the notification tray.
#[cfg(mobile)]
fn cancel_upcoming(app: &AppHandle) {
    use tauri_plugin_notification::{NotificationExt, Schedule};
    let now = time::OffsetDateTime::now_utc().unix_timestamp();
    let ids: Vec<i32> = app
        .notification()
        .pending()
        .unwrap_or_default()
        .into_iter()
        .filter(|entry| match entry.schedule() {
            Schedule::At { date, repeating, .. } => *repeating || date.unix_timestamp() > now,
            _ => true,
        })
        .map(|entry| entry.id())
        .collect();
    if !ids.is_empty() {
        let _ = app.notification().cancel(ids);
    }
}

/// Removes the ongoing next-deadline card, if one is visible.
#[cfg(mobile)]
fn cancel_pinned(app: &AppHandle) {
    use tauri_plugin_notification::NotificationExt;
    let _ = app.notification().cancel(vec![PINNED_ID]);
}

/// Keeps one ongoing notification in the shade with the nearest deadline.
///
/// `ongoing` is what makes it stay put: Android ignores a swipe on such a
/// notification, so only this app can remove it. The card has its own channel
/// at default importance with the sound removed (see
/// `mobile::ensure_pinned_channel`): quiet, but in the main shade list rather
/// than the "Silent notifications" drawer. Posting the same id again updates it
/// in place.
#[cfg(mobile)]
fn update_pinned(
    app: &AppHandle,
    notify: &NotifySettings,
    items: &[SnapshotItem],
    state: &NotifyState,
    now: i64,
) {
    use tauri_plugin_notification::NotificationExt;

    let next = if notify.pinned {
        items
            .iter()
            .filter(|item| item.due > now && !state.done.iter().any(|key| key == &item.key))
            .min_by_key(|item| item.due)
    } else {
        None
    };
    let Some(item) = next else {
        cancel_pinned(app);
        return;
    };
    let result = app
        .notification()
        .builder()
        .id(PINNED_ID)
        .channel_id(CHANNEL_PINNED)
        .title(format!("Next: {}", item.name))
        .body(format!("{} · due {}", item.course, due_label(item.due)))
        .extra("target", item.target.clone())
        .ongoing()
        .show();
    if let Err(error) = result {
        eprintln!("[notify] pinned update failed: {error}");
    }
}

/// Rebuilds the schedule on the calling thread. Commands use this so the UI can
/// report the new count in one round trip.
#[cfg(mobile)]
fn reschedule(app: &AppHandle) -> Result<usize, String> {
    apply_schedule(app)
}

/// Rebuilds the schedule off the caller's thread. Cache writes, settings saves
/// and account switches only need to start it, not wait for N alarm writes.
#[cfg(mobile)]
pub fn mobile_reschedule_soon(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(error) = apply_schedule(&app) {
            eprintln!("[notify] reschedule failed: {error}");
        }
    });
}

/// Drops every reminder this app scheduled, without touching the log or the
/// cache. Used when the account changes and the deadlines no longer apply.
#[cfg(mobile)]
pub fn mobile_cancel_all(app: &AppHandle) {
    use tauri_plugin_notification::NotificationExt;
    let _ = app.notification().cancel_all();
}

/// `granted` / `denied` / `prompt`, asking the OS when `ask` is set and the
/// answer is still undecided.
#[cfg(mobile)]
fn permission_label(app: &AppHandle, ask: bool) -> String {
    use tauri_plugin_notification::{NotificationExt, PermissionState};

    let notifications = app.notification();
    let mut state = notifications
        .permission_state()
        .unwrap_or(PermissionState::Prompt);
    if ask && !matches!(state, PermissionState::Granted | PermissionState::Denied) {
        if let Ok(next) = notifications.request_permission() {
            state = next;
        }
    }
    match state {
        PermissionState::Granted => "granted",
        PermissionState::Denied => "denied",
        _ => "prompt",
    }
    .to_string()
}

#[cfg(mobile)]
fn scheduled_count(app: &AppHandle) -> usize {
    use tauri_plugin_notification::{NotificationExt, Schedule};
    let now = time::OffsetDateTime::now_utc().unix_timestamp();
    app.notification()
        .pending()
        .map(|list| {
            list.iter()
                .filter(|entry| match entry.schedule() {
                    Schedule::At { date, repeating, .. } => *repeating || date.unix_timestamp() > now,
                    _ => true,
                })
                .count()
        })
        .unwrap_or(0)
}

#[cfg(desktop)]
fn scheduled_count(_app: &AppHandle) -> usize {
    0
}

fn permission_state(app: &AppHandle) -> String {
    #[cfg(mobile)]
    {
        return permission_label(app, false);
    }
    #[cfg(desktop)]
    {
        let _ = app;
        "granted".into()
    }
}

/* ------------------------------------------------------ moodle messages */

fn strip_html(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut inside = false;
    for ch in raw.chars() {
        match ch {
            '<' => inside = true,
            '>' => inside = false,
            _ if !inside => out.push(ch),
            _ => {}
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(desktop)]
fn announce_moodle(app: &AppHandle, state: &mut NotifyState, value: &Value, now: u64) {
    let Some(items) = value.as_array() else { return };
    let ids: Vec<i64> = items
        .iter()
        .filter_map(|n| n.get("id").and_then(|v| v.as_i64()))
        .collect();
    // First run: adopt what is already there instead of replaying every message.
    if state.seen_moodle.is_empty() {
        state.seen_moodle = ids;
        return;
    }
    let known: HashSet<i64> = state.seen_moodle.iter().copied().collect();
    let mut sent = 0;
    for item in items {
        if sent >= 2 {
            break;
        }
        let Some(id) = item.get("id").and_then(|v| v.as_i64()) else {
            continue;
        };
        if known.contains(&id) {
            continue;
        }
        let subject = item
            .get("subject")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("Moodle notification");
        let message = item
            .get("fullmessage")
            .and_then(|v| v.as_str())
            .map(strip_html)
            .unwrap_or_default();
        let body = if message.is_empty() {
            subject.to_string()
        } else {
            format!("{subject}\n{}", message.chars().take(180).collect::<String>())
        };
        deliver(
            app,
            state,
            LogEntry {
                at: now,
                kind: "moodle".into(),
                title: "Moodle notification".into(),
                body,
                target: "/notifications".into(),
            },
        );
        sent += 1;
    }
    state.seen_moodle.extend(ids);
    if state.seen_moodle.len() > MAX_SEEN {
        let drop = state.seen_moodle.len() - MAX_SEEN;
        state.seen_moodle.drain(0..drop);
    }
}

/* ------------------------------------------------------------- commands */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StateView {
    pub paused_until: u64,
    pub read_at: u64,
    pub unread: usize,
    pub last_sync: u64,
    pub failures: u32,
    pub toast_ok: Option<bool>,
    pub toast_error: Option<String>,
    /// Alarms the OS is holding for this device. Zero on desktop, where the
    /// scheduler ticks in process instead.
    pub scheduled: usize,
    /// `granted` / `denied` / `prompt`. Android can block notifications even
    /// when the app has reminders switched on.
    pub permission: String,
    pub log: Vec<LogEntry>,
    pub done: Vec<String>,
}

#[tauri::command]
pub fn notify_state(app: AppHandle) -> StateView {
    let state = load_state(&app);
    let unread = state.log.iter().filter(|e| e.at > state.read_at).count();
    StateView {
        paused_until: state.paused_until,
        read_at: state.read_at,
        unread,
        last_sync: state.last_sync,
        failures: state.failures,
        toast_ok: state.toast_ok,
        toast_error: state.toast_error,
        scheduled: scheduled_count(&app),
        permission: permission_state(&app),
        log: state.log,
        done: state.done,
    }
}

/// Rebuilds the reminder schedule from cached deadlines and reports how many
/// alarms the OS now holds. A no-op on desktop, whose scheduler ticks in
/// process and keeps its own state.
#[tauri::command]
pub fn notify_reschedule(app: AppHandle) -> Result<usize, String> {
    #[cfg(mobile)]
    {
        reschedule(&app)
    }
    #[cfg(desktop)]
    {
        let _ = app;
        Ok(0)
    }
}

/// Returns the notification permission, asking the OS on first call. Android
/// 13+ answers `denied` until the student allows notifications; the page shows
/// that answer instead of pretending reminders will arrive.
#[tauri::command]
pub fn notify_permission(app: AppHandle) -> String {
    #[cfg(mobile)]
    {
        permission_label(&app, true)
    }
    #[cfg(desktop)]
    {
        let _ = app;
        "granted".into()
    }
}

#[tauri::command]
pub fn notify_test(app: AppHandle) -> Result<String, String> {
    let mut state = load_state(&app);
    let now = now_secs();
    let entry = LogEntry {
        at: now,
        kind: "test".into(),
        title: "LeADS is ready to remind you".into(),
        body: "This is a sample notification. Deadline reminders use the same channel.".into(),
        target: "/settings".into(),
    };
    deliver(&app, &mut state, entry);
    save_state(&app, &state);
    emit_changed(&app);
    match state.toast_ok {
        Some(true) => Ok("Toast sent.".into()),
        _ => Err(state
            .toast_error
            .unwrap_or_else(|| "Toast could not be sent.".into())),
    }
}

#[tauri::command]
pub fn notify_pause(app: AppHandle, minutes: u32) {
    let mut state = load_state(&app);
    let minutes = minutes.clamp(1, 24 * 60);
    state.paused_until = now_secs() + minutes as u64 * 60;
    save_state(&app, &state);
    // Pause means silence now, including alarms already handed to the OS. The
    // ones already delivered stay in the tray; the ongoing card is not a
    // reminder, so it goes away until resume.
    #[cfg(mobile)]
    {
        cancel_upcoming(&app);
        cancel_pinned(&app);
    }
    emit_changed(&app);
}

#[tauri::command]
pub fn notify_resume(app: AppHandle) {
    let mut state = load_state(&app);
    state.paused_until = 0;
    save_state(&app, &state);
    #[cfg(mobile)]
    mobile_reschedule_soon(&app);
    emit_changed(&app);
}

#[tauri::command]
pub fn notify_mark_seen(app: AppHandle) {
    let mut state = load_state(&app);
    state.read_at = now_secs();
    save_state(&app, &state);
    emit_changed(&app);
}

#[tauri::command]
pub fn notify_mark_done(app: AppHandle, key: String, done: bool) {
    let mut state = load_state(&app);
    if done {
        if !state.done.iter().any(|k| k == &key) {
            state.done.push(key);
        }
    } else {
        state.done.retain(|k| k != &key);
    }
    save_state(&app, &state);
    // A deadline marked done loses its pending alarms; un-marking arms them
    // again on the next pass.
    #[cfg(mobile)]
    mobile_reschedule_soon(&app);
    emit_changed(&app);
}

#[tauri::command]
pub fn notify_status(app: AppHandle) -> Value {
    json!({
        "tiers": TIERS,
        "autostart": "hkcu",
        "stateFile": state_path(&app).map(|p| p.display().to_string()).unwrap_or_default(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn local(y: i32, mo: u32, d: u32, h: u32, mi: u32) -> i64 {
        Local
            .with_ymd_and_hms(y, mo, d, h, mi, 0)
            .single()
            .expect("valid local time")
            .timestamp()
    }

    #[test]
    fn quiet_window_crosses_midnight() {
        assert!(in_quiet(local(2026, 10, 29, 23, 30), "21:00", "07:00"));
        assert!(in_quiet(local(2026, 10, 30, 2, 0), "21:00", "07:00"));
        assert!(!in_quiet(local(2026, 10, 30, 8, 0), "21:00", "07:00"));
        assert!(!in_quiet(local(2026, 10, 30, 20, 59), "21:00", "07:00"));
    }

    #[test]
    fn quiet_window_within_one_day() {
        assert!(in_quiet(local(2026, 10, 29, 13, 15), "13:00", "14:00"));
        assert!(!in_quiet(local(2026, 10, 29, 12, 59), "13:00", "14:00"));
        assert!(!in_quiet(local(2026, 10, 29, 14, 0), "13:00", "14:00"));
        // Equal endpoints would otherwise silence the whole day.
        assert!(!in_quiet(local(2026, 10, 29, 13, 0), "13:00", "13:00"));
    }

    #[test]
    fn morning_tier_uses_the_digest_clock() {
        let due = local(2026, 10, 30, 23, 59);
        let send = tier_time("day1", due, "08:00").expect("day1");
        let expected = local(2026, 10, 29, 8, 0);
        assert_eq!(send, expected);
    }

    #[test]
    fn exact_tier_offsets() {
        let due = local(2026, 10, 30, 12, 0);
        assert_eq!(tier_time("h3", due, "08:00"), Some(due - 3 * 3600));
        assert_eq!(tier_time("m15", due, "08:00"), Some(due - 900));
        assert_eq!(tier_time("nope", due, "08:00"), None);
    }

    #[test]
    fn snapshot_builds_activity_route_and_key() {
        let now = local(2026, 10, 29, 9, 0);
        let due = now + 86_400;
        let value = json!([{
            "id": 1,
            "timesort": due,
            "modulename": "assign",
            "instance": 366216,
            "url": "https://leads.upnvj.ac.id/mod/assign/view.php?id=366216",
            "name": "Essay is due",
            "course": { "id": 10079, "fullname": "Sistem Basis Data | SBD" }
        }]);
        let items = snapshot_from(&value, now);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].key, "assign:10079:366216");
        assert_eq!(items[0].name, "Essay");
        assert_eq!(items[0].course, "SBD");
        assert_eq!(items[0].target, "/activity/assign/10079/366216");
    }

    #[test]
    fn past_deadlines_are_dropped() {
        let now = local(2026, 10, 29, 9, 0);
        let value = json!([{
            "id": 2,
            "timesort": now - 7200,
            "name": "Old",
            "course": { "id": 1, "fullname": "X" }
        }]);
        assert!(snapshot_from(&value, now).is_empty());
    }

    fn item(key: &str, due: i64) -> SnapshotItem {
        SnapshotItem {
            key: key.into(),
            name: "Essay".into(),
            course: "SBD".into(),
            due,
            target: "/activity/assign/1/2".into(),
        }
    }

    #[test]
    fn plan_reminders_uses_the_tier_offset_and_a_stable_id() {
        let now = local(2026, 10, 29, 10, 0);
        let due = local(2026, 10, 30, 12, 0);
        let notify = NotifySettings {
            tiers: vec!["h3".into()],
            ..NotifySettings::default()
        };

        let first = plan_reminders(&[item("assign:1:2", due)], &notify, &[], now);
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].at, due - 3 * 3600);
        assert_eq!(first[0].title, "Essay");
        assert!(first[0].body.contains("SBD"));
        assert!(first[0].id > 0);

        // Rescheduling the same deadline must replace the alarm, not stack one.
        let second = plan_reminders(&[item("assign:1:2", due)], &notify, &[], now);
        assert_eq!(first[0].id, second[0].id);
    }

    /// Android channels cannot change importance after creation, so switching
    /// mode has to make the old alarms stale. The id is the mechanism: the
    /// reconciliation pass cancels anything whose id is no longer planned.
    #[test]
    fn changing_delivery_mode_changes_reminder_ids() {
        let now = local(2026, 10, 29, 10, 0);
        let due = local(2026, 10, 30, 12, 0);
        let sound = NotifySettings {
            tiers: vec!["h1".into()],
            ..NotifySettings::default()
        };
        let mut silent = sound.clone();
        silent.delivery = NotifyDelivery::Silent;

        let on_sound = plan_reminders(&[item("assign:1:2", due)], &sound, &[], now);
        let on_silent = plan_reminders(&[item("assign:1:2", due)], &silent, &[], now);
        assert_ne!(on_sound[0].id, on_silent[0].id);
        assert_eq!(delivery_key(sound.delivery), "sound");
        assert_eq!(delivery_key(silent.delivery), "silent");
    }

    #[test]
    fn plan_reminders_groups_morning_tiers_into_one_digest() {
        let now = local(2026, 10, 29, 10, 0);
        let first = item("assign:1:2", local(2026, 11, 5, 12, 0));
        let second = item("assign:1:3", local(2026, 11, 5, 20, 0));
        let notify = NotifySettings {
            tiers: vec!["day1".into()],
            ..NotifySettings::default()
        };

        let planned = plan_reminders(&[first, second], &notify, &[], now);
        assert_eq!(planned.len(), 1);
        assert_eq!(planned[0].at, local(2026, 11, 4, 8, 0));
        assert_eq!(planned[0].title, "2 upcoming deadlines");
        assert_eq!(planned[0].target, "/calendar");
        // Same slot, same id: the two items never become two alarms.
        let again = plan_reminders(
            &[item("assign:1:2", local(2026, 11, 5, 12, 0))],
            &notify,
            &[],
            now,
        );
        assert_eq!(planned[0].id, again[0].id);
    }

    #[test]
    fn plan_reminders_skips_disabled_tiers_and_done_deadlines() {
        let now = local(2026, 10, 29, 10, 0);
        let due = local(2026, 10, 30, 12, 0);
        let notify = NotifySettings {
            tiers: vec!["h1".into()],
            ..NotifySettings::default()
        };

        let planned = plan_reminders(&[item("assign:1:2", due)], &notify, &[], now);
        assert_eq!(planned.len(), 1);
        assert_eq!(planned[0].at, due - 3600);

        let done = vec!["assign:1:2".to_string()];
        assert!(plan_reminders(&[item("assign:1:2", due)], &notify, &done, now).is_empty());
    }

    #[test]
    fn plan_reminders_skips_past_and_quiet_reminders() {
        let now = local(2026, 10, 29, 10, 0);
        let notify = NotifySettings {
            tiers: vec!["h3".into()],
            quiet_start: "20:00".into(),
            quiet_end: "08:00".into(),
            ..NotifySettings::default()
        };

        // h3 lands in the past.
        let past = item("assign:1:2", local(2026, 10, 29, 12, 0));
        assert!(plan_reminders(&[past], &notify, &[], now).is_empty());

        // h3 lands inside the quiet window (21:30).
        let quiet = item("assign:1:3", local(2026, 10, 30, 0, 30));
        assert!(plan_reminders(&[quiet], &notify, &[], now).is_empty());

        // Switching reminders off empties the plan even for a good deadline.
        let off = NotifySettings {
            enabled: false,
            ..notify
        };
        let good = item("assign:1:4", local(2026, 10, 30, 12, 0));
        assert!(plan_reminders(&[good], &off, &[], now).is_empty());
    }
}

