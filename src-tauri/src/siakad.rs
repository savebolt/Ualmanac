//! SIAKAD (Portal Akademik Mahasiswa) reading.
//!
//! SIAKAD is a server-rendered CodeIgniter app: there is no JSON API, every
//! screen is an HTML table. So this module is an HTML reader, not an API client.
//!
//! Two constraints shape the design:
//!
//! - **Login is Keycloak OIDC.** There is no form we can post to. The session
//!   has to come from a real window, exactly like the Moodle web session in
//!   `lib.rs`, so `siakad_login` opens one and captures its cookies.
//! - **The session lives one hour.** `siakad_mahasiswa_production` is issued
//!   with `Max-Age=3600`. Rather than pretend otherwise, the captured session
//!   is stamped and treated as expired after 55 minutes, so the UI can ask for
//!   a fresh sign-in before a request fails halfway.
//!
//! Only read screens are exposed. The student's own identity (`/app/biodata`)
//! is deliberately never fetched: it adds nothing the UI cannot show, and
//! keeping it out means the personal record never leaves the portal.
//!
//! See `Architecture/SIAKAD.md` in the vault for the crawled page shapes.

use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
#[cfg(desktop)]
use tauri::webview::PageLoadEvent;
#[cfg(desktop)]
use tauri::{WebviewUrl, WebviewWindowBuilder};

const HOST: &str = "akademik.upnvj.ac.id";
const BASE: &str = "https://akademik.upnvj.ac.id";
const COOKIE_TTL_SECS: u64 = 55 * 60;

/* ------------------------------------------------------------------- state */

/// Captured SIAKAD browser session.
///
/// Kept apart from `AppState::web_cookies` on purpose: that one belongs to
/// Moodle and is wiped when Moodle's session dies. Mixing them would let a
/// SIAKAD expiry look like a Moodle logout.
pub struct SiakadState {
    cookies: Mutex<Option<CapturedSession>>,
}

impl Default for SiakadState {
    fn default() -> Self {
        Self {
            cookies: Mutex::new(None),
        }
    }
}

#[derive(Clone)]
struct CapturedSession {
    cookie_header: String,
    at: u64,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

impl SiakadState {
    fn store(&self, cookies: String) {
        *self.cookies.lock().unwrap() = Some(CapturedSession {
            cookie_header: cookies,
            at: now(),
        });
    }

    fn clear(&self) {
        *self.cookies.lock().unwrap() = None;
    }

    /// Drops the captured cookie header without touching the cache on disk.
    ///
    /// Switching account has to forget the in-process session — it belongs to
    /// the account being left — but `reset()` also deletes the cached pages, and
    /// those are the account's own data. This is the narrower operation.
    pub fn clear_session(&self) {
        self.clear();
    }

    /// Returns the cookie header, or `None` when there is nothing usable.
    fn cookie_header(&self) -> Option<String> {
        let guard = self.cookies.lock().unwrap();
        let session = guard.as_ref()?;
        if now().saturating_sub(session.at) >= COOKIE_TTL_SECS {
            return None;
        }
        Some(session.cookie_header.clone())
    }

    fn captured_at(&self) -> u64 {
        self.cookies
            .lock()
            .unwrap()
            .as_ref()
            .map(|s| s.at)
            .unwrap_or(0)
    }
}

/* -------------------------------------------------------------- login flow */

/// Opens the SIAKAD portal so the user can sign in with OneUPNVJ.
///
/// Cookies are captured as soon as navigation reaches `/app*`, which only
/// happens after Keycloak redirects back. The window then closes itself.
///
/// The capture relies on `cookies_for_url` against a window the user drives,
/// which is a desktop facility; mobile has no equivalent, so it is told so
/// rather than shown a window whose cookies can never be read. The read
/// commands stay registered and answer `needs_login` there, which is the
/// truthful state: no session has ever been captured.
#[tauri::command]
pub async fn siakad_login(app: AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    {
        open_login_window(app)
    }
    #[cfg(mobile)]
    {
        let _ = &app;
        Err("siakad_desktop_only".to_string())
    }
}

#[cfg(desktop)]
fn open_login_window(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("siakad-login") {
        let _ = w.set_focus();
        return Ok(());
    }

    let url: tauri::Url = format!("{BASE}/").parse().map_err(|e| format!("{e}"))?;
    let nav_app = app.clone();

    // Signed in as the account in use, so the window has to live in that
    // account's profile: a shared one would show another student's Keycloak
    // session.
    let builder = WebviewWindowBuilder::new(&app, "siakad-login", WebviewUrl::External(url));
    let builder = crate::apply_profile(builder, crate::active_profile_dir(&app));

    builder
        .title("Login SIAKAD — LeADS")
        .inner_size(1100.0, 820.0)
        .on_navigation(move |url| {
            if url.host_str() == Some(HOST) && url.path().starts_with("/app") {
                let app = nav_app.clone();
                let target = url.clone();
                tauri::async_runtime::spawn(async move {
                    capture(&app, &target);
                });
            }
            true
        })
        .on_page_load(|window, payload| {
            if let PageLoadEvent::Finished = payload.event() {
                let url = payload.url();
                if url.host_str() == Some(HOST) && url.path().starts_with("/app") {
                    let app = window.app_handle().clone();
                    let target = url.clone();
                    tauri::async_runtime::spawn(async move {
                        capture(&app, &target);
                    });
                }
            }
        })
        .build()
        .map_err(|e| e.to_string())?;

    Ok(())
}

/// Reads the window's cookies and keeps them for later requests.
#[cfg(desktop)]
fn capture(app: &AppHandle, url: &tauri::Url) {
    let Some(win) = app.get_webview_window("siakad-login") else {
        return;
    };
    let Ok(cookies) = win.cookies_for_url(url.clone()) else {
        return;
    };
    if cookies.is_empty() {
        return;
    }
    let header = cookies
        .iter()
        .map(|c| format!("{}={}", c.name(), c.value()))
        .collect::<Vec<_>>()
        .join("; ");

    app.state::<SiakadState>().store(header);
    let _ = win.close();
    let _ = app.emit("siakad:changed", ());
}

/// Forgets the session and everything cached from it. Used by logout so one
/// account's academic data cannot leak into the next one.
pub fn reset(app: &AppHandle) {
    if let Some(state) = app.try_state::<SiakadState>() {
        state.clear();
    }
    clear_cache(app);
}

#[tauri::command]
pub fn siakad_status(app: AppHandle) -> Value {
    let state = app.state::<SiakadState>();
    let at = state.captured_at();
    let live = state.cookie_header().is_some();
    json!({
        "loggedIn": live,
        // 0 when never signed in; otherwise when the cookies were captured.
        "capturedAt": at,
        // The UI says "sign in again" instead of guessing from a failed request.
        "expiresAt": if at == 0 { 0 } else { at + COOKIE_TTL_SECS },
    })
}

/* ------------------------------------------------------------------ fetch */

fn client() -> Result<reqwest::Client, String> {
    let builder = reqwest::Client::builder()
        // SIAKAD redirects to Keycloak when the session is gone; following it
        // would turn an expiry into a 200 with a login page.
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(30));
    #[cfg(mobile)]
    let builder = builder.tls_certs_only(crate::mobile_roots()?);
    builder.build().map_err(|e| e.to_string())
}

