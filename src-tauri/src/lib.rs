mod batch;
mod boyenote;
mod capture;
mod clipboard_watch;
mod config;
mod explain;
mod feedback;
mod hashing;
mod http_util;
#[cfg(target_os = "macos")]
mod login_item;
#[cfg(target_os = "windows")]
#[allow(dead_code)]
mod native_splash;
// On other platforms the splash is a no-op; call sites stay cfg-free.
#[cfg(not(target_os = "windows"))]
#[allow(dead_code)]
mod native_splash {
    pub fn show() {}
    pub fn close() {}
}
mod ocr;
mod paste;
mod pin;
mod qr;
mod rename;
mod secrets;
mod selection;
mod sleep;
mod store;
mod translate;
mod tray;

use std::time::Duration;

use tauri::{AppHandle, Emitter, EventTarget, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

/// Set only by the tray "退出" item. While false, a Cmd+Q / Dock quit is
/// intercepted and the app keeps running in the menu bar instead.
static REAL_EXIT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Process-wide handle so the Objective-C terminate callback can reach Tauri.
#[cfg(target_os = "macos")]
static APP_HANDLE: std::sync::OnceLock<AppHandle> = std::sync::OnceLock::new();

/// Real termination path: mark the flag so the terminate callback allows it,
/// then ask Tauri to exit. Called exclusively from the tray menu.
pub(crate) fn request_real_exit(app: &AppHandle) {
    use std::sync::atomic::Ordering;
    REAL_EXIT.store(true, Ordering::Relaxed);
    app.exit(0);
}

/// Bring the app to the foreground so a native panel can attach to a real key
/// window. The full-screen overlays are always-on-top and the main window is
/// hidden during a capture, which otherwise leaves a file dialog with no valid
/// host window and makes AppKit fall back to a blocking, invisible panel.
fn activate_app() {
    #[cfg(target_os = "macos")]
    {
        use objc2::MainThreadMarker;
        use objc2_app_kit::NSApplication;
        let mtm = MainThreadMarker::new().expect("activate on main thread");
        let app = NSApplication::sharedApplication(mtm);
        // Transnap is a permanent accessory (LSUIElement) app: never change the
        // activation policy here, just bring it to the front so the borderless
        // overlay can become key and receive keyboard/mouse events.
        #[allow(deprecated)]
        app.activateIgnoringOtherApps(true);
    }
}

/// Bring the app to the front on the main thread, safe to call from any menu
/// or event handler. Transnap is a permanent accessory, so this only activates
/// the app (letting its window become key) and never changes the policy.
#[cfg(target_os = "macos")]
fn activate_app_any_thread(app: &AppHandle) {
    let _ = app.run_on_main_thread(activate_app);
}

/// `applicationShouldTerminate:` callback. The tray "退出" item sets the
/// real-exit flag and returns NSTerminateNow; any other quit (Cmd+Q / Dock
/// menu) is cancelled, the window hidden and the app moved to the
/// menu-bar-only (accessory) state while the process stays alive.
#[cfg(target_os = "macos")]
unsafe extern "C-unwind" fn app_should_terminate(
    _this: *mut objc2::runtime::AnyObject,
    _cmd: objc2::runtime::Sel,
    _sender: *mut objc2::runtime::AnyObject,
) -> objc2::ffi::NSInteger {
    use std::sync::atomic::Ordering;
    // NSTerminateNow: allow the real (tray) termination.
    if REAL_EXIT.load(Ordering::Relaxed) {
        return 1;
    }
    // NSTerminateCancel: hide the window. The app is already a permanent
    // accessory, so no policy change is needed; it stays resident in the menu bar.
    if let Some(app) = APP_HANDLE.get()
        && let Some(main) = app.get_webview_window("main")
        && let Err(error) = main.hide()
    {
        eprintln!("[transnap] failed to hide main window: {error}");
    }
    0
}

/// Dynamically add `applicationShouldTerminate:` to tao's existing app
/// delegate, which does not implement it by default. Runs once on the main
/// thread during setup.
#[cfg(target_os = "macos")]
fn install_terminate_handler() {
    use objc2::MainThreadMarker;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2_app_kit::NSApplication;

    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    let ns_app = NSApplication::sharedApplication(mtm);
    let Some(delegate) = ns_app.delegate() else {
        eprintln!("[transnap] no app delegate to attach terminate handler");
        return;
    };

    let delegate_ptr = Retained::as_ptr(&delegate) as *const AnyObject as *mut AnyObject;
    let cls_ptr = unsafe { objc2::ffi::object_getClass(delegate_ptr.cast()) };
    let Some(cls) = (unsafe { cls_ptr.as_ref() }) else {
        return;
    };

    // Signature: NSInteger (q) return, self (@), _cmd (:), sender (@).
    let types = c"q@:@";
    let selector = Sel::register(c"applicationShouldTerminate:");
    let fn_ptr: unsafe extern "C-unwind" fn(
        *mut AnyObject,
        Sel,
        *mut AnyObject,
    ) -> objc2::ffi::NSInteger = app_should_terminate;
    let imp: Imp = unsafe { std::mem::transmute(fn_ptr) };

    let ok = unsafe {
        objc2::ffi::class_addMethod(
            cls as *const AnyClass as *mut AnyClass,
            selector,
            imp,
            types.as_ptr(),
        )
    };
    if !ok.as_bool() {
        eprintln!("[transnap] failed to add applicationShouldTerminate: handler");
    }
}

/// Force the crosshair cursor as soon as the overlays appear. The page also
/// sets `cursor: crosshair`, but WKWebView does not always push a fresh
/// NSCursor when its window is ordered in programmatically.
#[cfg(target_os = "macos")]
fn set_crosshair_cursor(app: &AppHandle) {
    let _ = app.run_on_main_thread(|| {
        use objc2_app_kit::NSCursor;
        NSCursor::crosshairCursor().set();
    });
}

/// Restore the normal arrow cursor when the overlays go away.
fn set_arrow_cursor(_app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let _ = _app.run_on_main_thread(|| {
            use objc2_app_kit::NSCursor;
            NSCursor::arrowCursor().set();
        });
    }
}

/// Disable the DWM entrance/transition animation for a borderless overlay so
/// the window appears instantly (no scale-up or fade) when ordered in. The
/// attribute is set once at creation and persists for the window's lifetime.
#[cfg(target_os = "windows")]
fn disable_window_transitions(window: &tauri::WebviewWindow) {
    use windows::Win32::Foundation::{HWND, TRUE};
    use windows::Win32::Graphics::Dwm::{DWMWA_TRANSITIONS_FORCEDISABLED, DwmSetWindowAttribute};

    let Ok(raw_hwnd) = window.hwnd() else {
        return;
    };
    // Tauri's HWND comes from its own windows-crate version; re-wrap the raw
    // window pointer for the windows-crate version this crate links.
    let hwnd = HWND(raw_hwnd.0);
    let force = TRUE;
    let result = unsafe {
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_TRANSITIONS_FORCEDISABLED,
            &force as *const _ as *const core::ffi::c_void,
            std::mem::size_of_val(&force) as u32,
        )
    };
    if let Err(error) = result {
        eprintln!("[transnap] failed to disable window transitions: {error}");
    }
}

/// Raw pointer to the active local NSEvent monitor. Only the main thread ever
/// dereferences it; the pointer itself is just a machine word, so storing it
/// behind a `Mutex` is `Send`.
#[cfg(target_os = "macos")]
static FOCUS_MONITOR: std::sync::Mutex<Option<usize>> = std::sync::Mutex::new(None);

/// Whether the eraser tool is active. The focus monitor otherwise forces the
/// crosshair on every mouse move, which would double up with the eraser's
/// DOM-followed glyph. While this is set, the monitor keeps the native pointer
/// transparent *inside* the canvas so only the eraser glyph is visible.
#[cfg(target_os = "macos")]
static ERASER_CURSOR_ACTIVE: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Whether the pointer is currently inside the annotation canvas while the
/// eraser is active. Outside the canvas the native crosshair is restored, so
/// leaving the region never leaves the pointer missing.
#[cfg(target_os = "macos")]
static ERASER_POINTER_INSIDE: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Whether a modal OCR/translation/QR panel is showing. The pointer then reads
/// as a normal arrow rather than the crosshair used for region selection.
#[cfg(target_os = "macos")]
static PANEL_MODE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Timestamp (ms) of the most recent Esc seen by the capture monitor. Two Esc
/// presses within a short window force a backend dismiss even if the frontend
/// is wedged, giving the user a reliable way out without restarting the app.
#[cfg(target_os = "macos")]
static LAST_ESCAPE_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Window within which a second Esc is treated as a force-quit request.
#[cfg(target_os = "macos")]
const ESCAPE_FORCE_QUIT_WINDOW_MS: u64 = 800;

/// Labels of pin windows currently in click-through mode. The polling thread
/// reads this set to decide which windows ignore cursor events.
static PIN_THROUGH_IDS: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// Whether the click-through polling thread is currently alive.
static PIN_POLL_RUNNING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Last toolbar-visibility state pushed to each pin, so an event is emitted
/// only when the value actually changes.
static PIN_HOVER_STATE: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<String, bool>>,
> = std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

/// Height of the pin toolbar strip in logical points. It must match the
/// `TOOLBAR_H` constant in PinWindow.tsx; the cursor keeps this strip
/// interactive even while the rest of the pin is click-through.
pub(crate) const PIN_TOOLBAR_H: f64 = 44.0;

/// Fixed width of the independent pin toolbar window in logical points. It must
/// match `BAR_W` in PinToolbar.tsx and is wide enough for every toolbar button
/// (including close) to fit regardless of the image window's width.
pub(crate) const PIN_BAR_W: f64 = 560.0;

/// Label of the toolbar window paired with a given image window.
pub(crate) fn pin_bar_label(id: &str) -> String {
    format!("{id}-bar")
}

/// Raw pointer to the local NSEvent monitor that catches Esc while the shelf
/// is open, so the panel can close without being a key webview.
#[cfg(target_os = "macos")]
static SHELF_ESC_MONITOR: std::sync::Mutex<Option<usize>> = std::sync::Mutex::new(None);

/// A full-screen overlay only receives mouse events while it is the key window.
/// With one overlay per display, moving the pointer to another screen leaves
/// that window non-key and it gets no move/hover events, so the crosshair and
/// window highlight appear frozen until a click. This local monitor runs before
/// AppKit dispatches each event and makes the overlay under the *global* pointer
/// key, after which its WKWebView forwards events normally. The very first
/// event on a new screen is dropped, but pointer streams are continuous so the
/// user never notices.
/// A borderless, transparent overlay returns `NO` from `canBecomeKeyWindow`
/// by default, so it can never become the key window and its WKWebView never
/// receives keyboard events (Enter/Esc and the annotation letter shortcuts).
/// Move the instance onto a tiny NSWindow subclass that allows becoming key
/// (and main). Other windows are untouched.
#[cfg(target_os = "macos")]
fn allow_overlay_to_become_key(ns_window: *mut objc2_app_kit::NSWindow) {
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
    use objc2::{class, sel};

    extern "C-unwind" fn can_become_key(_this: *mut AnyObject, _cmd: Sel) -> Bool {
        Bool::YES
    }
    extern "C-unwind" fn can_become_main(_this: *mut AnyObject, _cmd: Sel) -> Bool {
        Bool::YES
    }

    let name = c"TransnapCaptureWindow";
    let subclass = match AnyClass::get(name) {
        Some(existing) => existing,
        None => {
            let mut builder = ClassBuilder::new(name, class!(NSWindow))
                .expect("allocate capture window subclass");
            // Pointer (non-HRTB) fn pointers, which MethodImplementation supports.
            let can_key: extern "C-unwind" fn(*mut AnyObject, Sel) -> Bool = can_become_key;
            let can_main: extern "C-unwind" fn(*mut AnyObject, Sel) -> Bool = can_become_main;
            // SAFETY: the selectors and `Bool` return match NSWindow's overrides.
            unsafe {
                builder.add_method(sel!(canBecomeKeyWindow), can_key);
                builder.add_method(sel!(canBecomeMainWindow), can_main);
            }
            builder.register()
        }
    };

    // SAFETY: `subclass` is an NSWindow subclass and the instance is an NSWindow.
    unsafe {
        objc2::ffi::object_setClass(
            ns_window as *mut objc2::runtime::AnyObject,
            subclass as *const AnyClass,
        );
    }
}

/// Identifier used to locate the native frame view inside the content view.
#[cfg(target_os = "macos")]
const FRAME_VIEW_ID: &str = "transnap-frame-layer";

/// Install an opaque, full-screen `NSImageView` beneath the WKWebView and make
/// the webview transparent. The native image view — not the web canvas — is
/// what guarantees the frozen frame is always opaque and covers the whole
/// display, so live content (e.g. a playing video) can never show through.
#[cfg(target_os = "macos")]
fn install_native_frame_layer(ns_window: *mut objc2_app_kit::NSWindow) {
    use objc2::{MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{
        NSAutoresizingMaskOptions, NSImageFrameStyle, NSImageScaling, NSImageView,
        NSUserInterfaceItemIdentification, NSWindowOrderingMode,
    };
    use objc2_foundation::{NSNumber, NSObjectNSKeyValueCoding, NSString};

    let mtm = MainThreadMarker::new().expect("install frame layer on main thread");
    let Some(ns_window) = (unsafe { ns_window.as_ref() }) else {
        return;
    };
    let Some(content) = ns_window.contentView() else {
        return;
    };

    // Already installed on a reused window: nothing to do.
    if content.subviews().iter().any(|view| {
        view.identifier()
            .map(|id| id.to_string() == FRAME_VIEW_ID)
            .unwrap_or(false)
    }) {
        return;
    }

    let image_view = NSImageView::initWithFrame(NSImageView::alloc(mtm), content.bounds());
    image_view.setAutoresizingMask(
        NSAutoresizingMaskOptions::ViewWidthSizable | NSAutoresizingMaskOptions::ViewHeightSizable,
    );
    image_view.setImageScaling(NSImageScaling::ScaleAxesIndependently);
    image_view.setImageFrameStyle(NSImageFrameStyle::None);
    image_view.setIdentifier(Some(&NSString::from_str(FRAME_VIEW_ID)));
    // The image view must never be a hit-test target; the webview owns input.
    image_view.setHidden(false);

    // The WKWebView is the content view's first subview in the Tauri tree.
    let webview = content.subviews().firstObject();
    content.addSubview_positioned_relativeTo(
        &image_view,
        NSWindowOrderingMode::Below,
        webview.as_deref(),
    );

    // WKWebView draws an opaque background by default; disable it so the native
    // frame view shows through wherever the page itself is transparent.
    if let Some(webview) = webview {
        let no = NSNumber::numberWithBool(false);
        unsafe {
            webview.setValue_forKey(Some(&no), &NSString::from_str("drawsBackground"));
        }
    }
}

/// Rasterize a Core Graphics image into a native AppKit image that composites
/// correctly inside an overlay window. A plain `initWithCGImage` produces an
/// `NSCGImageSnapshotRep` that does not composite; the block-rasterized image
/// does. Runs on the main thread; `logical_size` is the display size in points.
#[cfg(target_os = "macos")]
fn rasterized_ns_image(
    cg: &objc2_core_graphics::CGImage,
    logical_size: objc2_foundation::NSSize,
) -> objc2::rc::Retained<objc2_app_kit::NSImage> {
    use objc2_app_kit::NSImage;

    // ScreenCaptureKit vends frames without an attached color space. Give the
    // frame an sRGB color space so its colors are interpreted consistently.
    // Retain the result as an owned image so it can move into the drawing block.
    let srgb_name = unsafe { objc2_core_graphics::kCGColorSpaceSRGB };
    let owned_cg = objc2_core_graphics::CGColorSpace::with_name(Some(srgb_name))
        .and_then(|cs| objc2_core_graphics::CGImage::new_copy_with_color_space(Some(cg), Some(&cs)))
        .or_else(|| objc2_core_graphics::CGImage::new_copy(Some(cg)))
        .expect("retain a CGImage");

    let width = logical_size.width;
    let height = logical_size.height;
    let block = block2::RcBlock::new(move |_dirty: objc2_core_foundation::CGRect| {
        if let Some(graphics) = objc2_app_kit::NSGraphicsContext::currentContext() {
            let context = graphics.CGContext();
            let rect = objc2_core_foundation::CGRect::new(
                objc2_core_foundation::CGPoint::new(0.0, 0.0),
                objc2_core_foundation::CGSize::new(width, height),
            );
            objc2_core_graphics::CGContext::draw_image(Some(&context), rect, Some(&owned_cg));
        }
        objc2::runtime::Bool::new(true)
    });
    NSImage::imageWithSize_flipped_drawingHandler(logical_size, false, &block)
}

/// Replace the native frame view's image for one overlay window. Runs on the
/// main thread; `logical_size` is the display size in points.
#[cfg(target_os = "macos")]
fn update_native_frame_layer(
    ns_window: &objc2_app_kit::NSWindow,
    cg_image: &screencapturekit::screenshot_manager::CGImage,
    logical_size: objc2_foundation::NSSize,
) {
    use objc2_app_kit::NSUserInterfaceItemIdentification;
    let Some(content) = ns_window.contentView() else {
        return;
    };
    let Some(frame_view) = content.subviews().iter().find(|view| {
        view.identifier()
            .map(|id| id.to_string() == FRAME_VIEW_ID)
            .unwrap_or(false)
    }) else {
        return;
    };

    let native_cg = unsafe { &*(cg_image.as_ptr() as *const objc2_core_graphics::CGImage) };
    let ns_image = rasterized_ns_image(native_cg, logical_size);
    if let Some(image_view) = frame_view.downcast_ref::<objc2_app_kit::NSImageView>() {
        image_view.setImage(Some(&ns_image));
    }
}

/// Decode an in-page PNG (the annotated result) and paint it into the native
/// frame view so the selection keeps the annotations after the annotator leaves.
#[cfg(target_os = "macos")]
fn update_native_frame_from_png(
    ns_window: &objc2_app_kit::NSWindow,
    png: &[u8],
) -> Result<(), String> {
    use core::ffi::c_void;
    use objc2::AnyThread;
    use objc2_app_kit::{NSBitmapImageRep, NSUserInterfaceItemIdentification};
    use objc2_foundation::NSData;

    let Some(content) = ns_window.contentView() else {
        return Ok(());
    };
    let Some(frame_view) = content.subviews().iter().find(|view| {
        view.identifier()
            .map(|id| id.to_string() == FRAME_VIEW_ID)
            .unwrap_or(false)
    }) else {
        return Ok(());
    };

    let data = unsafe { NSData::dataWithBytes_length(png.as_ptr() as *const c_void, png.len()) };
    let rep = NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &data);
    let Some(rep) = rep else {
        return Err("decode annotated frame failed".into());
    };
    let Some(cg) = rep.CGImage() else {
        return Err("read annotated frame image failed".into());
    };

    let bounds = content.bounds();
    let logical_size = objc2_foundation::NSSize::new(bounds.size.width, bounds.size.height);
    let ns_image = rasterized_ns_image(&cg, logical_size);
    if let Some(image_view) = frame_view.downcast_ref::<objc2_app_kit::NSImageView>() {
        image_view.setImage(Some(&ns_image));
    }
    Ok(())
}

