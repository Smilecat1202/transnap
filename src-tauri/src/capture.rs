use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Manager};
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

        let request = libc::dlsym(
            libc::RTLD_DEFAULT,
            c"CGRequestScreenCaptureAccess".as_ptr(),
        );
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

/// Capture the primary monitor and save the PNG into the app data directory.
pub fn capture_primary_monitor(app: &AppHandle) -> Result<PathBuf, String> {
    let monitors = Monitor::all().map_err(|e| e.to_string())?;
    let monitor = monitors
        .first()
        .ok_or_else(|| "no monitor found".to_string())?;

    let image = monitor.capture_image().map_err(|e| e.to_string())?;

    let (width, height) = image.dimensions();
    println!("[transnap] captured image: {width}x{height}");
    if width == 0 || height == 0 {
        return Err(
            "screen capture returned an empty image; grant Screen Recording permission and retry"
                .to_string(),
        );
    }

    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;

    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let path = data_dir.join(format!("snapshot-{secs}.png"));

    image.save(&path).map_err(|e| e.to_string())?;
    Ok(path)
}
