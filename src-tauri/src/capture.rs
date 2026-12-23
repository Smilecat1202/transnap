use std::sync::Mutex;

use serde::Serialize;
use tauri::Manager;
use xcap::Monitor;

/// Query-only screen capture permission check. This never triggers a system
/// prompt, so the settings page can poll status without bouncing the user into
/// a dialog.
#[cfg(target_os = "macos")]
pub fn screen_capture_access_granted() -> bool {
    type AccessFn = unsafe extern "C" fn() -> bool;

    unsafe {
        let preflight = libc::dlsym(
            libc::RTLD_DEFAULT,
            c"CGPreflightScreenCaptureAccess".as_ptr(),
        );
        if preflight.is_null() {
            return false;
        }
        let preflight: AccessFn = std::mem::transmute(preflight);
        preflight()
    }
}

#[cfg(not(target_os = "macos"))]
pub fn screen_capture_access_granted() -> bool {
    true
}

/// Play the system shutter sound used by the native screenshot tool. Best
/// effort: a missing file or an unavailable decoder is silently ignored.
#[cfg(target_os = "macos")]
pub fn play_shutter_sound() {
    use objc2::AnyThread;
    use objc2_app_kit::NSSound;
    use objc2_foundation::NSString;

    let path = NSString::from_str(
        "/System/Library/Components/CoreAudio.component/Contents/SharedSupport/SystemSounds/system/Shutter.aif",
    );
    let Some(sound) = NSSound::initWithContentsOfFile_byReference(NSSound::alloc(), &path, true)
    else {
        return;
    };
    sound.play();
}

#[cfg(not(target_os = "macos"))]
pub fn play_shutter_sound() {}

