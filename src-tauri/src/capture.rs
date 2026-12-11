use std::io::Cursor;

use image::ImageFormat;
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

/// Capture a region of the primary monitor and return encoded PNG bytes.
///
/// Coordinates and dimensions are logical points (CSS pixels on the webview
/// side); on a Retina display the returned image is 2x the logical size.
pub fn capture_primary_region_png(
    x: u32,
    y: u32,
    width: u32,
    height: u32,
) -> Result<Vec<u8>, String> {
    let monitors = Monitor::all().map_err(|e| e.to_string())?;
    let monitor = monitors
        .first()
        .ok_or_else(|| "no monitor found".to_string())?;

    let image = monitor
        .capture_region(x, y, width, height)
        .map_err(|e| e.to_string())?;

    let (w, h) = image.dimensions();
    if w == 0 || h == 0 {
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
