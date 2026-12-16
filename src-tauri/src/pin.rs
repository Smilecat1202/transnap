use std::collections::HashMap;
use std::sync::Mutex;

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

/// Holds PNG bytes for pinned windows in memory. Pinned images never touch the
/// disk; entries are removed when the pin window closes.
pub struct PinStore {
    next_id: Mutex<u64>,
    images: Mutex<HashMap<String, Vec<u8>>>,
    /// Whether pin windows should be visible. Toggled by the global shortcut;
    /// newly created pins follow this so the state never drifts from reality.
    pins_visible: Mutex<bool>,
}

impl Default for PinStore {
    fn default() -> Self {
        Self {
            next_id: Mutex::new(0),
            images: Mutex::new(HashMap::new()),
            // Pins start visible.
            pins_visible: Mutex::new(true),
        }
    }
}

impl PinStore {
    fn take_id(&self) -> String {
        let mut next = self.next_id.lock().expect("pin id lock poisoned");
        *next += 1;
        format!("pin-{next}")
    }

    fn insert(&self, id: &str, png: Vec<u8>) {
        self.images
            .lock()
            .expect("pin images lock poisoned")
            .insert(id.to_string(), png);
    }

    fn get_image(&self, id: &str) -> Option<Vec<u8>> {
        self.images
            .lock()
            .expect("pin images lock poisoned")
            .get(id)
            .cloned()
    }

    /// Remove and drop the image for a closed pin window.
    pub fn remove(&self, id: &str) {
        self.images
            .lock()
            .expect("pin images lock poisoned")
            .remove(id);
    }

    /// Whether pin windows are currently meant to be visible.
    pub fn are_pins_visible(&self) -> bool {
        *self
            .pins_visible
            .lock()
            .expect("pin visibility lock poisoned")
    }

    /// Record the intended visibility of pin windows.
    pub fn set_pins_visible(&self, visible: bool) {
        *self
            .pins_visible
            .lock()
            .expect("pin visibility lock poisoned") = visible;
    }
}

/// Create a borderless, always-on-top pin window for a captured PNG.
/// Position and size are logical points on the primary monitor.
#[tauri::command]
pub fn pin_capture(
    app: AppHandle,
    png: Vec<u8>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<String, String> {
    let id = {
        let store = app.state::<PinStore>();
        let id = store.take_id();
        store.insert(&id, png);
        id
    };

    WebviewWindowBuilder::new(
        &app,
        id.as_str(),
        WebviewUrl::App(format!("index.html#/pin?id={id}").into()),
    )
    .position(x, y)
    .inner_size(width.max(40.0), height.max(40.0))
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(true)
    .shadow(false)
    .build()
    .map_err(|error| error.to_string())?;

    // While pins are globally hidden, a freshly created pin must stay hidden too
    // so the visibility flag stays consistent with the actual windows.
    if !app.state::<PinStore>().are_pins_visible()
        && let Some(window) = app.get_webview_window(id.as_str())
    {
        let _ = window.hide();
    }

    Ok(id)
}

/// Show or hide every pin window at once. Returns the resulting visibility
/// (`true` = shown). Driven by the global shortcut and the tray menu.
#[tauri::command]
pub fn toggle_pins(app: AppHandle) -> Result<bool, String> {
    let store = app.state::<PinStore>();
    let visible = !store.are_pins_visible();
    store.set_pins_visible(visible);

    for (label, window) in app.webview_windows() {
        if label.starts_with("pin-") {
            if visible {
                let _ = window.show();
            } else {
                let _ = window.hide();
            }
        }
    }

    Ok(visible)
}

/// Fetch the PNG bytes for a pin window (called once on mount).
#[tauri::command]
pub fn get_pin_image(app: AppHandle, id: String) -> Result<Vec<u8>, String> {
    let store = app.state::<PinStore>();
    store
        .get_image(&id)
        .ok_or_else(|| "pin image not found".to_string())
}

/// Close a pin window and drop its in-memory image.
#[tauri::command]
pub fn close_pin(app: AppHandle, id: String) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(id.as_str()) {
        let _ = window.close();
    }
    app.state::<PinStore>().remove(&id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::PinStore;

    #[test]
    fn ids_are_unique_and_sequential() {
        let store = PinStore::default();
        let first = store.take_id();
        let second = store.take_id();
        assert_ne!(first, second);
        assert_eq!(first, "pin-1");
        assert_eq!(second, "pin-2");
    }

    #[test]
    fn image_lifecycle() {
        let store = PinStore::default();
        let id = store.take_id();
        assert!(store.get_image(&id).is_none());

        let png = vec![1u8, 2, 3, 4];
        store.insert(&id, png.clone());
        assert_eq!(store.get_image(&id), Some(png));

        store.remove(&id);
        assert!(store.get_image(&id).is_none());
    }

    #[test]
    fn pins_are_visible_by_default_and_toggle() {
        let store = PinStore::default();
        assert!(store.are_pins_visible());
        store.set_pins_visible(false);
        assert!(!store.are_pins_visible());
        store.set_pins_visible(true);
        assert!(store.are_pins_visible());
    }
}
