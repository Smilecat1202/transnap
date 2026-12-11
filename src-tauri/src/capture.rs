use std::sync::Mutex;

use serde::Serialize;
use tauri::Manager;
use xcap::Monitor;

/// Check (and on macOS explicitly request) screen capture permission.
///
/// xcap only performs a preflight check internally, so without an explicit
/// request the app never appears in System Settings > Screen Recording.
/// Returns `true` when access is already granted.
#[cfg(target_os = "macos")]
pub fn ensure_screen_capture_access() -> bool {
    type AccessFn = unsafe extern "C" fn() -> bool;

    unsafe {
        let preflight = libc::dlsym(
            libc::RTLD_DEFAULT,
            c"CGPreflightScreenCaptureAccess".as_ptr(),
        );
        if !preflight.is_null() {
            let preflight: AccessFn = std::mem::transmute(preflight);
            if preflight() {
                return true;
            }
        }

        let request = libc::dlsym(libc::RTLD_DEFAULT, c"CGRequestScreenCaptureAccess".as_ptr());
        if request.is_null() {
            return false;
        }
        let request: AccessFn = std::mem::transmute(request);
        request()
    }
}

#[cfg(not(target_os = "macos"))]
pub fn ensure_screen_capture_access() -> bool {
    true
}

/// Metadata for one screen. Geometry is in global logical coordinates (side
/// displays may have negative coordinates). The frame itself is fetched
/// separately as raw RGBA through a custom URI scheme and is never PNG-encoded.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenMeta {
    pub index: usize,
    pub x: i32,
    pub y: i32,
    pub logical_width: u32,
    pub logical_height: u32,
    pub physical_width: u32,
    pub physical_height: u32,
    pub scale_factor: f64,
    pub is_primary: bool,
    pub frame_url: String,
}

/// One captured screen: metadata plus the full-resolution raw RGBA frame.
#[derive(Debug)]
pub struct RawScreen {
    pub meta: ScreenMeta,
    pub rgba: Vec<u8>,
}

/// Process-wide capture state. The pre-created overlay windows stay alive for
/// the whole app lifetime; only the frames are swapped per session.
#[derive(Default)]
pub struct CaptureState {
    pub screens: Mutex<Vec<RawScreen>>,
    pub active: Mutex<bool>,
    /// Monotonic session id; incremented on every start so a stale watchdog can
    /// tell a finished/replaced session apart from the one it is guarding.
    pub generation: Mutex<u64>,
}

/// Custom scheme used to stream raw frames to the webview without JSON.
const FRAME_SCHEME: &str = "transnap-frame";

/// Build the platform-specific URL the webview can fetch to obtain this frame.
fn frame_url(index: usize) -> String {
    // Windows/Android expose custom schemes over http://<scheme>.localhost,
    // while macOS/Linux use <scheme>://localhost directly.
    #[cfg(target_os = "windows")]
    {
        format!("http://{FRAME_SCHEME}.localhost/frame/{index}")
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("{FRAME_SCHEME}://localhost/frame/{index}")
    }
}

/// Read the metadata for every monitor without capturing pixels.
fn monitor_meta(monitor: &Monitor, index: usize) -> Result<ScreenMeta, String> {
    let logical_width = monitor.width().map_err(|e| e.to_string())?;
    let logical_height = monitor.height().map_err(|e| e.to_string())?;
    let scale_factor = monitor.scale_factor().map_err(|e| e.to_string())? as f64;

    Ok(ScreenMeta {
        index,
        x: monitor.x().map_err(|e| e.to_string())?,
        y: monitor.y().map_err(|e| e.to_string())?,
        logical_width,
        logical_height,
        physical_width: (logical_width as f64 * scale_factor).round() as u32,
        physical_height: (logical_height as f64 * scale_factor).round() as u32,
        scale_factor,
        is_primary: monitor.is_primary().unwrap_or(false),
        frame_url: frame_url(index),
    })
}

/// Capture every screen as a raw RGBA frame. No PNG/JPEG encoding happens here,
/// so a dual 4K setup stays in the sub-second range. Run this off the main
/// thread so the hotkey callback never blocks the UI.
pub fn capture_all_screens() -> Result<Vec<RawScreen>, String> {
    let monitors = Monitor::all().map_err(|e| e.to_string())?;
    let mut screens = Vec::with_capacity(monitors.len());

    for (index, monitor) in monitors.iter().enumerate() {
        let meta = monitor_meta(monitor, index)?;
        println!(
            "[transnap] capturing screen {index} '{}' ({}, {}) {}x{} @{:.2}x",
            monitor.name().unwrap_or_default(),
            meta.x,
            meta.y,
            meta.logical_width,
            meta.logical_height,
            meta.scale_factor
        );

        let image = monitor.capture_image().map_err(|e| e.to_string())?;
        let rgba = image.into_raw();
        screens.push(RawScreen { meta, rgba });
    }

    Ok(screens)
}

/// Parse a frame request path such as `/frame/2` into its screen index.
pub fn parse_frame_index(path: &str) -> Option<usize> {
    path.strip_prefix("/frame/")
        .and_then(|raw| raw.split('/').next())
        .and_then(|raw| raw.parse::<usize>().ok())
}

/// The overlay window calls this on mount to learn its own screen geometry.
/// The screen index is derived from the window label (`capture-{index}`).
#[tauri::command]
pub fn get_capture_meta(
    app: tauri::AppHandle,
    window: tauri::Window,
) -> Result<ScreenMeta, String> {
    let index = window
        .label()
        .strip_prefix("capture-")
        .and_then(|raw| raw.parse::<usize>().ok())
        .ok_or_else(|| format!("invalid capture window label: {}", window.label()))?;

    let state = app.state::<CaptureState>();
    let screens = state.screens.lock().map_err(|e| e.to_string())?;
    screens
        .get(index)
        .map(|screen| screen.meta.clone())
        .ok_or_else(|| "capture frame is not ready; invoke the shortcut again".to_string())
}

#[cfg(test)]
mod tests {
    use super::parse_frame_index;

    #[test]
    fn parses_frame_path() {
        assert_eq!(parse_frame_index("/frame/0"), Some(0));
        assert_eq!(parse_frame_index("/frame/12"), Some(12));
        assert_eq!(parse_frame_index("/frame/3/extra"), Some(3));
    }

    #[test]
    fn rejects_unknown_path() {
        assert_eq!(parse_frame_index("/other/1"), None);
        assert_eq!(parse_frame_index("/frame/"), None);
        assert_eq!(parse_frame_index("/frame/abc"), None);
    }
}