/// Remove the native frame view's image so a hidden overlay never keeps the
/// previous session's pixels. Without this, a reused window can briefly show a
/// stale frame (e.g. an old stopwatch page) before the next session's frame is
/// loaded. Runs on the main thread.
#[cfg(target_os = "macos")]
fn clear_native_frame_layer(ns_window: &objc2_app_kit::NSWindow) {
    use objc2_app_kit::NSUserInterfaceItemIdentification;

    let Some(content) = ns_window.contentView() else {
        return;
    };
    let Some(frame_view) = content.subviews().iter().find(|view| {
        view.identifier()
            .map(|id| id.to_string() == FRAME_VIEW_ID)
            .unwrap_or(false)
    }) else {
        return;
    };
    if let Some(image_view) = frame_view.downcast_ref::<objc2_app_kit::NSImageView>() {
        image_view.setImage(None);
    }
}

/// Keyboard event forwarded from the native overlay monitor, mirroring the
/// fields of the DOM `KeyboardEvent` the capture page listens for.
#[cfg(target_os = "macos")]
#[derive(Clone, serde::Serialize)]
struct CaptureKeyPayload {
    key: String,
    meta_key: bool,
    ctrl_key: bool,
    shift_key: bool,
    alt_key: bool,
}

/// Map an AppKit key event to the DOM `KeyboardEvent.key` string the page uses.
#[cfg(target_os = "macos")]
fn ns_event_key(event: &objc2_app_kit::NSEvent) -> String {
    match event.keyCode() {
        36 => "Enter".to_owned(),
        53 => "Escape".to_owned(),
        48 => "Tab".to_owned(),
        56 => "Shift".to_owned(),
        126 => "ArrowUp".to_owned(),
        125 => "ArrowDown".to_owned(),
        123 => "ArrowLeft".to_owned(),
        124 => "ArrowRight".to_owned(),
        _ => objc2::rc::autoreleasepool(|pool| {
            event
                .charactersIgnoringModifiers()
                .map(|s| unsafe { s.to_str(pool).to_owned() })
                .unwrap_or_default()
        }),
    }
}

#[cfg(target_os = "macos")]
mod gcd {
    use block2::Block;
    use core::ffi::c_void;

    // `dispatch_get_main_queue()` is a header-inline function that returns the
    // `_dispatch_main_q` global, so we reference that symbol directly. Both
    // symbols live in libSystem.
    #[link(name = "System")]
    unsafe extern "C" {
        static _dispatch_main_q: c_void;
        pub fn dispatch_async(queue: *const c_void, block: &Block<dyn Fn()>);
    }

    pub fn main_queue() -> *const c_void {
        // The extern static is a valid dispatch queue object; we only take its
        // address (no dereference), so no unsafe block is required.
        core::ptr::addr_of!(_dispatch_main_q)
    }
}

/// Build a fully transparent 1x1 cursor. While the eraser is active inside the
/// canvas we force this so the native pointer stays invisible even at the
/// canvas edges where WebKit drops `cursor: none` and falls back to the arrow.
/// `set` is stateless, so repeating it never accumulates a count unlike
/// `NSCursor::hide`. Must run on the main thread.
#[cfg(target_os = "macos")]
fn make_transparent_cursor() -> objc2::rc::Retained<objc2_app_kit::NSCursor> {
    use objc2::AnyThread;
    use objc2_app_kit::{NSCursor, NSImage};
    use objc2_foundation::{NSPoint, NSSize};
    let transparent_image = NSImage::initWithSize(NSImage::alloc(), NSSize::new(1.0, 1.0));
    NSCursor::initWithImage_hotSpot(
        NSCursor::alloc(),
        &transparent_image,
        NSPoint::new(0.0, 0.0),
    )
}

#[cfg(target_os = "macos")]
fn install_capture_focus_monitor(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        use block2::RcBlock;
        use objc2::rc::Retained;
        use objc2::runtime::AnyObject;
        use objc2_app_kit::{NSCursor, NSEvent, NSEventMask};
        use std::ptr::NonNull;

        remove_capture_focus_monitor_locked();

        let invisible_cursor: Retained<NSCursor> = make_transparent_cursor();

        // Reused block that re-applies the transparent cursor after the current
        // event finishes. Dispatched to the main queue so it runs *after*
        // WKWebView has handled the move (and possibly fallen back to the
        // arrow at the edge), guaranteeing the pointer ends up invisible.
        let apply_invisible = RcBlock::new({
            let cursor = invisible_cursor.clone();
            move || cursor.set()
        });

        let block = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
            let event = unsafe { event.as_ref() };
            // WKWebView on the borderless, transparent overlay does not deliver
            // keyDown to the page even though the window is key and the web view
            // is first responder. Forward the keys over a Tauri event instead.
            if event.r#type() == objc2_app_kit::NSEventType::KeyDown {
                // Backend escape hatch: two Esc presses within the force-quit
                // window dismiss the session even if the frontend is wedged. A
                // single Esc is still forwarded below for the staged navigation.
                if event.keyCode() == 53 {
                    let now = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_millis() as u64)
                        .unwrap_or(0);
                    let last = LAST_ESCAPE_MS.swap(now, std::sync::atomic::Ordering::SeqCst);
                    if now.saturating_sub(last) < ESCAPE_FORCE_QUIT_WINDOW_MS {
                        let force_handle = handle.clone();
                        let inner_handle = force_handle.clone();
                        let _ = force_handle.run_on_main_thread(move || {
                            dismiss_capture(&inner_handle);
                        });
                    }
                }
                let flags = event.modifierFlags();
                let payload = CaptureKeyPayload {
                    key: ns_event_key(event),
                    meta_key: flags.contains(objc2_app_kit::NSEventModifierFlags::Command),
                    ctrl_key: flags.contains(objc2_app_kit::NSEventModifierFlags::Control),
                    shift_key: flags.contains(objc2_app_kit::NSEventModifierFlags::Shift),
                    alt_key: flags.contains(objc2_app_kit::NSEventModifierFlags::Option),
                };
                // Forward only to the key capture overlay. A global emit would
                // reach every screen's overlay, so a letter typed here (such as
                // an "e") could fire a shortcut on the other screen and flip its
                // region to an ellipse even though the user is typing text.
                // Route by the pointer's current screen rather than the system
                // key window. Every overlay calls makeKeyAndOrderFront on entry,
                // so the last-created overlay keeps key status even while the
                // user works on a different screen; keyWindow-based routing then
                // dropped the key on an overlay that never entered this mode.
                // The pointer location is a stable fact and only one overlay can
                // contain it, so this never broadcasts — typing a letter such as
                // "e" cannot fire a shortcut on the other screen.
                let pointer_loc = NSEvent::mouseLocation();
                for (label, win) in handle.webview_windows() {
                    if !label.starts_with("capture-") {
                        continue;
                    }
                    let under_pointer = win.ns_window().ok().is_some_and(|ptr| {
                        let ns_win = ptr as *mut objc2_app_kit::NSWindow;
                        unsafe { ns_win.as_ref() }.is_some_and(|ns| {
                            if !ns.isVisible() {
                                return false;
                            }
                            let f = ns.frame();
                            pointer_loc.x >= f.origin.x
                                && pointer_loc.x < f.origin.x + f.size.width
                                && pointer_loc.y >= f.origin.y
                                && pointer_loc.y < f.origin.y + f.size.height
                        })
                    });
                    if under_pointer {
                        let _ = handle.emit_to(label, "capture-key", payload);
                        break;
                    }
                }
            }
            // Force the right cursor on every move/drag so it never depends on
            // one-shot ordering or a CSS cursor update. The eraser forces the
            // transparent cursor only while inside the canvas (WebKit otherwise
            // falls back to the arrow at the edges); every other case keeps the
            // crosshair, so leaving the region restores a visible pointer.
            if event.r#type() == objc2_app_kit::NSEventType::MouseMoved
                || event.r#type() == objc2_app_kit::NSEventType::LeftMouseDragged
            {
                let eraser_inside = ERASER_CURSOR_ACTIVE.load(std::sync::atomic::Ordering::SeqCst)
                    && ERASER_POINTER_INSIDE.load(std::sync::atomic::Ordering::SeqCst);
                if eraser_inside {
                    // Re-apply after WKWebView finishes with this event, since
                    // it may have reset the pointer to the arrow at the edge.
                    // SAFETY: main queue is a valid queue and apply_invisible a
                    // valid Objective-C block; dispatch retains it until run.
                    unsafe {
                        gcd::dispatch_async(gcd::main_queue(), &apply_invisible);
                    }
                } else if PANEL_MODE.load(std::sync::atomic::Ordering::SeqCst) {
                    // A modal result panel is open: show the normal arrow.
                    NSCursor::arrowCursor().set();
                } else {
                    NSCursor::crosshairCursor().set();
                }
            }
            let global = NSEvent::mouseLocation();
            if let Some(mtm) = objc2::MainThreadMarker::new() {
                use objc2_app_kit::NSApplication;
                let app = NSApplication::sharedApplication(mtm);
                let key_num = app.keyWindow().map(|w| w.windowNumber()).unwrap_or(-1);
                for window in app.windows().iter() {
                    let f = window.frame();
                    // Only full-screen overlays; skip the hidden settings window
                    // and small auxiliary/pop-up windows.
                    if f.size.width < 1000.0 || f.size.height < 1000.0 {
                        continue;
                    }
                    let inside = global.x >= f.origin.x
                        && global.x < f.origin.x + f.size.width
                        && global.y >= f.origin.y
                        && global.y < f.origin.y + f.size.height;
                    // G58: only re-key a window that is already on-screen.
                    // A hidden overlay must never be raised here, otherwise it
                    // could be painted into a frame that is being grabbed.
                    if inside && window.isVisible() && window.windowNumber() != key_num {
                        window.makeKeyAndOrderFront(None);
                        // Becoming key resets NSCursor; restore the crosshair.
                        objc2_app_kit::NSCursor::crosshairCursor().set();
                        break;
                    }
                }
            }
            event as *const NSEvent as *mut NSEvent
        });

        let mask = NSEventMask::MouseMoved | NSEventMask::LeftMouseDragged | NSEventMask::KeyDown;
        if let Some(token) =
            unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &block) }
        {
            let ptr: *mut AnyObject = Retained::into_raw(token);
            *FOCUS_MONITOR.lock().unwrap() = Some(ptr as usize);
        }
    });
}

/// Remove the monitor (must run on the main thread). Safe to call when none is
/// installed.
#[cfg(target_os = "macos")]
fn remove_capture_focus_monitor_locked() {
    use objc2::runtime::AnyObject;
    use objc2_app_kit::NSEvent;
    if let Some(addr) = FOCUS_MONITOR.lock().unwrap().take() {
        let ptr = addr as *mut AnyObject;
        // Rebuild the retained token, ask AppKit to remove the monitor, then
        // let the `Retained` drop release it.
        if let Some(token) = unsafe { objc2::rc::Retained::from_raw(ptr) } {
            unsafe { NSEvent::removeMonitor(&token) };
        }
    }
}

#[cfg(target_os = "macos")]
fn remove_capture_focus_monitor(app: &AppHandle) {
    let _ = app.run_on_main_thread(remove_capture_focus_monitor_locked);
}

// ===================== Pin partial click-through (macOS) =====================

/// Pointer position relative to a pin window. Returns `(in_window, in_toolbar)`.
/// AppKit uses bottom-left coordinates, so the toolbar is the highest band.
#[cfg(target_os = "macos")]
fn pin_pointer_state(window: &tauri::WebviewWindow) -> Option<(bool, bool)> {
    let Ok(ptr) = window.ns_window() else {
        return None;
    };
    let ns_win = ptr as *mut objc2_app_kit::NSWindow;
    let ns = (unsafe { ns_win.as_ref() })?;
    let loc = objc2_app_kit::NSEvent::mouseLocation();
    let frame = ns.frame();
    let in_window = loc.x >= frame.origin.x
        && loc.x <= frame.origin.x + frame.size.width
        && loc.y >= frame.origin.y
        && loc.y <= frame.origin.y + frame.size.height;
    let toolbar_bottom = frame.origin.y + frame.size.height - PIN_TOOLBAR_H;
    let in_toolbar = in_window && loc.y >= toolbar_bottom;
    Some((in_window, in_toolbar))
}

/// Windows uses top-left physical screen coordinates. The window geometry from
/// Tauri is physical too, so the logical toolbar height is scaled to physical
/// pixels before comparison.
#[cfg(target_os = "windows")]
fn pin_pointer_state(window: &tauri::WebviewWindow) -> Option<(bool, bool)> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

    let mut point = POINT::default();
    unsafe { GetCursorPos(&mut point) }.ok()?;
    let position = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    let scale = window.scale_factor().unwrap_or(1.0);
    let toolbar_height = (PIN_TOOLBAR_H * scale) as i32;
    let right = position.x + size.width as i32;
    let bottom = position.y + size.height as i32;
    let in_window =
        point.x >= position.x && point.x <= right && point.y >= position.y && point.y <= bottom;
    let in_toolbar = in_window && point.y <= position.y + toolbar_height;
    Some((in_window, in_toolbar))
}

/// Recompute cursor-event ignoring and toolbar visibility for every pin based
/// on the current pointer location. One 100ms poll drives both, so the
/// behaviour stays deterministic even while the window ignores cursor events
/// and the page cannot receive mouse events itself. Closed pins are pruned and
/// the poller stops once no pin windows remain. Must run on the main thread
/// because it touches AppKit/Win32 window state.
fn update_pin_through_ignoring(app: &AppHandle) {
    let windows = app.webview_windows();

    // Prune click-through ids whose window is gone.
    let through: Vec<String> = {
        let mut ids = PIN_THROUGH_IDS.lock().unwrap();
        ids.retain(|id| windows.contains_key(id));
        ids.iter().cloned().collect()
    };

    // Only image windows are polled here; each paired toolbar window is handled
    // alongside its image window.
    let image_labels: Vec<String> = windows
        .keys()
        .filter(|label| label.starts_with("pin-") && !label.ends_with("-bar"))
        .cloned()
        .collect();

    if image_labels.is_empty() {
        PIN_HOVER_STATE.lock().unwrap().clear();
        stop_pin_poller();
        return;
    }

    let mut hover_state = PIN_HOVER_STATE.lock().unwrap();

    for label in image_labels {
        let Some(window) = windows.get(&label) else {
            continue;
        };
        let Some((in_window, _in_toolbar)) = pin_pointer_state(window) else {
            continue;
        };

        // Click-through applies to the whole image window. The toolbar sits
        // above the image and is not transparent, so it still receives its own
        // button hover/click while the image drops events through elsewhere.
        let ignore = through.contains(&label);
        let _ = window.set_ignore_cursor_events(ignore);

        // The paired toolbar window: fixed width, centered over the image
        // window's top edge.
        let bar_label = pin_bar_label(&label);
        let Some(bar) = windows.get(&bar_label) else {
            continue;
        };

        // Follow the image window. Read logical geometry and only reposition when
        // the target moved, avoiding needless work on every 100ms tick.
        if let (Ok(pos), Ok(size), Ok(bar_pos)) = (
            window.outer_position(),
            window.outer_size(),
            bar.outer_position(),
        ) {
            let factor = window.scale_factor().unwrap_or(1.0);
            let img_x = pos.x as f64 / factor;
            let img_y = pos.y as f64 / factor;
            let img_w = size.width as f64 / factor;
            let mut target_x = (img_x + img_w / 2.0 - PIN_BAR_W / 2.0).round();
            let mut target_y = img_y.round();

            // Clamp the toolbar inside the image window's monitor so it is never
            // pushed off-screen, even when the image is larger than the display.
            // This keeps the close button reachable as a permanent escape hatch.
            if let Ok(Some(mon)) = window.current_monitor() {
                let mf = mon.scale_factor();
                let m_left = mon.position().x as f64 / mf;
                let m_top = mon.position().y as f64 / mf;
                let m_w = mon.size().width as f64 / mf;
                let m_h = mon.size().height as f64 / mf;

                let min_x = m_left;
                let max_x = m_left + m_w - PIN_BAR_W;
                target_x = if max_x >= min_x {
                    target_x.clamp(min_x, max_x)
                } else {
                    m_left
                };
                let min_y = m_top;
                let max_y = m_top + m_h - PIN_TOOLBAR_H;
                target_y = if max_y >= min_y {
                    target_y.clamp(min_y, max_y)
                } else {
                    m_top
                };
            }

            let cur_x = bar_pos.x as f64 / factor;
            let cur_y = bar_pos.y as f64 / factor;
            if (cur_x - target_x).abs() > 0.5 || (cur_y - target_y).abs() > 0.5 {
                let _ = bar.set_position(tauri::LogicalPosition::new(target_x, target_y));
            }
        }

        // Show while the pointer is over the image window or the toolbar itself.
        // Including the bar matters because a centered 560pt bar can extend past a
        // narrow image window's sides; hovering those overhangs must not hide it.
        let in_bar = pin_pointer_state(bar)
            .map(|(inside, _)| inside)
            .unwrap_or(false);
        let bar_visible = in_window || in_bar;

        // Sync against the window's real visibility, not just the cached state:
        // the bar can be hidden out-of-band (e.g. a window rebuild on restart),
        // which would otherwise leave the cache stuck and never re-show it.
        let real_visible = bar.is_visible().unwrap_or(false);
        if bar_visible != real_visible {
            if bar_visible {
                let _ = bar.show();
            } else {
                let _ = bar.hide();
            }
        }
        // Keep the toolbar ordered above its image window while shown so the
        // buttons stay clickable after the image raises. On Windows the toolbar
        // is also WS_EX_NOACTIVATE; re-asserting here corrects any foreground
        // driven stacking change.
        if bar_visible {
            #[cfg(target_os = "macos")]
            raise_pin_toolbar(bar, window);
            pin::keep_toolbar_above(window, bar);
        }
        hover_state.insert(label.clone(), bar_visible);
    }

    // Drop hover entries for pins that no longer exist.
    hover_state.retain(|id, _| windows.contains_key(id));

    // Periodically dump the real window z-order/styles so toolbar hit-testing
    // problems can be diagnosed from the dev console (~every 1.5s while pins exist).
    static PIN_DIAG_TICK: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let tick = PIN_DIAG_TICK.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    if tick % 15 == 0 {
        pin::log_pin_diagnostics(app);
    }
}

