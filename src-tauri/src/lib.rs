mod capture;

use tauri::Emitter;
use tauri_plugin_global_shortcut::{ShortcutState, Shortcut};

// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let granted = capture::ensure_screen_capture_access();
    println!("[transnap] screen capture access: {granted}");

    let shortcut_plugin = tauri_plugin_global_shortcut::Builder::new()
        .with_shortcuts(["CommandOrControl+Shift+A"])
        .expect("failed to register global shortcut")
        .with_handler(handle_shortcut)
        .build();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(shortcut_plugin)
        .invoke_handler(tauri::generate_handler![greet])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

fn handle_shortcut(app: &tauri::AppHandle, _shortcut: &Shortcut, event: tauri_plugin_global_shortcut::ShortcutEvent) {
    if event.state() != ShortcutState::Pressed {
        return;
    }

    match capture::capture_primary_monitor(app) {
        Ok(path) => {
            let display = path.display().to_string();
            println!("[transnap] screenshot saved: {display}");
            let _ = app.emit("snapshot-saved", display);
        }
        Err(e) => eprintln!("[transnap] capture failed: {e}"),
    }
}
