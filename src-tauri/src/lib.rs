mod capture;
mod clipboard_watch;
mod config;
mod explain;
mod ocr;
mod pin;
mod secrets;
mod store;
mod translate;
mod tray;

use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

/// Save PNG bytes through a native save dialog. Runs as a synchronous command
/// (Tauri executes it off the async runtime) so the blocking dialog is safe.
#[tauri::command]
fn save_capture_png(app: AppHandle, png: Vec<u8>, default_name: String) -> Result<(), String> {
    use tauri_plugin_dialog::DialogExt;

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

/// Copy PNG bytes to the system clipboard as an image. Decoding here keeps the
/// frontend free of clipboard image quirks across platforms.
#[tauri::command]
fn copy_png_to_clipboard(png: Vec<u8>) -> Result<(), String> {
    let image = image::load_from_memory(&png).map_err(|error| error.to_string())?;
    let rgba = image.to_rgba8();
    let width = rgba.width() as usize;
    let height = rgba.height() as usize;
    let pixels = rgba.into_raw();

    let mut clipboard = arboard::Clipboard::new().map_err(|error| error.to_string())?;
    clipboard
        .set_image(arboard::ImageData {
            width,
            height,
            bytes: std::borrow::Cow::Owned(pixels),
        })
        .map_err(|error| error.to_string())
}

/// Run native on-device OCR over PNG bytes and return text blocks with boxes.
#[tauri::command]
fn recognize_text(png: Vec<u8>) -> Result<Vec<ocr::OcrBlock>, String> {
    ocr::recognize_text_png(&png)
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
    let mut settings = config::load(&app);
    settings.provider.api_key = secrets::load_api_key();

    let emit_progress = |stage: &str, progress: u8| {
        let _ = app.emit(
            "translate-progress",
            serde_json::json!({ "stage": stage, "progress": progress }),
        );
    };

    emit_progress("ocr", 10);
    let blocks = ocr::recognize_text_png(&png)?;
    if blocks.is_empty() {
        return Err("no text recognized in the selected region".to_string());
    }

    emit_progress("connecting", 30);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|error| error.to_string())?;

    emit_progress("translating", 45);
    let translations = translate::translate_blocks(&client, &blocks, &settings).await?;

    emit_progress("done", 100);
    Ok(TranslationResponse {
        blocks,
        translations,
    })
}

/// Close the capture overlay window (e.g. on Esc).
#[tauri::command]
fn close_capture_window(app: AppHandle) {
    if let Some(window) = app.get_webview_window("capture") {
        let _ = window.close();
    }
}

/// Toggle the edge shelf: show it when hidden, hide it when visible.
#[tauri::command]
fn toggle_shelf(app: AppHandle) {
    if let Some(window) = app.get_webview_window("shelf") {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
        } else {
            let _ = window.show();
            let _ = window.set_focus();
        }
        return;
    }
    open_shelf_window(&app);
}

/// Create the shelf window docked to the right edge of the primary monitor.
pub(crate) fn open_shelf_window(app: &AppHandle) {
    if let Some(existing) = app.get_webview_window("shelf") {
        let _ = existing.show();
        return;
    }

    let Some(monitor) = app.primary_monitor().unwrap_or(None) else {
        eprintln!("[transnap] no primary monitor available for shelf");
        return;
    };

    let scale = monitor.scale_factor();
    let monitor_position = monitor.position();
    let physical_size = monitor.size();
    let logical_width = physical_size.width as f64 / scale;
    let logical_height = physical_size.height as f64 / scale;
    let monitor_x = monitor_position.x as f64 / scale;
    let monitor_y = monitor_position.y as f64 / scale;

    let shelf_width = 200.0;
    let shelf_height = (logical_height * 0.82).min(900.0);
    let x = monitor_x + logical_width - shelf_width - 12.0;
    let y = monitor_y + (logical_height - shelf_height) / 2.0;

    let builder =
        WebviewWindowBuilder::new(app, "shelf", WebviewUrl::App("index.html#/shelf".into()))
            .position(x, y)
            .inner_size(shelf_width, shelf_height)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .shadow(false)
            .focused(false);

    if let Err(error) = builder.build() {
        eprintln!("[transnap] failed to open shelf window: {error}");
    }
}