/// Check (and on macOS explicitly request) screen capture permission.
///
/// xcap only performs a preflight check internally, so without an explicit
/// request the app never appears in System Settings > Screen Recording.
/// Returns `true` when access is already granted.
#[cfg(target_os = "macos")]
pub fn ensure_screen_capture_access() -> bool {
    if screen_capture_access_granted() {
        return true;
    }

    type AccessFn = unsafe extern "C" fn() -> bool;

    unsafe {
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
    /// True when the opaque native frame view shows the still image, so the web
    /// canvas must stay transparent. False on the xcap fallback, where the page
    /// has to paint the frame itself.
    pub native_frame: bool,
}

/// One captured screen: metadata plus the full-resolution raw RGBA frame. The
/// overlay paints it directly (putImageData), so no PNG round-trip is needed.
#[derive(Debug)]
pub struct RawScreen {
    pub meta: ScreenMeta,
    pub rgba: Vec<u8>,
    // The native still frame, kept so the overlay can show it through an opaque
    // NSImageView instead of relying on a web canvas. Only populated on the
    // ScreenCaptureKit path; the xcap fallback leaves it None.
    #[cfg(target_os = "macos")]
    pub cg_image: Option<screencapturekit::screenshot_manager::CGImage>,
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
    /// TEMP DIAG: instant the hotkey fired, so every stage can report the
    /// elapsed latency against one shared baseline.
    pub session_start: Mutex<Option<std::time::Instant>>,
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
pub(crate) fn monitor_meta(monitor: &Monitor, index: usize) -> Result<ScreenMeta, String> {
    let scale_factor = monitor.scale_factor().map_err(|e| e.to_string())? as f64;
    let raw_x = monitor.x().map_err(|e| e.to_string())?;
    let raw_y = monitor.y().map_err(|e| e.to_string())?;
    let raw_width = monitor.width().map_err(|e| e.to_string())?;
    let raw_height = monitor.height().map_err(|e| e.to_string())?;

    // xcap's Monitor reports logical points on macOS but physical pixels on
    // Windows. Normalize both into explicit logical and physical geometry.
    #[cfg(target_os = "macos")]
    let (x, y, logical_width, logical_height, physical_width, physical_height) = (
        raw_x,
        raw_y,
        raw_width,
        raw_height,
        (raw_width as f64 * scale_factor).round() as u32,
        (raw_height as f64 * scale_factor).round() as u32,
    );
    #[cfg(not(target_os = "macos"))]
    let (x, y, logical_width, logical_height, physical_width, physical_height) = (
        (raw_x as f64 / scale_factor).round() as i32,
        (raw_y as f64 / scale_factor).round() as i32,
        (raw_width as f64 / scale_factor).round() as u32,
        (raw_height as f64 / scale_factor).round() as u32,
        raw_width,
        raw_height,
    );

    Ok(ScreenMeta {
        index,
        x,
        y,
        logical_width,
        logical_height,
        physical_width,
        physical_height,
        scale_factor,
        is_primary: monitor.is_primary().unwrap_or(false),
        frame_url: frame_url(index),
        native_frame: false,
    })
}

/// Capture every screen as a raw RGBA frame. No PNG/JPEG encoding happens here,
/// so a dual 4K setup stays in the sub-second range. Run this off the main
/// thread so the hotkey callback never blocks the UI.
///
/// On macOS the modern ScreenCaptureKit path is preferred (single-shot, much
/// faster), with the xcap/CGWindowList path kept as an automatic fallback.
/// ScreenCaptureKit grab on macOS. The overlay windows are still hidden when
/// this runs, so every on-screen window is captured exactly as the user sees it
/// at the moment the hotkey was pressed. A fresh `SCShareableContent` is queried
/// each time (never a cached snapshot) so the frame can never be stale.
#[cfg(target_os = "macos")]
pub fn capture_with_screencapturekit(
    preserved_window_ids: &[u32],
    keep_shadow: bool,
) -> Result<Vec<RawScreen>, String> {
    capture_screencapturekit_impl(preserved_window_ids, keep_shadow)
}

/// xcap/CGWindowList grab. Used on non-macOS platforms and as the macOS
/// fallback; the caller hides the overlay windows first so they are not grabbed.
pub fn capture_with_xcap() -> Result<Vec<RawScreen>, String> {
    capture_with_xcap_impl()
}

fn capture_with_xcap_impl() -> Result<Vec<RawScreen>, String> {
    let diag_t0 = std::time::Instant::now();
    let monitors = Monitor::all().map_err(|e| e.to_string())?;
    println!(
        "[timing] xcap Monitor::all {}ms ({} monitor(s))",
        diag_t0.elapsed().as_secs_f64() * 1000.0,
        monitors.len()
    );
    let mut screens = Vec::with_capacity(monitors.len());

    for (index, monitor) in monitors.iter().enumerate() {
        let mut meta = monitor_meta(monitor, index)?;
        println!(
            "[transnap] capturing screen {index} '{}' ({}, {}) {}x{} @{:.2}x",
            monitor.name().unwrap_or_default(),
            meta.x,
            meta.y,
            meta.logical_width,
            meta.logical_height,
            meta.scale_factor
        );

        let cap_t0 = std::time::Instant::now();
        #[cfg(windows)]
        let rgba = {
            // xcap reports physical pixel geometry on Windows.
            let px = monitor.x().map_err(|e| e.to_string())?;
            let py = monitor.y().map_err(|e| e.to_string())?;
            let pw = monitor.width().map_err(|e| e.to_string())?;
            let ph = monitor.height().map_err(|e| e.to_string())?;
            let buf = capture_monitor_direct(px, py, pw as i32, ph as i32)?;
            // Keep metadata in sync with the pixels actually grabbed.
            meta.physical_width = pw;
            meta.physical_height = ph;
            meta.logical_width = (pw as f64 / meta.scale_factor).round() as u32;
            meta.logical_height = (ph as f64 / meta.scale_factor).round() as u32;
            buf
        };
        #[cfg(not(windows))]
        let rgba = {
            let image = monitor.capture_image().map_err(|e| e.to_string())?;
            meta.physical_width = image.width();
            meta.physical_height = image.height();
            meta.logical_width = (meta.physical_width as f64 / meta.scale_factor).round() as u32;
            meta.logical_height = (meta.physical_height as f64 / meta.scale_factor).round() as u32;
            image.into_raw()
        };
        println!(
            "[timing] screen {index} frame grab {}ms",
            cap_t0.elapsed().as_secs_f64() * 1000.0
        );
        screens.push(RawScreen {
            meta,
            rgba,
            #[cfg(target_os = "macos")]
            cg_image: None,
        });
    }

    println!(
        "[timing] xcap capture_with_xcap total {}ms",
        diag_t0.elapsed().as_secs_f64() * 1000.0
    );
    Ok(screens)
}

/// Direct GDI grab for one monitor in physical pixels.
///
/// xcap's `capture_image` runs a Rust-level BGRA -> RGBA swap over every pixel,
/// which is slow in a debug build. Here `GetDIBits` is handed BI_BITFIELDS
/// masks describing a memory layout of R,G,B,A, so the OS performs the channel
/// reorder while copying — no per-pixel Rust loop and no extra allocation.
#[cfg(windows)]
fn capture_monitor_direct(
    src_x: i32,
    src_y: i32,
    width: i32,
    height: i32,
) -> Result<Vec<u8>, String> {
    use windows::Win32::Graphics::Gdi::{
        BITMAPINFO, BITMAPINFOHEADER, BI_BITFIELDS, BI_RGB, BitBlt, CreateCompatibleBitmap,
        CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDIBits, GetWindowDC,
        HGDIOBJ, ReleaseDC, SelectObject, SRCCOPY,
    };
    use windows::Win32::UI::WindowsAndMessaging::GetDesktopWindow;

    /// BITMAPINFOHEADER followed by three channel masks. The stock BITMAPINFO
    /// only reserves one RGBQUAD, so a dedicated layout carries the BI_BITFIELDS
    /// red/green/blue masks that GetDIBits expects.
    #[repr(C)]
    struct BitmapInfoBitfields {
        header: BITMAPINFOHEADER,
        mask_red: u32,
        mask_green: u32,
        mask_blue: u32,
    }

    unsafe {
        let desktop = GetDesktopWindow();
        let screen_dc = GetWindowDC(Some(desktop));
        if screen_dc.0.is_null() {
            return Err("GetWindowDC returned an invalid HDC".to_string());
        }

        let mem_dc = CreateCompatibleDC(Some(screen_dc));
        let bitmap = CreateCompatibleBitmap(screen_dc, width, height);
        if bitmap.0.is_null() {
            let _ = DeleteDC(mem_dc);
            ReleaseDC(Some(desktop), screen_dc);
            return Err("CreateCompatibleBitmap failed".to_string());
        }

        SelectObject(mem_dc, HGDIOBJ(bitmap.0));

        let blit_t0 = std::time::Instant::now();
        BitBlt(
            mem_dc,
            0,
            0,
            width,
            height,
            Some(screen_dc),
            src_x,
            src_y,
            SRCCOPY,
        )
        .map_err(|e| format!("BitBlt failed: {e}"))?;
        println!(
            "[timing] direct BitBlt {}ms",
            blit_t0.elapsed().as_secs_f64() * 1000.0
        );

        let mut info = BitmapInfoBitfields {
            header: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                // Negative height => top-down rows, matching the frame's origin.
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_BITFIELDS.0,
                biSizeImage: (width as u32) * (height as u32) * 4,
                ..Default::default()
            },
            // Little-endian byte order R, G, B, A in the destination buffer.
            mask_red: 0x000000FF,
            mask_green: 0x0000FF00,
            mask_blue: 0x00FF0000,
        };

        let mut buffer = vec![0u8; (width as usize) * (height as usize) * 4];
        let dib_t0 = std::time::Instant::now();
        let scanned = GetDIBits(
            mem_dc,
            bitmap,
            0,
            height as u32,
            Some(buffer.as_mut_ptr() as *mut core::ffi::c_void),
            &mut info as *mut BitmapInfoBitfields as *mut BITMAPINFO,
            DIB_RGB_COLORS,
        );
        println!(
            "[timing] direct GetDIBits(RGBA) {}ms",
            dib_t0.elapsed().as_secs_f64() * 1000.0
        );

        // TEMP DIAG: read the same bitmap through BI_RGB (known-good BGRA byte
        // order) and compare pixel 0, to prove whether channels are swapped.
        let mut rgb_info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                biSizeImage: (width as u32) * (height as u32) * 4,
                ..Default::default()
            },
            bmiColors: [Default::default()],
        };
        let mut bgra_buffer = vec![0u8; (width as usize) * (height as usize) * 4];
        let rgb_scanned = GetDIBits(
            mem_dc,
            bitmap,
            0,
            height as u32,
            Some(bgra_buffer.as_mut_ptr() as *mut core::ffi::c_void),
            &mut rgb_info,
            DIB_RGB_COLORS,
        );
        let bf_first: Vec<u8> = buffer.iter().take(4).copied().collect();
        let rgb_first: Vec<u8> = bgra_buffer.iter().take(4).copied().collect();
        println!(
            "[diag] pixel0 BITFIELDS(RGBA) {bf_first:?} vs BI_RGB(BGRA) {rgb_first:?} (scanned={rgb_scanned})"
        );

        let _ = DeleteObject(HGDIOBJ(bitmap.0));
        let _ = DeleteDC(mem_dc);
        ReleaseDC(Some(desktop), screen_dc);

        // TEMP DIAG: inspect channel order and alpha to diagnose the color shift.
        if !buffer.is_empty() {
            let mut alpha_min = 255u8;
            let mut alpha_max = 0u8;
            let mut opaque = 0usize;
            for px in buffer.chunks_exact(4) {
                let alpha = px[3];
                if alpha < alpha_min {
                    alpha_min = alpha;
                }
                if alpha > alpha_max {
                    alpha_max = alpha;
                }
                if alpha == 255 {
                    opaque += 1;
                }
            }
            let first: Vec<u8> = buffer.iter().take(16).copied().collect();
            println!(
                "[diag] first 16 bytes (RGBA groups) {first:?} | alpha min={alpha_min} max={alpha_max} opaque={opaque}/{}",
                buffer.len() / 4
            );
        }

        if scanned == 0 {
            return Err("GetDIBits returned 0 scan lines".to_string());
        }
        Ok(buffer)
    }
}

