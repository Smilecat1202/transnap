//! Selection action bar.
//!
//! After the user drag-selects text, a small non-activating panel appears next
//! to the cursor offering translate / copy / web search / AI rewrite. The
//! selection itself is detected by reusing
//! [`crate::selection::get_selected_text`] on a mouse-up, so no Accessibility
//! grant is required on macOS.

use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Mutex;
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

pub const BAR_WINDOW_LABEL: &str = "selection-bar";
const BAR_WIDTH: f64 = 296.0;
const BAR_HEIGHT_COLLAPSED: f64 = 50.0;
const PROBE_DELAY_MS: u64 = 120;
const PROBE_DEBOUNCE_MS: i64 = 300;

/// Mutable runtime state for the action bar.
#[derive(Default)]
pub struct SelectionBarState {
    /// Text captured for the currently shown bar.
    text: Mutex<String>,
    /// Epoch millis of the last scheduled probe, used for debounce.
    last_probe_epoch_ms: AtomicI64,
}

impl SelectionBarState {
    fn set_text(&self, value: String) {
        *self.text.lock().unwrap_or_else(|p| p.into_inner()) = value;
    }

    /// Return the captured text, cloning it for command handlers.
    pub fn current_text(&self) -> String {
        self.text.lock().unwrap_or_else(|p| p.into_inner()).clone()
    }
}

fn now_epoch_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

// ---------------------------------------------------------------------------
// Enable / disable entry points
// ---------------------------------------------------------------------------

/// Install the mouse monitors when the feature is enabled. Safe to call once at
/// startup; repeated calls first remove any existing monitor.
pub fn enable(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    macos::install(app);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
    }
}

/// Remove the monitors and hide the bar.
pub fn disable(app: &tauri::AppHandle) {
    #[cfg(target_os = "macos")]
    macos::uninstall(app);
    close_bar(app);
}

/// Hide and reset the bar without touching the monitors.
pub fn close_bar(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window(BAR_WINDOW_LABEL) {
        let _ = window.hide();
    }
}

/// Alias kept short for the atomic ordering.

// ---------------------------------------------------------------------------
// Probe scheduling
// ---------------------------------------------------------------------------

/// After a drag-select ends, borrow the frontmost app's selected text and, when
/// it is non-empty, present the bar. Runs off the event callback thread.
fn schedule_probe(app: tauri::AppHandle) {
    let state = app.state::<SelectionBarState>();
    let now = now_epoch_ms();
    let last = state.last_probe_epoch_ms.load(Ordering::SeqCst);
    if now - last < PROBE_DEBOUNCE_MS {
        return;
    }
    state.last_probe_epoch_ms.store(now, Ordering::SeqCst);

    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(PROBE_DELAY_MS));
        match crate::selection::get_selected_text() {
            Ok(Some(text)) if !text.trim().is_empty() => open_bar(&app, text),
            _ => close_bar(&app),
        }
    });
}

// ---------------------------------------------------------------------------
// Window management
// ---------------------------------------------------------------------------

/// Show (or reuse) the bar for `text`, positioned near the cursor.
pub(crate) fn open_bar(app: &tauri::AppHandle, text: String) {
    app.state::<SelectionBarState>().set_text(text.clone());

    if let Some(existing) = app.get_webview_window(BAR_WINDOW_LABEL) {
        let (pos_x, pos_y) = bar_position(app, BAR_WIDTH, BAR_HEIGHT_COLLAPSED);
        let _ = existing.set_size(tauri::LogicalSize::new(BAR_WIDTH, BAR_HEIGHT_COLLAPSED));
        let _ = existing.set_position(tauri::LogicalPosition::new(pos_x, pos_y));
        let _ = existing.show();
        let _ = app.emit_to(BAR_WINDOW_LABEL, "bar-text", text);
        return;
    }

    let (pos_x, pos_y) = bar_position(app, BAR_WIDTH, BAR_HEIGHT_COLLAPSED);
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let build = WebviewWindowBuilder::new(
            &handle,
            BAR_WINDOW_LABEL,
            WebviewUrl::App("index.html#/selection-bar".into()),
        )
        .title("划词工具条")
        .inner_size(BAR_WIDTH, BAR_HEIGHT_COLLAPSED)
        .position(pos_x, pos_y)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .build();

        match build {
            Ok(window) => {
                #[cfg(target_os = "macos")]
                macos::make_non_activating(&window);
                crate::apply_window_material(&window);
                let _ = handle.emit_to(BAR_WINDOW_LABEL, "bar-text", text);
            }
            Err(error) => eprintln!("[transnap] failed to open selection bar: {error}"),
        }
    });
}

