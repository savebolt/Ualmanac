//! Mobile-only platform glue.
//!
//! Desktop logs in through a second webview window: it drives the Moodle login
//! page, reads the session cookie and calls `launch.php` itself. That cannot
//! work on a phone — Google refuses OAuth inside an embedded webview, and the
//! webview cookie API is desktop-only — so the flow moves to the system
//! browser:
//!
//! ```text
//! open_login -> browser -> OneUPNVJ SSO -> launch.php
//!            -> leads-upnvj://token=<base64> -> complete_login
//! ```
//!
//! The app only needs to remember the passport it sent. The first segment of
//! the reply is `md5(SITE + passport)`, which proves the deep link belongs to
//! the handshake this process started rather than to a forged intent.
//!
//! The file half lives here too. Android has no path the app may hand to
//! another app: a picked file arrives as `content://…` and a shared file has
//! to leave as one, minted by the `FileProvider` declared in the manifest.
//! Both directions cross into Java, so `jni` is used directly.

use std::path::Path;

use jni::objects::JObject;
use jni::JavaVM;
use md5::{Digest, Md5};
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

use crate::{
    make_passport, parse_token_redirect, store_token, AppState, MOBILE_SERVICE, SITE, URL_SCHEME,
};

/// Authority of the `FileProvider` declared in the Android manifest
/// (`android:authorities="${applicationId}.fileprovider"`). Hardcoded beside
/// `SITE` for the same reason: it is a build constant, not a runtime lookup.
const FILE_PROVIDER_AUTHORITY: &str = "id.ac.upnvj.leads.app.fileprovider";

/// `Intent.FLAG_GRANT_READ_URI_PERMISSION` — lets the receiving app read the
/// `content://` URI even though it has no storage permission of its own.
const FLAG_GRANT_READ_URI_PERMISSION: i32 = 0x0000_0001;
/// `Intent.FLAG_ACTIVITY_NEW_TASK` — required when starting an activity from
/// the application context rather than from an activity.
const FLAG_ACTIVITY_NEW_TASK: i32 = 0x1000_0000;
/// Bytes per `InputStream.read` round trip when copying a picked file.
const COPY_CHUNK: i32 = 64 * 1024;

/// A handshake older than this is treated as dead. Moodle's own app uses the
/// same order of magnitude: long enough to finish an SSO round trip by hand,
/// short enough that an abandoned attempt cannot answer a login started days
/// later.
const PASSPORT_TTL: std::time::Duration = std::time::Duration::from_secs(15 * 60);

/// File the in-flight passport is kept in, inside the account-scoped data dir.
const PASSPORT_FILE: &str = "mobile-login.json";

#[derive(serde::Serialize, serde::Deserialize)]
struct PendingLogin {
    passport: String,
    /// Unix seconds. Wall clock, not an `Instant`, because the file outlives
    /// the process it was written in.
    started: u64,
}

fn passport_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(crate::app_dir(app)?.join(PASSPORT_FILE))
}

/// Records the passport on disk.
///
/// In memory was not enough. The browser brings the phone's other work to the
/// front, and Android is free to kill this process behind it — the common case
/// on a phone, not an edge case. The deep link then starts a cold process whose
/// `passport` is empty, so `complete_login` answered `no_login_in_progress`
/// after a login the user had already finished in the browser. Persisting it
/// lets that cold start verify the reply like any other.
fn save_passport(app: &tauri::AppHandle, passport: &str) -> Result<(), String> {
    let pending = PendingLogin {
        passport: passport.to_string(),
        started: now_secs(),
    };
    let path = passport_path(app)?;
    let body = serde_json::to_string(&pending).map_err(|e| format!("passport: {e}"))?;
    std::fs::write(&path, body).map_err(|e| format!("could not write {}: {e}", path.display()))
}

/// The passport still inside its TTL, or `None`. Expired and unreadable files
/// are removed on the way out; neither is worth an error to the caller.
fn load_passport(app: &tauri::AppHandle) -> Option<String> {
    let path = passport_path(app).ok()?;
    let body = std::fs::read_to_string(&path).ok()?;
    let Ok(pending) = serde_json::from_str::<PendingLogin>(&body) else {
        let _ = std::fs::remove_file(&path);
        return None;
    };
    // The clock comparison lives in `crate::passport_is_live` so it can be
    // tested: this module is compiled only for Android, and `cargo test` on the
    // host never sees it.
    if !crate::passport_is_live(pending.started, now_secs(), PASSPORT_TTL.as_secs()) {
        let _ = std::fs::remove_file(&path);
        return None;
    }
    Some(pending.passport)
}