/// Whether the host is running macOS 26 or later. The modern
/// `SCScreenshotConfiguration` single-shot API (which renders window drop
/// shadows, unlike the legacy `capture_image` path) is only available there.
#[cfg(target_os = "macos")]
fn is_macos_26_or_later() -> bool {
    use objc2_foundation::{NSOperatingSystemVersion, NSProcessInfo};
    NSProcessInfo::processInfo().isOperatingSystemAtLeastVersion(NSOperatingSystemVersion {
        majorVersion: 26,
        minorVersion: 0,
        patchVersion: 0,
    })
}

/// ScreenCaptureKit single-shot capture (macOS 14+). One CGImage per display,
/// read straight into tightly packed RGBA with no stream lifecycle to manage.
///
/// A fresh `SCShareableContent` is queried on every call rather than cached, so
/// the frames always reflect the screen at the instant the hotkey was pressed.
/// The overlay windows are hidden until this returns, so nothing needs to be
/// excluded and every on-screen window is frozen exactly as the user sees it.
///
/// On macOS 26+ this takes the modern `SCScreenshotConfiguration` path so the
/// frozen frame keeps each window's drop shadow pixel-for-pixel. The legacy
/// `capture_image` path remains for macOS 14/15, where that API is unavailable.
#[cfg(target_os = "macos")]
fn capture_screencapturekit_impl(
    preserved_window_ids: &[u32],
    keep_shadow: bool,
) -> Result<Vec<RawScreen>, String> {
    use screencapturekit::screenshot_manager::{
        CGImageExt, SCScreenshotConfiguration, SCScreenshotManager,
    };
    use screencapturekit::shareable_content::SCShareableContent;
    use screencapturekit::stream::{
        configuration::SCStreamConfiguration, content_filter::SCContentFilter,
    };

    // The modern shadow-preserving API exists only on macOS 26+, and the user
    // can switch the behaviour off, so both conditions must hold.
    let keep_shadows = keep_shadow && is_macos_26_or_later();

    let monitors = Monitor::all().map_err(|e| e.to_string())?;

    // Always query the current shareable content; never reuse a stale snapshot.
    let content = SCShareableContent::get().map_err(|e| e.to_string())?;

    let current_pid = std::process::id() as i32;

    let mut screens = Vec::with_capacity(monitors.len());

    // G58: exclude every window owned by this process from the grab, so the
    // frozen frame never contains our own overlays/dim UI regardless of timing.
    // G61: the shelf panel is the exception — when it is open it is part of the
    // screen the user expects frozen, so its window ID is passed in and kept.
    let all_windows = content.windows();
    let self_windows: Vec<_> = all_windows
        .iter()
        .filter(|sc_window| {
            let is_self = sc_window
                .owning_application()
                .map(|app| app.process_id())
                .unwrap_or(-1)
                == current_pid;
            let is_preserved = preserved_window_ids.contains(&sc_window.window_id());
            is_self && !is_preserved
        })
        .collect();

    for (index, monitor) in monitors.iter().enumerate() {
        let meta = monitor_meta(monitor, index)?;
        let display_id = monitor.id().map_err(|e| e.to_string())?;

        let displays = content.displays();
        let display = displays
            .iter()
            .find(|candidate| candidate.display_id() == display_id)
            .ok_or_else(|| format!("display {display_id} not found in shareable content"))?;

        // Exclude all of this process's windows so the frozen frame never
        // contains our own overlay/panel UI regardless of timing.
        let filter = SCContentFilter::create()
            .with_display(display)
            .with_excluding_windows(&self_windows)
            .build()
            .map_err(|e| e.to_string())?;

        // macOS 26+ uses the modern screenshot API with ignoreShadows=false so
        // every window drop shadow is baked into the frozen frame. Older systems
        // fall back to the legacy single-shot API, where that API is unavailable.
        let image = if keep_shadows {
            let configuration = SCScreenshotConfiguration::new()
                .map_err(|e| e.to_string())?
                .with_width(meta.physical_width as usize)
                .with_height(meta.physical_height as usize)
                .with_ignore_shadows(false);
            SCScreenshotManager::capture_screenshot(&filter, &configuration)
                .map_err(|e| e.to_string())?
                .sdr_image()
                .ok_or_else(|| "capture returned no SDR frame".to_string())?
        } else {
            let configuration = SCStreamConfiguration::new()
                .with_width(meta.physical_width)
                .with_height(meta.physical_height);
            SCScreenshotManager::capture_image(&filter, &configuration)
                .map_err(|e| e.to_string())?
        };
        let rgba = image.rgba_data().map_err(|e| e.to_string())?;

        let expected = meta.physical_width as usize * meta.physical_height as usize * 4;
        if rgba.len() != expected {
            return Err(format!(
                "frame size mismatch for display {display_id}: got {} bytes, expected {expected}",
                rgba.len()
            ));
        }

        let mut meta = meta;
        meta.native_frame = true;
        screens.push(RawScreen {
            meta,
            rgba,
            cg_image: Some(image.clone()),
        });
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
    /// ScreenCaptureKit window layer (z-order). The frontend sorts descending so
    /// the topmost window under the cursor wins, front and back alike.
    pub layer: i32,
}

/// Axis-aligned rectangle in global logical coordinates used for the
/// occlusion calculation. Coordinates are signed so multi-monitor setups with
/// negative origins work without special cases. Only the xcap fallback needs
/// this geometry; the ScreenCaptureKit path reads each window's real frame.
#[cfg(not(target_os = "macos"))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Rect {
    x: i32,
    y: i32,
    w: u32,
    h: u32,
}