/// Spawn the background polling thread once. It re-checks the pointer every
/// 100ms and schedules the window-state update onto the main thread. Polling
/// is used instead of NSEvent global monitors because those are not delivered
/// reliably once a window ignores cursor events.
fn ensure_pin_poller(app: &AppHandle) {
    if PIN_POLL_RUNNING.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        while PIN_POLL_RUNNING.load(std::sync::atomic::Ordering::SeqCst) {
            let update_handle = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                update_pin_through_ignoring(&update_handle);
            });
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    });
}

/// Mark the polling thread for shutdown; the loop exits after its current tick.
fn stop_pin_poller() {
    PIN_POLL_RUNNING.store(false, std::sync::atomic::Ordering::SeqCst);
}

/// Toggle partial click-through for one pin. The toolbar strip stays clickable
/// so the mode can always be cancelled; only the image area lets events pass.
#[tauri::command]
fn set_pin_click_through(app: AppHandle, id: String, enabled: bool) -> Result<(), String> {
    {
        let mut ids = PIN_THROUGH_IDS.lock().unwrap();
        if enabled {
            if !ids.contains(&id) {
                ids.push(id.clone());
            }
        } else {
            ids.retain(|item| item != &id);
        }
    }
    ensure_pin_poller(&app);
    update_pin_through_ignoring(&app);
    Ok(())
}

/// Force every pin out of click-through mode. This is the reliable escape hatch
/// invoked from the tray menu: a system tray click is delivered even when every
/// pin window ignores cursor events. Each window is made interactive again and
/// its toolbar is shown immediately so the user can operate it.
pub(crate) fn release_all_pin_through(app: &AppHandle) {
    PIN_THROUGH_IDS.lock().unwrap().clear();

    let windows = app.webview_windows();
    let mut hover_state = PIN_HOVER_STATE.lock().unwrap();
    for (label, window) in windows.iter() {
        if !label.starts_with("pin-") {
            continue;
        }
        let _ = window.set_ignore_cursor_events(false);
        hover_state.insert(label.clone(), true);
        let _ = window.emit_to(
            EventTarget::webview_window(label.clone()),
            "pin-toolbar-visible",
            true,
        );
        // Tell the frontend to clear its click-through toggle so the toolbar
        // button no longer shows as active after the mode has been cancelled.
        let _ = window.emit_to(
            EventTarget::webview_window(label.clone()),
            "pin-click-through",
            false,
        );
    }
}

/// Set the native cursor while the eraser tool is active. When `active` and
/// `inside` are both true the pointer is made transparent (the DOM eraser glyph
/// is the only visible cursor); otherwise the crosshair is restored. Using
/// stateless `set` (rather than `NSCursor::hide`) keeps the pointer balanced no
/// matter how often the pointer crosses the canvas edge. Runs on the main
/// thread because it touches NSCursor.
#[cfg(target_os = "macos")]
#[tauri::command]
fn set_eraser_cursor(app: AppHandle, window: tauri::Window, active: bool, inside: bool) {
    // Hidden pre-created overlays must not touch the global cursor.
    if !window.is_visible().unwrap_or(false) {
        return;
    }
    ERASER_CURSOR_ACTIVE.store(active, std::sync::atomic::Ordering::SeqCst);
    ERASER_POINTER_INSIDE.store(inside, std::sync::atomic::Ordering::SeqCst);
    let _ = app.run_on_main_thread(move || {
        if active && inside {
            make_transparent_cursor().set();
        } else {
            objc2_app_kit::NSCursor::crosshairCursor().set();
        }
    });
}

/// Toggle the crosshair/arrow pointer when a modal OCR/translation panel opens
/// or closes. Runs on the main thread because it touches NSCursor.
#[cfg(target_os = "macos")]
#[tauri::command]
fn set_panel_cursor(app: AppHandle, window: tauri::Window, active: bool) {
    // Pre-created overlays are hidden at launch. Ignore their mount-time sync so
    // they never push a crosshair onto the global cursor over the settings window.
    if !window.is_visible().unwrap_or(false) {
        return;
    }
    PANEL_MODE.store(active, std::sync::atomic::Ordering::SeqCst);
    let _ = app.run_on_main_thread(move || {
        if active {
            objc2_app_kit::NSCursor::arrowCursor().set();
        } else {
            objc2_app_kit::NSCursor::crosshairCursor().set();
        }
    });
}

/// Non-macOS stub: cursor hiding is handled by the platform's own CSS/cursor
/// path, so this command is a no-op elsewhere.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn set_eraser_cursor(_active: bool, _inside: bool) {}

/// Non-macOS stub: panel cursor is handled by the CSS cursor path.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn set_panel_cursor(_active: bool) {}

/// Show the main window once the HTML splash has painted. The native window is
/// created hidden so a WebView2 cold start never shows a white screen. A login
/// launch (`--autostart`) stays hidden in the tray and is never force-shown here.
#[tauri::command]
fn reveal_main_window(app: AppHandle) {
    let login_silent = std::env::args().any(|arg| arg == "--autostart");
    if login_silent {
        return;
    }
    // No native splash is shown; this is a harmless no-op kept for completeness.
    native_splash::close();
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.set_focus();
    }
}

/// Default directory for quick saves: `<Pictures>/Transnap`, created on demand.
fn quick_save_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let pictures = app.path().picture_dir().map_err(|e| e.to_string())?;
    let dir = pictures.join("Transnap");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Pick a non-clashing path by appending `-1`, `-2`, ... before the extension.
fn unique_path(dir: &std::path::Path, name: &str) -> std::path::PathBuf {
    let candidate = dir.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let stem = std::path::Path::new(name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("transnap");
    let ext = std::path::Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("png");
    for n in 1..10_000 {
        let candidate = dir.join(format!("{stem}-{n}.{ext}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(name)
}

/// Quick save: tear down the capture overlays first, then write straight to the
/// default directory without any modal dialog. This is the reliable path that
/// can never block the main thread. Returns the saved file name.
#[tauri::command]
fn quick_save_capture(
    app: AppHandle,
    png: Vec<u8>,
    default_name: String,
) -> Result<String, String> {
    let dir = quick_save_dir(&app)?;
    let path = unique_path(&dir, &default_name);
    // Write first: a failure keeps the overlay open so the user can retry
    // instead of silently losing the capture.
    std::fs::write(&path, &png).map_err(|e| e.to_string())?;
    // Only dismiss the overlay once the file is safely on disk.
    dismiss_capture(&app);
    activate_app();
    Ok(path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_string())
}

/// Generic image save used by standalone tool windows (QR, batch output). Writes
/// into the default Pictures/Transnap folder without touching any overlay.
#[tauri::command]
fn save_image_to_pictures(
    app: AppHandle,
    png: Vec<u8>,
    default_name: String,
) -> Result<String, String> {
    let dir = quick_save_dir(&app)?;
    let path = unique_path(&dir, &default_name);
    std::fs::write(&path, &png).map_err(|error| error.to_string())?;
    Ok(path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default()
        .to_string())
}

/// Save through a native save dialog. The overlays are dismissed and the app is
/// activated before the panel is shown, guaranteeing a visible, responsive
/// dialog instead of an invisible modal that locks the screen.
#[tauri::command]
fn save_capture_png(app: AppHandle, png: Vec<u8>, default_name: String) -> Result<(), String> {
    use tauri_plugin_dialog::DialogExt;

    dismiss_capture(&app);
    activate_app();
    // Give the window server a beat to finish ordering the overlays out and
    // activating the app before the panel requests a host window.
    std::thread::sleep(Duration::from_millis(180));

    let Some(file_path) = app
        .dialog()
        .file()
        .add_filter("PNG 图片", &["png"])
        .set_file_name(&default_name)
        .blocking_save_file()
    else {
        // User dismissed the dialog; treat as a successful no-op.
        return Ok(());
    };

    let path = file_path.into_path().map_err(|error| error.to_string())?;
    std::fs::write(path, png).map_err(|error| error.to_string())
}

/// Decode PNG bytes and write the image to the system clipboard. Decoding here
/// keeps the frontend free of clipboard image quirks across platforms.
fn write_png_to_clipboard(png: &[u8]) -> Result<(), String> {
    let image = image::load_from_memory(png).map_err(|error| error.to_string())?;
    let rgba = image.to_rgba8();
    let width = rgba.width() as usize;
    let height = rgba.height() as usize;
    let pixels = rgba.into_raw();

    // These are the same RGBA bytes the watcher will read back via get_image,
    // so mark them: the clipboard poll must not record our own capture again.
    clipboard_watch::mark_self_image(&pixels);

    let mut clipboard = arboard::Clipboard::new().map_err(|error| error.to_string())?;
    clipboard
        .set_image(arboard::ImageData {
            width,
            height,
            bytes: std::borrow::Cow::Owned(pixels),
        })
        .map_err(|error| error.to_string())
}

/// Copy a capture from a raw (octet-stream) IPC body, avoiding the cost of
/// JSON-encoding tens of megabytes. The clipboard write runs on the blocking
/// pool so the main thread (and the overlay's close) never stalls on PNG decode.
#[tauri::command]
async fn copy_capture_png(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(png) = request.body() else {
        return Err("expected a raw binary body".to_string());
    };
    let png = png.to_vec();

    // Record history in the background; it must not block the clipboard result.
    let bg_app = app.clone();
    let history_png = png.clone();
    std::thread::spawn(move || {
        let _ = store::insert_image(&bg_app, history_png, None);
    });

    // Offload the PNG decode + pasteboard write off the UI event loop.
    tauri::async_runtime::spawn_blocking(move || write_png_to_clipboard(&png))
        .await
        .map_err(|error| error.to_string())?
}

/// Write raw RGBA pixels straight to the clipboard without any PNG decode.
fn write_rgba_to_clipboard(rgba: &[u8], width: usize, height: usize) -> Result<(), String> {
    if width == 0 || height == 0 || rgba.len() != width * height * 4 {
        return Err("rgba buffer does not match the supplied dimensions".to_string());
    }

    // Same bytes the watcher reads back via get_image, so mark them to stop the
    // clipboard poll recording our own capture again.
    clipboard_watch::mark_self_image(rgba);

    let mut clipboard = arboard::Clipboard::new().map_err(|error| error.to_string())?;
    clipboard
        .set_image(arboard::ImageData {
            width,
            height,
            bytes: std::borrow::Cow::Borrowed(rgba),
        })
        .map_err(|error| error.to_string())
}

/// Encode raw RGBA pixels into an owned PNG buffer (used off the critical path).
fn encode_rgba_png(rgba: Vec<u8>, width: u32, height: u32) -> Option<Vec<u8>> {
    let image = image::RgbaImage::from_raw(width, height, rgba)?;
    let mut buffer = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(image)
        .write_to(&mut buffer, image::ImageFormat::Png)
        .ok()?;
    Some(buffer.into_inner())
}

/// Copy a region from a raw RGBA body (octet-stream). Dimensions travel in
/// custom headers, so the clipboard write needs no PNG decode at all. The PNG
/// needed for history is encoded on a background thread and never blocks the
/// clipboard result or the overlay's close.
#[tauri::command]
async fn copy_capture_rgba(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    fn parse_header(headers: &http::HeaderMap, name: &str) -> Result<usize, String> {
        headers
            .get(name)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.parse::<usize>().ok())
            .ok_or_else(|| format!("missing or invalid {name} header"))
    }

    let headers = request.headers();
    let width = parse_header(headers, "x-region-width")?;
    let height = parse_header(headers, "x-region-height")?;

    let tauri::ipc::InvokeBody::Raw(rgba) = request.body() else {
        return Err("expected a raw RGBA body".to_string());
    };
    let rgba = rgba.clone();

    // History: encode the PNG on a background thread so it never blocks.
    let history_rgba = rgba.clone();
    let bg_app = app.clone();
    std::thread::spawn(move || {
        if let Some(png) = encode_rgba_png(history_rgba, width as u32, height as u32) {
            let _ = store::insert_image(&bg_app, png, None);
        }
    });

    // Clipboard write off the UI event loop.
    tauri::async_runtime::spawn_blocking(move || write_rgba_to_clipboard(&rgba, width, height))
        .await
        .map_err(|error| error.to_string())?
}

/// JSON-variant copy used by the history/shelf windows and the QR tool, where
/// the bytes arrive as a field inside a structured argument.
#[tauri::command]
async fn copy_png_to_clipboard(png: Vec<u8>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || write_png_to_clipboard(&png))
        .await
        .map_err(|error| error.to_string())?
}

/// Run native on-device OCR over PNG bytes and return text blocks with boxes.
///
/// This is `async` and offloads the synchronous Vision call through
/// `spawn_blocking`. A plain (non-async) command runs on the main thread, and
/// `VNRecognizeTextRequest` is a heavy, blocking call: running it on the main
/// thread freezes the whole UI while it works, and can deadlock if Vision
/// schedules work back onto the main thread. The blocking pool keeps all of
/// that off the UI thread.
#[tauri::command]
async fn recognize_text(png: Vec<u8>) -> Result<Vec<ocr::OcrBlock>, String> {
    tauri::async_runtime::spawn_blocking(move || ocr::recognize_text_png(&png))
        .await
        .map_err(|error| error.to_string())?
}

/// Fetch the text currently selected in the frontmost application, restoring
/// the user's original clipboard afterwards. The borrow/restore cycle runs on
/// the blocking pool so its polling never freezes the UI thread.
#[tauri::command]
async fn get_selected_text() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(selection::get_selected_text)
        .await
        .map_err(|error| error.to_string())?
}

/// Paint the annotated PNG back into one overlay's native frame view so the
/// selection keeps its annotations after the inline annotator unmounts.
#[cfg(target_os = "macos")]
#[tauri::command]
fn update_native_frame(app: AppHandle, label: String, png: Vec<u8>) -> Result<(), String> {
    let Some(window) = app.get_webview_window(&label) else {
        return Err("capture window missing".into());
    };
    window
        .with_webview(move |webview| {
            use objc2_app_kit::NSWindow;
            let ns_window_ptr = webview.ns_window() as *mut NSWindow;
            if let Some(ns_window) = unsafe { ns_window_ptr.as_ref() }
                && let Err(error) = update_native_frame_from_png(ns_window, &png)
            {
                eprintln!("[transnap] update native frame failed: {error}");
            }
        })
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct TranslationResponse {
    blocks: Vec<ocr::OcrBlock>,
    translations: Vec<String>,
}

/// Full pipeline over a captured PNG: native OCR followed by OpenAI-compatible
/// translation. Emits `translate-progress` events with stage and progress.
#[tauri::command]
async fn translate_capture(app: AppHandle, png: Vec<u8>) -> Result<TranslationResponse, String> {
    // Keep the idle watchdog from closing the session while the user waits on
    // the local OCR and cloud translation stages.
    let capture_state = app.state::<capture::CaptureState>();
    let _ai_guard = capture_state.begin_ai();
    let mut settings = config::load(&app);
    settings.provider.api_key = secrets::load_api_key(&app, &settings.provider.provider_id);

    let emit_progress = |stage: &str, progress: u8| {
        let _ = app.emit(
            "translate-progress",
            serde_json::json!({ "stage": stage, "progress": progress }),
        );
    };

    emit_progress("ocr", 10);
    let blocks = match ocr::recognize_text_png(&png) {
        Ok(blocks) => blocks,
        Err(error) => {
            eprintln!("[translate] OCR stage failed: {}", error);
            return Err(error);
        }
    };
    if blocks.is_empty() {
        eprintln!("[translate] OCR returned no blocks");
        return Err("no text recognized in the selected region".to_string());
    }

    emit_progress("connecting", 30);
    let client =
        http_util::build_client(Duration::from_secs(8), Some(Duration::from_secs(20)), None)?;

    emit_progress("translating", 45);
    let translations = match translate::translate_blocks(&client, &blocks, &settings).await {
        Ok(translations) => translations,
        Err(error) => {
            eprintln!("[translate] AI stage failed: {}", error);
            return Err(error);
        }
    };

    emit_progress("done", 100);
    Ok(TranslationResponse {
        blocks,
        translations,
    })
}

/// Translate a single text segment (hotkey selection / input translation) and
/// return the translated string. API keys are loaded from the vault just like
/// the capture translation path.
#[tauri::command]
async fn translate_text(app: AppHandle, text: String) -> Result<String, String> {
    let mut settings = config::load(&app);
    settings.provider.api_key = secrets::load_api_key(&app, &settings.provider.provider_id);

    let client =
        http_util::build_client(Duration::from_secs(8), Some(Duration::from_secs(20)), None)?;

    translate::translate_text(&client, &text, &settings).await
}

/// Cancel the capture session (Esc or toolbar close): hide every overlay
/// window without destroying them and drop the current frames.
#[tauri::command]
fn cancel_capture(app: AppHandle) {
    dismiss_capture(&app);
}

/// Tracks whether the shelf panel is expanded, so commands can toggle it
/// without relying on native visibility getters. `last_inside_ms` records the
/// last time the global cursor was within the panel, driving auto-close.
struct ShelfState {
    open: std::sync::atomic::AtomicBool,
    /// true when opened from a button/tray/shortcut (stays until dismissed);
    /// false when hovered open from the edge handle (closes on leave).
    explicit: std::sync::atomic::AtomicBool,
}

impl ShelfState {
    fn new() -> Self {
        Self {
            open: std::sync::atomic::AtomicBool::new(false),
            explicit: std::sync::atomic::AtomicBool::new(false),
        }
    }

    fn is_open(&self) -> bool {
        self.open.load(std::sync::atomic::Ordering::SeqCst)
    }

    fn set(&self, open: bool) {
        self.open.store(open, std::sync::atomic::Ordering::SeqCst);
    }

    fn is_explicit(&self) -> bool {
        self.explicit.load(std::sync::atomic::Ordering::SeqCst)
    }

    fn set_explicit(&self, explicit: bool) {
        self.explicit
            .store(explicit, std::sync::atomic::Ordering::SeqCst);
    }
}

/// The shelf window is wider than the visible panel so magnified cards can grow
/// left into the transparent area without being clipped. The panel itself stays
/// a narrow column anchored to the right edge. The panel window matches the
/// visible card column width so its hit area is exactly the cards.
const SHELF_WINDOW_WIDTH: f64 = 240.0;
/// User-adjustable edge handle length range (logical points). The window,
/// visible bar and hit-test area all share this one height.
const EDGE_MIN_LENGTH: f64 = 60.0;
const EDGE_MAX_LENGTH: f64 = 480.0;
/// User-adjustable handle thickness range (logical points); the window and the
/// visible bar share this width, so the hit area matches the bar.
const EDGE_MIN_THICKNESS: f64 = 3.0;
const EDGE_MAX_THICKNESS: f64 = 16.0;
/// Gap between the top/bottom-docked handle and the monitor edge. The system
/// clamps borderless windows to a minimum top origin of ~30 logical points.
const EDGE_MARGIN: f64 = 30.0;

/// Global cursor polling cadence. The poll runs on the main thread but only
/// does light hit-testing, so a short interval keeps the edge responsive.
const SHELF_POLL_MS: u64 = 90;
/// Polling cadence while the panel is open. There is no fisheye tracking
/// anymore, so a moderate rate still makes leave-to-close feel instant.
const SHELF_ACTIVE_POLL_MS: u64 = 50;

/// Toggle the shelf panel from the tray or a shortcut.
#[tauri::command]
fn toggle_shelf(app: AppHandle) {
    if app.state::<ShelfState>().is_open() {
        close_shelf_internal(&app);
    } else {
        open_shelf_internal(&app, true);
    }
}

/// Expand the panel from the edge handle.
#[tauri::command]
fn shelf_open(app: AppHandle) {
    open_shelf_internal(&app, false);
}

/// Stop click-through on the panel after its slide-out animation finishes, so
/// the panel stays interactive for the whole duration of the movement.
#[tauri::command]
fn shelf_set_ignore(app: AppHandle, ignore: bool) -> Result<(), String> {
    let panel = app
        .get_webview_window("shelf")
        .ok_or_else(|| "shelf window not found".to_string())?;
    panel
        .set_ignore_cursor_events(ignore)
        .map_err(|error| error.to_string())
}

/// Install a local keyDown monitor that catches Esc while the shelf is open and
/// forwards it to the webview, which decides whether to exit the search or
/// close the panel. Returning nil swallows the Esc so it never beeps or leaks
/// to other controls. Only fires while Transnap is the active app.
#[cfg(target_os = "macos")]
fn install_shelf_esc_monitor(app: &AppHandle) {
    if SHELF_ESC_MONITOR.lock().unwrap().is_some() {
        return;
    }
    let for_monitor = app.clone();
    let _ = app.run_on_main_thread(move || {
        use block2::RcBlock;
        use objc2::rc::Retained;
        use objc2::runtime::AnyObject;
        use objc2_app_kit::{NSEvent, NSEventMask};
        use std::ptr::NonNull;

        let mask = NSEventMask::KeyDown;
        let emit_handle = for_monitor.clone();
        let block = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
            let ns_event = unsafe { event.as_ref() };
            if ns_event.keyCode() == 53 {
                let _ = emit_handle.emit_to("shelf", "shelf://esc", ());
                return std::ptr::null_mut();
            }
            event.as_ptr()
        });
        if let Some(token) =
            unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &block) }
        {
            let ptr: *mut AnyObject = Retained::into_raw(token);
            *SHELF_ESC_MONITOR.lock().unwrap() = Some(ptr as usize);
        }
    });
}