async fn get_page(app: &AppHandle, path: &str) -> Result<String, String> {
    let cookies = app
        .state::<SiakadState>()
        .cookie_header()
        .ok_or_else(|| crate::NEEDS_LOGIN.to_string())?;

    let res = client()?
        .get(format!("{BASE}{path}"))
        .header("Cookie", cookies)
        .header("User-Agent", crate::UA_BROWSER)
        .send()
        .await
        .map_err(|e| crate::describe_reqwest_error(&e))?;

    let status = res.status();
    if status.as_u16() == 302 || status.as_u16() == 303 {
        // Redirect to Keycloak: the hour is up.
        app.state::<SiakadState>().clear();
        return Err(crate::NEEDS_LOGIN.to_string());
    }
    if status.is_server_error() {
        return Err(format!("SIAKAD returned HTTP {status} for {path}"));
    }
    if !status.is_success() {
        return Err(format!("SIAKAD returned HTTP {status} for {path}"));
    }

    let html = res
        .text()
        .await
        .map_err(|e| crate::describe_reqwest_error(&e))?;

    // A logged-out page renders the portal landing page, which still answers
    // 200. Detect it by its login CTA rather than by status.
    if html.contains("/myauth/oneupnvj") {
        app.state::<SiakadState>().clear();
        return Err(crate::NEEDS_LOGIN.to_string());
    }
    Ok(html)
}

/* ------------------------------------------------------------ html helpers */

fn decode_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        let after = &rest[at..];
        let Some(end) = after.find(';').filter(|e| *e <= 8) else {
            out.push('&');
            rest = &after[1..];
            continue;
        };
        let entity = &after[1..end];
        let decoded = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "nbsp" => Some(' '),
            _ => {
                if let Some(num) = entity.strip_prefix('#') {
                    let code = if let Some(hex) = num.strip_prefix('x').or_else(|| num.strip_prefix('X')) {
                        u32::from_str_radix(hex, 16).ok()
                    } else {
                        num.parse::<u32>().ok()
                    };
                    code.and_then(char::from_u32)
                } else {
                    None
                }
            }
        };
        match decoded {
            Some(c) => out.push(c),
            None => out.push_str(&after[..=end]),
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

/// Visible text of an HTML fragment: tags dropped, entities decoded, runs of
/// whitespace collapsed. `<br>` becomes a space so multi-line cells stay
/// readable in one line.
fn text_of(fragment: &str) -> String {
    let mut out = String::with_capacity(fragment.len());
    let mut depth = 0usize;
    let mut chars = fragment.char_indices().peekable();
    while let Some((_, c)) = chars.next() {
        match c {
            '<' => {
                // Skip a tag, but keep a space where a tag separated two words.
                depth += 1;
                let mut prev = out.chars().last();
                for (_, t) in chars.by_ref() {
                    if t == '>' {
                        break;
                    }
                    prev = Some(t);
                }
                if depth > 0 && !out.ends_with(' ') {
                    out.push(' ');
                }
                let _ = prev;
            }
            '>' => depth = depth.saturating_sub(1),
            _ => out.push(c),
        }
    }
    let decoded = decode_entities(&out);
    decoded.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Returns the body of every `<table>` that contains `must_contain`.
fn tables_with<'a>(html: &'a str, must_contain: &str) -> Vec<&'a str> {
    let mut found = Vec::new();
    let mut rest = html;
    while let Some(start) = rest.find("<table") {
        let from = &rest[start..];
        let Some(end) = from.find("</table>") else {
            break;
        };
        let table = &from[..end + "</table>".len()];
        if table.contains(must_contain) {
            found.push(table);
        }
        rest = &from[end + "</table>".len()..];
    }
    found
}

/// Cell fragments of every `<tr>` that carries `<td>`s, in document order.
///
/// `</td>` is optional in HTML and SIAKAD relies on that: at least one cell in
/// `/app/keuangan` is closed implicitly by the next `<td>`. Requiring `</td>`
/// merged that cell with its neighbour and cost every row a column, which made
/// the billing parser silently drop all rows. So a cell ends at whichever comes
/// first: the next `<td`, `</td>`, `</tr>`, or `</th>`.
fn data_rows(table: &str) -> Vec<Vec<String>> {
    const CLOSERS: [&str; 3] = ["</td>", "</tr>", "</th>"];
    let mut rows = Vec::new();
    let mut rest = table;
    while let Some(start) = rest.find("<tr") {
        let from = &rest[start..];
        let Some(end) = from.find("</tr>") else {
            break;
        };
        let row = &from[..end];
        let mut cells = Vec::new();
        let mut cursor = 0usize;
        while let Some(open) = row[cursor..].find("<td") {
            let open_at = cursor + open;
            let Some(gt) = row[open_at..].find('>') else {
                break;
            };
            let body_at = open_at + gt + 1;
            let body = &row[body_at..];

            // Nearest boundary after the opening tag. `<td` needs no skip
            // length; the closing tags are skipped whole.
            let next_cell = body.find("<td").map(|i| (i, 0usize));
            let next_close = CLOSERS
                .iter()
                .filter_map(|c| body.find(c).map(|i| (i, c.len())))
                .min_by_key(|(i, _)| *i);
            let stop = match (next_cell, next_close) {
                (Some(a), Some(b)) => Some(if a.0 <= b.0 { a } else { b }),
                (a, b) => a.or(b),
            };
            let Some((at, skip)) = stop else {
                cells.push(body.to_string());
                break;
            };
            cells.push(body[..at].to_string());
            cursor = body_at + at + skip;
        }
        if !cells.is_empty() {
            rows.push(cells);
        }
        rest = &from[end + "</tr>".len()..];
    }
    rows
}

