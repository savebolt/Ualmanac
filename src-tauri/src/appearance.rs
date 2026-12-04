//! Native window appearance.
//!
//! The main window is frameless and transparent (see `tauri.conf.json`), so the
//! frontend draws its own titlebar. Two knobs hang off that:
//!
//! - a user-chosen **background image**, stored as `background.<ext>` in the
//!   app data dir, and handed back to the webview as a data URL so the page can
//!   render it behind the transparent body without a custom protocol;
//! - a **window effect** (mica/acrylic/tabbed/blur) applied to the native window
//!   behind the transparent webview. Windows only: every other platform answers
//!   "unsupported on this platform".
//!
//! Both are desktop features. The commands stay registered on mobile (matching
//! how the rest of `lib.rs` keeps one command surface) but answer an error
//! there, so the mobile build compiles without pulling in the dialog/effects
//! plumbing.

#[cfg(desktop)]
use std::path::{Path, PathBuf};

use base64::Engine as _;
use tauri::AppHandle;
#[cfg(windows)]
use tauri::Manager;
use tauri::window::Effect;

/// Largest background image accepted, in bytes (10 MB).
const MAX_BACKGROUND_BYTES: u64 = 10 * 1024 * 1024;

/// Stem of the stored background file; the extension carries the image format.
const BACKGROUND_STEM: &str = "background";

/* ------------------------------------------------------------ pure logic */

/// MIME type for a lowercase image extension (without the dot), or `None`.
///
/// Accepts the same set the file dialog filters to: png, jpg, jpeg, webp, gif.
#[cfg_attr(mobile, allow(dead_code))]
fn mime_for_extension(ext: &str) -> Option<&'static str> {
    match ext.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        _ => None,
    }
}

/// Whether a file of `size` bytes fits within the background limit.
#[cfg_attr(mobile, allow(dead_code))]
fn within_size_limit(size: u64) -> bool {
    size <= MAX_BACKGROUND_BYTES
}

/// Parses a window-effect name. `"none"` clears (`Ok(None)`); an unknown name
/// is an error.
fn parse_effect(name: &str) -> Result<Option<Effect>, String> {
    match name {
        "none" => Ok(None),
        "mica" => Ok(Some(Effect::Mica)),
        "acrylic" => Ok(Some(Effect::Acrylic)),
        "tabbed" => Ok(Some(Effect::Tabbed)),
        "blur" => Ok(Some(Effect::Blur)),
        other => Err(format!("unknown window effect: {other}")),
    }
}

/* -------------------------------------------------------------- storage */

/// The stored `background.<ext>` file, if any.
#[cfg(desktop)]
fn existing_background(app: &AppHandle) -> Result<Option<PathBuf>, String> {
    let dir = crate::app_dir(app)?;
    for entry in std::fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let Ok(entry) = entry else { continue };
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if let Some(ext) = name.strip_prefix(BACKGROUND_STEM) {
            // `background.png`, not the bare `background`.
            if ext.starts_with('.') && ext.len() > 1 {
                return Ok(Some(entry.path()));
            }
        }
    }
    Ok(None)
}

/// Reads a stored background file and returns it as a data URL.
#[cfg(desktop)]
fn read_background_data_url(path: &Path) -> Result<String, String> {
    let mime = path
        .extension()
        .and_then(|e| e.to_str())
        .and_then(mime_for_extension)
        .unwrap_or("application/octet-stream");
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(format!("data:{mime};base64,{encoded}"))
}

/* --------------------------------------------------------------- commands */

/// Opens a native file picker, copies the chosen image into the app data dir and
/// returns it as a data URL. `Ok(None)` means the user cancelled.
#[tauri::command]
pub async fn pick_background_image(app: AppHandle) -> Result<Option<String>, String> {
    #[cfg(desktop)]
    {
        use tauri_plugin_dialog::DialogExt;

        // The native dialog is blocking; run it off the async runtime so an
        // open dialog does not stall other command futures.
        let handle = app.clone();
        let picked = tauri::async_runtime::spawn_blocking(move || {
            handle
                .dialog()
                .file()
                .set_title("Choose a background image")
                .add_filter("Images", &["png", "jpg", "jpeg", "webp", "gif"])
                .blocking_pick_file()
        })
        .await
        .map_err(|e| format!("file dialog failed: {e}"))?;

        let Some(file) = picked else {
            return Ok(None);
        };
        let path = file.into_path().map_err(|e| e.to_string())?;

        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .ok_or_else(|| "image has no extension".to_string())?;
        let mime = mime_for_extension(ext).ok_or_else(|| "unsupported image type".to_string())?;
        let ext_lower = ext.to_ascii_lowercase();

        let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
        if !within_size_limit(bytes.len() as u64) {
            return Err("background image must be 10 MB or smaller".to_string());
        }

        // Replace any previous background (which may carry a different extension).
        if let Some(prev) = existing_background(&app)? {
            std::fs::remove_file(&prev).map_err(|e| e.to_string())?;
        }
        let dest = crate::app_dir(&app)?.join(format!("{BACKGROUND_STEM}.{ext_lower}"));
        std::fs::write(&dest, &bytes).map_err(|e| e.to_string())?;

        let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
        Ok(Some(format!("data:{mime};base64,{encoded}")))
    }
    #[cfg(mobile)]
    {
        let _ = &app;
        Err("unsupported on this platform".to_string())
    }
}