/// Remove the Esc monitor when the shelf closes.
#[cfg(target_os = "macos")]
fn remove_shelf_esc_monitor(app: &AppHandle) {
    let _ = app.run_on_main_thread(|| {
        use objc2::rc::Retained;
        use objc2::runtime::AnyObject;
        use objc2_app_kit::NSEvent;
        let Some(addr) = SHELF_ESC_MONITOR.lock().unwrap().take() else {
            return;
        };
        let ptr = addr as *mut AnyObject;
        if let Some(token) = unsafe { Retained::from_raw(ptr) } {
            unsafe { NSEvent::removeMonitor(&token) };
        }
    });
}

fn open_shelf_internal(app: &AppHandle, explicit: bool) {
    if let Some(panel) = app.get_webview_window("shelf") {
        let _ = panel.set_ignore_cursor_events(false);
        #[cfg(target_os = "macos")]
        {
            // Configure the non-activating panel, then make it key without
            // activating the app, so the first click lands on a card instead of
            // being swallowed by window activation.
            configure_shelf_non_activating(&panel);
            if let Ok(raw) = panel.ns_window() {
                let ns_window = raw as *mut objc2::runtime::AnyObject;
                let _: () = unsafe {
                    objc2::msg_send![
                        ns_window,
                        makeKeyAndOrderFront: std::ptr::null_mut::<objc2::runtime::AnyObject>()
                    ]
                };
            }
        }
        // The opaque Windows shelf starts hidden; reveal it before the panel
        // slides in.
        #[cfg(not(target_os = "macos"))]
        let _ = panel.show();
    }
    // The handle is redundant while the panel is open; bring it back on close.
    if let Some(edge) = app.get_webview_window("edge") {
        order_window(&edge, false);
    }
    let state = app.state::<ShelfState>();
    state.set(true);
    state.set_explicit(explicit);
    #[cfg(target_os = "macos")]
    install_shelf_esc_monitor(app);
    // Emit on a later run loop: native orderOut/set-ignore in this same pass
    // otherwise drop the queued IPC before the webview flushes it.
    let delayed = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(80));
        let _ = delayed.emit_to("shelf", "shelf://open", ());
    });
}

/// Collapse the panel and restore the edge handle.
#[tauri::command]
fn shelf_close(app: AppHandle) {
    close_shelf_internal(&app);
}

fn close_shelf_internal(app: &AppHandle) {
    if let Some(edge) = app.get_webview_window("edge") {
        order_window(&edge, true);
    }
    let state = app.state::<ShelfState>();
    state.set(false);
    state.set_explicit(false);
    #[cfg(target_os = "macos")]
    remove_shelf_esc_monitor(app);
    // Same run-loop caveat as open: emit after the native orderFront settles.
    let delayed = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(80));
        let _ = delayed.emit_to("shelf", "shelf://close", ());
    });

    // Wait for the panel to finish sliding out, then hide the opaque window so
    // a closed shelf never leaves a solid block at the screen edge.
    #[cfg(not(target_os = "macos"))]
    {
        let for_hide = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(340));
            if let Some(panel) = for_hide.get_webview_window("shelf") {
                let _ = panel.hide();
            }
        });
    }
}

/// Order a borderless window in or out on macOS, and show/hide it elsewhere.
fn order_window(window: &tauri::WebviewWindow, visible: bool) {
    #[cfg(target_os = "macos")]
    {
        let _ = window.with_webview(move |webview| {
            use objc2_app_kit::NSWindow;
            unsafe {
                let ns_window = webview.ns_window() as *mut NSWindow;
                if let Some(ns_window) = ns_window.as_ref() {
                    if visible {
                        ns_window.orderFront(None);
                    } else {
                        ns_window.orderOut(None);
                    }
                }
            }
        });
    }

    #[cfg(not(target_os = "macos"))]
    if visible {
        let _ = window.show();
    } else {
        let _ = window.hide();
    }
}

/// Stack the pin toolbar directly above its image window (macOS only).
///
/// On macOS the two windows share the same window level; clicking the image
/// window can order it in front of the toolbar, hiding the buttons. Windows
/// handles the same ordering through pin::keep_toolbar_above instead.
#[cfg(target_os = "macos")]
fn raise_pin_toolbar(above: &tauri::WebviewWindow, reference: &tauri::WebviewWindow) {
    let Ok(above_ptr) = above.ns_window() else {
        return;
    };
    let Ok(ref_ptr) = reference.ns_window() else {
        return;
    };
    let above_ns = above_ptr as *mut objc2_app_kit::NSWindow;
    let ref_ns = ref_ptr as *mut objc2_app_kit::NSWindow;
    unsafe {
        if let (Some(above_win), Some(ref_win)) = (above_ns.as_ref(), ref_ns.as_ref()) {
            above_win.orderWindow_relativeTo(
                objc2_app_kit::NSWindowOrderingMode::Above,
                ref_win.windowNumber(),
            );
        }
    }
}

/// Logical `(width, height, x, y)` metrics for a monitor.
fn monitor_metrics(monitor: &tauri::Monitor) -> (f64, f64, f64, f64) {
    let scale = monitor.scale_factor();
    let logical_width = monitor.size().width as f64 / scale;
    let logical_height = monitor.size().height as f64 / scale;
    let monitor_x = monitor.position().x as f64 / scale;
    let monitor_y = monitor.position().y as f64 / scale;
    (logical_width, logical_height, monitor_x, monitor_y)
}

/// Global cursor position in the same coordinate space as `window_frame`.
///
/// JavaScript `mouseleave` is not delivered reliably to a non-activating,
/// transparent, always-on-top window on macOS, so the shelf reads the real
/// cursor location instead of relying on WebView tracking events.
#[cfg(target_os = "macos")]
pub(crate) fn cursor_position() -> Option<(f64, f64)> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSEvent, NSScreen};
    let point = NSEvent::mouseLocation();
    let mtm = MainThreadMarker::new()?;
    let primary_height = NSScreen::screens(mtm)
        .firstObject()
        .map(|screen| screen.frame().size.height)
        .unwrap_or_default();
    // AppKit uses a lower-left origin; window coordinates use upper-left.
    Some((point.x, primary_height - point.y))
}