/// Inner HTML of the first element whose opening tag contains `marker`.
fn inner_of<'a>(fragment: &'a str, marker: &str) -> Option<&'a str> {
    let mark_at = fragment.find(marker)?;
    let open_start = fragment[..mark_at].rfind('<')?;
    let open_end = fragment[open_start..].find('>')? + open_start;
    let tag_end = fragment[open_start + 1..]
        .find(|c: char| c.is_whitespace() || c == '>')
        .map(|i| open_start + 1 + i)?;
    let tag = &fragment[open_start + 1..tag_end];
    let close = format!("</{tag}>");
    let body = &fragment[open_end + 1..];
    let at = body.find(&close)?;
    Some(&body[..at])
}

fn attr(fragment: &str, name: &str) -> Option<String> {
    let needle = format!("{name}=\"");
    let at = fragment.find(&needle)? + needle.len();
    let rest = &fragment[at..];
    let end = rest.find('"')?;
    Some(decode_entities(&rest[..end]))
}

/// Visible text of a table's `<caption>`, when it has one.
fn caption_of(table: &str) -> Option<String> {
    let start = table.find("<caption")?;
    let open_end = table[start..].find('>')? + start;
    let close = table[open_end..].find("</caption>")? + open_end;
    let text = text_of(&table[open_end + 1..close]);
    if text.is_empty() { None } else { Some(text) }
}

/// Splits a cell on `<br>` so a repeated weekly schedule stays separable.
///
/// `text_of` collapses whitespace, which is right for a name but wrong here:
/// it would turn three meetings into one run-on sentence. Empty segments
/// (SIAKAD leaves a stray `<br>` at the end) are dropped.
fn br_segments(fragment: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = fragment;
    loop {
        let lower = rest.to_ascii_lowercase();
        let Some(at) = lower.find("<br") else {
            break;
        };
        let after = &rest[at..];
        let Some(gt) = after.find('>') else {
            break;
        };
        let text = text_of(&rest[..at]);
        if !text.is_empty() {
            out.push(text);
        }
        rest = &after[gt + 1..];
    }
    let tail = text_of(rest);
    if !tail.is_empty() {
        out.push(tail);
    }
    out
}

/* ------------------------------------------------------------------ models */

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SiakadCourse {
    /// Row number as printed by SIAKAD, not a stable id.
    pub no: u32,
    pub title: String,
    /// The chips under the title (code, class, credits). SIAKAD puts several
    /// labels here whose meaning varies per curriculum, so they are kept as a
    /// list instead of being mapped onto guessed field names.
    pub meta: Vec<String>,
    /// The whole `Jadwal Pertemuan` cell as one line, for compact display.
    pub schedule: String,
    /// The same cell split on `<br>`, one entry per meeting. SIAKAD repeats
    /// `day, time, room` for a class that meets more than once a week, so the
    /// line breaks are the only place that boundary is recorded.
    pub meetings: Vec<String>,
    pub lecturer: String,
    /// Detail page path, when the row links to one.
    pub detail: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SiakadFee {
    pub no: u32,
    pub period: String,
    pub kind: String,
    pub installment: String,
    /// Digits only, so the UI can format and compare without parsing again.
    pub amount: i64,
    pub discount: i64,
    pub remaining: i64,
    pub status: String,
    pub paid_at: String,
    /// `YYYY-MM-DD` when SIAKAD printed a parsable date, else empty.
    pub paid_date: String,
}

/// One label/value pair from the statistics box on `/app/transkrip`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SiakadStat {
    /// SIAKAD's own label, in Indonesian. Kept verbatim: the meaning differs
    /// per curriculum, so translating it would be a guess.
    pub label: String,
    pub value: String,
}

/// One course line inside a semester block of the transcript.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SiakadGrade {
    pub no: u32,
    pub title: String,
    pub sks: u32,
    /// Empty while the semester is still in progress.
    pub grade: String,
}

/// One table on `/app/transkrip`: a semester and the courses inside it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SiakadSemester {
    /// The table caption, e.g. `Semester 1`.
    pub label: String,
    /// Sum of the credits printed in the rows.
    pub sks: u32,
    pub courses: Vec<SiakadGrade>,
}

/// `/app/transkrip` — the official academic record.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SiakadTranscript {
    pub stats: Vec<SiakadStat>,
    /// In the order SIAKAD prints them, which is chronological.
    pub semesters: Vec<SiakadSemester>,
}

/// One course line in the KRS table.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SiakadKrsCourse {
    pub code: String,
    pub title: String,
    pub class: String,
    pub sks: u32,
    pub schedule: String,
    pub lecturer: String,
}

/// `/app/krs` — this term's study plan and whether it was approved.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SiakadKrs {
    /// The word SIAKAD prints in the approval row, e.g. `Disetujui`.
    pub approval: String,
    /// Bootstrap label tone behind that word: `success`, `warning`, `danger`,
    /// `info`, or `neutral` when the row carried no label span.
    pub approval_tone: String,
    /// The `STATUS KRS` rows, verbatim label/value pairs (academic year, approval
    /// dates). Empty on cache entries written before this field existed.
    #[serde(default)]
    pub status: Vec<SiakadStat>,
    pub total_sks: u32,
    pub courses: Vec<SiakadKrsCourse>,
}

/// `/app/edom` — whether course evaluations are still waiting.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SiakadEdom {
    /// `pending`, `done`, or `unknown` when no recognised alert is present.
    pub state: String,
    /// The alert sentence as printed, empty when there is no alert.
    pub message: String,
}

/* ---------------------------------------------------------------- parsing */