fn clear_passport(app: &tauri::AppHandle) {
    *app.state::<AppState>().passport.lock().unwrap() = None;
    if let Ok(path) = passport_path(app) {
        let _ = std::fs::remove_file(path);
    }
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// The URL the browser is sent to.
///
/// `launch.php` is Moodle's documented mobile-app entry point, and it is the
/// only URL that can do both jobs:
///
/// | Browser state | `launch.php` answers |
/// |---|---|
/// | no Moodle session | "Plugin not enabled or configured." on this site |
/// | session present | `302` to `leads-upnvj://token=…` |
///
/// The no-session case is not a bug in this app. Moodle 3.11's `launch.php`
/// refuses to start a browser SSO flow unless the browser already holds a
/// session (`empty($SESSION->justloggedin)` plus `typeoflogin` not set to a
/// browser mode), and `leads.upnvj.ac.id` runs `typeoflogin = app`. Every
/// workaround that would avoid the error was checked against the live site and
/// rejected:
///
/// | Attempt | Why it fails |
/// |---|---|
/// | `login/index.php?wantsurl=…` | 3.11 only reads `wantsurl` when `BEHAT_SITE_RUNNING` is set |
/// | `launch.php?oauthsso=2` | Moodle builds that `wantsurl` with `&amp;`, so the reply carries `amp;passport` |
///
/// So the browser session is the precondition, and the app cannot create one
/// without the user signing in. See `open_login` for what the UI does instead.
pub(crate) fn launch_url(app: &tauri::AppHandle) -> Result<String, String> {
    // Reuse the in-flight passport instead of minting a second one. The user
    // lands in the browser, comes back, presses Login again; the first
    // `launch.php` may already sit in that tab's history, and whichever reply
    // arrives has to verify against the same passport.
    let passport = match load_passport(app) {
        Some(passport) => passport,
        None => {
            let passport = make_passport();
            save_passport(app, &passport)?;
            passport
        }
    };
    *app.state::<AppState>().passport.lock().unwrap() = Some(passport.clone());

    Ok(format!(
        "{SITE}/admin/tool/mobile/launch.php?service={MOBILE_SERVICE}&passport={passport}&urlscheme={URL_SCHEME}"
    ))
}

/// The URL the browser is sent to on the first press.
///
/// The site's login page, not `launch.php`. Moodle 3.11's `launch.php` refuses
/// to hand out a token to a browser that holds no Moodle session (see
/// `launch_url`), so the first thing the user needs is the page that lets them
/// create one — with the phone's own Google account, through OneUPNVJ.
///
/// | Attempt | Why it is not used instead |
/// |---|---|
/// | `launch.php` first | "Plugin not enabled or configured." on a cold browser |
/// | `login/index.php?wantsurl=…` | 3.11 reads `wantsurl` only when `BEHAT_SITE_RUNNING` is set |
/// | `launch.php?oauthsso=2` | Moodle builds that `wantsurl` with `&amp;`, so the reply carries `amp;passport` |
fn login_page_url() -> String {
    format!("{SITE}/login/index.php")
}

/// Starts the browser handshake. Returns as soon as the browser is open; the
/// token arrives later through `complete_login`.
///
/// Why the system browser and not a WebView inside the app: on Android, Tauri
/// cannot build a second webview window. tao's `Window::new` answers
/// `WebviewWindowBuilder::new` by calling `startActivity` for a separate
/// Activity, and `MainActivity` is declared `launchMode="singleTask"`, so that
/// request lands back in the Activity already running. The only other path is
/// `NoAvailableActivity`, because the app declares exactly one activity. A
/// custom-scheme redirect into a WebView is unreliable for the same reason, so
/// owning the WebView would not have made the reply easier to read either.
///
/// Two steps, both driving the same browser session: sign in here, then let
/// `open_token_request` ask `launch.php` for the token once a session exists.
pub(crate) fn open_login(app: &tauri::AppHandle) -> Result<(), String> {
    open_in_browser(app, login_page_url())
}

/// Second step: asks `launch.php` for the token, now that the browser has a
/// session. On success Moodle answers with a `302` to `leads-upnvj://token=…`,
/// which Android routes back into the app as a deep link.
///
/// Safe to call when no session exists: Moodle renders its error page, which is
/// the same page the user was already looking at, and nothing is consumed.
pub(crate) fn open_token_request(app: &tauri::AppHandle) -> Result<(), String> {
    let url = launch_url(app)?;

    let opened = open_in_browser(app, url);

    if opened.is_err() {
        // Do not leave a passport around for a handshake that never started.
        clear_passport(app);
    }
    opened
}

/// Hands one URL to the system browser.
///
/// `&` is literal here: the string goes to the browser as a URL, not into HTML,
/// so there is no `&amp;` problem like the desktop flow.
fn open_in_browser(app: &tauri::AppHandle, url: String) -> Result<(), String> {
    app.opener()
        .open_url(url, None::<String>)
        .map_err(|e| format!("could not open the browser: {e}"))
}

/// `md5(wwwroot . passport)` — the site id Moodle puts at the front of the
/// payload. Matches `$siteid = md5($CFG->wwwroot . $passport)` in launch.php.
fn site_id(passport: &str) -> String {
    let mut hasher = Md5::new();
    hasher.update(SITE.as_bytes());
    hasher.update(passport.as_bytes());
    format!("{:x}", hasher.finalize())
}

/// Handles the `leads-upnvj://token=…` deep link.
pub(crate) fn complete_login(app: &tauri::AppHandle, url: &str) -> Result<(), String> {
    let (received_site, token) =
        parse_token_redirect(url).ok_or_else(|| "malformed_login_link".to_string())?;

    // Disk first: a cold start after the browser killed this process only has
    // the file. Only taken once the site id has matched, so a forged link
    // cannot consume a real handshake.
    let pending = app
        .state::<AppState>()
        .passport
        .lock()
        .unwrap()
        .clone()
        .or_else(|| load_passport(app))
        .ok_or_else(|| "no_login_in_progress".to_string())?;

    if site_id(&pending) != received_site {
        return Err("login_passport_mismatch".to_string());
    }
    clear_passport(app);

    store_token(app, &token)
}

/* --------------------------------------------------------- files: shared */

/// Opens a downloaded file with whatever app claims it, falling back to the
/// share sheet.
///
/// Route: `jni` against the JavaVM/Context that tao published through
/// `ndk_context` in `WryActivity.onCreate`. The three candidates were:
///
/// - `WebviewWindow::with_webview` hands over the *activity*, so no
///   `FLAG_ACTIVITY_NEW_TASK` is needed — but it must run on the main thread,
///   and `open_path` is an async command body on the IPC thread, so every
///   share would need a channel round trip to the event loop.
/// - `tauri-plugin-fs` can *read* a `content://` URI from Rust, but it cannot
///   mint one nor start an intent, so it cannot replace JNI here.
/// - `ndk_context` gives the application context, which starts activities as
///   long as the intent carries `FLAG_ACTIVITY_NEW_TASK`. No round trip, and
///   the plugin does not have to be registered for a command that does not need
///   its permission set.
///
/// The file must live under a root declared in `res/xml/file_paths.xml` —
/// `<cache-path path=".">` and `<external-path path=".">` — otherwise
/// `getUriForFile` throws `IllegalArgumentException`. `download_file` and
/// `save_text_file` already write into the cache dir on mobile.
pub(crate) fn share_file(path: &str) -> Result<(), String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("{path}: {e}"))?;
    if !meta.is_file() {
        return Err(format!("{path} is not a file"));
    }
    if meta.len() == 0 {
        return Err(format!("{path} is empty"));
    }

    let mime = crate::mime_for(path);
    with_jni(|env, context| {
        let uri = content_uri(env, context, path)?;
        let mime = java_string(env, mime)?;

        let view = intent(env, "ACTION_VIEW")?;
        // ACTION_VIEW wants the data *and* its type in one call.
        call(
            env,
            &view,
            "setDataAndType",
            "(Landroid/net/Uri;Ljava/lang/String;)Landroid/content/Intent;",
            &[(&uri).into(), (&mime).into()],
        )?;
        call(
            env,
            &view,
            "addFlags",
            "(I)Landroid/content/Intent;",
            &[FLAG_GRANT_READ_URI_PERMISSION.into()],
        )?;

        if try_start(env, context, &view) {
            return Ok(());
        }

        // Nothing opens this type; offer it to the share sheet instead. A new
        // intent rather than a recycled one: the data is set as a stream extra
        // here, and `setType` on the ACTION_VIEW instance would keep its
        // resolved view filter.
        let send = intent(env, "ACTION_SEND")?;
        call(
            env,
            &send,
            "setType",
            "(Ljava/lang/String;)Landroid/content/Intent;",
            &[(&mime).into()],
        )?;
        let extra = java_string(env, "android.intent.extra.STREAM")?;
        call(
            env,
            &send,
            "putExtra",
            "(Ljava/lang/String;Landroid/os/Parcelable;)Landroid/content/Intent;",
            &[(&extra).into(), (&uri).into()],
        )?;
        call(
            env,
            &send,
            "addFlags",
            "(I)Landroid/content/Intent;",
            &[FLAG_GRANT_READ_URI_PERMISSION.into()],
        )?;

        let title = java_string(env, "Share file")?;
        let chooser = env
            .call_static_method(
                "android/content/Intent",
                "createChooser",
                "(Landroid/content/Intent;Ljava/lang/CharSequence;)Landroid/content/Intent;",
                &[(&send).into(), (&title).into()],
            )
            .map_err(|e| format!("createChooser: {e}"))?;
        let chooser = chooser.l().map_err(|e| format!("createChooser: {e}"))?;
        start(env, context, &chooser)
    })
}