/// Read the persisted application settings.
#[tauri::command]
fn get_settings(app: AppHandle) -> config::AppSettings {
    config::load(&app)
}

/// Persist the application settings.
#[tauri::command]
fn save_settings(app: AppHandle, settings: config::AppSettings) -> Result<(), String> {
    config::save(&app, &settings)
}

/// List selectable target languages as `(code, display name)` pairs.
#[tauri::command]
fn target_languages() -> Vec<(String, String)> {
    config::TARGET_LANGUAGES
        .iter()
        .map(|(code, name)| (code.to_string(), name.to_string()))
        .collect()
}

/// Read the API key held in the OS credential store.
#[tauri::command]
fn get_api_key() -> String {
    secrets::load_api_key()
}

/// Persist or clear the API key in the OS credential store.
#[tauri::command]
fn save_api_key(api_key: String) -> Result<(), String> {
    secrets::save_api_key(&api_key)
}

/// Start background clipboard monitoring.
#[tauri::command]
fn start_clipboard_watch(
    app: AppHandle,
    watcher: tauri::State<'_, clipboard_watch::ClipboardWatcher>,
) -> Result<(), String> {
    watcher.start(app)
}

/// Stop background clipboard monitoring.
#[tauri::command]
fn stop_clipboard_watch(
    watcher: tauri::State<'_, clipboard_watch::ClipboardWatcher>,
) -> Result<(), String> {
    watcher.stop()
}

