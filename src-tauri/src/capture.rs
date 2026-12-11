use std::io::Cursor;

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

    fn contains(&self, x: f64, y: f64) -> bool {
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

/// All monitors plus the union ("virtual desktop") bounds. The overlay uses
/// this to size one window across every display and to map coordinates.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSurface {
    pub monitors: Vec<MonitorInfo>,
    pub bounds: LogicalRect,
}

/// Describe the current multi-monitor layout in logical coordinates.
pub fn capture_surface() -> Result<CaptureSurface, String> {
    let xcap_monitors = Monitor::all().map_err(|e| e.to_string())?;
    let mut monitors: Vec<MonitorInfo> = Vec::with_capacity(xcap_monitors.len());
    for monitor in &xcap_monitors {
        monitors.push(MonitorInfo::from_monitor(monitor)?);
    }

    let (mut min_x, mut min_y) = (f64::INFINITY, f64::INFINITY);
    let (mut max_x, mut max_y) = (f64::NEG_INFINITY, f64::NEG_INFINITY);
    for monitor in &monitors {
        min_x = min_x.min(monitor.x);
        min_y = min_y.min(monitor.y);
        max_x = max_x.max(monitor.x + monitor.width);
        max_y = max_y.max(monitor.y + monitor.height);
    }

    if monitors.is_empty() {
        return Err("no monitor found".to_string());
    }

    Ok(CaptureSurface {
        monitors,
        bounds: LogicalRect {
            x: min_x,
            y: min_y,
            width: max_x - min_x,
            height: max_y - min_y,
        },
    })
}

/// Capture a region given in *global* logical coordinates. The owning monitor
/// is located from the region origin and the coordinates are converted to that
/// monitor's local space. A region spilling past a monitor edge is clamped so a
/// single-display capture never fails.
pub fn capture_region_png(
    global_x: f64,
    global_y: f64,
    width: f64,
    height: f64,
) -> Result<Vec<u8>, String> {
    let surface = capture_surface()?;
    let monitor = surface
        .monitors
        .iter()
        .find(|candidate| candidate.contains(global_x, global_y))
        .or_else(|| surface.monitors.first())
        .ok_or_else(|| "no monitor contains the selected region".to_string())?;

    // Convert to monitor-local logical coordinates and clamp to its bounds.
    let local_x = (global_x - monitor.x).clamp(0.0, monitor.width);
    let local_y = (global_y - monitor.y).clamp(0.0, monitor.height);
    let local_width = width.min(monitor.x + monitor.width - global_x).max(1.0);
    let local_height = height.min(monitor.y + monitor.height - global_y).max(1.0);

    let xcap_monitors = Monitor::all().map_err(|e| e.to_string())?;
    let target = xcap_monitors
        .iter()
        .find(|candidate| {
            candidate.x().unwrap_or(0) as f64 == monitor.x
                && candidate.y().unwrap_or(0) as f64 == monitor.y
        })
        .ok_or_else(|| "monitor disappeared during capture".to_string())?;

    let image = target
        .capture_region(
            local_x as u32,
            local_y as u32,
            local_width as u32,
            local_height as u32,
        )
        .map_err(|e| e.to_string())?;

    if image.width() == 0 || image.height() == 0 {
        return Err(
            "region capture returned an empty image; grant Screen Recording permission and retry"
                .to_string(),
        );
    }

    let mut buffer = Cursor::new(Vec::new());
    image
        .write_to(&mut buffer, ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    Ok(buffer.into_inner())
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
        // The far-right edge belongs to the next monitor, not this one.
        assert!(!primary.contains(1920.0, 500.0));
    }
}