/* ---------------------------------------------------------- files: picked */

/// Copies a `content://` URI into `dir` and returns the path of the copy.
///
/// The picker hands back a URI and `assign_upload_files` wants a path it can
/// `read()`, so the bytes are pulled through the `ContentResolver` and written
/// next to the app's other downloads. Copying also pins the bytes down: the
/// provider may revoke the grant as soon as the picker closes.
///
/// `name` is the display name to store the copy under — the caller derives it
/// from the URI, because a `content://` path segment is an opaque document id.
pub(crate) fn copy_content_uri(
    uri: &str,
    name: &str,
    dir: &Path,
) -> Result<std::path::PathBuf, String> {
    let bytes = with_jni(|env, context| read_content_uri(env, context, uri))?;
    if bytes.is_empty() {
        return Err("the provider returned an empty file".to_string());
    }

    std::fs::create_dir_all(dir).map_err(|e| format!("could not create {}: {e}", dir.display()))?;
    let dest = dir.join(name);
    std::fs::write(&dest, &bytes)
        .map_err(|e| format!("could not write {}: {e}", dest.display()))?;
    Ok(dest)
}

/// `ContentResolver.openInputStream(uri)` → all bytes.
fn read_content_uri<'local>(
    env: &mut jni::JNIEnv<'local>,
    context: &JObject<'local>,
    uri: &str,
) -> Result<Vec<u8>, String> {
    let uri = java_string(env, uri)?;
    let resolver = env
        .call_method(
            context,
            "getContentResolver",
            "()Landroid/content/ContentResolver;",
            &[],
        )
        .map_err(|e| format!("getContentResolver: {e}"))?;
    let resolver = resolver.l().map_err(|e| format!("getContentResolver: {e}"))?;
    let stream = env
        .call_method(
            &resolver,
            "openInputStream",
            "(Landroid/net/Uri;)Ljava/io/InputStream;",
            &[(&uri).into()],
        )
        .map_err(|e| format!("could not open the picked file: {e}"))?;
    let stream = stream
        .l()
        .map_err(|e| format!("could not open the picked file: {e}"))?;
    if stream.is_null() {
        // A document that exists but has no bytes (a Google Docs link, say);
        // openInputStream answers null instead of throwing.
        return Err("the picked document has no downloadable content".to_string());
    }

    let buffer = env
        .new_byte_array(COPY_CHUNK)
        .map_err(|e| format!("could not allocate a read buffer: {e}"))?;
    let mut scratch = vec![0i8; COPY_CHUNK as usize];
    let mut out: Vec<u8> = Vec::new();
    loop {
        let read = env
            .call_method(&stream, "read", "([B)I", &[(&buffer).into()])
            .map_err(|e| format!("could not read the picked file: {e}"))?;
        let n = read
            .i()
            .map_err(|e| format!("could not read the picked file: {e}"))?;
        // -1 is end of stream.
        if n <= 0 {
            break;
        }
        let n = n as usize;
        env.get_byte_array_region(&buffer, 0, &mut scratch[..n])
            .map_err(|e| format!("could not read the picked file: {e}"))?;
        out.extend(scratch[..n].iter().map(|b| *b as u8));
    }
    // Best effort: the bytes are already in hand, so a failing close must not
    // turn a good copy into an error.
    let _ = env.call_method(&stream, "close", "()V", &[]);
    Ok(out)
}