#[cfg(target_os = "windows")]
pub(crate) fn cursor_position() -> Option<(f64, f64)> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
    unsafe {
        let mut point = POINT::default();
        GetCursorPos(&mut point).ok()?;
        Some((point.x as f64, point.y as f64))
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub(crate) fn cursor_position() -> Option<(f64, f64)> {
    None
}

/// `(x, y, width, height)` of a borderless window. On macOS this is in logical
/// points to match the flipped `NSEvent.mouseLocation`; on Windows the process
/// is DPI-aware, so both this and `GetCursorPos` use physical pixels.
fn window_frame(window: &tauri::WebviewWindow) -> Option<(f64, f64, f64, f64)> {
    let position = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    #[cfg(target_os = "macos")]
    {
        let scale = window.scale_factor().ok()?;
        Some((
            position.x as f64 / scale,
            position.y as f64 / scale,
            size.width as f64 / scale,
            size.height as f64 / scale,
        ))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Some((
            position.x as f64,
            position.y as f64,
            size.width as f64,
            size.height as f64,
        ))
    }
}

fn point_in_frame(x: f64, y: f64, frame: (f64, f64, f64, f64)) -> bool {
    let (fx, fy, fw, fh) = frame;
    x >= fx && x <= fx + fw && y >= fy && y <= fy + fh
}

/// One global-cursor hit-test pass. Expands the panel when the cursor enters the
/// edge handle, and collapses it the moment the cursor leaves the card column.
fn shelf_poll_step(app: &AppHandle) {
    // Shelf switched off: no resident windows exist, so hit-testing is pointless.
    if !config::load(app).shelf_enabled {
        return;
    }
    // G59: while a capture overlay is active, leave the shelf exactly as it is.
    // The full-screen overlay temporarily owns the pointer; treating that as a
    // "leave" would collapse a shelf the user had open before capturing.
    let capture_active = app
        .state::<capture::CaptureState>()
        .active
        .lock()
        .map(|active| *active)
        .unwrap_or(false);
    if capture_active {
        return;
    }

    let Some((mx, my)) = cursor_position() else {
        return;
    };
    let state = app.state::<ShelfState>();

    if !state.is_open() {
        let edge_frame = app
            .get_webview_window("edge")
            .and_then(|edge| window_frame(&edge));
        if let Some(frame) = edge_frame
            && point_in_frame(mx, my, frame)
        {
            open_shelf_internal(app, false);
        }
    } else {
        let panel = app.get_webview_window("shelf");
        let panel_frame = panel.as_ref().and_then(window_frame);
        let inside = panel_frame
            .map(|frame| point_in_frame(mx, my, frame))
            .unwrap_or(false);

        if inside {
            // Emit viewport-relative cursor Y so the webview expands the card
            // under the pointer without relying on its own (unreliable) events.
            // cursor_position and window_frame already use logical points on
            // macOS, so the offset is ready as-is. On Windows they use physical
            // pixels while the webview hit-tests CSS logical pixels; divide by
            // the monitor scale there, otherwise the cursor lands on the wrong
            // card on HiDPI displays.
            if let Some((_, fy, _, _)) = panel_frame {
                let relative_y = my - fy;
                #[cfg(target_os = "windows")]
                let relative_y = {
                    let scale = panel
                        .as_ref()
                        .and_then(|window| window.scale_factor().ok())
                        .unwrap_or(1.0)
                        .max(1.0);
                    relative_y / scale
                };
                let _ = app.emit_to("shelf", "shelf://pointer", Some(relative_y));
            }
        } else {
            // Reset the hover focus. A hover-opened panel closes immediately on
            // leave; an explicitly opened (button/tray/shortcut) panel stays.
            let _ = app.emit_to("shelf", "shelf://pointer", Option::<f64>::None);
            if !state.is_explicit() {
                close_shelf_internal(app);
            }
        }
    }
}

/// Background ticker that schedules hit-testing on the main thread, where the
/// windows and their native frames can be read and mutated safely.
fn spawn_shelf_watcher(app: AppHandle) {
    std::thread::spawn(move || {
        loop {
            // Open panel: display-rate polling for smooth fisheye; idle: light.
            let interval = if app.state::<ShelfState>().is_open() {
                SHELF_ACTIVE_POLL_MS
            } else {
                SHELF_POLL_MS
            };
            std::thread::sleep(Duration::from_millis(interval));
            // A dedicated clone moves into the main-thread closure; `app` itself
            // is only borrowed to schedule it, so it stays usable each loop.
            let for_closure = app.clone();
            let result = app.run_on_main_thread(move || shelf_poll_step(&for_closure));
            if result.is_err() {
                break;
            }
        }
    });
}

/// Create the resident shelf windows at launch: the visible edge handle plus
/// the hidden, click-through panel. Idempotent. When the user has switched the
/// shelf off, nothing is created.
pub(crate) fn init_shelf(app: &AppHandle) {
    if !config::load(app).shelf_enabled {
        return;
    }
    create_edge_window(app);
    create_shelf_window(app);
}

/// Tray / toolbox entry: ensure the resident windows exist, then expand.
pub(crate) fn open_shelf_window(app: &AppHandle) {
    if is_tool_disabled(app, "shelf") {
        eprintln!("[transnap] shelf is disabled, ignoring request");
        return;
    }
    if app.get_webview_window("shelf").is_none() {
        create_edge_window(app);
        create_shelf_window(app);
    }
    open_shelf_internal(app, true);
}

/// The narrow, always-present handle docked to the right edge. It stays
/// interactive (never click-through) but is only `EDGE_WIDTH` points wide.
/// Logical Y for the edge handle given its vertical docking position.
fn edge_origin_y(monitor_y: f64, monitor_height: f64, edge_height: f64, origin: f64) -> f64 {
    // The handle slides along the track between the top and bottom margins.
    let track_top = monitor_y + EDGE_MARGIN;
    let track_height = monitor_height - 2.0 * EDGE_MARGIN - edge_height;
    track_top + origin.clamp(0.0, 1.0) * track_height
}

fn create_edge_window(app: &AppHandle) {
    if app.get_webview_window("edge").is_some() {
        return;
    }
    let Some(monitor) = app.primary_monitor().unwrap_or(None) else {
        eprintln!("[transnap] no primary monitor available for edge handle");
        return;
    };

    let (logical_width, logical_height, monitor_x, monitor_y) = monitor_metrics(&monitor);
    let settings = config::load(app);
    let edge_height = settings
        .shelf_edge_length
        .clamp(EDGE_MIN_LENGTH, EDGE_MAX_LENGTH);
    let edge_width = settings
        .shelf_edge_thickness
        .clamp(EDGE_MIN_THICKNESS, EDGE_MAX_THICKNESS);
    let x = monitor_x + logical_width - edge_width;
    let y = edge_origin_y(
        monitor_y,
        logical_height,
        edge_height,
        settings.shelf_edge_origin,
    );

    let mut builder =
        WebviewWindowBuilder::new(app, "edge", WebviewUrl::App("index.html#/edge".into()))
            .position(x, y)
            .inner_size(edge_width, edge_height)
            // Windows clamps even borderless popups to the system minimum track
            // width (SM_CXMINTRACK, ~131 logical at 200% DPI) during creation.
            // Report a tiny minimum in WM_GETMINMAXINFO so the real 5pt bar is
            // not widened into a visible blank block.
            .min_inner_size(1.0, 1.0)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .shadow(false)
            .focused(false);

    // The window is only as large as the trigger bar, so an opaque Windows
    // window simply shows the solid bar; macOS keeps it transparent.
    #[cfg(target_os = "macos")]
    {
        builder = builder.transparent(true);
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.transparent(false);
    }

    let result = builder.build();

    match result {
        Ok(window) => {
            #[cfg(target_os = "windows")]
            {
                // The first WM_GETMINMAXINFO fires before tao attaches the
                // window state, so CreateWindowEx clamps the initial width to
                // SM_CXMINTRACK (~262 physical here). Now that state is attached,
                // min_inner_size(1) lets a follow-up SetWindowPos keep the real
                // narrow bar instead of re-clamping it.
                let scale = monitor.scale_factor();
                let _ = window.set_size(tauri::PhysicalSize::new(
                    (edge_width * scale).round() as u32,
                    (edge_height * scale).round() as u32,
                ));
            }
            #[cfg(target_os = "macos")]
            disable_webview_background(&window);
        }
        Err(error) => eprintln!("[transnap] failed to open edge window: {error}"),
    }
}

/// Apply the edge handle's length, thickness and vertical position in one pass
/// without recreating the window, so every settings slider takes effect
/// immediately. The window, visible bar and hit-test frame share the same size.
/// No-op when the handle has not been created yet; `create_edge_window` reads
/// the saved settings later.
#[tauri::command]
fn update_shelf_edge(
    app: AppHandle,
    length: f64,
    thickness: f64,
    origin: f64,
) -> Result<(), String> {
    let Some(edge) = app.get_webview_window("edge") else {
        return Ok(());
    };
    let Some(monitor) = app.primary_monitor().unwrap_or(None) else {
        return Err("no primary monitor".to_string());
    };

    let scale = monitor.scale_factor();
    let (logical_width, logical_height, monitor_x, monitor_y) = monitor_metrics(&monitor);
    let edge_height = length.clamp(EDGE_MIN_LENGTH, EDGE_MAX_LENGTH);
    let edge_width = thickness.clamp(EDGE_MIN_THICKNESS, EDGE_MAX_THICKNESS);
    let origin = origin.clamp(0.0, 1.0);

    let logical_x = monitor_x + logical_width - edge_width;
    let logical_y = edge_origin_y(monitor_y, logical_height, edge_height, origin);

    edge.set_size(tauri::PhysicalSize::new(
        (edge_width * scale).round() as u32,
        (edge_height * scale).round() as u32,
    ))
    .map_err(|error| error.to_string())?;
    edge.set_position(tauri::PhysicalPosition::new(
        (logical_x * scale).round() as i32,
        (logical_y * scale).round() as i32,
    ))
    .map_err(|error| error.to_string())
}

/// Make a borderless transparent window truly transparent on macOS. Tauri's
/// `transparent(true)` clears the NSWindow, but WKWebView still paints an opaque
/// white background by default; that white layer is what makes a transparent
/// page look like a solid blank panel. Disable `drawsBackground` on every
/// WKWebView in the view tree so the desktop shows through.
#[cfg(target_os = "macos")]
fn disable_webview_background(window: &tauri::WebviewWindow) {
    use objc2::ffi::{class_getName, object_getClass};
    use objc2::runtime::AnyObject;
    use objc2_foundation::{NSNumber, NSObjectNSKeyValueCoding, NSString};

    let _ = window.with_webview(|webview| unsafe {
        let ns_window_ptr = webview.ns_window() as *mut objc2_app_kit::NSWindow;
        let Some(ns_window) = ns_window_ptr.as_ref() else {
            return;
        };
        ns_window.setOpaque(false);
        let Some(content) = ns_window.contentView() else {
            return;
        };

        fn class_name_of(obj: *const AnyObject) -> String {
            unsafe {
                let cls = object_getClass(obj as *mut AnyObject);
                let raw = class_getName(cls.cast());
                std::ffi::CStr::from_ptr(raw).to_string_lossy().into_owned()
            }
        }

        fn walk(view: &objc2_app_kit::NSView) {
            let view_obj = view as *const objc2_app_kit::NSView as *const AnyObject;
            let name = class_name_of(view_obj);
            // wry subclasses WKWebView as `WryWebView` (often wrapped in a KVO
            // notifying subclass); match it but NOT its `WryWebViewParent`
            // container, which has no drawsBackground and would raise on KVC.
            let is_webview = (name.contains("WryWebView") && !name.contains("Parent"))
                || name.contains("WKWebView");
            if is_webview {
                let no = NSNumber::numberWithBool(false);
                unsafe {
                    view.setValue_forKey(Some(&no), &NSString::from_str("drawsBackground"));
                }
            }
            for sub in view.subviews().iter() {
                walk(&sub);
            }
        }

        walk(&content);
    });
}

/// The slide-out panel. It starts fully hidden by a CSS transform and
/// click-through; the edge handle drives activation.
fn create_shelf_window(app: &AppHandle) {
    if app.get_webview_window("shelf").is_some() {
        return;
    }
    let Some(monitor) = app.primary_monitor().unwrap_or(None) else {
        eprintln!("[transnap] no primary monitor available for shelf");
        return;
    };

    let (logical_width, logical_height, monitor_x, monitor_y) = monitor_metrics(&monitor);
    // Full-height column: the cards run the whole screen and the list scrolls
    // for anything beyond the fold.
    let shelf_height = logical_height;
    let x = monitor_x + logical_width - SHELF_WINDOW_WIDTH;
    let y = monitor_y;

    let mut builder =
        WebviewWindowBuilder::new(app, "shelf", WebviewUrl::App("index.html#/shelf".into()))
            .position(x, y)
            .inner_size(SHELF_WINDOW_WIDTH, shelf_height)
            .decorations(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .shadow(false)
            .focused(false);

    // Both platforms keep a transparent window (only the cards are opaque) and
    // hide it until the panel opens, so a closed shelf never blocks the edge.
    // On Windows the default DWM blur-backing composites WebView2 unreliably
    // (it renders opaque black), so drive DirectComposition through
    // WS_EX_NOREDIRECTIONBITMAP, the same transparent path used by pin windows.
    #[cfg(target_os = "macos")]
    {
        builder = builder.transparent(true);
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder
            .transparent(true)
            .no_redirection_bitmap(true)
            .visible(false);
    }

    let result = builder.build();

    match result {
        Ok(window) => {
            let _ = window.set_ignore_cursor_events(true);
            #[cfg(target_os = "macos")]
            disable_webview_background(&window);
        }
        Err(error) => eprintln!("[transnap] failed to open shelf window: {error}"),
    }
}

/// Turn the shelf into a non-activating panel (Spotlight/Alfred style): it can
/// take the first mouse click and become key without activating the app or
/// stealing focus from the app the user was working in.
///
/// Two pieces are required on modern macOS. A `_isNonactivatingPanel` override
/// on the window's real class handles the AppKit routing, while the private
/// `_setPreventsActivation:` SPI writes the WindowServer tag. The isa is never
/// swapped, so the ScreenTime KVO path stays intact. Idempotent across opens.
#[cfg(target_os = "macos")]
fn configure_shelf_non_activating(window: &tauri::WebviewWindow) {
    use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};

    let Ok(raw) = window.ns_window() else {
        return;
    };
    let ns_window = raw as *mut AnyObject;

    // Resolve the window's real class (TaoWindow); adding a method never
    // touches the abstract NSWindow class and is a harmless no-op if present.
    let cls_ptr = unsafe { objc2::ffi::object_getClass(ns_window.cast()) };
    let Some(cls) = (unsafe { cls_ptr.as_ref() }) else {
        return;
    };

    extern "C-unwind" fn is_nonactivating(_this: *mut AnyObject, _cmd: Sel) -> Bool {
        Bool::YES
    }

    let selector = Sel::register(c"_isNonactivatingPanel");
    let types = c"c@:";
    let fn_ptr: extern "C-unwind" fn(*mut AnyObject, Sel) -> Bool = is_nonactivating;
    let imp: Imp = unsafe { std::mem::transmute(fn_ptr) };
    let _ = unsafe {
        objc2::ffi::class_addMethod(
            cls as *const AnyClass as *mut AnyClass,
            selector,
            imp,
            types.as_ptr(),
        )
    };

    // Write the WindowServer tag so the non-activating routing actually holds.
    let _: () = unsafe { objc2::msg_send![ns_window, _setPreventsActivation: Bool::YES] };
}

/// Read the persisted application settings.
#[tauri::command]
fn get_settings(app: AppHandle) -> config::AppSettings {
    config::load(&app)
}

/// Turn the resident shelf on or off. Persists the preference and creates or
/// removes the edge handle and panel windows on the main thread.
#[tauri::command]
fn set_shelf_enabled(app: AppHandle, enabled: bool) -> Result<(), String> {
    let mut settings = config::load(&app);
    settings.shelf_enabled = enabled;
    config::save(&app, &settings)?;

    let handle = app.clone();
    app.run_on_main_thread(move || {
        if enabled {
            create_edge_window(&handle);
            create_shelf_window(&handle);
        } else {
            if let Some(panel) = handle.get_webview_window("shelf") {
                let _ = panel.close();
            }
            if let Some(edge) = handle.get_webview_window("edge") {
                let _ = edge.close();
            }
        }
    })
    .map_err(|error| error.to_string())
}

/// Persist the application settings.
#[tauri::command]
fn save_settings(app: AppHandle, settings: config::AppSettings) -> Result<(), String> {
    config::save(&app, &settings)?;
    // Let other windows (e.g. the tool launcher) refresh at once.
    let _ = app.emit("settings-changed", &settings);
    Ok(())
}

/// Filesystem locations shown on the Advanced tab.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct StoragePaths {
    config_dir: String,
    quick_save_dir: String,
}

/// Report the config directory and the quick-save directory so the Advanced tab
/// can display them and reveal them in the file manager.
#[tauri::command]
fn get_storage_paths(app: AppHandle) -> Result<StoragePaths, String> {
    let config_dir = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?;
    let quick_save_dir = quick_save_dir(&app)?;
    Ok(StoragePaths {
        config_dir: config_dir.to_string_lossy().into_owned(),
        quick_save_dir: quick_save_dir.to_string_lossy().into_owned(),
    })
}

/// Open a directory in the native file manager. A plain `open` treats the
/// config directory (whose name ends in `.app`) as a bundle and tries to launch
/// it, so the Finder window is rooted explicitly at the target folder. Rooting
/// at the folder also works for an empty directory (`full_path` left as none).
#[tauri::command]
fn open_directory(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use objc2::rc::Retained;
        use objc2_app_kit::NSWorkspace;
        use objc2_foundation::NSString;
        use std::path::Path;

        let root = NSString::from_str(&path);
        let mut selected: Option<Retained<NSString>> = None;
        if let Ok(entries) = std::fs::read_dir(Path::new(&path))
            && let Some(entry) = entries.flatten().next()
        {
            selected = Some(NSString::from_str(&entry.path().to_string_lossy()));
        }
        let opened = NSWorkspace::sharedWorkspace()
            .selectFile_inFileViewerRootedAtPath(selected.as_deref(), &root);
        if opened {
            Ok(())
        } else {
            Err("无法打开目录".to_string())
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        Err("当前平台暂不支持打开目录".to_string())
    }
}

/// Reset every preference to its built-in default. The encrypted credential
/// vault, clipboard history and saved images are intentionally left untouched.
#[tauri::command]
fn reset_settings(
    app: AppHandle,
    watcher: tauri::State<'_, clipboard_watch::ClipboardWatcher>,
) -> Result<config::AppSettings, String> {
    let old = config::load(&app);
    let default = config::AppSettings::default();

    // Clear the old accelerators first, then register the defaults. Unregister
    // errors are ignored because a shortcut may not currently be registered.
    for accelerator in [
        &old.capture_shortcut,
        &old.plain_text_shortcut,
        &old.selection_shortcut,
    ] {
        if let Ok(shortcut) = accelerator.parse::<Shortcut>() {
            let _ = app.global_shortcut().unregister(shortcut);
        }
    }
    for accelerator in [
        &default.capture_shortcut,
        &default.plain_text_shortcut,
        &default.selection_shortcut,
    ] {
        if let Ok(shortcut) = accelerator.parse::<Shortcut>() {
            let _ = app.global_shortcut().register(shortcut);
        }
    }

    // Clipboard watching is off by default.
    if old.clipboard_watch_enabled {
        let _ = watcher.stop();
    }

    // Apply the default appearance to every window.
    for window in app.webview_windows().values() {
        apply_native_theme(window, &default.theme);
    }

    config::save(&app, &default)?;
    Ok(default)
}

/// Play the native shutter sound. The frontend only calls this when the user
/// has enabled the shutter-sound preference.
#[tauri::command]
fn play_shutter_sound() {
    capture::play_shutter_sound()
}

/// Apply the native window appearance from the frontend theme preference.
#[tauri::command]
fn set_native_theme(app: AppHandle, theme: String) -> Result<(), String> {
    use tauri::Manager;
    for window in app.webview_windows().values() {
        apply_native_theme(window, &theme);
    }
    Ok(())
}

/// Load the current settings and report whether a tool has been switched off.
/// Every tool entry point funnels through this so a disabled tool can never run
/// from the tray, a shortcut or any other caller.
fn is_tool_disabled(app: &AppHandle, tool: &str) -> bool {
    !config::load(app).is_tool_enabled(tool)
}

/// Open one of the tool windows from the in-app toolbox.
#[tauri::command]
fn open_tool(app: AppHandle, tool: String) -> Result<(), String> {
    let settings = config::load(&app);
    if !settings.is_tool_enabled(&tool) {
        return Err(format!("「{tool}」已关闭，请在工具箱中开启"));
    }
    match tool.as_str() {
        "capture" => start_capture(&app),
        "shelf" => open_shelf_window(&app),
        "qr" => open_tools_window(&app, "qr"),
        "batch" => open_tools_window(&app, "batch"),
        "ocr" => open_tools_window(&app, "ocr"),
        "text" => open_tools_window(&app, "text"),
        "security" => open_tools_window(&app, "security"),
        "sleep" => open_tools_window(&app, "sleep"),
        "rename" => open_tools_window(&app, "rename"),
        other => return Err(format!("未知工具：{other}")),
    }
    Ok(())
}

/// List selectable target languages as `(code, display name)` pairs.
/// Current state of the macOS screen-recording permission Transnap depends on.
/// Query-only: the check never prompts the user, so the settings page can poll
/// it freely.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PermissionStatus {
    screen_recording: bool,
}

#[tauri::command]
fn permission_status() -> PermissionStatus {
    PermissionStatus {
        screen_recording: capture::screen_capture_access_granted(),
    }
}

#[tauri::command]
fn target_languages() -> Vec<(String, String)> {
    config::TARGET_LANGUAGES
        .iter()
        .map(|(code, name)| (code.to_string(), name.to_string()))
        .collect()
}

/// Built-in providers as `(id, label, baseUrl, defaultModel)` tuples. The
/// editable custom entry is handled separately by the frontend.
#[tauri::command]
fn ai_presets() -> Vec<(String, String, String, String)> {
    config::PROVIDER_PRESETS
        .iter()
        .map(|preset| {
            (
                preset.id.to_string(),
                preset.label.to_string(),
                preset.base_url.to_string(),
                preset.default_model.to_string(),
            )
        })
        .collect()
}

/// Selectable translation styles and subject domains as `(id, label)` pairs.
#[tauri::command]
fn translation_options() -> serde_json::Value {
    serde_json::json!({
        "styles": config::TRANSLATION_STYLES,
        "domains": config::TRANSLATION_DOMAINS,
    })
}

/// Read the API key held for a provider in the local encrypted vault.
#[tauri::command]
fn get_api_key(app: AppHandle, provider_id: String) -> String {
    secrets::load_api_key(&app, &provider_id)
}

/// Persist or clear the API key for a provider in the local encrypted vault.
#[tauri::command]
fn save_api_key(app: AppHandle, provider_id: String, api_key: String) -> Result<(), String> {
    secrets::save_api_key(&app, &provider_id, &api_key)
}

/// Fetch the model ids exposed by an OpenAI-compatible endpoint by calling
/// `GET /models`. Runs only when the user clicks "test connection", so no
/// request is made while editing. Transient failures use the shared retry.
#[tauri::command]
async fn list_provider_models(base_url: String, api_key: String) -> Result<Vec<String>, String> {
    let url = crate::http_util::join_endpoint(&base_url, "models")?;

    let client =
        http_util::build_client(Duration::from_secs(8), Some(Duration::from_secs(20)), None)?;

    let response = crate::http_util::send_with_retry(|| {
        let mut request = client.get(url.clone());
        if !api_key.is_empty() {
            request = request.bearer_auth(&api_key);
        }
        request
    })
    .await?;

    let parsed: serde_json::Value = response
        .json()
        .await
        .map_err(|error| format!("invalid response JSON: {error}"))?;

    let mut ids: Vec<String> = parsed
        .get("data")
        .and_then(|data| data.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|model| {
                    model
                        .get("id")
                        .and_then(|id| id.as_str())
                        .map(str::to_string)
                })
                .collect()
        })
        .unwrap_or_default();

    // Deduplicate while preserving the server's order.
    let mut seen = std::collections::HashSet::new();
    ids.retain(|id| seen.insert(id.clone()));

    if ids.is_empty() {
        return Err("未获取到可用模型，请检查接口地址或 API Key".to_string());
    }
    Ok(ids)
}

/// Start background clipboard monitoring and persist the enabled state so the
/// watcher also starts automatically on the next launch.
#[tauri::command]
fn start_clipboard_watch(
    app: AppHandle,
    watcher: tauri::State<'_, clipboard_watch::ClipboardWatcher>,
) -> Result<(), String> {
    watcher.start(app.clone())?;
    let mut settings = config::load(&app);
    settings.clipboard_watch_enabled = true;
    config::save(&app, &settings)
}

/// Stop background clipboard monitoring and persist the disabled state.
#[tauri::command]
fn stop_clipboard_watch(
    app: AppHandle,
    watcher: tauri::State<'_, clipboard_watch::ClipboardWatcher>,
) -> Result<(), String> {
    watcher.stop()?;
    let mut settings = config::load(&app);
    settings.clipboard_watch_enabled = false;
    config::save(&app, &settings)
}