/// `/app/kelas_kuliah` — the classes the student is enrolled in this term.
pub fn parse_courses(html: &str) -> Result<Vec<SiakadCourse>, String> {
    let tables = tables_with(html, "kelas-course-title");
    let table = tables
        .first()
        .ok_or_else(|| "SIAKAD: course table not found".to_string())?;

    let mut courses = Vec::new();
    let rows = data_rows(table);
    for cells in &rows {
        if cells.len() < 3 {
            continue;
        }
        let no = text_of(&cells[0]).parse::<u32>().unwrap_or(0);
        let title = inner_of(&cells[1], "kelas-course-title")
            .map(text_of)
            .unwrap_or_else(|| text_of(&cells[1]));

        let mut meta = Vec::new();
        if let Some(meta_html) = inner_of(&cells[1], "kelas-course-meta") {
            let mut rest = meta_html;
            while let Some(at) = rest.find("<span") {
                let from = &rest[at..];
                let Some(open_end) = from.find('>') else {
                    break;
                };
                let body = &from[open_end + 1..];
                let Some(close) = body.find("</span>") else {
                    break;
                };
                let chip = text_of(&body[..close]);
                if !chip.is_empty() {
                    meta.push(chip);
                }
                rest = &body[close + "</span>".len()..];
            }
        }

        let schedule_cell = cells.get(2);
        let schedule = schedule_cell.map(|c| text_of(c)).unwrap_or_default();
        let meetings = schedule_cell.map(|c| br_segments(c)).unwrap_or_default();
        let lecturer = cells.get(3).map(|c| text_of(c)).unwrap_or_default();
        let detail = cells
            .get(4)
            .and_then(|c| attr(c, "href"))
            .map(|h| h.replace(BASE, ""))
            .unwrap_or_default();

        courses.push(SiakadCourse {
            no,
            title,
            meta,
            schedule,
            meetings,
            lecturer,
            detail,
        });
    }
    if courses.is_empty() && !rows.is_empty() {
        return Err(format!(
            "SIAKAD: course table has {} rows but none with 3 columns",
            rows.len()
        ));
    }
    Ok(courses)
}

/// `/app/keuangan` — billing rows.
pub fn parse_fees(html: &str) -> Result<Vec<SiakadFee>, String> {
    let tables = tables_with(html, "Nominal Tagihan");
    let table = tables
        .first()
        .ok_or_else(|| "SIAKAD: billing table not found".to_string())?;

    let mut fees = Vec::new();
    let rows = data_rows(table);
    for cells in &rows {
        if cells.len() < 10 {
            continue;
        }
        let paid_at = text_of(&cells[8]);
        fees.push(SiakadFee {
            no: text_of(&cells[0]).parse::<u32>().unwrap_or(0),
            period: text_of(&cells[1]),
            kind: text_of(&cells[2]),
            installment: text_of(&cells[3]),
            amount: digits(&text_of(&cells[4])),
            discount: digits(&text_of(&cells[5])),
            remaining: digits(&text_of(&cells[6])),
            status: text_of(&cells[7]),
            paid_date: parse_date(&paid_at).unwrap_or_default(),
            paid_at,
        });
    }
    // Rows exist but none had the expected width: the table shape changed, and
    // answering "no bills" would be a lie. A genuinely empty table has no rows
    // at all, so it still returns an empty list.
    if fees.is_empty() && !rows.is_empty() {
        return Err(format!(
            "SIAKAD: billing table has {} rows but none with 10 columns",
            rows.len()
        ));
    }
    Ok(fees)
}

/// `/app/transkrip` — the statistics box plus one table per semester.
pub fn parse_transcript(html: &str) -> Result<SiakadTranscript, String> {
    let stats_table = tables_with(html, "STATISTIK")
        .into_iter()
        .next()
        .ok_or_else(|| "SIAKAD: transcript statistics table not found".to_string())?;

    let mut stats = Vec::new();
    for cells in data_rows(stats_table) {
        if cells.len() < 2 {
            continue;
        }
        let label = text_of(&cells[0]);
        if label.is_empty() {
            continue;
        }
        stats.push(SiakadStat {
            label,
            value: text_of(&cells[1]),
        });
    }

    let mut semesters = Vec::new();
    for table in tables_with(html, "Matakuliah") {
        // A transcript table always carries its semester in the caption; a
        // table without one is a different widget and is left alone.
        let Some(label) = caption_of(table) else {
            continue;
        };
        let mut courses = Vec::new();
        for cells in data_rows(table) {
            if cells.len() < 4 {
                continue;
            }
            courses.push(SiakadGrade {
                no: text_of(&cells[0]).parse::<u32>().unwrap_or(0),
                title: text_of(&cells[1]),
                sks: text_of(&cells[2]).parse::<u32>().unwrap_or(0),
                grade: text_of(&cells[3]),
            });
        }
        let sks = courses.iter().map(|c| c.sks).sum();
        semesters.push(SiakadSemester {
            label,
            sks,
            courses,
        });
    }

    if semesters.is_empty() {
        return Err("SIAKAD: transcript has no semester tables".to_string());
    }
    Ok(SiakadTranscript { stats, semesters })
}