/* ----------------------------------------------------------- jni plumbing */

/// Runs `f` with the JVM environment and the Android application context.
///
/// tao already called `ndk_context::initialize_android_context` in
/// `WryActivity.onCreate`, before any command can run, so this only reads it.
/// Calling `initialize_android_context` here would panic — it asserts
/// once-only.
fn with_jni<T>(
    f: impl for<'local> FnOnce(
        &mut jni::JNIEnv<'local>,
        &JObject<'local>,
    ) -> Result<T, String>,
) -> Result<T, String> {
    let context = ndk_context::android_context();
    // SAFETY: the pointer comes from tao's initialisation and outlives the app.
    let vm = unsafe { JavaVM::from_raw(context.vm().cast()) }
        .map_err(|e| format!("no JavaVM: {e}"))?;
    let mut env = vm
        .attach_current_thread()
        .map_err(|e| format!("could not attach to the JVM: {e}"))?;
    // The context is the *application* context, not the activity.
    let context = unsafe { JObject::from_raw(context.context().cast()) };

    let result = f(&mut env, &context);
    if result.is_err() {
        // Leave no pending Java exception behind: JNI aborts the process if a
        // pending exception reaches the VM boundary.
        let _ = env.exception_clear();
    }
    result
}

/// A fresh `android.content.Intent` with `action` set.
fn intent<'local>(env: &mut jni::JNIEnv<'local>, action: &str) -> Result<JObject<'local>, String> {
    let intent = env
        .new_object("android/content/Intent", "()V", &[])
        .map_err(|e| format!("could not create the intent: {e}"))?;
    let action = intent_constant(env, action)?;
    call(
        env,
        &intent,
        "setAction",
        "(Ljava/lang/String;)Landroid/content/Intent;",
        &[(&action).into()],
    )?;
    Ok(intent)
}