/// Report whether the clipboard watcher is currently running.
#[tauri::command]
fn is_clipboard_watching(watcher: tauri::State<'_, clipboard_watch::ClipboardWatcher>) -> bool {
    watcher.is_running()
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

/// Register the new accelerator first, then unregister the old one.
fn replace_shortcut(app: &AppHandle, old: &str, new: &str) -> Result<(), String> {
    let new_parsed: Shortcut = new.parse::<Shortcut>().map_err(|error| error.to_string())?;
    app.global_shortcut()
        .register(new_parsed)
        .map_err(|error| error.to_string())?;

    if old != new {
        if let Ok(old_parsed) = old.parse::<Shortcut>() {
            let _ = app.global_shortcut().unregister(old_parsed);
        }
    }
    Ok(())
}

/// Replace the capture shortcut and persist the change.
#[tauri::command]
fn update_shortcut(app: AppHandle, shortcut: String) -> Result<(), String> {
    let mut settings = config::load(&app);
    let old_shortcut = settings.capture_shortcut.clone();
    replace_shortcut(&app, &old_shortcut, &shortcut)?;
    settings.capture_shortcut = shortcut;
    config::save(&app, &settings)
}

/// Replace the history-search shortcut and persist the change.
#[tauri::command]
fn update_history_shortcut(app: AppHandle, shortcut: String) -> Result<(), String> {
    let mut settings = config::load(&app);
    let old_shortcut = settings.history_shortcut.clone();
    replace_shortcut(&app, &old_shortcut, &shortcut)?;
    settings.history_shortcut = shortcut;
    config::save(&app, &settings)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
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
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(shortcut_plugin)
        .manage(pin::PinStore::default())
        .manage(capture::FrozenCaptureState::default())
        .manage(clipboard_watch::ClipboardWatcher::default())
        .manage(explain::ExplainState::default())
        .setup(|app| {
            let settings = config::load(app.handle());
            register_accelerator(app.handle(), &settings.capture_shortcut);
            register_accelerator(app.handle(), &settings.history_shortcut);

            if let Err(error) = tray::build_tray(app.handle()) {
                eprintln!("[transnap] failed to build tray: {error}");
            }

            // Launch at login. macOS uses a LaunchAgent; Windows writes a
            // registry Run entry handled inside the plugin.
            #[cfg(desktop)]
            app.handle().plugin(tauri_plugin_autostart::init(
                tauri_plugin_autostart::MacosLauncher::LaunchAgent,
                None,
            ))?;

            ensure_window_on_primary(app.handle());

            Ok(())
        })
        .on_window_event(|window, event| {
            // Hiding the main window instead of closing keeps the app resident
            // in the tray; the tray menu can bring it back.
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }

            // Drop the in-memory image when a pin window is destroyed, even if
            // it was not closed through the `close_pin` command.
            let label = window.label();
            if label.starts_with("pin-") {
                if let tauri::WindowEvent::Destroyed = event {
                    let store = window.state::<pin::PinStore>();
                    store.remove(label);
                }
            }

            // Release the frozen frames when the capture window closes.
            if label == "capture" {
                if let tauri::WindowEvent::Destroyed = event {
                    let state = window.state::<capture::FrozenCaptureState>();
                    capture::clear_frozen_capture(&state);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            capture::get_frozen_capture,
            save_capture_png,
            copy_png_to_clipboard,
            recognize_text,
            translate_capture,
            get_settings,
            save_settings,
            target_languages,
            get_api_key,
            save_api_key,
            update_shortcut,
            close_capture_window,
            toggle_shelf,
            pin::pin_capture,
            pin::get_pin_image,
            pin::close_pin,
            store::add_image_item,
            store::add_text_item,
            store::list_items,
            store::delete_item,
            store::set_item_pinned,
            store::image_path,
            store::search_items,
            start_clipboard_watch,
            stop_clipboard_watch,
            is_clipboard_watching,
            copy_as_plain_text,
            update_history_shortcut,
            explain::explain_capture
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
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

fn handle_shortcut(
    app: &AppHandle,
    shortcut: &Shortcut,
    event: tauri_plugin_global_shortcut::ShortcutEvent,
) {
    if event.state() != ShortcutState::Pressed {
        return;
    }

    let settings = config::load(app);
    if let Ok(history) = settings.history_shortcut.parse::<Shortcut>() {
        if shortcut == &history {
            open_history_window(app);
            return;
        }
    }
    start_capture(app);
}

/// Open the clipboard history search window, recreating it if needed.
pub(crate) fn open_history_window(app: &AppHandle) {
    if let Some(existing) = app.get_webview_window("history") {
        let _ = existing.show();
        let _ = existing.set_focus();
        return;
    }

    let result = WebviewWindowBuilder::new(
        app,
        "history",
        WebviewUrl::App("index.html#/history".into()),
    )
    .title("历史搜索")
    .inner_size(560.0, 620.0)
    .center()
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .build();

    match result {
        Ok(window) => {
            let _ = window.set_focus();
        }
        Err(error) => eprintln!("[transnap] failed to open history window: {error}"),
    }
}

/// Freeze every display first, then open one overlay spanning the union.
pub(crate) fn start_capture(app: &AppHandle) {
    if let Some(existing) = app.get_webview_window("capture") {
        let _ = existing.show();
        let _ = existing.set_focus();
        return;
    }

    // Screenshot before the overlay exists so the frozen images are clean.
    let frozen = match capture::prepare_frozen_capture() {
        Ok(frozen) => frozen,
        Err(error) => {
            eprintln!("[transnap] failed to freeze screens: {error}");
            return;
        }
    };
    let bounds = frozen.bounds.clone();

    {
        let state = app.state::<capture::FrozenCaptureState>();
        if let Ok(mut guard) = state.0.lock() {
            *guard = Some(frozen);
        }
    }

    let builder = WebviewWindowBuilder::new(
        app,
        "capture",
        WebviewUrl::App("index.html#/capture".into()),
    )
    .position(bounds.x, bounds.y)
    .inner_size(bounds.width, bounds.height)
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
            // the webview does not receive keyboard events (Esc) reliably.
            if let Err(error) = window.set_focus() {
                eprintln!("[transnap] failed to focus capture window: {error}");
            }
        }
        Err(error) => eprintln!("[transnap] failed to open capture window: {error}"),
    }
}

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
}
