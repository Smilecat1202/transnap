mod capture;
mod ocr;

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{Shortcut, ShortcutState};

/// Capture a region of the primary monitor. All arguments are physical pixels.
#[tauri::command]
fn capture_region(x: u32, y: u32, width: u32, height: u32) -> Result<Vec<u8>, String> {
    capture::capture_primary_region_png(x, y, width, height)
}

/// Run native on-device OCR over PNG bytes and return text blocks with boxes.
#[tauri::command]
fn recognize_text(png: Vec<u8>) -> Result<Vec<ocr::OcrBlock>, String> {
    ocr::recognize_text_png(&png)
}

/// Close the capture overlay window (e.g. on Esc).
#[tauri::command]
fn close_capture_window(app: AppHandle) {
    if let Some(window) = app.get_webview_window("capture") {
        let _ = window.close();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let granted = capture::ensure_screen_capture_access();
    println!("[transnap] screen capture access: {granted}");

    let shortcut_plugin = tauri_plugin_global_shortcut::Builder::new()
        .with_shortcuts(["CommandOrControl+Shift+X"])
        .expect("failed to register global shortcut")
        .with_handler(handle_shortcut)
        .build();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(shortcut_plugin)
        .invoke_handler(tauri::generate_handler![
            capture_region,
            recognize_text,
            close_capture_window
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

fn handle_shortcut(
    app: &AppHandle,
    _shortcut: &Shortcut,
    event: tauri_plugin_global_shortcut::ShortcutEvent,
) {
    if event.state() != ShortcutState::Pressed {
        return;
    }
    open_capture_window(app);
}

fn open_capture_window(app: &AppHandle) {
    if let Some(existing) = app.get_webview_window("capture") {
        let _ = existing.set_focus();
        return;
    }

    let Some(monitor) = app.primary_monitor().unwrap_or(None) else {
        eprintln!("[transnap] no primary monitor available");
        return;
    };

    let scale = monitor.scale_factor();
    let physical_size = monitor.size();
    let logical_width = physical_size.width as f64 / scale;
    let logical_height = physical_size.height as f64 / scale;

    let builder = WebviewWindowBuilder::new(
        app,
        "capture",
        WebviewUrl::App("index.html#/capture".into()),
    )
    .position(0.0, 0.0)
    .inner_size(logical_width, logical_height)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .shadow(false)
    .visible_on_all_workspaces(true);

    match builder.build() {
        Ok(window) => {
            // Borderless windows are not activated automatically; without focus
            // the webview does not receive mouse events reliably.
            if let Err(error) = window.set_focus() {
                eprintln!("[transnap] failed to focus capture window: {error}");
            }
        }
        Err(error) => eprintln!("[transnap] failed to open capture window: {error}"),
    }
}