#[cfg(not(target_os = "macos"))]
impl Rect {
    fn right(&self) -> i32 {
        self.x + self.w as i32
    }

    fn bottom(&self) -> i32 {
        self.y + self.h as i32
    }

    fn intersects(&self, other: &Rect) -> bool {
        self.x < other.right()
            && other.x < self.right()
            && self.y < other.bottom()
            && other.y < self.bottom()
    }

    /// Return the parts of `self` that lie outside `other` (0–4 rectangles).
    fn subtract(&self, other: &Rect) -> Vec<Rect> {
        if !self.intersects(other) {
            return vec![*self];
        }
        let mut out = Vec::with_capacity(4);
        // Full-width top and bottom strips.
        if self.y < other.y {
            out.push(Rect {
                x: self.x,
                y: self.y,
                w: self.w,
                h: (other.y - self.y) as u32,
            });
        }
        if self.bottom() > other.bottom() {
            out.push(Rect {
                x: self.x,
                y: other.bottom(),
                w: self.w,
                h: (self.bottom() - other.bottom()) as u32,
            });
        }
        // The vertical span covered by `other`, used for the side strips.
        let span_y = self.y.max(other.y);
        let span_bottom = self.bottom().min(other.bottom());
        let span_h = (span_bottom - span_y) as u32;
        if self.x < other.x {
            out.push(Rect {
                x: self.x,
                y: span_y,
                w: (other.x - self.x) as u32,
                h: span_h,
            });
        }
        if self.right() > other.right() {
            out.push(Rect {
                x: other.right(),
                y: span_y,
                w: (self.right() - other.right()) as u32,
                h: span_h,
            });
        }
        out
    }
}