/// `Intent.ACTION_VIEW` and friends — read from the class, not retyped, so a
/// wrong string cannot silently become an intent nothing handles.
fn intent_constant<'local>(
    env: &mut jni::JNIEnv<'local>,
    field: &str,
) -> Result<jni::objects::JString<'local>, String> {
    let value = env
        .get_static_field("android/content/Intent", field, "Ljava/lang/String;")
        .map_err(|e| format!("Intent.{field}: {e}"))?;
    let value = value
        .l()
        .map_err(|e| format!("Intent.{field}: {e}"))?;
    if value.is_null() {
        return Err(format!("Intent.{field} is null"));
    }
    Ok(jni::objects::JString::from(value))
}

/// A `java.lang.Class` obtained through the application's own class loader.
struct AppClass<'local>(jni::objects::JClass<'local>);

// SAFETY: `lookup` returns exactly the class object it was given. Nothing is
// looked up by name here, so it cannot return the class of another type.
unsafe impl<'local> jni::descriptors::Desc<'local, jni::objects::JClass<'local>>
    for AppClass<'local>
{
    type Output = jni::objects::JClass<'local>;

    fn lookup(self, _: &mut jni::JNIEnv<'local>) -> jni::errors::Result<Self::Output> {
        Ok(self.0)
    }
}

/// Loads `name` with the app's class loader.
///
/// `JNIEnv::find_class` cannot see classes that live in the APK here: commands
/// run on a native thread attached with `AttachCurrentThread`, and JNI gives
/// such a thread the system class loader. `FileProvider` is bundled with the
/// app, so the lookup has to ask the application context's loader instead.
fn app_class<'local>(
    env: &mut jni::JNIEnv<'local>,
    context: &JObject<'local>,
    name: &str,
) -> Result<AppClass<'local>, String> {
    let loader = env
        .call_method(context, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])
        .and_then(|value| value.l())
        .map_err(|e| format!("could not reach the app class loader: {e}"))?;
    let name = java_string(env, name)?;
    let class = env
        .call_method(
            &loader,
            "loadClass",
            "(Ljava/lang/String;)Ljava/lang/Class;",
            &[(&name).into()],
        )
        .and_then(|value| value.l())
        .map_err(|e| format!("could not load FileProvider: {e}"))?;
    Ok(AppClass(jni::objects::JClass::from(class)))
}