/// Resize the bar for an inline result. The window grows downward; when there
/// is not enough room below the cursor it flips upward instead. `content_height`
/// is the result pane height in logical points.
pub fn resize_for_result(app: &tauri::AppHandle, content_height: f64) {
    let Some(window) = app.get_webview_window(BAR_WINDOW_LABEL) else {
        return;
    };
    let total_height = BAR_HEIGHT_COLLAPSED + content_height;
    let (pos_x, pos_y) = bar_position(app, BAR_WIDTH, total_height);
    let _ = window.set_size(tauri::LogicalSize::new(BAR_WIDTH, total_height));
    let _ = window.set_position(tauri::LogicalPosition::new(pos_x, pos_y));
}

/// Collapse the bar back to its single-row height.
pub fn collapse(app: &tauri::AppHandle) {
    let Some(window) = app.get_webview_window(BAR_WINDOW_LABEL) else {
        return;
    };
    let (pos_x, pos_y) = bar_position(app, BAR_WIDTH, BAR_HEIGHT_COLLAPSED);
    let _ = window.set_size(tauri::LogicalSize::new(BAR_WIDTH, BAR_HEIGHT_COLLAPSED));
    let _ = window.set_position(tauri::LogicalPosition::new(pos_x, pos_y));
}

/// Compute a top-left-origin position for a bar of the given size, centred
/// horizontally on the cursor and placed below it, flipping above when the
/// lower edge would leave the primary monitor.
fn bar_position(app: &tauri::AppHandle, width: f64, height: f64) -> (f64, f64) {
    let Some((mx, my)) = crate::cursor_position() else {
        return (120.0, 120.0);
    };

    let mut x = mx - width * 0.5;
    let mut y = my + 14.0;

    if let Ok(Some(monitor)) = app.primary_monitor() {
        let scale = monitor.scale_factor();
        let logical_width = monitor.size().width as f64 / scale;
        let logical_height = monitor.size().height as f64 / scale;

        x = x.clamp(8.0, (logical_width - width - 8.0).max(8.0));
        if y + height > logical_height - 8.0 {
            y = my - height - 14.0;
        }
    }

    (x, y.max(8.0))
}

// ---------------------------------------------------------------------------
// macOS native implementation
// ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
mod macos {
    use super::schedule_probe;
    use objc2::runtime::{AnyClass, AnyObject, Bool, ClassBuilder, Sel};
    use objc2::{class, sel};
    use objc2_app_kit::{NSPanel, NSWindowStyleMask, NSPopUpMenuWindowLevel};
    use std::ptr::NonNull;

    /// Raw pointer to the global monitor token and the local monitor token.
    /// Only the main thread touches them.
    static GLOBAL_MONITOR: std::sync::Mutex<Option<usize>> = std::sync::Mutex::new(None);
    static LOCAL_MONITOR: std::sync::Mutex<Option<usize>> = std::sync::Mutex::new(None);

    extern "C-unwind" fn can_become_key(_this: *mut AnyObject, _cmd: Sel) -> Bool {
        Bool::YES
    }