/// True when `candidate` has any area left after every higher window is
/// subtracted. Windows returned by xcap are ordered front to back, so each
/// previously accepted rectangle covers the candidate.
#[cfg(not(target_os = "macos"))]
fn is_any_part_visible(candidate: Rect, covered: &[Rect]) -> bool {
    let mut visible = vec![candidate];
    for blocker in covered {
        visible = visible
            .iter()
            .flat_map(|piece| piece.subtract(blocker))
            .collect();
        if visible.is_empty() {
            return false;
        }
    }
    true
}

/// True when `candidate` overlaps at least one physical display. xcap can list
/// windows parked entirely outside every screen (e.g. moved off the top edge);
/// they can never be seen or clicked, so they are not capture targets.
#[cfg(not(target_os = "macos"))]
fn intersects_any_screen(candidate: Rect, screens: &[Rect]) -> bool {
    screens.iter().any(|screen| candidate.intersects(screen))
}

/// Minimum usable window edge in logical pixels. Smaller rectangles are UI
/// chrome (pop-up menus, tooltips, candidate strips), not capture targets.
const MIN_WINDOW_EDGE: u32 = 50;
/// A wide, short strip is a menu bar or input-method candidate bar rather than
/// an application window, even when its owner is not on the system list.
const STRIP_MAX_HEIGHT: u32 = 90;
const STRIP_MIN_WIDTH: u32 = 400;