/// Turns a pending Java exception into text a log can use.
///
/// jni only reports "Java exception was thrown"; the throwable's own message
/// (for `getUriForFile`, the path that fell outside every root) is what makes
/// the failure actionable. The exception is cleared here, so the VM boundary
/// never sees it.
fn describe_java_exception(env: &mut jni::JNIEnv<'_>, error: jni::errors::Error) -> String {
    if !matches!(error, jni::errors::Error::JavaException) {
        return error.to_string();
    }
    let Ok(throwable) = env.exception_occurred() else {
        return error.to_string();
    };
    let _ = env.exception_clear();
    let text = env
        .call_method(&throwable, "toString", "()Ljava/lang/String;", &[])
        .and_then(|value| value.l());
    let Ok(text) = text else {
        return error.to_string();
    };
    if text.is_null() {
        return error.to_string();
    }
    let text = jni::objects::JString::from(text);
    match env.get_string(&text) {
        Ok(value) => value.to_string_lossy().into_owned(),
        Err(_) => error.to_string(),
    }
}

/// `FileProvider.getUriForFile(context, AUTHORITY, File(path))`.
fn content_uri<'local>(
    env: &mut jni::JNIEnv<'local>,
    context: &JObject<'local>,
    path: &str,
) -> Result<JObject<'local>, String> {
    let path_arg = java_string(env, path)?;
    let file = env
        .new_object("java/io/File", "(Ljava/lang/String;)V", &[(&path_arg).into()])
        .map_err(|e| format!("could not build a File for the share: {e}"))?;
    let authority = java_string(env, FILE_PROVIDER_AUTHORITY)?;
    let provider = app_class(env, context, "androidx.core.content.FileProvider")?;
    let uri = env
        .call_static_method(
            provider,
            "getUriForFile",
            "(Landroid/content/Context;Ljava/lang/String;Ljava/io/File;)Landroid/net/Uri;",
            &[
                (context).into(),
                (&authority).into(),
                (&file).into(),
            ],
        )
        .map_err(|e| {
            // getUriForFile throws IllegalArgumentException for a path outside
            // every declared root, which is a bug worth naming, not retrying.
            format!(
                "FileProvider cannot share {path}: {}",
                describe_java_exception(env, e)
            )
        })?;
    uri.l()
        .map_err(|e| format!("FileProvider returned no URI: {e}"))
}

/// Starts `intent` if an installed app accepts it.
///
/// Asking `Context.resolveActivity` first would be wrong twice: `Context` has
/// no such method, and since Android 11 `PackageManager.resolveActivity` is
/// filtered by package visibility, so it answers null for handlers that would
/// in fact open the file. Starting the intent is the only honest test. A
/// missing handler arrives as a pending `ActivityNotFoundException`, which is
/// cleared here so the caller can fall back to the share sheet.
fn try_start(env: &mut jni::JNIEnv<'_>, context: &JObject<'_>, intent: &JObject<'_>) -> bool {
    if call(
        env,
        intent,
        "addFlags",
        "(I)Landroid/content/Intent;",
        &[FLAG_ACTIVITY_NEW_TASK.into()],
    )
    .is_err()
    {
        let _ = env.exception_clear();
        return false;
    }
    match env.call_method(
        context,
        "startActivity",
        "(Landroid/content/Intent;)V",
        &[intent.into()],
    ) {
        Ok(_) => true,
        Err(_) => {
            let _ = env.exception_clear();
            false
        }
    }
}

/// `context.startActivity(intent)`, with the NEW_TASK flag the application
/// context requires.
fn start(
    env: &mut jni::JNIEnv<'_>,
    context: &JObject<'_>,
    intent: &JObject<'_>,
) -> Result<(), String> {
    call(
        env,
        intent,
        "addFlags",
        "(I)Landroid/content/Intent;",
        &[FLAG_ACTIVITY_NEW_TASK.into()],
    )?;
    env.call_method(
        context,
        "startActivity",
        "(Landroid/content/Intent;)V",
        &[intent.into()],
    )
    .map_err(|e| format!("no app accepted the file: {e}"))?;
    Ok(())
}