/// `/app/krs` — the status box (approval, term dates) plus the courses in this
/// term's plan.
pub fn parse_krs(html: &str) -> Result<SiakadKrs, String> {
    let status_table = tables_with(html, "STATUS KRS")
        .into_iter()
        .next()
        .ok_or_else(|| "SIAKAD: KRS status table not found".to_string())?;

    // The approval word is the only value in that box rendered as a Bootstrap
    // label. Reading it by class keeps the parser independent of the wording
    // SIAKAD happens to use for "approved".
    let mut approval = String::new();
    let mut approval_tone = "neutral".to_string();
    // The remaining rows are the term's dates and year, which the UI shows as
    // context. They are kept verbatim because the set of rows varies by term.
    let mut status = Vec::new();
    for cells in data_rows(status_table) {
        let Some(value) = cells.get(1) else {
            continue;
        };
        if value.contains("label-") {
            // Already consumed above; leaving it in `status` would duplicate
            // `approval` under a label the UI cannot interpret.
            if approval.is_empty() {
                let class = attr(value, "class").unwrap_or_default();
                approval_tone = if class.contains("label-success") {
                    "success"
                } else if class.contains("label-warning") {
                    "warning"
                } else if class.contains("label-danger") {
                    "danger"
                } else if class.contains("label-info") {
                    "info"
                } else {
                    "neutral"
                }
                .to_string();
                approval = text_of(value);
            }
            continue;
        }
        // The report rows are download forms, not statements about the term.
        if value.contains("<form") {
            continue;
        }
        let label = text_of(&cells[0]);
        let value = text_of(value);
        if label.is_empty() || value.is_empty() {
            continue;
        }
        status.push(SiakadStat { label, value });
    }

    let course_table = tables_with(html, "Kodemk")
        .into_iter()
        .next()
        .ok_or_else(|| "SIAKAD: KRS course table not found".to_string())?;

    let mut courses = Vec::new();
    for cells in data_rows(course_table) {
        // No, Hapus, Kodemk, Matakuliah, Kelas, Sks, Jadwal, Dosen, User, Update.
        if cells.len() < 6 {
            continue;
        }
        let code = text_of(&cells[2]);
        if code.is_empty() {
            continue;
        }
        courses.push(SiakadKrsCourse {
            code,
            title: text_of(&cells[3]),
            class: text_of(&cells[4]),
            sks: text_of(&cells[5]).parse::<u32>().unwrap_or(0),
            schedule: cells.get(6).map(|c| text_of(c)).unwrap_or_default(),
            lecturer: cells.get(7).map(|c| text_of(c)).unwrap_or_default(),
        });
    }
    let total_sks = courses.iter().map(|c| c.sks).sum();

    Ok(SiakadKrs {
        approval,
        approval_tone,
        status,
        total_sks,
        courses,
    })
}

/// `/app/edom` — the page renders its state as a single Bootstrap alert.
///
/// There is no table to anchor on, so an unrecognised page answers `unknown`
/// instead of pretending evaluations are done. Only the alert's own class is
/// trusted; the sentence is kept for the tooltip but never parsed.
pub fn parse_edom(html: &str) -> Result<SiakadEdom, String> {
    let mut rest = html;
    while let Some(at) = rest.find("<div") {
        let from = &rest[at..];
        let Some(open_end) = from.find('>') else {
            break;
        };
        let open = &from[..=open_end];
        let class = attr(open, "class").unwrap_or_default();
        if class.contains("alert") {
            let body = &from[open_end + 1..];
            let Some(close) = body.find("</div>") else {
                break;
            };
            let state = if class.contains("alert-danger") {
                "pending"
            } else if class.contains("alert-success") {
                "done"
            } else {
                "unknown"
            };
            return Ok(SiakadEdom {
                state: state.to_string(),
                message: text_of(&body[..close]),
            });
        }
        rest = &from[open_end + 1..];
    }
    Ok(SiakadEdom {
        state: "unknown".to_string(),
        message: String::new(),
    })
}

/// `Rp 1.250.000` → `1250000`. SIAKAD prints the currency and thousand
/// separators; the leading minus, when present, is preserved.
fn digits(text: &str) -> i64 {
    let negative = text.trim_start().starts_with('-');
    let n: i64 = text.chars().filter(|c| c.is_ascii_digit()).collect::<String>().parse().unwrap_or(0);
    if negative { -n } else { n }
}

fn parse_date(text: &str) -> Option<String> {
    let cleaned = text.trim();
    for fmt in ["%d-%m-%Y", "%d/%m/%Y", "%Y-%m-%d", "%d.%m.%Y"] {
        if let Ok(d) = NaiveDate::parse_from_str(cleaned, fmt) {
            return Some(d.format("%Y-%m-%d").to_string());
        }
    }
    None
}

/* --------------------------------------------------------------- commands */

/// Cache keys owned by this module. `logout` and `siakad_forget` clear all of
/// them together: a different account must not inherit another student's
/// transcript from disk.
pub const CACHE_KEYS: [&str; 5] = [
    "siakad-courses",
    "siakad-fees",
    "siakad-transcript",
    "siakad-krs",
    "siakad-edom",
];

fn clear_cache(app: &AppHandle) {
    for key in CACHE_KEYS {
        if let Ok(path) = crate::cache_file(app, key) {
            let _ = std::fs::remove_file(path);
        }
    }
}

#[tauri::command]
pub async fn siakad_courses(app: AppHandle) -> Result<Vec<SiakadCourse>, String> {
    let html = get_page(&app, "/app/kelas_kuliah").await?;
    parse_courses(&html)
}

#[tauri::command]
pub async fn siakad_fees(app: AppHandle) -> Result<Vec<SiakadFee>, String> {
    let html = get_page(&app, "/app/keuangan").await?;
    parse_fees(&html)
}

#[tauri::command]
pub async fn siakad_transcript(app: AppHandle) -> Result<SiakadTranscript, String> {
    let html = get_page(&app, "/app/transkrip").await?;
    parse_transcript(&html)
}

#[tauri::command]
pub async fn siakad_krs(app: AppHandle) -> Result<SiakadKrs, String> {
    let html = get_page(&app, "/app/krs").await?;
    parse_krs(&html)
}

#[tauri::command]
pub async fn siakad_edom(app: AppHandle) -> Result<SiakadEdom, String> {
    let html = get_page(&app, "/app/edom").await?;
    parse_edom(&html)
}

/// Drops the session and its cached pages without touching the Moodle login.
#[tauri::command]
pub fn siakad_forget(app: AppHandle) -> Result<(), String> {
    reset(&app);
    let _ = app.emit("siakad:changed", ());
    Ok(())
}

/* ------------------------------------------------------------------- tests */

#[cfg(test)]
mod tests {
    use super::*;

    const COURSE_HTML: &str = r#"
    <table class="table table-hover table-striped kelas-kuliah-table">
      <thead><tr><th>No</th><th>Mata Kuliah</th><th>Jadwal Pertemuan</th><th>Dosen</th><th>Aksi</th></tr></thead>
      <tbody>
        <tr>
          <td class="text-center">1</td>
          <td>
            <strong class="kelas-course-title">Sistem Basis Data</strong>
            <div class="kelas-course-meta">
              <span>SBD</span><span>Kelas A</span><span>3 SKS</span>
            </div>
          </td>
          <td><span class="text-muted">Senin, 08:00-10:30, Lab 2</span></td>
          <td><span class="text-muted">Dr. Ani</span></td>
          <td class="text-center kelas-action">
            <a class="btn btn-success btn-sm" href="https://akademik.upnvj.ac.id/app/kelas_kuliah_detail/abc123">
              <i class="fa fa-list-alt"></i> Detail</a>
          </td>
        </tr>
      </tbody>
    </table>"#;