/// System-level owners that paint the menu bar, Dock and desktop widgets. Their
/// windows cover whole screens but are never something the user wants to snip,
/// so they are filtered by owner name (matched case-insensitively, with both
/// English and the localized Chinese labels).
fn is_system_owner(owner: &str) -> bool {
    let name = owner.to_lowercase();
    const SYSTEM_OWNERS: [&str; 6] = [
        "window server",
        "dock",
        "程序坞",
        "notification center",
        "通知中心",
        "control center",
    ];
    SYSTEM_OWNERS.iter().any(|item| name == *item)
}

/// Helper processes (Chromium renderers, background utilities) can create
/// full-screen, title-less placeholder windows — e.g. a blank white window the
/// user never interacts with. An app's visible windows are owned by its main
/// process, whose name is the app name without a "Helper" suffix, so matching
/// that suffix identifies internal chrome rather than capture targets.
fn is_helper_owner(owner: &str) -> bool {
    let name = owner.to_lowercase();
    name == "helper" || name.ends_with(" helper")
}

/// Tauri's wry runtime assigns this default title to every window that does not
/// call `.title(...)` (see `WindowBuilder::new` in tauri-runtime-wry). Our
/// borderless auxiliary windows — the shelf panel, edge handle, pin images and
/// the full-screen capture overlays — keep it, while the real app windows set
/// an explicit product/tool title. The value is identical on macOS and Windows
/// because both platforms build their windows through wry.
const AUX_WINDOW_DEFAULT_TITLE: &str = "Tauri App";