/// `env.call_method` with the return value discarded.
fn call(
    env: &mut jni::JNIEnv<'_>,
    obj: &JObject<'_>,
    name: &str,
    sig: &str,
    args: &[jni::objects::JValue<'_, '_>],
) -> Result<(), String> {
    env.call_method(obj, name, sig, args)
        .map(|_| ())
        .map_err(|e| format!("{name}: {e}"))
}

/// A Java `String`, returned as a local reference the caller can put in
/// `JValue::Object`.
fn java_string<'local>(
    env: &mut jni::JNIEnv<'local>,
    value: &str,
) -> Result<JObject<'local>, String> {
    let s = env
        .new_string(value)
        .map_err(|e| format!("could not pass {value:?} to Java: {e}"))?;
    // `From<JString> for JObject` keeps the same local reference, and the
    // `JString` is not dropped here (it has no Drop impl), so no ref is leaked.
    Ok(JObject::from(s))
}

/// Creates the ongoing "next deadline" channel: default importance, no sound.
///
/// The notification plugin can only build a channel from its `Channel` model,
/// which leaves the system default sound in place. A low-importance channel is
/// quiet, but Android files it under "Silent notifications" at the bottom of
/// the shade, which defeats a pinned card. `NotificationChannel.setSound(null,
/// null)` is the only way to say "main shade, no noise", so this one channel is
/// built here instead of through the plugin.
///
/// `old` is the low-importance id earlier builds used; deleting it keeps the
/// system channel list free of a dead entry. Both calls are idempotent.
#[cfg(target_os = "android")]
pub(crate) fn ensure_pinned_channel(id: &str, old: &str) -> Result<(), String> {
    use jni::objects::JValue;

    with_jni(|env, context| {
        let sdk = env
            .get_static_field("android/os/Build$VERSION", "SDK_INT", "I")
            .and_then(|value| value.i())
            .map_err(|e| format!("Build.VERSION.SDK_INT: {e}"))?;
        // Notification channels do not exist before Android 8; the plugin's
        // channel id is simply ignored there.
        if sdk < 26 {
            return Ok(());
        }

        let service = java_string(env, "notification")?;
        let manager = env
            .call_method(
                context,
                "getSystemService",
                "(Ljava/lang/String;)Ljava/lang/Object;",
                &[(&service).into()],
            )
            .and_then(|value| value.l())
            .map_err(|e| format!("could not reach the notification manager: {e}"))?;
        if manager.is_null() {
            return Err("could not reach the notification manager".to_string());
        }

        let old = java_string(env, old)?;
        let _ = env.call_method(
            &manager,
            "deleteNotificationChannel",
            "(Ljava/lang/String;)V",
            &[(&old).into()],
        );

        let id = java_string(env, id)?;
        let name = java_string(env, "Pinned next deadline")?;
        let description = java_string(env, "The next deadline, kept in the shade until it is done.")?;
        // 3 is NotificationManager.IMPORTANCE_DEFAULT: the main shade list.
        let channel = env
            .new_object(
                "android/app/NotificationChannel",
                "(Ljava/lang/String;Ljava/lang/CharSequence;I)V",
                &[(&id).into(), (&name).into(), 3.into()],
            )
            .map_err(|e| format!("could not build the pinned channel: {e}"))?;
        call(
            env,
            &channel,
            "setDescription",
            "(Ljava/lang/String;)V",
            &[(&description).into()],
        )?;
        call(env, &channel, "setShowBadge", "(Z)V", &[JValue::Bool(0)])?;
        // Without this the constructor's system default sound comes back and
        // every re-post would make a noise.
        let no_sound = JObject::null();
        env.call_method(
            &channel,
            "setSound",
            "(Landroid/net/Uri;Landroid/media/AudioAttributes;)V",
            &[JValue::Object(&no_sound), JValue::Object(&no_sound)],
        )
        .map_err(|e| format!("could not silence the pinned channel: {e}"))?;
        env.call_method(
            &manager,
            "createNotificationChannel",
            "(Landroid/app/NotificationChannel;)V",
            &[(&channel).into()],
        )
        .map_err(|e| format!("could not create the pinned channel: {e}"))?;
        Ok(())
    })
}
