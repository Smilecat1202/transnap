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
///
/// On macOS the modern ScreenCaptureKit path is preferred (single-shot, much
/// faster), with the xcap/CGWindowList path kept as an automatic fallback.
pub fn capture_all_screens() -> Result<Vec<RawScreen>, String> {
    #[cfg(target_os = "macos")]
    {
        match capture_with_screencapturekit() {
            Ok(screens) => {
                println!(
                    "[transnap] captured {} screen(s) via ScreenCaptureKit",
                    screens.len()
                );
                return Ok(screens);
            }
            Err(error) => {
                eprintln!(
                    "[transnap] ScreenCaptureKit failed, falling back to xcap: {error}"
                );
            }
        }
    }
    capture_with_xcap()
}

/// xcap/CGWindowList fallback, and the implementation on non-macOS platforms.
fn capture_with_xcap() -> Result<Vec<RawScreen>, String> {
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

/// Process-wide cache of the ScreenCaptureKit shareable-content query. It is
/// expensive (~65 ms) and only changes when displays are added or removed, so we
/// keep the first result and re-query only when a known display id is missing.
#[cfg(target_os = "macos")]
static SHAREABLE_CONTENT: std::sync::OnceLock<
    std::sync::Mutex<Option<screencapturekit::shareable_content::SCShareableContent>>,
> = std::sync::OnceLock::new();

/// ScreenCaptureKit single-shot capture (macOS 14+). One CGImage per display,
/// read straight into tightly packed RGBA with no stream lifecycle to manage.
#[cfg(target_os = "macos")]
fn capture_with_screencapturekit() -> Result<Vec<RawScreen>, String> {
    use screencapturekit::screenshot_manager::{CGImageExt, SCScreenshotManager};
    use screencapturekit::shareable_content::SCShareableContent;
    use screencapturekit::stream::{
        configuration::SCStreamConfiguration, content_filter::SCContentFilter,
    };
    use std::sync::Mutex;

    let monitors = Monitor::all().map_err(|e| e.to_string())?;
    let display_ids: Vec<u32> = monitors
        .iter()
        .map(|monitor| monitor.id().map_err(|e| e.to_string()))
        .collect::<Result<_, _>>()?;

    let cache = SHAREABLE_CONTENT.get_or_init(|| Mutex::new(None));
    let mut guard = cache.lock().map_err(|e| e.to_string())?;

    // Re-query when empty or when a current display is absent (hot-plug).
    let needs_refresh = match guard.as_ref() {
        None => true,
        Some(content) => {
            let displays = content.displays();
            display_ids
                .iter()
                .any(|id| !displays.iter().any(|display| display.display_id() == *id))
        }
    };
    if needs_refresh {
        *guard = Some(SCShareableContent::get().map_err(|e| e.to_string())?);
    }
    let content = guard.as_ref().expect("shareable content populated above");

    // Exclude our own process so the just-shown loading overlay (and any other
    // Transnap window) is never captured into the frame it is about to display.
    let current_pid = std::process::id() as i32;
    let applications = content.applications();
    let own_apps: Vec<_> = applications
        .iter()
        .filter(|app| app.process_id() == current_pid)
        .collect();

    let mut screens = Vec::with_capacity(monitors.len());
    for (index, monitor) in monitors.iter().enumerate() {
        let meta = monitor_meta(monitor, index)?;
        let display_id = display_ids[index];

        let displays = content.displays();
        let display = displays
            .iter()
            .find(|candidate| candidate.display_id() == display_id)
            .ok_or_else(|| {
                format!("display {display_id} not found in shareable content")
            })?;

        let filter = SCContentFilter::create()
            .with_display(display)
            .with_excluding_applications(&own_apps, &[])
            .build()
            .map_err(|e| e.to_string())?;

        let configuration = SCStreamConfiguration::new()
            .with_width(meta.physical_width)
            .with_height(meta.physical_height);

        let image = SCScreenshotManager::capture_image(&filter, &configuration)
            .map_err(|e| e.to_string())?;
        let rgba = image.rgba_data().map_err(|e| e.to_string())?;

        let expected =
            meta.physical_width as usize * meta.physical_height as usize * 4;
        if rgba.len() != expected {
            return Err(format!(
                "frame size mismatch for display {display_id}: got {} bytes, expected {expected}",
                rgba.len()
            ));
        }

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

/// A top-level window rectangle in global logical coordinates, used for the
/// Snipaste-style automatic window detection on entry.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// Enumerate visible, normal-level windows so the frontend can highlight the
/// window under the cursor without a round-trip per mouse move. Our own windows
/// and minimised/decorative ones are filtered out.
#[tauri::command]
pub fn get_window_rects() -> Result<Vec<WindowRect>, String> {
    let current_pid = std::process::id();
    let windows = xcap::Window::all().map_err(|error| error.to_string())?;
    let mut rects = Vec::new();

    for window in windows {
        if window.pid().map_err(|error| error.to_string())? == current_pid {
            continue;
        }
        if window.is_minimized().unwrap_or(false) {
            continue;
        }
        let x = window.x().map_err(|error| error.to_string())?;
        let y = window.y().map_err(|error| error.to_string())?;
        let width = window.width().map_err(|error| error.to_string())?;
        let height = window.height().map_err(|error| error.to_string())?;
        // Skip tiny decorative/helper windows that are not useful to capture.
        if width < 24 || height < 24 {
            continue;
        }
        rects.push(WindowRect { x, y, width, height });
    }

    Ok(rects)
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

    #[test]
    fn window_enumeration_works() {
        // Smoke test: listing on-screen windows must succeed on this platform.
        let windows = xcap::Window::all().expect("list windows");
        assert!(!windows.is_empty(), "expected at least one window");
    }
}