/// Report whether the clipboard watcher is currently running.
#[tauri::command]
fn is_clipboard_watching(watcher: tauri::State<'_, clipboard_watch::ClipboardWatcher>) -> bool {
    watcher.is_running()
}

/// Add an app name to the custom ignore list. The system clipboard keeps
/// working; only shelf recording is suppressed. Duplicates are folded together.
#[tauri::command]
fn add_ignored_app(app: AppHandle, name: String) -> Result<(), String> {
    let entry = name.trim().to_string();
    if entry.is_empty() {
        return Err("应用名不能为空".to_string());
    }
    let mut settings = config::load(&app);
    let key = entry.to_lowercase();
    let already = settings
        .ignored_apps
        .iter()
        .any(|item| item.to_lowercase() == key);
    if !already {
        settings.ignored_apps.push(entry);
        config::save(&app, &settings)?;
    }
    Ok(())
}

/// Remove an app name from the custom ignore list.
#[tauri::command]
fn remove_ignored_app(app: AppHandle, name: String) -> Result<(), String> {
    let mut settings = config::load(&app);
    let key = name.trim().to_lowercase();
    let before = settings.ignored_apps.len();
    settings
        .ignored_apps
        .retain(|item| item.to_lowercase() != key);
    if settings.ignored_apps.len() != before {
        config::save(&app, &settings)?;
    }
    Ok(())
}

/// Pause or resume shelf recording without disabling the watcher. This is a
/// temporary privacy switch and is not persisted across restarts.
#[tauri::command]
fn set_watch_paused(paused: bool) -> bool {
    clipboard_watch::set_paused(paused);
    clipboard_watch::is_paused()
}

/// Report whether recording is currently paused.
#[tauri::command]
fn is_watch_paused() -> bool {
    clipboard_watch::is_paused()
}

/// Strip rich-text formatting: read the plain text and write it back so the
/// clip carries clean, unformatted text.
#[tauri::command]
fn copy_as_plain_text() -> Result<String, String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|error| error.to_string())?;
    let text = clipboard.get_text().map_err(|error| error.to_string())?;
    clipboard
        .set_text(text.clone())
        .map_err(|error| error.to_string())?;
    Ok(text)
}

/// Write an arbitrary string (e.g. a picked HEX/RGB colour) to the clipboard.
#[tauri::command]
fn copy_text_to_clipboard(text: String) -> Result<(), String> {
    // Mark before writing so the clipboard poll does not re-record our own text.
    clipboard_watch::mark_self_text(&text);
    let mut clipboard = arboard::Clipboard::new().map_err(|error| error.to_string())?;
    clipboard
        .set_text(text)
        .map_err(|error| error.to_string())?;
    Ok(())
}

/// Record a finished translation in the shelf so it can be revisited later.
/// The translation is newly generated output, so unlike the generic copy path
/// it is deliberately stored rather than suppressed as a self-written copy.
#[tauri::command]
fn record_translation_text(app: AppHandle, text: String) -> Result<(), String> {
    crate::store::insert_text(&app, text, Some("Transnap 翻译".to_string()))?;
    Ok(())
}

/// Generate a QR code PNG from text (offline).
#[tauri::command]
fn generate_qr(text: String) -> Result<Vec<u8>, String> {
    qr::generate_qr_png(&text, 8, 4)
}

/// Decode QR code(s) contained in an encoded image.
#[tauri::command]
fn decode_qr(png: Vec<u8>) -> Result<Vec<String>, String> {
    qr::decode_image_bytes(&png)
}

/// Run offline batch processing over a set of images (compression/format/resize).
#[tauri::command]
fn process_images(
    app: AppHandle,
    inputs: Vec<batch::BatchInput>,
    options: batch::BatchOptions,
) -> Result<batch::BatchSummary, String> {
    let dir = quick_save_dir(&app)?;
    batch::process_batch(dir, inputs, options)
}

/// Result of changing a shortcut: the user's choice is always persisted, while
/// `registered` reports whether the accelerator is live right now (it can be
/// temporarily taken by another app).
#[derive(serde::Serialize)]
struct ShortcutUpdateResult {
    registered: bool,
    message: String,
}

/// Register the new accelerator first, then unregister the old one.
fn replace_shortcut(app: &AppHandle, old: &str, new: &str) -> Result<(), String> {
    let new_parsed: Shortcut = new.parse::<Shortcut>().map_err(|error| error.to_string())?;
    app.global_shortcut()
        .register(new_parsed)
        .map_err(|error| error.to_string())?;

    if old != new
        && let Ok(old_parsed) = old.parse::<Shortcut>()
    {
        let _ = app.global_shortcut().unregister(old_parsed);
    }
    Ok(())
}

/// Persist the chosen capture shortcut, then try to make it live. A conflict
/// no longer discards the user's choice: the saved accelerator activates on the
/// next launch or once the conflicting app releases it.
#[tauri::command]
fn update_shortcut(app: AppHandle, shortcut: String) -> Result<ShortcutUpdateResult, String> {
    // A malformed accelerator string is the only hard rejection.
    let _: Shortcut = shortcut
        .parse::<Shortcut>()
        .map_err(|error| error.to_string())?;

    let mut settings = config::load(&app);
    let old_shortcut = settings.capture_shortcut.clone();
    settings.capture_shortcut = shortcut.clone();
    config::save(&app, &settings)?;

    match replace_shortcut(&app, &old_shortcut, &shortcut) {
        Ok(()) => Ok(ShortcutUpdateResult {
            registered: true,
            message: "截屏快捷键已更新".to_string(),
        }),
        Err(error) => Ok(ShortcutUpdateResult {
            registered: false,
            message: format!("已保存，但该快捷键当前被其他应用占用，关闭冲突软件后生效（{error}）"),
        }),
    }
}

/// Persist the chosen plain-text paste shortcut, then register it when enabled.
#[tauri::command]
fn update_plain_text_shortcut(
    app: AppHandle,
    shortcut: String,
) -> Result<ShortcutUpdateResult, String> {
    let _: Shortcut = shortcut
        .parse::<Shortcut>()
        .map_err(|error| error.to_string())?;

    let mut settings = config::load(&app);
    let was_enabled = settings.plain_text_enabled;
    let old_shortcut = settings.plain_text_shortcut.clone();
    settings.plain_text_shortcut = shortcut.clone();
    config::save(&app, &settings)?;

    if !was_enabled {
        return Ok(ShortcutUpdateResult {
            registered: false,
            message: "纯文本粘贴快捷键已保存".to_string(),
        });
    }

    match replace_shortcut(&app, &old_shortcut, &shortcut) {
        Ok(()) => Ok(ShortcutUpdateResult {
            registered: true,
            message: "纯文本粘贴快捷键已更新".to_string(),
        }),
        Err(error) => Ok(ShortcutUpdateResult {
            registered: false,
            message: format!("已保存，但该快捷键当前被其他应用占用，关闭冲突软件后生效（{error}）"),
        }),
    }
}

/// Enable or disable plain-text paste, registering or unregistering the
/// accelerator and persisting the toggle.
#[tauri::command]
fn set_plain_text_enabled(app: AppHandle, enabled: bool) -> Result<(), String> {
    let mut settings = config::load(&app);
    if enabled {
        register_accelerator(&app, &settings.plain_text_shortcut);
    } else if let Ok(shortcut) = settings.plain_text_shortcut.parse::<Shortcut>() {
        let _ = app.global_shortcut().unregister(shortcut);
    }
    settings.plain_text_enabled = enabled;
    config::save(&app, &settings)
}

/// Persist a new selection-translation accelerator and make it live immediately.
/// A conflict keeps the saved choice for later activation.
#[tauri::command]
fn update_selection_shortcut(
    app: AppHandle,
    shortcut: String,
) -> Result<ShortcutUpdateResult, String> {
    let _: Shortcut = shortcut
        .parse::<Shortcut>()
        .map_err(|error| error.to_string())?;

    let mut settings = config::load(&app);
    let old_shortcut = settings.selection_shortcut.clone();
    settings.selection_shortcut = shortcut.clone();
    config::save(&app, &settings)?;

    match replace_shortcut(&app, &old_shortcut, &shortcut) {
        Ok(()) => Ok(ShortcutUpdateResult {
            registered: true,
            message: "划词翻译快捷键已更新".to_string(),
        }),
        Err(error) => Ok(ShortcutUpdateResult {
            registered: false,
            message: format!("已保存，但该快捷键当前被其他应用占用，关闭冲突软件后生效（{error}）"),
        }),
    }
}

/// Bring the settings window forward, used to guide pairing from other windows.
#[tauri::command]
fn open_settings(app: AppHandle) {
    tray::open_settings_window(&app);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Set when launched by the login-item (the autostart plugin passes
    // `--autostart`). Such a launch stays hidden in the tray.
    let launch_silent = std::env::args().any(|arg| arg == "--autostart");

    // Single branded loading: the HTML splash in index.html (the same approach as
    // Boyenote). The main window stays hidden until that splash has painted, so a
    // WebView2 cold start never flashes white and there is no separate native
    // splash window. The native_splash module is kept but intentionally not shown.
    let _ = launch_silent;

    // Install ring as the process-wide rustls crypto provider (reqwest is
    // configured with rustls-no-provider). Safe to call more than once.
    // ring lacks post-quantum support, which this tool does not need.
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();

    let granted = capture::ensure_screen_capture_access();
    println!("[transnap] screen capture access: {granted}");

    let shortcut_plugin = tauri_plugin_global_shortcut::Builder::new()
        .with_handler(handle_shortcut)
        .build();

    tauri::Builder::default()
        // Must run first: when a second launch is attempted while the daemon is
        // already alive, this exits the new process so two instances never
        // register the same global shortcut, and brings the existing window up.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.show();
                let _ = main.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(shortcut_plugin)
        // Serve frames to each overlay window. `/frame/{n}` returns the raw
        // RGBA frame the page paints directly (putImageData) and uses for pixel
        // work (magnifier, colour picker, cropping).
        .register_uri_scheme_protocol("transnap-frame", |ctx, request| {
            let app = ctx.app_handle();
            let path = request.uri().path();
            // The frame URL is stable across sessions (e.g. /frame/0), so without
            // an explicit no-store the WebView2 HTTP cache can serve the previous
            // frame and freeze a stale screen. Never cache any frame response.
            let builder = http::Response::builder()
                .header("Access-Control-Allow-Origin", "*")
                .header("Cache-Control", "no-store, no-cache, must-revalidate")
                .header("Pragma", "no-cache")
                .header("Expires", "0");

            let Some(index) = capture::parse_frame_index(path) else {
                return builder.status(404).body(Vec::new()).unwrap();
            };

            let state = app.state::<capture::CaptureState>();
            let screens = state.screens.lock().unwrap_or_else(|e| e.into_inner());
            let Some(screen) = screens.get(index) else {
                return builder.status(404).body(Vec::new()).unwrap();
            };

            builder
                .header("Content-Type", "application/octet-stream")
                .header("X-Frame-Width", screen.meta.physical_width.to_string())
                .header("X-Frame-Height", screen.meta.physical_height.to_string())
                .body(screen.rgba.clone())
                .unwrap()
        })
        .manage(pin::PinStore::default())
        .manage(capture::CaptureState::default())
        .manage(clipboard_watch::ClipboardWatcher::default())
        .manage(explain::ExplainState::default())
        .manage(ShelfState::new())
        .manage(SelectionResultState::default())
        .setup(move |app| {
            // A bundled build gets LSUIElement=1 from Info.plist. The bare dev
            // binary has no Info.plist, so force the accessory policy here too,
            // ensuring capture overlays can join full-screen Spaces in dev.
            #[cfg(target_os = "macos")]
            {
                use objc2::MainThreadMarker;
                use objc2_app_kit::{NSApplication, NSApplicationActivationPolicy};
                if let Some(mtm) = MainThreadMarker::new() {
                    let ns_app = NSApplication::sharedApplication(mtm);
                    let _ = ns_app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
                }
            }
            let settings = config::load(app.handle());
            // Move a pre-multi-key bare envelope into the provider map once.
            if let Err(error) =
                secrets::migrate_legacy(app.handle(), &settings.provider.provider_id)
            {
                eprintln!("[transnap] failed to migrate credential vault: {error}");
            }
            if let Some(main) = app.get_webview_window("main") {
                apply_window_material(&main);
                apply_native_theme(&main, &settings.theme);
                // The window starts hidden, but if it is shown before the first
                // page paint, a native light-surface colour keeps it from
                // flashing WebView2's default white. macOS leaves this alone so
                // the transparent vibrancy glass is preserved.
                #[cfg(target_os = "windows")]
                {
                    use tauri::window::Color;
                    let _ = main.set_background_color(Some(Color(243, 244, 247, 255)));
                }
            }
            register_accelerator(app.handle(), &settings.capture_shortcut);
            if settings.plain_text_enabled {
                register_accelerator(app.handle(), &settings.plain_text_shortcut);
            }
            register_accelerator(app.handle(), &settings.selection_shortcut);
            // Fixed shortcut for hiding and showing all pin windows.
            register_accelerator(app.handle(), TOGGLE_PINS_ACCELERATOR);

            // Restore clipboard monitoring when it was enabled before quit.
            if settings.clipboard_watch_enabled {
                let watcher = app.state::<clipboard_watch::ClipboardWatcher>();
                if let Err(error) = watcher.start(app.handle().clone()) {
                    eprintln!("[transnap] failed to resume clipboard watch: {error}");
                }
            }

            if let Err(error) = tray::build_tray(app.handle()) {
                eprintln!("[transnap] failed to build tray: {error}");
            }

            // Intercept Cmd+Q / Dock quit so the app stays resident in the menu
            // bar; expose the handle for the Objective-C terminate callback.
            #[cfg(target_os = "macos")]
            {
                let _ = APP_HANDLE.set(app.handle().clone());
                install_terminate_handler();
            }

            // Pins are session-scoped and never survive a restart. Clear any
            // data left from the previous run before restoring. Doing this at
            // startup (not at exit) also covers a force-kill, crash, or
            // shutdown, where an exit hook would never run. restore_pins then
            // finds no records and rebuilds nothing. The shelf/history data
            // (items.json and images/) lives outside the pins directory and is
            // left fully intact.
            if let Err(error) = pin::clear_all_persisted(app.handle()) {
                eprintln!("[transnap] failed to clear persisted pins on startup: {error}");
            }
            pin::restore_pins(app.handle());

            // Launch at login.
            #[cfg(target_os = "windows")]
            app.handle().plugin(tauri_plugin_autostart::init(
                tauri_plugin_autostart::MacosLauncher::LaunchAgent,
                Some(vec!["--autostart"]),
            ))?;

            // macOS launches at login through a modern SMAppService agent
            // embedded in the bundle (see login_item.rs). Move away from the
            // legacy plist the old plugin wrote under ~/Library/LaunchAgents.
            #[cfg(target_os = "macos")]
            login_item::migrate_legacy_agent();

            // A login launch starts hidden: only the tray icon is present, the
            // user brings the window up from the tray or a hotkey.
            if launch_silent {
                if let Some(main) = app.get_webview_window("main") {
                    let _ = main.hide();
                }
            } else {
                // Manual launch: bring the app to the front on macOS, but keep
                // the window hidden. It is shown by `reveal_main_window` only
                // after the front end's splash has painted, so a slow WebView2
                // cold start never flashes a blank white window.
                activate_app();
            }

            // Safety net: if the front end never reports ready (a crashed JS
            // bundle or a failed IPC call), show the window after a timeout so
            // the user is not left with a process that appears to do nothing.
            let fallback_handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(12));
                let login_silent = std::env::args().any(|arg| arg == "--autostart");
                if login_silent {
                    return;
                }
                if let Some(main) = fallback_handle.get_webview_window("main") {
                    if !main.is_visible().unwrap_or(false) {
                        native_splash::close();
                        let _ = main.show();
                        let _ = main.set_focus();
                    }
                }
            });

            ensure_window_on_primary(app.handle());

            // Pre-create one hidden overlay window per screen. They stay alive
            // for the whole app lifetime and are shown/hidden on each session.
            precreate_capture_windows(app.handle())?;

            // Resident edge shelf: a quiet right-edge handle plus a hidden,
            // click-through panel that slides in on hover. A global-cursor
            // watcher drives open/close because transparent non-activating
            // windows do not receive reliable mouseleave events.
            init_shelf(app.handle());
            spawn_shelf_watcher(app.handle().clone());

            Ok(())
        })
        .on_window_event(|window, event| {
            // Hiding the main window instead of closing keeps the app resident
            // in the tray; the tray menu can bring it back.
            if window.label() == "main"
                && let tauri::WindowEvent::CloseRequested { api, .. } = event
            {
                api.prevent_close();
                let _ = window.hide();
            }

            // Drop the in-memory image when a pin image window is destroyed,
            // even if it was not closed through the `close_pin` command, and
            // close its paired toolbar window. The toolbar window itself
            // (label ending in "-bar") owns no image.
            let label = window.label();

            // macOS: when the image window is focused, re-order its toolbar above
            // it so the buttons (including close) stay reachable. Windows keeps
            // the toolbar above through the poller's keep_toolbar_above call.
            #[cfg(target_os = "macos")]
            if label.starts_with("pin-")
                && !label.ends_with("-bar")
                && let tauri::WindowEvent::Focused(true) = event
                && let Some(bar) = window.get_webview_window(&pin_bar_label(label))
                && let Some(image) = window.get_webview_window(label)
            {
                raise_pin_toolbar(&bar, &image);
            }

            // Windows: a pin image window resized by zoom/rotation must re-cut
            // its top strip so the toolbar stays clickable at the new size.
            #[cfg(windows)]
            if label.starts_with("pin-")
                && !label.ends_with("-bar")
                && let tauri::WindowEvent::Resized(_) = event
                && let Some(image_window) = window.get_webview_window(label)
            {
                pin::repunch_top_strip(&image_window);
            }

            if let tauri::WindowEvent::Destroyed = event
                && label.starts_with("pin-")
                && !label.ends_with("-bar")
            {
                let store = window.state::<pin::PinStore>();
                store.remove(label);
                if let Some(bar) = window.get_webview_window(&pin_bar_label(label)) {
                    let _ = bar.close();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            capture::get_capture_meta,
            capture::get_window_rects,
            save_capture_png,
            quick_save_capture,
            copy_capture_png,
            copy_capture_rgba,
            copy_png_to_clipboard,
            recognize_text,
            get_selected_text,
            get_selection_result,
            #[cfg(target_os = "macos")]
            update_native_frame,
            translate_capture,
            translate_text,
            get_settings,
            set_shelf_enabled,
            save_settings,
            get_storage_paths,
            open_directory,
            reset_settings,
            play_shutter_sound,
            permission_status,
            target_languages,
            ai_presets,
            translation_options,
            get_api_key,
            save_api_key,
            list_provider_models,
            update_shortcut,
            cancel_capture,
            mark_capture_activity,
            toggle_shelf,
            shelf_open,
            shelf_close,
            shelf_set_ignore,
            pin::pin_capture,
            pin::get_pin_image,
            pin::close_pin,
            pin::toggle_pins,
            pin::update_pin_state,
            pin::get_pin_state,
            pin::pin_action,
            pin::pin_bar_notify,
            pin::pin_native_drag,
            pin::pin_begin_drag,
            pin::recover_offscreen_pins,
            pin::pin_resize,
            pin::pin_rotate,
            set_pin_click_through,
            store::add_image_item,
            store::add_text_item,
            store::list_items,
            store::list_shelf_items,
            store::delete_item,
            store::set_item_pinned,
            store::image_path,
            store::search_items,
            start_clipboard_watch,
            stop_clipboard_watch,
            is_clipboard_watching,
            add_ignored_app,
            remove_ignored_app,
            set_watch_paused,
            is_watch_paused,
            store::list_source_apps,
            store::clear_unpinned,
            clipboard_watch::read_clipboard_for_pin,
            copy_as_plain_text,
            copy_text_to_clipboard,
            record_translation_text,
            update_plain_text_shortcut,
            set_plain_text_enabled,
            update_selection_shortcut,
            open_settings,
            boyenote::boyenote_status,
            boyenote::boyenote_save_token,
            boyenote::boyenote_folders,
            boyenote::save_to_boyenote,
            feedback::submit_feedback,
            generate_qr,
            decode_qr,
            save_image_to_pictures,
            process_images,
            rename::rename_files,
            hashing::hash_file,
            sleep::prevent_sleep,
            sleep::allow_sleep,
            sleep::sleep_status,
            explain::explain_capture,
            set_native_theme,
            open_tool,
            update_shelf_edge,
            set_eraser_cursor,
            set_panel_cursor,
            reveal_main_window,
            reveal_capture,
            #[cfg(target_os = "macos")]
            login_item::enable_login_item,
            #[cfg(target_os = "macos")]
            login_item::disable_login_item,
            #[cfg(target_os = "macos")]
            login_item::login_item_is_enabled
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
            #[cfg(target_os = "macos")]
            match event {
                // Clicking the Dock/app icon when no window is visible fires
                // Reopen. Bring the settings window back; the app stays a
                // permanent accessory, so open_settings_window handles focus.
                tauri::RunEvent::Reopen {
                    has_visible_windows: false,
                    ..
                } => {
                    tray::open_settings_window(app);
                }
                // app.exit() from the tray "退出" item has the real-exit flag and
                // is allowed to terminate. Keep this as a safety net for any
                // other internal exit request while the app should stay resident.
                tauri::RunEvent::ExitRequested { api, .. } => {
                    use std::sync::atomic::Ordering;
                    if !REAL_EXIT.load(Ordering::Relaxed) {
                        api.prevent_exit();
                        if let Some(main) = app.get_webview_window("main") {
                            let _ = main.hide();
                        }
                    }
                }
                _ => {}
            }
        });
}

/// On multi-display setups, make sure the first settings window opens on the
/// primary display (centered) rather than a side display.
fn ensure_window_on_primary(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(Some(current)) = window.current_monitor() else {
        return;
    };
    let Ok(Some(primary)) = app.primary_monitor() else {
        return;
    };

    let same_monitor = current.position() == primary.position() && current.size() == primary.size();
    if same_monitor {
        return;
    }

    let Ok(outer_size) = window.outer_size() else {
        return;
    };
    let monitor_position = primary.position();
    let monitor_size = primary.size();
    let x = monitor_position.x + (monitor_size.width.saturating_sub(outer_size.width) / 2) as i32;
    let y = monitor_position.y + (monitor_size.height.saturating_sub(outer_size.height) / 2) as i32;
    let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
}

/// Fixed global shortcut that hides or shows every pin window.
const TOGGLE_PINS_ACCELERATOR: &str = "Shift+F3";

fn register_accelerator(app: &AppHandle, accelerator: &str) {
    match accelerator.parse::<Shortcut>() {
        Ok(shortcut) => {
            if let Err(error) = app.global_shortcut().register(shortcut) {
                eprintln!("[transnap] failed to register {accelerator}: {error}");
            }
        }
        Err(error) => eprintln!("[transnap] invalid shortcut {accelerator}: {error}"),
    }
}

/// Result of a selection-translation run, handed to the floating window. A
/// failed/empty capture still opens the window with `error` set so the user
/// gets feedback rather than silence.
#[derive(Clone, serde::Serialize)]
struct SelectionResult {
    source: String,
    target: Option<String>,
    error: Option<String>,
}

/// Hotkey entry: capture the selected text, translate it, then present the
/// result in the single floating window. The blocking clipboard borrow and the
/// network call run off the shortcut callback thread.
fn run_selection_translation(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let captured = tauri::async_runtime::spawn_blocking(selection::get_selected_text)
            .await
            .map_err(|error| format!("取词任务失败: {error}"))
            .and_then(|inner| inner);

        let source = match captured {
            Ok(Some(text)) if !text.trim().is_empty() => text,
            Ok(_) => {
                open_selection_window(
                    &app,
                    SelectionResult {
                        source: String::new(),
                        target: None,
                        error: Some("没有选中文字".to_string()),
                    },
                );
                return;
            }
            Err(error) => {
                open_selection_window(
                    &app,
                    SelectionResult {
                        source: String::new(),
                        target: None,
                        error: Some(error),
                    },
                );
                return;
            }
        };

        let mut settings = config::load(&app);
        settings.provider.api_key = secrets::load_api_key(&app, &settings.provider.provider_id);

        let client = match http_util::build_client(
            Duration::from_secs(8),
            Some(Duration::from_secs(20)),
            None,
        ) {
            Ok(client) => client,
            Err(error) => {
                open_selection_window(
                    &app,
                    SelectionResult {
                        source,
                        target: None,
                        error: Some(error.to_string()),
                    },
                );
                return;
            }
        };

        match translate::translate_text(&client, &source, &settings).await {
            Ok(target) => open_selection_window(
                &app,
                SelectionResult {
                    source,
                    target: Some(target),
                    error: None,
                },
            ),
            Err(error) => open_selection_window(
                &app,
                SelectionResult {
                    source,
                    target: None,
                    error: Some(error),
                },
            ),
        }
    });
}