/// Returns the stored background image as a data URL, or `None` when unset.
#[tauri::command]
pub fn get_background_image(app: AppHandle) -> Result<Option<String>, String> {
    #[cfg(desktop)]
    {
        match existing_background(&app)? {
            Some(path) => Ok(Some(read_background_data_url(&path)?)),
            None => Ok(None),
        }
    }
    #[cfg(mobile)]
    {
        let _ = &app;
        Err("unsupported on this platform".to_string())
    }
}

/// Removes the stored background image. No-op when none is set.
#[tauri::command]
pub fn clear_background_image(app: AppHandle) -> Result<(), String> {
    #[cfg(desktop)]
    {
        if let Some(path) = existing_background(&app)? {
            if path.exists() {
                std::fs::remove_file(&path).map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }
    #[cfg(mobile)]
    {
        let _ = &app;
        Err("unsupported on this platform".to_string())
    }
}

/// Applies a window effect to the main window. `"none"` clears it.
#[tauri::command]
pub fn set_window_effect(app: AppHandle, effect: String) -> Result<(), String> {
    // Validate the name on every platform so a typo is always a clear error.
    let effect = parse_effect(&effect)?;

    #[cfg(windows)]
    {
        apply_window_effect(&app, effect)
    }
    #[cfg(not(windows))]
    {
        let _ = (app, effect);
        Err("unsupported on this platform".to_string())
    }
}

/// Maps the parsed effect onto the `main` webview window.
#[cfg(windows)]
fn apply_window_effect(app: &AppHandle, effect: Option<Effect>) -> Result<(), String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window not found".to_string())?;
    match effect {
        Some(effect) => {
            let config = tauri::utils::config::WindowEffectsConfig {
                effects: vec![effect],
                ..Default::default()
            };
            window.set_effects(config).map_err(|e| e.to_string())
        }
        None => window
            .set_effects(None::<tauri::utils::config::WindowEffectsConfig>)
            .map_err(|e| e.to_string()),
    }
}

/* ------------------------------------------------------------------ tests */

#[cfg(test)]
mod tests {
    use super::*;

    /// Extension -> MIME mapping covers the dialog's accepted formats.
    #[test]
    fn extension_maps_to_mime() {
        assert_eq!(mime_for_extension("png"), Some("image/png"));
        assert_eq!(mime_for_extension("jpg"), Some("image/jpeg"));
        assert_eq!(mime_for_extension("jpeg"), Some("image/jpeg"));
        assert_eq!(mime_for_extension("webp"), Some("image/webp"));
        assert_eq!(mime_for_extension("gif"), Some("image/gif"));
        // Case-insensitive, like a user-picked file named in caps.
        assert_eq!(mime_for_extension("PNG"), Some("image/png"));
        assert_eq!(mime_for_extension("IpG"), None);
    }

    /// Rejects formats the picker never offers.
    #[test]
    fn unknown_extension_has_no_mime() {
        assert_eq!(mime_for_extension("bmp"), None);
        assert_eq!(mime_for_extension("svg"), None);
        assert_eq!(mime_for_extension(""), None);
    }

    /// 10 MB boundary: allowed up to and including the limit, nothing over.
    #[test]
    fn size_limit_is_ten_megabytes() {
        assert!(within_size_limit(0));
        assert!(within_size_limit(10 * 1024 * 1024));
        assert!(!within_size_limit(10 * 1024 * 1024 + 1));
    }

    /// Effect names round-trip; `none` clears and unknown names error.
    #[test]
    fn effect_names_parse() {
        assert_eq!(parse_effect("none"), Ok(None));
        assert_eq!(parse_effect("mica"), Ok(Some(Effect::Mica)));
        assert_eq!(parse_effect("acrylic"), Ok(Some(Effect::Acrylic)));
        assert_eq!(parse_effect("tabbed"), Ok(Some(Effect::Tabbed)));
        assert_eq!(parse_effect("blur"), Ok(Some(Effect::Blur)));
        assert!(parse_effect("glass").is_err());
        assert!(parse_effect("").is_err());
        assert!(parse_effect("Mica").is_err());
    }
}