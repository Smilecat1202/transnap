use std::io::Cursor;
use std::sync::Mutex;

use image::ImageFormat;
use serde::Serialize;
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

/// Logical-coordinate description of one monitor for the overlay frontend.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub scale_factor: f64,
    pub is_primary: bool,
    pub name: String,
}

impl MonitorInfo {
    fn from_monitor(monitor: &Monitor) -> Result<Self, String> {
        Ok(Self {
            x: monitor.x().map_err(|e| e.to_string())? as f64,
            y: monitor.y().map_err(|e| e.to_string())? as f64,
            width: monitor.width().map_err(|e| e.to_string())? as f64,
            height: monitor.height().map_err(|e| e.to_string())? as f64,
            scale_factor: monitor.scale_factor().map_err(|e| e.to_string())? as f64,
            is_primary: monitor.is_primary().unwrap_or(false),
            name: monitor.name().unwrap_or_default(),
        })
    }

    #[allow(dead_code)]
    pub fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && x < self.x + self.width && y >= self.y && y < self.y + self.height
    }
}

/// Logical rectangle.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogicalRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// One frozen monitor: its global logical geometry plus a full-screen PNG at
/// physical resolution (Retina/HiDPI already scaled by the OS).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrozenMonitor {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub scale_factor: f64,
    pub is_primary: bool,
    pub png: Vec<u8>,
}

/// The frozen virtual desktop: every monitor image plus the union bounds.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrozenScreen {
    pub bounds: LogicalRect,
    pub monitors: Vec<FrozenMonitor>,
}

/// Holds the most recent frozen capture between the shortcut handler and the
/// overlay window that consumes it.
#[derive(Default)]
pub struct FrozenCaptureState(pub Mutex<Option<FrozenScreen>>);

/// Compute the union bounds across a set of monitors.
fn union_bounds(monitors: &[FrozenMonitor]) -> Option<LogicalRect> {
    let (mut min_x, mut min_y) = (f64::INFINITY, f64::INFINITY);
    let (mut max_x, mut max_y) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
    for monitor in monitors {
        min_x = min_x.min(monitor.x);
        min_y = min_y.min(monitor.y);
        max_x = max_x.max(monitor.x + monitor.width);
        max_y = max_y.max(monitor.y + monitor.height);
    }

    if monitors.is_empty() {
        return None;
    }
    Some(LogicalRect {
        x: min_x,
        y: min_y,
        width: max_x - min_x,
        height: max_y - min_y,
    })
}

/// Freeze every monitor *before* the overlay window appears, so the screenshots
/// never contain the overlay itself. This is the "screen freeze" step.
pub fn prepare_frozen_capture() -> Result<FrozenScreen, String> {
    let xcap_monitors = Monitor::all().map_err(|e| e.to_string())?;
    let mut frozen: Vec<FrozenMonitor> = Vec::with_capacity(xcap_monitors.len());

    for monitor in &xcap_monitors {
        let info = MonitorInfo::from_monitor(monitor)?;
        println!(
            "[transnap] freezing monitor '{}' at ({}, {}) size {}x{}",
            info.name, info.x, info.y, info.width, info.height
        );

        let image = monitor.capture_image().map_err(|e| e.to_string())?;
        let mut buffer = Cursor::new(Vec::new());
        image
            .write_to(&mut buffer, ImageFormat::Png)
            .map_err(|e| e.to_string())?;

        frozen.push(FrozenMonitor {
            x: info.x,
            y: info.y,
            width: info.width,
            height: info.height,
            scale_factor: info.scale_factor,
            is_primary: info.is_primary,
            png: buffer.into_inner(),
        });
    }

    let bounds = union_bounds(&frozen).ok_or("no monitor found")?;
    println!("[transnap] frozen bounds {:?}", bounds);
    Ok(FrozenScreen {
        bounds,
        monitors: frozen,
    })
}

/// The overlay reads the frozen desktop on mount. This clones rather than takes,
/// so repeated reads (e.g. React StrictMode mounting twice) both succeed; the
/// frames are released when the capture window is destroyed.
#[tauri::command]
pub fn get_frozen_capture(
    state: tauri::State<'_, FrozenCaptureState>,
) -> Result<FrozenScreen, String> {
    let guard = state.0.lock().map_err(|e| e.to_string())?;
    guard
        .clone()
        .ok_or_else(|| "frozen capture missing; invoke the screenshot shortcut again".to_string())
}

/// Drop the stored frozen frames once the capture window goes away.
pub fn clear_frozen_capture(state: &FrozenCaptureState) {
    if let Ok(mut guard) = state.0.lock() {
        *guard = None;
    }
}

#[cfg(test)]
mod tests {
    use super::MonitorInfo;

    fn monitor(x: f64, y: f64, width: f64, height: f64) -> MonitorInfo {
        MonitorInfo {
            x,
            y,
            width,
            height,
            scale_factor: 2.0,
            is_primary: false,
            name: "test".to_string(),
        }
    }

    #[test]
    fn contains_uses_global_coordinates() {
        let left = monitor(-1920.0, 0.0, 1920.0, 1080.0);
        let primary = monitor(0.0, 0.0, 1920.0, 1080.0);

        assert!(left.contains(-100.0, 500.0));
        assert!(!left.contains(100.0, 500.0));
        assert!(primary.contains(100.0, 500.0));
        assert!(!primary.contains(-100.0, 500.0));
    }

    #[test]
    fn edges_are_exclusive() {
        let primary = monitor(0.0, 0.0, 1920.0, 1080.0);
        assert!(!primary.contains(1920.0, 500.0));
    }
}