fn handle_shortcut(
    app: &AppHandle,
    shortcut: &Shortcut,
    event: tauri_plugin_global_shortcut::ShortcutEvent,
) {
    if event.state() != ShortcutState::Pressed {
        return;
    }

    let settings = config::load(app);

    if let Ok(toggle_pins) = TOGGLE_PINS_ACCELERATOR.parse::<Shortcut>()
        && shortcut == &toggle_pins
    {
        if let Err(error) = pin::toggle_pins(app.clone()) {
            eprintln!("[transnap] toggle pins failed: {error}");
        }
        return;
    }

    if settings.plain_text_enabled
        && let Ok(plain_text) = settings.plain_text_shortcut.parse::<Shortcut>()
        && shortcut == &plain_text
    {
        if let Err(error) = paste::sanitize_and_paste() {
            eprintln!("[transnap] plain-text paste failed: {error}");
        }
        return;
    }

    if let Ok(selection) = settings.selection_shortcut.parse::<Shortcut>()
        && shortcut == &selection
    {
        run_selection_translation(app.clone());
        return;
    }

    start_capture(app);
}

/// Apply the shared translucent glass treatment to a window builder: a
/// transparent surface and, on macOS, an overlay title bar so the glass pane
/// extends under the traffic lights. Keeps the native window controls.
fn apply_glass(
    builder: WebviewWindowBuilder<'_, tauri::Wry, AppHandle>,
) -> WebviewWindowBuilder<'_, tauri::Wry, AppHandle> {
    #[cfg(target_os = "macos")]
    {
        use tauri::{LogicalPosition, TitleBarStyle};
        // Transparency and the overlay title bar are macOS-only. Windows keeps
        // an opaque window with its native title bar.
        builder
            .transparent(true)
            .title_bar_style(TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(LogicalPosition::new(20.0, 22.0))
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder
    }
}

/// Apply the native blurred material behind a window. The page stays
/// transparent so this system view — rather than CSS — produces the blur.
/// The `Active` state keeps the material identical on focus and blur.
pub(crate) fn apply_window_material(window: &tauri::WebviewWindow) {
    #[cfg(target_os = "macos")]
    {
        use window_vibrancy::{NSVisualEffectMaterial, NSVisualEffectState, apply_vibrancy};
        if let Err(error) = apply_vibrancy(
            window,
            // Standard window background: a solid, stable tint in both
            // appearances. FullScreenUI was too transparent and washed out
            // text in dark mode, and its tint shifted with the wallpaper.
            NSVisualEffectMaterial::WindowBackground,
            Some(NSVisualEffectState::Active),
            Some(14.0),
        ) {
            eprintln!("[transnap] failed to apply vibrancy: {error}");
        }
    }
    // Windows and other platforms use an opaque window with a CSS solid
    // background; no native blur material is applied (acrylic washed out the
    // text and fell back to white whenever the window lost focus).
    #[cfg(not(target_os = "macos"))]
    let _ = window;
}

/// Set the native window appearance so the system material matches the in-page
/// theme. Any other value (including `"system"`) passes `None` to follow the OS.
fn apply_native_theme(window: &tauri::WebviewWindow, theme: &str) {
    let native = match theme {
        "light" => Some(tauri::utils::Theme::Light),
        "dark" => Some(tauri::utils::Theme::Dark),
        _ => None,
    };
    if let Err(error) = window.set_theme(native) {
        eprintln!("[transnap] failed to set native theme: {error}");
    }
}

/// Label and logical size of the single selection-translation window.
const SELECTION_WINDOW_LABEL: &str = "selection";
const SELECTION_WINDOW_WIDTH: f64 = 420.0;
const SELECTION_WINDOW_HEIGHT: f64 = 380.0;

/// Holds the latest selection payload. A new window pulls it on mount (the emit
/// can race the webview's listener), and a reused window refreshes via event.
#[derive(Default)]
struct SelectionResultState(std::sync::Mutex<Option<SelectionResult>>);

/// Open (or reuse) the floating selection window and present `result`. The
/// window is positioned near the cursor, flipping to the other side when it
/// would overflow the screen edge.
fn open_selection_window(app: &AppHandle, result: SelectionResult) {
    #[cfg(target_os = "macos")]
    activate_app_any_thread(app);

    let store = app.state::<SelectionResultState>();
    *store
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(result.clone());

    if let Some(existing) = app.get_webview_window(SELECTION_WINDOW_LABEL) {
        let _ = existing.show();
        let _ = existing.set_focus();
        let _ = app.emit_to(SELECTION_WINDOW_LABEL, "selection-result", result);
        return;
    }

    let (pos_x, pos_y) = selection_window_position(app);
    let theme = config::load(app).theme;
    let handle = app.clone();
    let payload = result.clone();

    // Window creation and the native vibrancy must run on the main thread; this
    // is invoked from an async task, so hop over explicitly.
    let _ = app.run_on_main_thread(move || {
        let build = apply_glass(WebviewWindowBuilder::new(
            &handle,
            SELECTION_WINDOW_LABEL,
            WebviewUrl::App("index.html#/selection".into()),
        ))
        .title("划词翻译")
        .inner_size(SELECTION_WINDOW_WIDTH, SELECTION_WINDOW_HEIGHT)
        .position(pos_x, pos_y)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .build();

        match build {
            Ok(window) => {
                apply_window_material(&window);
                // Resolve the appearance so WKWebView reports the correct
                // `prefers-color-scheme` rather than defaulting to light.
                apply_native_theme(&window, &theme);
                let _ = window.set_focus();
                let _ = handle.emit_to(SELECTION_WINDOW_LABEL, "selection-result", payload);
            }
            Err(error) => eprintln!("[transnap] failed to open selection window: {error}"),
        }
    });
}

/// Compute a logical window position just below-right of the cursor, clamped
/// inside the primary monitor and flipped across the cursor when not enough
/// room remains on that side.
fn selection_window_position(app: &AppHandle) -> (f64, f64) {
    let Some((mx, my)) = cursor_position() else {
        return (120.0, 120.0);
    };

    let mut x = mx + 16.0;
    let mut y = my + 16.0;

    if let Ok(Some(monitor)) = app.primary_monitor() {
        let scale = monitor.scale_factor();
        let logical_width = monitor.size().width as f64 / scale;
        let logical_height = monitor.size().height as f64 / scale;

        if x + SELECTION_WINDOW_WIDTH > logical_width - 8.0 {
            x = mx - SELECTION_WINDOW_WIDTH - 16.0;
        }
        if y + SELECTION_WINDOW_HEIGHT > logical_height - 8.0 {
            y = my - SELECTION_WINDOW_HEIGHT - 16.0;
        }
    }

    (x.max(8.0), y.max(8.0))
}

/// Return the latest selection payload, used by a freshly created window to
/// pull its content without relying on the startup emit timing.
#[tauri::command]
fn get_selection_result(app: AppHandle) -> Option<SelectionResult> {
    app.state::<SelectionResultState>()
        .0
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

/// Human-readable window title for each tool.
fn tool_window_title(tool: &str) -> &'static str {
    match tool {
        "qr" => "二维码",
        "batch" => "图片批处理",
        "ocr" => "文字识别",
        "text" => "文本工具",
        "security" => "安全工具",
        "sleep" => "防休眠",
        "rename" => "批量重命名",
        _ => "工具",
    }
}

/// Default popup size in logical points, tuned to each tool's content.
fn tool_window_size(tool: &str) -> (f64, f64) {
    match tool {
        "qr" => (460.0, 560.0),
        "batch" => (580.0, 620.0),
        "ocr" => (520.0, 560.0),
        "text" => (580.0, 620.0),
        "security" => (520.0, 580.0),
        "sleep" => (420.0, 460.0),
        "rename" => (620.0, 640.0),
        _ => (480.0, 560.0),
    }
}

/// Open a tool in its own popup. Each tool has a distinct window label so
/// multiple tools can stay open at once. Re-clicking a tool focuses its window
/// instead of opening a duplicate.
pub(crate) fn open_tools_window(app: &AppHandle, tool: &str) {
    let settings = config::load(app);
    if !settings.is_tool_enabled(tool) {
        eprintln!("[transnap] tool {tool} is disabled, ignoring request");
        return;
    }

    #[cfg(target_os = "macos")]
    activate_app_any_thread(app);

    let label = format!("tool-{tool}");
    let route = format!("#/tool/{tool}");

    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.show();
        let _ = existing.set_focus();
        return;
    }

    let (width, height) = tool_window_size(tool);
    let result = apply_glass(WebviewWindowBuilder::new(
        app,
        &label,
        WebviewUrl::App(format!("index.html{route}").into()),
    ))
    .title(tool_window_title(tool))
    .inner_size(width, height)
    .center()
    .build();

    match result {
        Ok(window) => apply_window_material(&window),
        Err(error) => {
            eprintln!("[transnap] failed to open tool window {tool}: {error}")
        }
    }
}

/// Pre-create one hidden, borderless, full-screen overlay window per monitor.
/// Called once during setup. The windows are reused across sessions via
/// show/hide, which avoids webview cold-start on every hotkey press.
fn precreate_capture_windows(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let monitors = xcap::Monitor::all()?;

    for (index, monitor) in monitors.iter().enumerate() {
        let label = format!("capture-{index}");
        // Use normalized logical geometry: on Windows xcap reports physical
        // pixels, which must not be passed straight through as logical points.
        let meta = capture::monitor_meta(monitor, index)?;
        let x = meta.x as f64;
        let y = meta.y as f64;
        let width = meta.logical_width as f64;
        let height = meta.logical_height as f64;

        let mut window_builder = WebviewWindowBuilder::new(
            app,
            label.as_str(),
            WebviewUrl::App("index.html#/capture".into()),
        )
        .position(x, y)
        .inner_size(width, height)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .visible(false)
        .visible_on_all_workspaces(true);

        // macOS composites the overlay over the live desktop and needs a
        // transparent window; elsewhere an opaque window avoids the WebView2
        // white-block and the focus-loss background rendering problems.
        #[cfg(target_os = "macos")]
        {
            window_builder = window_builder.transparent(true);
        }
        #[cfg(not(target_os = "macos"))]
        {
            // An opaque slate backing is painted by the OS/webview before the
            // webview composites its first frame. The hidden-window compositor
            // does not guarantee a frame is ready when show() runs, so without
            // this the reveal can flash a transparent window showing only its
            // border. The frozen canvas covers it fully once it is painted.
            window_builder = window_builder
                .transparent(false)
                .background_color(tauri::window::Color(15, 23, 42, 255));
        }

        #[cfg(target_os = "macos")]
        let window = window_builder.build()?;

        #[cfg(target_os = "macos")]
        window.with_webview(|webview| {
            use objc2_app_kit::{NSPopUpMenuWindowLevel, NSWindow, NSWindowCollectionBehavior};
            unsafe {
                let ns_window_ptr = webview.ns_window() as *mut NSWindow;
                // Allow this borderless overlay to become key so the WebView gets
                // keyboard events, before raising its level.
                allow_overlay_to_become_key(ns_window_ptr);
                // Install the opaque native still-frame layer beneath the webview.
                install_native_frame_layer(ns_window_ptr);
                let ns_window = &*ns_window_ptr;
                // Match the proven menu-bar-tool level (popup menu 101 + 1 = 102):
                // high enough to cover the real menu bar (24), status bar (25) and
                // any full-screen app's own window (0), while staying far below
                // the screen-saver level (1000).
                ns_window.setLevel(NSPopUpMenuWindowLevel + 1);
                // macOS 13+ recommends `canJoinAllApplications` for floating
                // windows and system overlays so they join another app's full
                // screen Space. It is mutually exclusive with the legacy
                // primary/auxiliary full-screen options, so FullScreenAuxiliary
                // is dropped; CanJoinAllSpaces + Stationary keep the overlay on
                // every ordinary Space without being moved by the system.
                ns_window.setCollectionBehavior(
                    NSWindowCollectionBehavior::CanJoinAllSpaces
                        | NSWindowCollectionBehavior::Stationary
                        | NSWindowCollectionBehavior::CanJoinAllApplications,
                );
            }
        })?;

        #[cfg(not(target_os = "macos"))]
        {
            let overlay = window_builder.build()?;
            // Suppress the DWM scale-up/fade so the overlay appears instantly.
            #[cfg(target_os = "windows")]
            disable_window_transitions(&overlay);
        }
    }
    println!(
        "[transnap] pre-created {monitors_count} hidden capture window(s)",
        monitors_count = monitors.len()
    );
    Ok(())
}