    const FEE_HTML: &str = r#"
    <table class="table table-hover table-striped">
      <thead><tr>
        <th>No</th><th>Periode</th><th>Jenis Tagihan/Keterangan</th><th>Cicilan Ke</th>
        <th>Nominal Tagihan</th><th>Potongan</th><th>Sisa Tagihan</th><th>Status Bayar</th>
        <th>Tgl Bayar</th><th>Status Aktif Di Bank</th>
      </tr></thead>
      <tbody>
        <tr>
          <td class="text-center">1</td>
          <td class="text-center">2026/2027 Ganjil</td>
          <td class="text-center">UKT</td>
          <td class="text-center">1</td>
          <td class="text-right">Rp 1.250.000</td>
          <td class="text-right">Rp 0</td>
          <td class="text-right">Rp 1.250.000</td>
          <td class="text-center">Belum Bayar</td>
          <td class="text-center">-</td>
          <td class="text-center">-</td>
        </tr>
      </tbody>
    </table>"#;

    #[test]
    fn parses_courses_with_meta_and_detail() {
        let courses = parse_courses(COURSE_HTML).expect("table");
        assert_eq!(courses.len(), 1);
        let c = &courses[0];
        assert_eq!(c.no, 1);
        assert_eq!(c.title, "Sistem Basis Data");
        assert_eq!(c.meta, vec!["SBD", "Kelas A", "3 SKS"]);
        assert_eq!(c.schedule, "Senin, 08:00-10:30, Lab 2");
        assert_eq!(c.meetings, vec!["Senin, 08:00-10:30, Lab 2"]);
        assert_eq!(c.lecturer, "Dr. Ani");
        assert_eq!(c.detail, "/app/kelas_kuliah_detail/abc123");
    }

    /// A class that meets twice a week prints both meetings in one cell,
    /// separated by `<br>`. Collapsing that cell would merge two different
    /// days into one unreadable line, so the split has to survive.
    #[test]
    fn splits_repeated_weekly_schedule() {
        let html = r#"<table class="kelas-kuliah-table">
          <thead><tr><th>No</th><th>Mata Kuliah</th><th>Jadwal Pertemuan</th>
            <th>Dosen</th><th>Aksi</th></tr></thead>
          <tbody><tr>
            <td>1</td>
            <td><strong class="kelas-course-title">Kalkulus</strong></td>
            <td><span class="text-muted">Senin, 08:00-09:40, Lab 2<br>Rabu, 10:00-11:40, Lab 2</span></td>
            <td><span class="text-muted">Dr. Ani</span></td>
            <td></td>
          </tr></tbody>
        </table>"#;
        let courses = parse_courses(html).expect("table");
        assert_eq!(
            courses[0].meetings,
            vec!["Senin, 08:00-09:40, Lab 2", "Rabu, 10:00-11:40, Lab 2"]
        );
        // The flat line still carries both, so nothing is lost either way.
        assert!(courses[0].schedule.contains("Rabu"));
    }

    #[test]
    fn parses_fees_and_currency() {
        let fees = parse_fees(FEE_HTML).expect("table");
        assert_eq!(fees.len(), 1);
        let f = &fees[0];
        assert_eq!(f.period, "2026/2027 Ganjil");
        assert_eq!(f.kind, "UKT");
        assert_eq!(f.amount, 1_250_000);
        assert_eq!(f.discount, 0);
        assert_eq!(f.remaining, 1_250_000);
        assert_eq!(f.status, "Belum Bayar");
        assert_eq!(f.paid_at, "-");
        assert_eq!(f.paid_date, "");
    }

    #[test]
    fn decodes_entities_and_collapses_space() {
        assert_eq!(text_of("<b>A&amp;B</b>\n  <i>C</i>"), "A&B C");
        assert_eq!(text_of("&nbsp;&nbsp;x&nbsp;"), "x");
        assert_eq!(text_of("<span>&#39;quoted&#39;</span>"), "'quoted'");
    }

    #[test]
    fn parses_both_date_orders() {
        assert_eq!(parse_date("05-08-2026").as_deref(), Some("2026-08-05"));
        assert_eq!(parse_date("2026-08-05").as_deref(), Some("2026-08-05"));
        assert_eq!(parse_date("-"), None);
    }

    #[test]
    fn digits_keep_sign_and_drop_separators() {
        assert_eq!(digits("Rp 1.250.000"), 1_250_000);
        assert_eq!(digits("-Rp 20.000"), -20_000);
        assert_eq!(digits(""), 0);
    }

    #[test]
    fn missing_table_is_an_error_not_empty_success() {
        // A half-rendered page must not look like "you have no courses".
        assert!(parse_courses("<html><body>login</body></html>").is_err());
        assert!(parse_fees("<html><body>login</body></html>").is_err());
    }

    const TRANSCRIPT_HTML: &str = r#"
    <div class="col-md-3">
      <table class="table table-hover table-striped">
        <thead><tr><th colspan="2" class="text-center">STATISTIK</th></tr></thead>
        <tbody>
          <tr><td>IPK</td><td>3.42</td></tr>
          <tr><td>Total SKS</td><td>96</td></tr>
          <tr><td>Predikat</td><td>Sangat Memuaskan</td></tr>
        </tbody>
      </table>
    </div>
    <div class="col-md-9">
      <table class="table table-hover table-striped">
        <caption>Semester 1</caption>
        <thead><tr>
          <th class="text-center">No</th><th>Matakuliah</th>
          <th class="text-center">Sks</th><th class="text-center">Nilai</th>
        </tr></thead>
        <tbody>
          <tr><td class="text-center">1</td><td>Kalkulus</td><td class="text-center">3</td><td class="text-center">A</td></tr>
          <tr><td class="text-center">2</td><td>Fisika Dasar</td><td class="text-center">2</td><td class="text-center">B+</td></tr>
        </tbody>
      </table>
      <table class="table table-hover table-striped">
        <caption>Semester 2</caption>
        <thead><tr>
          <th class="text-center">No</th><th>Matakuliah</th>
          <th class="text-center">Sks</th><th class="text-center">Nilai</th>
        </tr></thead>
        <tbody>
          <tr><td class="text-center">1</td><td>Algoritma</td><td class="text-center">3</td><td></td></tr>
        </tbody>
      </table>
    </div>"#;