/// Decide whether a window is eligible for automatic detection. The rules, in
/// order:
/// 1. our own borderless auxiliary windows are excluded by their framework
///    default title, while our real app windows (the main/settings window, the
///    toolbox and history search) stay pickable;
/// 2. minimised windows are excluded;
/// 3. system chrome (menu bar / Dock / desktop widgets) is excluded by owner;
/// 4. helper-process placeholder windows are excluded by owner;
/// 5. tiny windows and wide, short strips (input candidate bars) are excluded;
/// 6. windows outside every screen, or fully covered, are excluded separately.
///
/// Shared by every platform: the macOS path uses it to filter `xcap::Window`
/// (whose order is the real front-to-back z-order from `CGWindowList`), and the
/// other platforms use it in their own enumeration.
fn is_eligible_window(window: &xcap::Window, current_pid: u32, width: u32, height: u32) -> bool {
    if window.pid().unwrap_or(0) == current_pid {
        // The full-screen capture overlays are hidden while this list is built
        // and never reach here; the remaining default-title windows are the
        // shelf/edge/pin chrome, which must not be picked.
        let title = window.title().unwrap_or_default();
        if title.is_empty() || title == AUX_WINDOW_DEFAULT_TITLE {
            return false;
        }
    }
    if window.is_minimized().unwrap_or(false) {
        return false;
    }
    let owner = window.app_name().unwrap_or_default();
    if is_system_owner(&owner) || is_helper_owner(&owner) {
        return false;
    }
    if width < MIN_WINDOW_EDGE || height < MIN_WINDOW_EDGE {
        return false;
    }
    if height < STRIP_MAX_HEIGHT && width > STRIP_MIN_WIDTH {
        return false;
    }
    true
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub fn get_window_rects() -> Result<Vec<WindowRect>, String> {
    let current_pid = std::process::id();
    // xcap restricts this to on-screen windows (ExcludeDesktopElements), orders
    // them front-to-back, and reports frames in the same y-down (top-left
    // origin) global space the overlay uses, so no coordinate flip is needed.
    let windows = xcap::Window::all().map_err(|e| e.to_string())?;

    let mut rects = Vec::new();
    for window in windows {
        let width = window.width().map_err(|e| e.to_string())?;
        let height = window.height().map_err(|e| e.to_string())?;
        if !is_eligible_window(&window, current_pid, width, height) {
            continue;
        }
        let cg_x = window.x().map_err(|e| e.to_string())?;
        let cg_y = window.y().map_err(|e| e.to_string())?;
        rects.push(WindowRect {
            x: cg_x,
            y: cg_y,
            width,
            height,
            // Order, not layer, now carries the z-order; kept for the struct.
            layer: 0,
        });
    }

    // No re-sort: the z-order returned by xcap is the source of truth.
    Ok(rects)
}

/// Windows/other platforms: enumerate through xcap. Occlusion is still
/// approximated with rectangle subtraction there; `layer` is reported as 0
/// because xcap does not expose the platform window layer.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub fn get_window_rects() -> Result<Vec<WindowRect>, String> {
    let current_pid = std::process::id();
    let windows = xcap::Window::all().map_err(|error| error.to_string())?;
    let monitors = xcap::Monitor::all().map_err(|error| error.to_string())?;
    // Keep each monitor's physical rect together with its scale factor. The
    // occlusion pass works in physical pixels, while the rectangles handed to
    // the webview must be logical (the overlay hit-tests logical client
    // coordinates). xcap reports physical pixels on Windows, so converting only
    // at the boundary keeps both spaces consistent.
    let monitor_infos: Vec<(Rect, f64)> = monitors
        .iter()
        .map(|monitor| {
            let rect = Rect {
                x: monitor.x().unwrap_or(0),
                y: monitor.y().unwrap_or(0),
                w: monitor.width().unwrap_or(0),
                h: monitor.height().unwrap_or(0),
            };
            let scale = monitor.scale_factor().unwrap_or(1.0) as f64;
            (rect, scale)
        })
        .collect();
    let screens: Vec<Rect> = monitor_infos.iter().map(|(rect, _)| *rect).collect();
    let mut rects = Vec::new();
    let mut covered: Vec<Rect> = Vec::new();

    for window in windows {
        let x = window.x().map_err(|error| error.to_string())?;
        let y = window.y().map_err(|error| error.to_string())?;
        let width = window.width().map_err(|error| error.to_string())?;
        let height = window.height().map_err(|error| error.to_string())?;
        if !is_eligible_window(&window, current_pid, width, height) {
            continue;
        }
        let candidate = Rect {
            x,
            y,
            w: width,
            h: height,
        };
        if !intersects_any_screen(candidate, &screens) {
            continue;
        }
        if !is_any_part_visible(candidate, &covered) {
            continue;
        }
        covered.push(candidate);
        // Convert the physical rectangle to the logical space the webview uses.
        let scale = scale_for_physical_point(x, y, &monitor_infos);
        rects.push(WindowRect {
            x: (x as f64 / scale).round() as i32,
            y: (y as f64 / scale).round() as i32,
            width: (width as f64 / scale).round() as u32,
            height: (height as f64 / scale).round() as u32,
            layer: 0,
        });
    }

    Ok(rects)
}