/// Record a user interaction during a capture session so the idle watchdog
/// keeps the overlays open while the user is typing or annotating. The
/// frontend throttles these calls, so this is cheap even on pointer moves.
#[tauri::command]
fn mark_capture_activity(app: AppHandle) {
    let state = app.state::<capture::CaptureState>();
    if let Ok(mut last) = state.last_activity.lock() {
        *last = std::time::Instant::now();
    }
}

/// Hide every overlay window and release the current frames.
pub(crate) fn dismiss_capture(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        remove_capture_focus_monitor(app);
        // Reset the eraser flags and bring a visible pointer back so the next
        // session never starts with a hidden cursor, regardless of which tool
        // was active on exit.
        ERASER_CURSOR_ACTIVE.swap(false, std::sync::atomic::Ordering::SeqCst);
        ERASER_POINTER_INSIDE.swap(false, std::sync::atomic::Ordering::SeqCst);
        PANEL_MODE.swap(false, std::sync::atomic::Ordering::SeqCst);
    }

    for (label, window) in app.webview_windows() {
        if label.starts_with("capture-") {
            // Clear the still frame before hiding so the reused window never
            // keeps a stale image that could flash on the next session.
            #[cfg(target_os = "macos")]
            let _ = window.with_webview(|webview| {
                use objc2_app_kit::NSWindow;
                let ns_window_ptr = webview.ns_window() as *mut NSWindow;
                if let Some(ns_window) = unsafe { ns_window_ptr.as_ref() } {
                    clear_native_frame_layer(ns_window);
                }
            });
            let _ = window.hide();
        }
    }

    set_arrow_cursor(app);

    // The main window is never hidden during a grab, so there is nothing to
    // restore here; it stays exactly where it was throughout the session.

    // Return the reused overlays to their neutral loading state for next time.
    let _ = app.emit("capture-dismiss", ());

    let state = app.state::<capture::CaptureState>();
    if let Ok(mut screens) = state.screens.lock() {
        screens.clear();
    }
    if let Ok(mut active) = state.active.lock() {
        *active = false;
    }
}

/// Background safety net. Two guards:
/// 1. If frames never arrive within 10s (grab hung or failed silently), force
///    the overlays down and bring the settings window back.
/// 2. Once frames are up, dismiss only when the session has been idle (no user
///    interaction) for the idle timeout. Active typing or annotating keeps
///    refreshing the activity timestamp, so work in progress is never cut off.
///
/// Every check is generation-scoped: once the guarded session has been
/// dismissed or replaced, the watchdog exits without touching the new session.
/// A session is dismissed only after this long with no reported interaction.
const WATCHDOG_IDLE_TIMEOUT: Duration = Duration::from_secs(120);
/// How often the watchdog wakes to compare the idle timer.
const WATCHDOG_POLL_INTERVAL: Duration = Duration::from_secs(2);

fn spawn_watchdog(app: AppHandle, generation: u64) {
    use std::sync::atomic::Ordering;
    let is_current = move |app: &AppHandle| -> (bool, bool) {
        let state = app.state::<capture::CaptureState>();
        let same_gen = state
            .generation
            .lock()
            .map(|g| *g == generation)
            .unwrap_or(false);
        let active = state.active.lock().map(|active| *active).unwrap_or(false);
        let has_frames = state
            .screens
            .lock()
            .map(|screens| !screens.is_empty())
            .unwrap_or(false);
        (same_gen && active, has_frames)
    };

    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(10));
        let (current, has_frames) = is_current(&app);
        if !current {
            return;
        }
        if !has_frames {
            eprintln!("[transnap] watchdog: frames never arrived, force dismissing");
            dismiss_capture(&app);
            return;
        }

        // Poll the activity timestamp; only an uninterrupted idle stretch of
        // the full timeout triggers a dismiss.
        loop {
            std::thread::sleep(WATCHDOG_POLL_INTERVAL);
            let (still_current, _) = is_current(&app);
            if !still_current {
                return;
            }
            let state = app.state::<capture::CaptureState>();
            let ai_busy = state.ai_in_flight.load(Ordering::SeqCst);
            let idle_for = state
                .last_activity
                .lock()
                .map(|last| last.elapsed())
                .unwrap_or_else(|_| Duration::from_secs(0));
            // A request in flight counts as ongoing work even though the user is
            // not touching the keyboard or mouse.
            if !ai_busy && idle_for >= WATCHDOG_IDLE_TIMEOUT {
                eprintln!("[transnap] watchdog: idle timeout, dismissing");
                dismiss_capture(&app);
                return;
            }
        }
    });
}
/// G61: window IDs of shelf panels that are open and therefore belong in the
/// frozen frame rather than being excluded as tool UI. Reading the NSWindow
/// number is read-only, so this is safe to call from the capture worker thread.
#[cfg(target_os = "macos")]
/// Read the native window number for a webview window, if it exists.
#[cfg(target_os = "macos")]
fn window_number_of(app: &AppHandle, label: &str) -> Option<u32> {
    use objc2_app_kit::NSWindow;
    let window = app.get_webview_window(label)?;
    // ns_window() resolves the pointer synchronously, and windowNumber is a
    // read-only identifier, so reading it off the worker thread is safe.
    let ptr = window.ns_window().ok()? as *const NSWindow;
    unsafe { ptr.as_ref() }.map(|win| win.windowNumber() as u32)
}

/// Window numbers of this process's windows that must stay inside the frozen
/// frame instead of being excluded. The open shelf panel is a reference surface
/// the user expects frozen (G61); a visible settings window is kept too, so
/// triggering a capture no longer makes it disappear (G73).
#[cfg(target_os = "macos")]
fn preserved_window_ids(app: &AppHandle) -> Vec<u32> {
    let mut ids = Vec::new();

    if app.state::<ShelfState>().is_open()
        && let Some(number) = window_number_of(app, "shelf")
    {
        ids.push(number);
    }

    // Keep the settings window only while it is actually on screen.
    if let Some(main) = app.get_webview_window("main")
        && main.is_visible().unwrap_or(false)
        && let Some(number) = window_number_of(app, "main")
    {
        ids.push(number);
    }

    // Keep the selection-translation popover inside the frozen frame too, so
    // triggering a capture no longer makes it disappear.
    if let Some(selection) = app.get_webview_window("selection")
        && selection.is_visible().unwrap_or(false)
        && let Some(number) = window_number_of(app, "selection")
    {
        ids.push(number);
    }

    ids
}

pub(crate) fn start_capture(app: &AppHandle) {
    println!("[transnap] start_capture requested");
    if is_tool_disabled(app, "capture") {
        eprintln!("[transnap] capture is disabled, ignoring request");
        return;
    }
    let state = app.state::<capture::CaptureState>();
    let already = state.active.lock().map(|active| *active).unwrap_or(false);
    if already {
        return;
    }
    if let Ok(mut active) = state.active.lock() {
        *active = true;
    }
    // Reset the idle timer so the watchdog measures inactivity from this
    // session's start, not from a previous session.
    if let Ok(mut last) = state.last_activity.lock() {
        *last = std::time::Instant::now();
    }

    let generation = state
        .generation
        .lock()
        .map(|mut g| {
            *g += 1;
            *g
        })
        .unwrap_or(0);

    // Safety net: never leave the full-screen overlays (and input lock) stuck.
    spawn_watchdog(app.clone(), generation);

    // The focus monitor makes each overlay key as the pointer enters its screen.
    #[cfg(target_os = "macos")]
    install_capture_focus_monitor(app);

    // The overlays stay hidden until the grab finishes. This guarantees the
    // frozen frame is the screen at the moment the hotkey was pressed (no
    // loading mask shown first, no stale frames), and lets the window appear
    // already carrying its frame — with no entrance animation or black flash.
    let handle = app.clone();
    std::thread::spawn(move || {
        let grab_result = {
            #[cfg(target_os = "macos")]
            {
                // Keep the open shelf and a visible settings window inside the
                // frozen frame (G61/G73).
                let preserved = preserved_window_ids(&handle);
                let keep_shadow = config::load(&handle).capture_keep_shadow;
                match capture::capture_with_screencapturekit(&preserved, keep_shadow) {
                    Ok(screens) => Ok(screens),
                    Err(error) => {
                        eprintln!("[transnap] ScreenCaptureKit failed, xcap fallback: {error}");
                        capture::capture_with_xcap()
                    }
                }
            }
            #[cfg(not(target_os = "macos"))]
            {
                capture::capture_with_xcap()
            }
        };

        match grab_result {
            Ok(screens) => {
                let current = handle.state::<capture::CaptureState>();
                if let Ok(mut stored) = current.screens.lock() {
                    *stored = screens;
                }

                // Main thread: present the overlays. On macOS the native frames
                // are loaded into the still-hidden windows first, then they are
                // ordered in without animation so they appear complete.
                #[cfg(target_os = "macos")]
                {
                    // Gather the native still frames (cheap retain) before moving
                    // the screens into app state.
                    let native_frames: Vec<(
                        usize,
                        screencapturekit::screenshot_manager::CGImage,
                        objc2_foundation::NSSize,
                    )> = current
                        .screens
                        .lock()
                        .iter()
                        .flat_map(|stored| stored.iter())
                        .filter_map(|screen| {
                            screen.cg_image.as_ref().map(|image| {
                                (
                                    screen.meta.index,
                                    image.clone(),
                                    objc2_foundation::NSSize::new(
                                        screen.meta.logical_width as f64,
                                        screen.meta.logical_height as f64,
                                    ),
                                )
                            })
                        })
                        .collect();
                    present_capture_overlays(&handle, generation, native_frames);
                }
                #[cfg(not(target_os = "macos"))]
                {
                    // Re-anchor the still-hidden overlays. They stay hidden until
                    // the webview has fetched the frame and painted it; the
                    // frontend then invokes reveal_capture, which orders the
                    // windows in already carrying their content. Showing only
                    // after the frame is painted prevents the opaque backing from
                    // flashing black before the content is ready.
                    prepare_capture_overlays(&handle);
                    let _ = handle.emit("capture-ready", ());
                }

                // Windows already emitted above (before the reveal); macOS emits
                // here after the native frames are ordered in.
                #[cfg(target_os = "macos")]
                let _ = handle.emit("capture-ready", ());
            }
            Err(error) => {
                eprintln!("[transnap] capture failed: {error}");
                dismiss_capture(&handle);
            }
        }
    });
}

/// On the main thread: load the freshly grabbed frames into the (still hidden)
/// overlay windows, then order them in with animation disabled. Because the
/// frame is already in place when the window appears, there is no loading mask,
/// no black entrance flash and no fade/slide.
#[cfg(target_os = "macos")]
fn present_capture_overlays(
    app: &AppHandle,
    session_generation: u64,
    frames: Vec<(
        usize,
        screencapturekit::screenshot_manager::CGImage,
        objc2_foundation::NSSize,
    )>,
) {
    use objc2_app_kit::{NSWindow, NSWindowAnimationBehavior};

    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        // Guard against a session that was already dismissed while the grab
        // worker was waiting for the main thread. Ordering the windows in now
        // would orphan full-screen overlays (visible but inactive), making the
        // next grab look double-frozen/dark with no cut-out.
        let state = handle.state::<capture::CaptureState>();
        let still_active = state.active.lock().map(|a| *a).unwrap_or(false);
        let same_generation =
            state.generation.lock().map(|g| *g).unwrap_or(0) == session_generation;
        if !still_active || !same_generation {
            return;
        }

        // The app is a permanent accessory (LSUIElement), so its overlays can
        // already join another app's full-screen Space; no policy switch is
        // needed before ordering them in.
        let windows = handle.webview_windows();

        // 1) Load each frame into its hidden window's native frame view.
        for (index, cg_image, size) in &frames {
            let label = format!("capture-{index}");
            let Some(window) = windows.get(label.as_str()) else {
                continue;
            };
            // Clone the retained frame so the 'static webview closure owns it.
            let frame_image = cg_image.clone();
            let frame_size = *size;
            let _ = window.with_webview(move |webview| {
                let ns_window_ptr = webview.ns_window() as *mut NSWindow;
                if let Some(ns_window) = unsafe { ns_window_ptr.as_ref() } {
                    update_native_frame_layer(ns_window, &frame_image, frame_size);
                }
            });
        }

        // 2) Re-anchor and order the windows in, animation disabled.
        let monitors = xcap::Monitor::all().unwrap_or_default();
        for (label, window) in &windows {
            if !label.starts_with("capture-") {
                continue;
            }
            if let Some(index) = label
                .strip_prefix("capture-")
                .and_then(|suffix| suffix.parse::<usize>().ok())
                && let Some(monitor) = monitors.get(index)
                && let (Ok(monitor_x), Ok(monitor_y)) = (monitor.x(), monitor.y())
            {
                let _ = window.set_position(tauri::LogicalPosition::new(
                    monitor_x as f64,
                    monitor_y as f64,
                ));
            }
            let _ = window.with_webview(|webview| {
                let ns_window_ptr = webview.ns_window() as *mut NSWindow;
                if let Some(ns_window) = unsafe { ns_window_ptr.as_ref() } {
                    ns_window.setAnimationBehavior(NSWindowAnimationBehavior::None);
                    // Activate the permanent accessory app (no policy change) so
                    // the overlay can become key while in the full-screen Space.
                    activate_app();
                    // orderFrontRegardless enters the full-screen Space without
                    // forcing the system back to the desktop; makeKeyWindow then
                    // grants keyboard focus without re-ordering the window.
                    ns_window.orderFrontRegardless();
                    ns_window.makeKeyWindow();
                }
            });
        }

        set_crosshair_cursor(&handle);
    });
}

/// Re-anchor the hidden overlay windows for the current monitor geometry, but
/// keep them hidden. Called once the grab is stored, before the webview is told
/// to load its frame, so the eventual reveal shows a fully painted window.
#[cfg(not(target_os = "macos"))]
fn prepare_capture_overlays(app: &AppHandle) {
    let monitors = xcap::Monitor::all().unwrap_or_default();
    for (label, window) in app.webview_windows() {
        if !label.starts_with("capture-") {
            continue;
        }
        if let Some(index) = label
            .strip_prefix("capture-")
            .and_then(|suffix| suffix.parse::<usize>().ok())
            && let Some(monitor) = monitors.get(index)
            && let Ok(meta) = capture::monitor_meta(monitor, index)
        {
            let _ = window.set_position(tauri::LogicalPosition::new(meta.x as f64, meta.y as f64));
        }
    }
}

/// Show the overlays only after the webview has painted its frozen frame. The
/// active guard means a session dismissed while the frame was loading is never
/// revealed into an orphaned full-screen window.
#[cfg(not(target_os = "macos"))]
fn reveal_capture_overlays(app: &AppHandle) {
    for (label, window) in app.webview_windows() {
        if !label.starts_with("capture-") {
            continue;
        }
        // Idempotent: skip windows that are already visible. The frontend
        // re-invokes reveal_capture after putImageData as a safety net.
        if window.is_visible().unwrap_or(false) {
            continue;
        }
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Invoked by the capture webview once the frozen frame has been painted, so
/// the overlay is revealed only when it already carries its content.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn reveal_capture(app: AppHandle) {
    let state = app.state::<capture::CaptureState>();
    let active = state.active.lock().map(|active| *active).unwrap_or(false);
    if !active {
        return;
    }
    reveal_capture_overlays(&app);
}

/// macOS reveals the overlays from the native frame path itself, so the webview
/// notification has nothing to do. Kept as a registered no-op so the command
/// list stays identical across platforms.
#[cfg(target_os = "macos")]
#[tauri::command]
fn reveal_capture() {}

#[cfg(test)]
mod tests {
    #[test]
    fn rustls_ring_provider_builds_client() {
        #[allow(deprecated)]
        rustls::crypto::ring::default_provider()
            .install_default()
            .ok();

        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build();
        assert!(client.is_ok(), "reqwest client should build with ring");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn terminate_handler_honors_real_exit_flag() {
        use objc2::runtime::Sel;
        use std::sync::atomic::Ordering;

        let sel = Sel::register(c"dummy");
        let null = std::ptr::null_mut();

        super::REAL_EXIT.store(true, Ordering::Relaxed);
        let allowed = unsafe { super::app_should_terminate(null, sel, null) };
        assert_eq!(allowed, 1, "real exit returns NSTerminateNow");

        // APP_HANDLE is empty in a unit test, so the cancel path returns
        // NSTerminateCancel without touching AppKit.
        super::REAL_EXIT.store(false, Ordering::Relaxed);
        let cancelled = unsafe { super::app_should_terminate(null, sel, null) };
        assert_eq!(cancelled, 0, "ordinary quit returns NSTerminateCancel");
    }
}