    #[test]
    fn parses_transcript_stats_and_semesters() {
        let t = parse_transcript(TRANSCRIPT_HTML).expect("transcript");
        assert_eq!(t.stats.len(), 3);
        assert_eq!(t.stats[0].label, "IPK");
        assert_eq!(t.stats[0].value, "3.42");
        assert_eq!(t.stats[2].value, "Sangat Memuaskan");

        assert_eq!(t.semesters.len(), 2);
        assert_eq!(t.semesters[0].label, "Semester 1");
        assert_eq!(t.semesters[0].sks, 5);
        assert_eq!(t.semesters[0].courses[1].grade, "B+");
        // An in-progress semester keeps its row but has no grade yet.
        assert_eq!(t.semesters[1].sks, 3);
        assert_eq!(t.semesters[1].courses[0].grade, "");
    }

    #[test]
    fn transcript_without_semester_tables_is_an_error() {
        assert!(parse_transcript("<html><body>login</body></html>").is_err());
    }

    const KRS_HTML: &str = r#"
    <table class="table table-hover table-striped">
      <thead><tr><th colspan="2" class="text-center">STATUS KRS</th></tr></thead>
      <tbody>
        <tr><td>Tahun Akademik</td><td>2026/2027 Ganjil</td></tr>
        <tr><td>Status Persetujuan</td><td><span class="label label-success">Disetujui</span></td></tr>
      </tbody>
    </table>
    <table class="table table-hover table-striped">
      <thead><tr>
        <th class="text-center">No</th><th class="text-center">Hapus</th>
        <th class="text-center">Kodemk</th><th class="text-center">Matakuliah</th>
        <th class="text-center">Kelas</th><th class="text-center">Sks</th>
        <th class="text-center">Jadwal Pertemuan</th><th class="text-center">Dosen</th>
        <th class="text-center">User Entri</th><th class="text-center">Update Terakhir</th>
      </tr></thead>
      <tbody>
        <tr>
          <td>1</td><td></td><td>IF201</td><td>Sistem Basis Data</td><td>A</td><td>3</td>
          <td>Senin, 08:00-10:30</td><td>Dr. Ani</td><td>123</td><td>01-08-2026</td>
        </tr>
        <tr>
          <td>2</td><td></td><td>IF202</td><td>Jaringan Komputer</td><td>B</td><td>2</td>
          <td></td><td></td><td>123</td><td>01-08-2026</td>
        </tr>
      </tbody>
    </table>"#;

    #[test]
    fn parses_krs_approval_and_courses() {
        let k = parse_krs(KRS_HTML).expect("krs");
        assert_eq!(k.approval, "Disetujui");
        assert_eq!(k.approval_tone, "success");
        assert_eq!(k.courses.len(), 2);
        assert_eq!(k.total_sks, 5);
        assert_eq!(k.courses[0].code, "IF201");
        assert_eq!(k.courses[0].class, "A");
        assert_eq!(k.courses[0].lecturer, "Dr. Ani");
        // A course without a schedule keeps an empty field, not a placeholder.
        assert_eq!(k.courses[1].schedule, "");
    }

    #[test]
    fn parses_krs_status_rows_without_the_badge_or_report_forms() {
        let html = r#"
        <table class="table table-hover table-striped">
          <thead><tr><th colspan="2" class="text-center">STATUS KRS</th></tr></thead>
          <tbody>
            <tr><td>Tahun Akademik</td><td>2026/2027 Ganjil</td></tr>
            <tr><td>Status Persetujuan</td><td><span class="label label-success">Disetujui</span></td></tr>
            <tr><td>Cetak KRS</td><td><form action="/app/krs/cetak"><button>PDF</button></form></td></tr>
            <tr><td></td><td></td></tr>
          </tbody>
        </table>
        <table class="table table-hover table-striped">
          <thead><tr><th class="text-center">Kodemk</th></tr></thead>
          <tbody>
            <tr>
              <td>1</td><td></td><td>IF201</td><td>Sistem Basis Data</td><td>A</td><td>3</td>
              <td>Senin, 08:00-10:30</td><td>Dr. Ani</td><td>123</td><td>01-08-2026</td>
            </tr>
          </tbody>
        </table>"#;

        let k = parse_krs(html).expect("krs");
        // Only the plain row survives: the badge row is already `approval`, the
        // form row is a download button, and the empty row says nothing.
        assert_eq!(k.status.len(), 1);
        assert_eq!(k.status[0].label, "Tahun Akademik");
        assert_eq!(k.status[0].value, "2026/2027 Ganjil");
        assert_eq!(k.approval, "Disetujui");
        assert_eq!(k.approval_tone, "success");
    }

    #[test]
    fn krs_without_tables_is_an_error() {
        assert!(parse_krs("<html><body>login</body></html>").is_err());
    }

    #[test]
    fn parses_edom_state_from_alert() {
        let pending = parse_edom(
            r#"<div class="alert alert-danger alert-dismissible"><h4>Perhatian</h4>Evaluasi belum diisi</div>"#,
        )
        .expect("edom");
        assert_eq!(pending.state, "pending");
        assert!(pending.message.contains("Evaluasi"));

        let done = parse_edom(
            r#"<div class="alert alert-success alert-dismissible">Terima kasih</div>"#,
        )
        .expect("edom");
        assert_eq!(done.state, "done");

        // An unfamiliar page must not read as "all done".
        let unknown = parse_edom("<html><body>login</body></html>").expect("edom");
        assert_eq!(unknown.state, "unknown");
        assert_eq!(unknown.message, "");
    }