/// Scale factor of the monitor containing the given physical point. Falls back
/// to 1.0 when the point lies outside every listed monitor (off-screen windows).
#[cfg(not(target_os = "macos"))]
fn scale_for_physical_point(x: i32, y: i32, monitor_infos: &[(Rect, f64)]) -> f64 {
    monitor_infos
        .iter()
        .find(|(rect, _)| {
            x >= rect.x && x < rect.right() && y >= rect.y && y < rect.bottom()
        })
        .map(|(_, scale)| *scale)
        .unwrap_or(1.0)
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

    use super::{is_helper_owner, is_system_owner};

    // Occlusion geometry only exists on the xcap (non-macOS) path, so its
    // tests live in a platform-gated submodule.
    #[cfg(not(target_os = "macos"))]
    mod occlusion {
        use super::super::{Rect, intersects_any_screen, is_any_part_visible, is_eligible_window};

        fn rect(x: i32, y: i32, w: u32, h: u32) -> Rect {
            Rect { x, y, w, h }
        }

        #[test]
        fn subtract_disjoint_is_identity() {
            let a = rect(0, 0, 100, 100);
            let b = rect(200, 200, 50, 50);
            assert_eq!(a.subtract(&b), vec![a]);
        }

        #[test]
        fn subtract_full_cover_is_empty() {
            let a = rect(0, 0, 100, 100);
            let b = rect(0, 0, 100, 100);
            assert!(a.subtract(&b).is_empty());
            // A larger blocker also fully covers the smaller rectangle.
            let b = rect(-20, -20, 200, 200);
            assert!(a.subtract(&b).is_empty());
        }

        #[test]
        fn subtract_partial_cover_preserves_area() {
            let a = rect(0, 0, 100, 100);
            let b = rect(50, 50, 100, 100); // covers the bottom-right quadrant
            let pieces = a.subtract(&b);
            let remaining: u32 = pieces.iter().map(|p| p.w * p.h).sum();
            // 10000 total minus the 50x50 overlap.
            assert_eq!(remaining, 10_000 - 2_500);
        }

        #[test]
        fn fully_occluded_window_is_hidden() {
            let candidate = rect(0, 0, 100, 100);
            // Two blockers that together cover the whole candidate.
            let covered = vec![rect(0, 0, 100, 50), rect(0, 50, 100, 50)];
            assert!(!is_any_part_visible(candidate, &covered));
        }

        #[test]
        fn partially_occluded_window_stays_visible() {
            let candidate = rect(0, 0, 100, 100);
            let covered = vec![rect(0, 0, 100, 80)];
            assert!(is_any_part_visible(candidate, &covered));
        }

        #[test]
        fn negative_origin_occlusion_works() {
            // Multi-monitor windows can have negative coordinates.
            let candidate = rect(-200, -100, 100, 100);
            let blocker = rect(-200, -100, 100, 100);
            assert!(!is_any_part_visible(candidate, &[blocker]));
        }

        #[test]
        fn off_screen_window_is_rejected() {
            // A window parked entirely above the displays (its bottom is still < 0).
            let candidate = rect(0, -1060, 1280, 960);
            let screens = vec![rect(0, 0, 1920, 1080), rect(-1920, 0, 1920, 1080)];
            assert!(!intersects_any_screen(candidate, &screens));
        }

        #[test]
        fn partially_on_screen_window_is_kept() {
            // Overlapping the edge of a display by even a sliver keeps it eligible.
            let candidate = rect(0, -40, 500, 200);
            let screens = vec![rect(0, 0, 1920, 1080)];
            assert!(intersects_any_screen(candidate, &screens));
        }

        #[test]
        fn negative_screen_overlap_is_recognized() {
            // A window on the left monitor uses negative coordinates.
            let candidate = rect(-1855, 33, 326, 1029);
            let screens = vec![rect(0, 0, 1920, 1080), rect(-1920, 0, 1920, 1080)];
            assert!(intersects_any_screen(candidate, &screens));
        }

        #[test]
        fn real_windows_survive_occlusion_filter() {
            // Replay the full get_window_rects pipeline against the live window
            // list. The filter must never wipe out every on-screen window.
            let current_pid = std::process::id();
            let windows = xcap::Window::all().expect("list windows");
            let mut eligible = 0usize;
            let mut accepted = 0usize;
            let mut covered: Vec<Rect> = Vec::new();

            for window in windows {
                let (x, y, w, h) = (
                    window.x().unwrap(),
                    window.y().unwrap(),
                    window.width().unwrap(),
                    window.height().unwrap(),
                );
                if !is_eligible_window(&window, current_pid, w, h) {
                    continue;
                }
                eligible += 1;
                let candidate = Rect { x, y, w, h };
                if is_any_part_visible(candidate, &covered) {
                    covered.push(candidate);
                    accepted += 1;
                }
            }
            println!("eligible={eligible} accepted-after-occlusion={accepted}");
            assert!(eligible > 0, "expected eligible windows on the desktop");
            assert!(accepted > 0, "occlusion filter must not hide every window");
            assert!(accepted <= eligible);
        }
    }

    #[test]
    fn system_owners_are_recognized() {
        assert!(is_system_owner("Window Server"));
        assert!(is_system_owner("程序坞"));
        assert!(is_system_owner("Dock"));
        assert!(is_system_owner("通知中心"));
        assert!(is_system_owner("Notification Center"));
        // Normal applications and unrelated names are not system owners.
        assert!(!is_system_owner("Microsoft Edge"));
        assert!(!is_system_owner("微信"));
        assert!(!is_system_owner("Happy Type"));
    }

    #[test]
    fn helper_owners_are_recognized() {
        assert!(is_helper_owner("Doubao Browser Helper"));
        assert!(is_helper_owner("Mac Mouse Fix Helper"));
        assert!(is_helper_owner("Helper"));
        // Main app processes and ordinary apps keep their visible windows.
        assert!(!is_helper_owner("Microsoft Edge"));
        assert!(!is_helper_owner("Doubao Browser"));
        assert!(!is_helper_owner("微信"));
    }
}