    /// Register the NSPanel subclass that allows becoming key (so its buttons
    /// work) while staying non-activating for the app.
    fn panel_class() -> &'static AnyClass {
        let name = c"TransnapSelectionPanel";
        match AnyClass::get(name) {
            Some(existing) => existing,
            None => {
                let mut builder = ClassBuilder::new(name, class!(NSPanel))
                    .expect("allocate selection panel subclass");
                let can_key: extern "C-unwind" fn(*mut AnyObject, Sel) -> Bool = can_become_key;
                unsafe {
                    builder.add_method(sel!(canBecomeKeyWindow), can_key);
                }
                builder.register()
            }
        }
    }

    /// Turn the Tauri window into a non-activating panel floating above normal
    /// content windows.
    pub fn make_non_activating(window: &tauri::WebviewWindow) {
        let subclass = panel_class();
        let Ok(ptr) = window.ns_window() else {
            return;
        };
        let ptr = ptr as *mut objc2_app_kit::NSWindow;
        unsafe {
            objc2::ffi::object_setClass(ptr as *mut AnyObject, subclass);
            let panel = &*(ptr as *mut NSPanel);
            let mask = panel.styleMask();
            panel.setStyleMask(mask | NSWindowStyleMask::NonactivatingPanel);
            panel.setLevel(NSPopUpMenuWindowLevel);
        }
    }

    /// Handle a mouse event from the global monitor. A probe is scheduled on
    /// every left mouse-up; the borrow core decides whether text is selected.
    /// Events in this app's own windows arrive via the local monitor, which
    /// never calls this, so the bar does not react to its own button clicks.
    fn handle_event(app: &tauri::AppHandle, event: &objc2_app_kit::NSEvent) {
        use objc2_app_kit::NSEventType;
        if event.r#type() == NSEventType::LeftMouseUp {
            schedule_probe(app.clone());
        }
    }

    /// Block for the global monitor (events in other apps); no return value.
    fn global_block(
        app: tauri::AppHandle,
    ) -> block2::RcBlock<dyn Fn(NonNull<objc2_app_kit::NSEvent>)> {
        block2::RcBlock::new(move |event: NonNull<objc2_app_kit::NSEvent>| {
            handle_event(&app, unsafe { event.as_ref() });
        })
    }

    /// Block for the local monitor (events in this app). The bar must not react
    /// to its own button clicks, so these are passed through unchanged without
    /// scheduling a probe. The event is returned so AppKit keeps dispatching it.
    fn local_block(
    ) -> block2::RcBlock<dyn Fn(NonNull<objc2_app_kit::NSEvent>) -> *mut objc2_app_kit::NSEvent>
    {
        block2::RcBlock::new(
            move |event: NonNull<objc2_app_kit::NSEvent>| -> *mut objc2_app_kit::NSEvent {
                event.as_ptr()
            },
        )
    }

    /// Install global and local mouse monitors on the main thread.
    pub fn install(app: &tauri::AppHandle) {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            use objc2_app_kit::{NSEvent, NSEventMask};
            uninstall_locked();

            let mask = NSEventMask::LeftMouseUp;
            let global = global_block(handle.clone());
            if let Some(token) =
                NSEvent::addGlobalMonitorForEventsMatchingMask_handler(mask, &global)
            {
                let ptr: *mut AnyClass = objc2::rc::Retained::into_raw(token) as *mut AnyClass;
                *GLOBAL_MONITOR.lock().unwrap() = Some(ptr as usize);
            }

            let local = local_block();
            if let Some(token) = unsafe {
                NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &local)
            } {
                let ptr: *mut AnyClass = objc2::rc::Retained::into_raw(token) as *mut AnyClass;
                *LOCAL_MONITOR.lock().unwrap() = Some(ptr as usize);
            }
        });
    }

    /// Remove both monitors (must run on the main thread).
    fn uninstall_locked() {
        use objc2::runtime::AnyObject;
        for storage in [&GLOBAL_MONITOR, &LOCAL_MONITOR] {
            if let Some(addr) = storage.lock().unwrap().take() {
                let ptr = addr as *mut AnyObject;
                if let Some(token) = unsafe { objc2::rc::Retained::from_raw(ptr) } {
                    unsafe { objc2_app_kit::NSEvent::removeMonitor(&token) };
                }
            }
        }
    }

    /// Remove both monitors, hopping to the main thread.
    pub fn uninstall(app: &tauri::AppHandle) {
        let _ = app.run_on_main_thread(uninstall_locked);
    }
}