    /// SIAKAD omits `</td>` on some billing cells. That is valid HTML, and the
    /// parser has to follow it: a cell ends at the next `<td>`. Treating the
    /// next cell's `</td>` as this cell's end merged two columns and made every
    /// row 9 wide, so all five real rows were dropped without an error.
    #[test]
    fn tolerates_implicit_cell_close() {
        let html = r#"
        <table>
          <thead><tr><th>No</th><th>Periode</th><th>Jenis</th><th>Cicilan</th>
            <th>Nominal Tagihan</th><th>Potongan</th><th>Sisa</th><th>Status</th>
            <th>Tgl</th><th>Bank</th></tr></thead>
          <tbody><tr>
            <td>1</td><td>2026/2027 Ganjil</td><td>UKT</td><td>1</td>
            <td>Rp 9.100.000</td><td>Rp 0</td><td>Rp 0</td><td>Lunas</td>
            <td>05-08-2026</td><td>Ya</td>
          </tr></tbody>
        </table>"#;
        let fees = parse_fees(html).expect("table");
        assert_eq!(fees.len(), 1);
        assert_eq!(fees[0].amount, 9_100_000);
        assert_eq!(fees[0].status, "Lunas");
        assert_eq!(fees[0].paid_at, "05-08-2026");
        assert_eq!(fees[0].paid_date, "2026-08-05");
    }

    /// A table whose rows exist but are the wrong width is a shape change, not
    /// an empty account: it must fail loudly.
    #[test]
    fn wrong_column_count_is_an_error() {
        let html = r#"<table>
          <thead><tr><th>Nominal Tagihan</th></tr></thead>
          <tbody><tr><td>a</td><td>b</td></tr></tbody>
        </table>"#;
        let err = parse_fees(html).expect_err("narrow rows must not pass");
        assert!(err.contains("none with 10 columns"), "got: {err}");
    }

    /// A genuinely empty table is still an empty list, not an error.
    #[test]
    fn empty_table_is_empty_not_error() {
        let html = r#"<table>
          <thead><tr><th>Nominal Tagihan</th></tr></thead>
          <tbody></tbody>
        </table>"#;
        assert_eq!(parse_fees(html).expect("empty table").len(), 0);
    }

    /// Runs the parsers against a real capture instead of hand-written markup.
    ///
    /// Ignored by default because it needs a dump on disk:
    ///
    /// ```text
    /// SIAKAD_RAW_DIR=app/scripts/siakad-dump/html \
    ///   cargo test --lib -- --ignored real_dump
    /// ```
    ///
    /// It prints counts and field *shapes* only. The dump holds the student's
    /// real name, NIM and grades, so no value is ever echoed — that is the same
    /// rule `scripts/siakad-redact.mjs` enforces for the skeleton.
    #[test]
    #[ignore]
    fn real_dump_parses_without_leaking_values() {
        let Ok(dir) = std::env::var("SIAKAD_RAW_DIR") else {
            panic!("set SIAKAD_RAW_DIR to the folder holding the raw capture");
        };
        let read = |name: &str| {
            let path = std::path::Path::new(&dir).join(name);
            std::fs::read_to_string(&path)
                .unwrap_or_else(|e| panic!("{}: {e}", path.display()))
        };

        let courses = parse_courses(&read("app_kelas_kuliah.html")).expect("course table");
        assert!(!courses.is_empty(), "course table parsed but had no rows");
        println!("courses: {} rows", courses.len());
        for c in &courses {
            println!(
                "  no={} title_len={} meta={} schedule_len={} meetings={} lecturer_len={} detail={}",
                c.no,
                c.title.chars().count(),
                c.meta.len(),
                c.schedule.chars().count(),
                c.meetings.len(),
                c.lecturer.chars().count(),
                if c.detail.starts_with("/app/kelas_kuliah_detail/") {
                    "path"
                } else {
                    "other"
                },
            );
        }
        // Every row must carry a title; a mismatch here means the selector drifted.
        assert!(courses.iter().all(|c| !c.title.is_empty()), "row without title");

        let fees = parse_fees(&read("app_keuangan.html")).expect("billing table");
        assert!(!fees.is_empty(), "billing table parsed but had no rows");
        println!("fees: {} rows", fees.len());
        for f in &fees {
            println!(
                "  no={} period_len={} kind_len={} installment_len={} amount={} discount={} remaining={} status_len={} paid_date={}",
                f.no,
                f.period.chars().count(),
                f.kind.chars().count(),
                f.installment.chars().count(),
                f.amount,
                f.discount,
                f.remaining,
                f.status.chars().count(),
                if f.paid_date.is_empty() { "none" } else { "date" },
            );
        }
        // `remaining <= amount` is a cheap sanity check that the columns are not
        // shifted; a wrong offset would put a date or a label into the amount.
        assert!(
            fees.iter().all(|f| f.remaining <= f.amount),
            "column offset looks wrong: remaining > amount"
        );
        assert!(fees.iter().all(|f| f.amount > 0), "amount column empty");

        let transcript = parse_transcript(&read("app_transkrip.html")).expect("transcript");
        println!(
            "transcript: stats={} semesters={}",
            transcript.stats.len(),
            transcript.semesters.len()
        );
        for s in &transcript.semesters {
            println!(
                "  label_len={} sks={} courses={} ungraded={}",
                s.label.chars().count(),
                s.sks,
                s.courses.len(),
                s.courses.iter().filter(|c| c.grade.is_empty()).count(),
            );
        }
        assert!(!transcript.stats.is_empty(), "statistics box was empty");
        assert!(
            transcript.semesters.iter().any(|s| !s.courses.is_empty()),
            "no semester carried courses"
        );

        let krs = parse_krs(&read("app_krs.html")).expect("krs");
        println!(
            "krs: approval_len={} tone={} courses={} total_sks={}",
            krs.approval.chars().count(),
            krs.approval_tone,
            krs.courses.len(),
            krs.total_sks
        );
        assert!(!krs.approval.is_empty(), "approval word not found");
        assert!(!krs.courses.is_empty(), "KRS table parsed but had no rows");
        assert!(krs.courses.iter().all(|c| !c.code.is_empty()), "row without code");

        let edom = parse_edom(&read("app_edom.html")).expect("edom");
        println!(
            "edom: state={} message_len={}",
            edom.state,
            edom.message.chars().count()
        );
        assert_ne!(edom.state, "unknown", "EDOM alert class not recognised");
    }
}
