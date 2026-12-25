use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

const PINS_DIR: &str = "pins";
const PINS_FILE: &str = "pins.json";

/// Persisted geometry and appearance of one pin window, so pins can be rebuilt
/// after the app restarts. Coordinates and sizes are logical points.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedPin {
    pub id: String,
    pub x: f64,
    pub y: f64,
    /// Base (unzoomed, unrotated) logical size.
    pub width: f64,
    pub height: f64,
    #[serde(default = "default_one")]
    pub zoom: f64,
    #[serde(default)]
    pub rotation: f64,
    #[serde(default = "default_one")]
    pub opacity: f64,
    #[serde(default)]
    pub click_through: bool,
    /// Horizontal mirror (left/right flip).
    #[serde(default)]
    pub flip_h: bool,
    /// Vertical mirror (top/bottom flip).
    #[serde(default)]
    pub flip_v: bool,
    /// Whether the pin is collapsed to a thumbnail (Shift + double-click).
    #[serde(default)]
    pub thumbnail: bool,
    /// Zoom to restore when leaving the thumbnail.
    #[serde(default = "default_one")]
    pub pre_thumb_zoom: f64,
    /// Annotation shapes added on top of the pin, stored as an opaque JSON array.
    /// The frontend owns the shape schema; the backend only round-trips it.
    #[serde(default = "default_annotations")]
    pub annotations: serde_json::Value,
}

fn default_one() -> f64 {
    1.0
}

fn default_annotations() -> serde_json::Value {
    serde_json::json!([])
}

fn pins_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join(PINS_DIR);
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir)
}

// Directory-based core of the persistence logic. Keeping these free of the
// AppHandle makes the read/write/upsert/delete behaviour testable with a plain
// temporary directory.
fn load_from_dir(dir: &Path) -> Vec<PersistedPin> {
    let Ok(bytes) = std::fs::read(dir.join(PINS_FILE)) else {
        return Vec::new();
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

fn write_to_dir(dir: &Path, records: &[PersistedPin]) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(records).map_err(|error| error.to_string())?;
    std::fs::write(dir.join(PINS_FILE), bytes).map_err(|error| error.to_string())
}

fn upsert_to_dir(dir: &Path, record: PersistedPin) -> Result<(), String> {
    let mut records = load_from_dir(dir);
    if let Some(existing) = records.iter_mut().find(|item| item.id == record.id) {
        *existing = record;
    } else {
        records.push(record);
    }
    write_to_dir(dir, &records)
}

fn delete_from_dir(dir: &Path, id: &str) -> Result<(), String> {
    let mut records = load_from_dir(dir);
    records.retain(|item| item.id != id);
    write_to_dir(dir, &records)?;
    let _ = std::fs::remove_file(dir.join(format!("{id}.png")));
    Ok(())
}

fn load_persisted(app: &AppHandle) -> Vec<PersistedPin> {
    pins_dir(app)
        .map(|dir| load_from_dir(&dir))
        .unwrap_or_default()
}

/// Insert or replace one pin's metadata while preserving every other record.
fn upsert_persisted(app: &AppHandle, record: PersistedPin) -> Result<(), String> {
    let dir = pins_dir(app)?;
    upsert_to_dir(&dir, record)
}

/// Remove one pin's metadata and its PNG file.
fn delete_persisted(app: &AppHandle, id: &str) -> Result<(), String> {
    let dir = pins_dir(app)?;
    delete_from_dir(&dir, id)
}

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

    /// Advance the counter past restored ids so newly created pins never collide
    /// with windows rebuilt from disk.
    fn ensure_next_id_at_least(&self, value: u64) {
        let mut next = self.next_id.lock().expect("pin id lock poisoned");
        if *next < value {
            *next = value;
        }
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

const SCREEN_MARGIN: f64 = 16.0;

/// Fit a pin's initial window inside the target monitor so a large capture or
/// long text never starts off-screen. The image is scaled down proportionally
/// (never cropped); the window stays resizable so it can be enlarged later.
/// Returns the window's logical (left, top, imageWidth, imageHeight); `top` is
/// already shifted up by the toolbar strip, and the image sizes exclude it.
fn fit_initial_geometry(
    app: &AppHandle,
    origin_x: f64,
    origin_y: f64,
    raw_width: f64,
    raw_height: f64,
) -> (f64, f64, f64, f64) {
    let mut img_w = raw_width;
    let mut img_h = raw_height;

    // Choose the monitor containing the requested point, else primary.
    let monitors = app.available_monitors().unwrap_or_default();
    let mut chosen = None;
    for mon in &monitors {
        let factor = mon.scale_factor();
        let mx = mon.position().x as f64 / factor;
        let my = mon.position().y as f64 / factor;
        let mw = mon.size().width as f64 / factor;
        let mh = mon.size().height as f64 / factor;
        if origin_x >= mx && origin_x < mx + mw && origin_y >= my && origin_y < my + mh {
            chosen = Some(mon);
            break;
        }
    }
    let primary = app.primary_monitor().ok().flatten();
    let chosen = chosen
        .or_else(|| primary.as_ref())
        .or_else(|| monitors.first());

    let Some(mon) = chosen else {
        return (origin_x, origin_y - crate::PIN_TOOLBAR_H, img_w, img_h);
    };

    let factor = mon.scale_factor();
    let screen_x = mon.position().x as f64 / factor;
    let screen_y = mon.position().y as f64 / factor;
    let screen_w = mon.size().width as f64 / factor;
    let screen_h = mon.size().height as f64 / factor;

    // The whole window (image + 44pt toolbar strip) must fit within margins.
    let avail_w = screen_w - SCREEN_MARGIN * 2.0;
    let avail_total_h = screen_h - SCREEN_MARGIN * 2.0;
    let avail_img_h = avail_total_h - crate::PIN_TOOLBAR_H;

    if avail_w > 0.0 && avail_img_h > 0.0 {
        let scale = (avail_w / img_w).min(avail_img_h / img_h).min(1.0);
        if scale.is_finite() && scale < 1.0 {
            img_w *= scale;
            img_h *= scale;
        }
    }

    let win_total_h = img_h + crate::PIN_TOOLBAR_H;
    let mut win_left = screen_x + (screen_w - img_w) / 2.0;
    let mut win_top = screen_y + (screen_h - win_total_h) / 2.0;

    let min_x = screen_x + SCREEN_MARGIN;
    let max_x = screen_x + screen_w - SCREEN_MARGIN - img_w;
    win_left = if max_x >= min_x {
        win_left.clamp(min_x, max_x)
    } else {
        min_x
    };
    let min_y = screen_y + SCREEN_MARGIN;
    let max_y = screen_y + screen_h - SCREEN_MARGIN - win_total_h;
    win_top = if max_y >= min_y {
        win_top.clamp(min_y, max_y)
    } else {
        min_y
    };

    (win_left, win_top, img_w, img_h)
}

/// Move a new pin window away from existing pins when its centered spot would be
/// covered by an always-on-top pin. The offset cascades down-right inside the
/// same monitor (wrapping to the left edge at the right boundary) so every new
/// pin is visible immediately. `win_w`/`win_h` describe the full window frame,
/// including the toolbar strip.
fn cascade_away_from_pins(
    app: &AppHandle,
    mut left: f64,
    mut top: f64,
    win_w: f64,
    win_h: f64,
) -> (f64, f64) {
    // Existing image-window frames in logical points.
    let mut frames: Vec<(f64, f64, f64, f64)> = Vec::new();
    for (label, win) in app.webview_windows() {
        if !label.starts_with("pin-") || label.ends_with("-bar") {
            continue;
        }
        if let (Ok(pos), Ok(size)) = (win.outer_position(), win.outer_size()) {
            let factor = win.scale_factor().unwrap_or(1.0);
            frames.push((
                pos.x as f64 / factor,
                pos.y as f64 / factor,
                size.width as f64 / factor,
                size.height as f64 / factor,
            ));
        }
    }

    if frames.is_empty() {
        return (left, top);
    }

    // Monitor that contains the initial window, falling back to the primary.
    let monitor = app
        .available_monitors()
        .unwrap_or_default()
        .into_iter()
        .find(|mon| {
            let factor = mon.scale_factor();
            let mx = mon.position().x as f64 / factor;
            let my = mon.position().y as f64 / factor;
            let mw = mon.size().width as f64 / factor;
            let mh = mon.size().height as f64 / factor;
            left >= mx && left < mx + mw && top >= my && top < my + mh
        })
        .or_else(|| app.primary_monitor().ok().flatten());

    let Some(mon) = monitor else {
        return (left, top);
    };
    let factor = mon.scale_factor();
    let screen_x = mon.position().x as f64 / factor;
    let screen_y = mon.position().y as f64 / factor;
    let screen_w = mon.size().width as f64 / factor;
    let screen_h = mon.size().height as f64 / factor;
    let min_x = screen_x + SCREEN_MARGIN;
    let min_y = screen_y + SCREEN_MARGIN;
    let max_x = screen_x + screen_w - SCREEN_MARGIN - win_w;
    let max_y = screen_y + screen_h - SCREEN_MARGIN - win_h;

    let intersects = |candidate_left: f64, candidate_top: f64| -> bool {
        frames.iter().any(|(x, y, w, h)| {
            candidate_left < x + w
                && candidate_left + win_w > *x
                && candidate_top < y + h
                && candidate_top + win_h > *y
        })
    };

    let step = 32.0;
    let mut attempts = 0;
    while intersects(left, top) && attempts < 12 {
        // Wrap to the next row when the right edge is reached.
        left = if left + step <= max_x {
            left + step
        } else {
            min_x
        };
        top = if max_y >= min_y {
            (top + step).min(max_y)
        } else {
            min_y
        };
        attempts += 1;
    }

    (left, top)
}

/// Create a borderless, always-on-top pin window for a captured PNG.
/// Position and size are logical points on the primary monitor.
#[tauri::command]
pub async fn pin_capture(
    app: AppHandle,
    png: Vec<u8>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<String, String> {
    let base_width = width.max(40.0);
    let base_height = height.max(40.0);

    let id = {
        let store = app.state::<PinStore>();
        let id = store.take_id();
        store.insert(&id, png.clone());
        id
    };

    // Build on the async runtime rather than the main thread. A synchronous
    // command occupies the main-thread event loop while it runs, and on Windows
    // WebView2 creation needs that same loop to pump its initialization
    // messages; building synchronously inside the command therefore deadlocks
    // until the watchdog dismisses the session. The async command leaves the
    // main loop free to service window creation.
    // Fit the initial window inside the target monitor so a large capture or
    // long text is scaled down proportionally (not cropped) and stays fully
    // on-screen. The window remains resizable for later enlargement.
    let (win_left, win_top, base_width, base_height) =
        fit_initial_geometry(&app, x, y, base_width, base_height);

    // If the centered frame would overlap an existing pin, cascade it to a clear
    // spot so the new pin is never fully hidden behind an always-on-top window.
    let (win_left, win_top) = cascade_away_from_pins(
        &app,
        win_left,
        win_top,
        base_width,
        base_height + crate::PIN_TOOLBAR_H,
    );

    let builder = WebviewWindowBuilder::new(
        &app,
        id.as_str(),
        WebviewUrl::App(format!("index.html#/pin?id={id}").into()),
    )
    .position(win_left, win_top)
    // The image window keeps a free size: it can be stretched or resized like
    // any window and large images are never clipped. The toolbar lives in a
    // separate fixed-width window, so it does not constrain this window.
    .inner_size(base_width, base_height)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(true)
    .shadow(false);

    // The default DWM blur-behind transparency does not composite WebView2
    // reliably here (the window renders opaque black). WS_EX_NOREDIRECTIONBITMAP
    // drives DirectComposition, the supported path for a transparent WebView2.
    #[cfg(target_os = "windows")]
    let builder = builder.no_redirection_bitmap(true);

    let pin_build = builder.build();

    if let Err(error) = pin_build {
        return Err(error.to_string());
    }

    // Independent toolbar window: fixed width, non-resizable. It is positioned
    // and shown/hidden by the poller as the image window moves and pointer hovers.
    let bar_id = crate::pin_bar_label(&id);
    let bar_builder = WebviewWindowBuilder::new(
        &app,
        bar_id.as_str(),
        WebviewUrl::App(format!("index.html#/pinbar?id={id}").into()),
    )
    .position(win_left, win_top)
    .inner_size(crate::PIN_BAR_W, crate::PIN_TOOLBAR_H)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .shadow(false);

    #[cfg(target_os = "windows")]
    let bar_builder = bar_builder.no_redirection_bitmap(true);

    if let Err(error) = bar_builder.build() {
        return Err(error.to_string());
    }

    // Persist the PNG and its initial geometry so the pin survives restarts.
    std::fs::write(pins_dir(&app)?.join(format!("{id}.png")), &png)
        .map_err(|error| error.to_string())?;
    upsert_persisted(
        &app,
        PersistedPin {
            id: id.clone(),
            x: win_left,
            y: win_top,
            width: base_width,
            height: base_height,
            zoom: 1.0,
            rotation: 0.0,
            opacity: 1.0,
            click_through: false,
            flip_h: false,
            flip_v: false,
            thumbnail: false,
            pre_thumb_zoom: 1.0,
            annotations: serde_json::json!([]),
        },
    )?;

    // While pins are globally hidden, a freshly created pin (and its toolbar)
    // must stay hidden too so the visibility flag stays consistent.
    if !app.state::<PinStore>().are_pins_visible() {
        if let Some(window) = app.get_webview_window(id.as_str()) {
            let _ = window.hide();
        }
        if let Some(bar) = app.get_webview_window(&crate::pin_bar_label(&id)) {
            let _ = bar.hide();
        }
    }

    // Start the shared poller that drives toolbar visibility and click-through.
    crate::ensure_pin_poller(&app);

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

/// Persist the current appearance of a pin. The window position is read from
/// the actual window so the saved geometry never drifts from what the user sees.
/// Called after zoom/rotation/opacity changes and (debounced) after dragging.
// Flat arguments map directly to the JS invoke payload; a wrapper struct would
// only add serialization boilerplate for this single command.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub fn update_pin_state(
    app: AppHandle,
    id: String,
    zoom: f64,
    rotation: f64,
    opacity: f64,
    click_through: bool,
    flip_h: bool,
    flip_v: bool,
    thumbnail: bool,
    pre_thumb_zoom: f64,
    annotations: serde_json::Value,
) -> Result<(), String> {
    let Some(window) = app.get_webview_window(id.as_str()) else {
        return Err("pin window not found".to_string());
    };
    let scale_factor = window.scale_factor().map_err(|error| error.to_string())?;
    let position = window
        .outer_position()
        .map_err(|error| error.to_string())?
        .to_logical(scale_factor);

    let record = load_persisted(&app).into_iter().find(|item| item.id == id);
    let (width, height) = record
        .map(|item| (item.width, item.height))
        .unwrap_or((40.0, 40.0));

    upsert_persisted(
        &app,
        PersistedPin {
            id: id.clone(),
            x: position.x,
            y: position.y,
            width,
            height,
            zoom,
            rotation,
            opacity,
            click_through,
            flip_h,
            flip_v,
            thumbnail,
            pre_thumb_zoom,
            annotations,
        },
    )?;

    // Mirror the appearance to the toolbar window so its zoom label and active
    // highlights stay in sync with the image window.
    let bar_label = crate::pin_bar_label(&id);
    let _ = app.emit_to(
        bar_label,
        "pin-bar-state",
        serde_json::json!({
            "zoom": zoom,
            "clickThrough": click_through,
            "flipH": flip_h,
            "flipV": flip_v,
            "thumbnail": thumbnail,
        }),
    );
    Ok(())
}

/// Return the persisted appearance of a pin so a rebuilt window can restore its
/// zoom/rotation/opacity instead of starting from defaults.
#[tauri::command]
pub fn get_pin_state(app: AppHandle, id: String) -> Option<PersistedPin> {
    load_persisted(&app).into_iter().find(|item| item.id == id)
}

/// Rebuild every pin recorded on disk. Runs once during startup.
pub fn restore_pins(app: &AppHandle) {
    let records = load_persisted(app);
    if records.is_empty() {
        return;
    }

    let store = app.state::<PinStore>();
    let mut highest = 0_u64;

    for record in records {
        // Track the numeric suffix to keep new ids from colliding.
        if let Some(suffix) = record.id.strip_prefix("pin-")
            && let Ok(number) = suffix.parse::<u64>()
        {
            highest = highest.max(number);
        }

        let Ok(png) = std::fs::read(
            pins_dir(app)
                .unwrap_or_default()
                .join(format!("{}.png", record.id)),
        ) else {
            eprintln!("[transnap] missing pin image for {}, skipping", record.id);
            continue;
        };
        store.insert(&record.id, png);

        let restore_builder = WebviewWindowBuilder::new(
            app,
            record.id.as_str(),
            WebviewUrl::App(format!("index.html#/pin?id={}", record.id).into()),
        )
        .position(record.x, record.y)
        // Free image window size; the toolbar is a separate fixed-width window.
        .inner_size(record.width, record.height)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(true)
        .shadow(false);

        #[cfg(target_os = "windows")]
        let restore_builder = restore_builder.no_redirection_bitmap(true);

        let built = restore_builder.build();

        match built {
            Ok(window) => {
                if record.click_through {
                    let _ = window.set_ignore_cursor_events(true);
                    crate::PIN_THROUGH_IDS
                        .lock()
                        .unwrap()
                        .push(record.id.clone());
                }
                // The frontend applies zoom/rotation/opacity on mount and resizes
                // the window accordingly.
            }
            Err(error) => eprintln!("[transnap] failed to restore pin {}: {error}", record.id),
        }

        // Rebuild the paired fixed-width toolbar window.
        let bar_id = crate::pin_bar_label(&record.id);
        let bar_builder = WebviewWindowBuilder::new(
            app,
            bar_id.as_str(),
            WebviewUrl::App(format!("index.html#/pinbar?id={}", record.id).into()),
        )
        .position(record.x, record.y)
        .inner_size(crate::PIN_BAR_W, crate::PIN_TOOLBAR_H)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false);

        #[cfg(target_os = "windows")]
        let bar_builder = bar_builder.no_redirection_bitmap(true);

        if let Err(error) = bar_builder.build() {
            eprintln!("[transnap] failed to restore pin bar {}: {error}", record.id);
        }
    }

    store.ensure_next_id_at_least(highest);

    // Re-created pins need the same poller that drives hover and click-through.
    crate::ensure_pin_poller(app);
}

/// Close a pin window and its toolbar, drop the in-memory image, and delete
/// the persisted data.
#[tauri::command]
pub fn close_pin(app: AppHandle, id: String) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(id.as_str()) {
        let _ = window.close();
    }
    if let Some(bar) = app.get_webview_window(&crate::pin_bar_label(&id)) {
        let _ = bar.close();
    }
    app.state::<PinStore>().remove(&id);
    delete_persisted(&app, &id)?;
    Ok(())
}

/// Forward a toolbar button press to the paired image window. The toolbar runs
/// in its own window and holds no pin state itself; the image window performs
/// the actual transform and persists it.
#[tauri::command]
pub fn pin_action(app: AppHandle, id: String, action: String) -> Result<(), String> {
    app.emit_to(id.as_str(), "pin-action", action)
        .map_err(|error| error.to_string())
}

/// Forward a notification from the image window to its toolbar (e.g. the result
/// of a save), so the toolbar can show transient feedback without holding state.
#[tauri::command]
pub fn pin_bar_notify(app: AppHandle, id: String, event: String) -> Result<(), String> {
    app.emit_to(crate::pin_bar_label(&id), "pin-bar-notify", event)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::{PersistedPin, PinStore, delete_from_dir, load_from_dir, upsert_to_dir};

    fn sample_pin(id: &str, x: f64, y: f64) -> PersistedPin {
        PersistedPin {
            id: id.to_string(),
            x,
            y,
            width: 40.0,
            height: 40.0,
            zoom: 1.0,
            rotation: 0.0,
            opacity: 1.0,
            click_through: false,
            flip_h: false,
            flip_v: false,
            thumbnail: false,
            pre_thumb_zoom: 1.0,
            annotations: serde_json::json!([]),
        }
    }

    // Each test gets a fresh, uniquely named directory so runs never collide.
    fn temp_pins_dir() -> PathBuf {
        use std::sync::atomic::{AtomicU64, Ordering};
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let seq = SEQ.fetch_add(1, Ordering::Relaxed);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock before unix epoch")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("transnap-test-pins-{nanos}-{seq}"));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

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

    #[test]
    fn upsert_and_load_persisted_pins() {
        let dir = temp_pins_dir();
        assert!(load_from_dir(&dir).is_empty());

        upsert_to_dir(&dir, sample_pin("pin-1", 100.0, 200.0)).unwrap();
        upsert_to_dir(&dir, sample_pin("pin-2", 300.0, 400.0)).unwrap();

        let loaded = load_from_dir(&dir);
        assert_eq!(loaded.len(), 2);
        assert_eq!(loaded[0].id, "pin-1");
        assert_eq!(loaded[0].x, 100.0);

        // Replacing an existing id must not add a duplicate.
        upsert_to_dir(&dir, sample_pin("pin-1", 150.0, 250.0)).unwrap();
        let reloaded = load_from_dir(&dir);
        assert_eq!(reloaded.len(), 2);
        let replaced = reloaded
            .iter()
            .find(|pin| pin.id == "pin-1")
            .expect("pin-1 present");
        assert_eq!(replaced.x, 150.0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn delete_removes_metadata_and_png() {
        let dir = temp_pins_dir();
        upsert_to_dir(&dir, sample_pin("pin-1", 1.0, 1.0)).unwrap();
        std::fs::write(dir.join("pin-1.png"), [9u8, 8, 7]).unwrap();
        assert!(dir.join("pin-1.png").exists());

        delete_from_dir(&dir, "pin-1").unwrap();
        assert!(load_from_dir(&dir).is_empty());
        assert!(!dir.join("pin-1.png").exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn deserializes_legacy_record_with_defaults() {
        // An older record that omits zoom/rotation/opacity/clickThrough.
        let json = r#"[{"id":"pin-9","x":10,"y":20,"width":100,"height":50}]"#;
        let records: Vec<PersistedPin> = serde_json::from_str(json).expect("parse legacy");
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].id, "pin-9");
        assert_eq!(records[0].zoom, 1.0);
        assert_eq!(records[0].opacity, 1.0);
        assert_eq!(records[0].rotation, 0.0);
        assert!(!records[0].click_through);
        assert!(!records[0].flip_h);
        assert!(!records[0].flip_v);
        assert!(!records[0].thumbnail);
        assert_eq!(records[0].pre_thumb_zoom, 1.0);
        assert_eq!(records[0].annotations, serde_json::json!([]));
    }

    #[test]
    fn serializes_with_camel_case_keys() {
        let value = serde_json::to_value(sample_pin("pin-3", 1.0, 2.0)).expect("serialize");
        assert!(value.get("clickThrough").is_some());
        assert!(value.get("click_through").is_none());
        assert!(value.get("flipH").is_some());
        assert!(value.get("flipV").is_some());
    }

    #[test]
    fn flip_state_round_trips_through_disk() {
        let dir = temp_pins_dir();
        let mut pin = sample_pin("pin-1", 10.0, 20.0);
        pin.flip_h = true;
        pin.flip_v = true;
        upsert_to_dir(&dir, pin).unwrap();

        let loaded = load_from_dir(&dir);
        assert_eq!(loaded.len(), 1);
        assert!(loaded[0].flip_h);
        assert!(loaded[0].flip_v);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn thumbnail_state_round_trips_through_disk() {
        let dir = temp_pins_dir();
        let mut pin = sample_pin("pin-1", 10.0, 20.0);
        pin.thumbnail = true;
        pin.pre_thumb_zoom = 1.4;
        upsert_to_dir(&dir, pin).unwrap();

        let loaded = load_from_dir(&dir);
        assert!(loaded[0].thumbnail);
        assert_eq!(loaded[0].pre_thumb_zoom, 1.4);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn annotations_round_trip_through_disk() {
        let dir = temp_pins_dir();
        let mut pin = sample_pin("pin-1", 10.0, 20.0);
        pin.annotations = serde_json::json!([
            {"type": "arrow", "x1": 1, "y1": 2, "x2": 3, "y2": 4, "color": "#ef4444", "lineWidth": 3},
            {"type": "rect", "x": 0, "y": 0, "w": 10, "h": 12, "color": "#3b82f6", "lineWidth": 2}
        ]);
        upsert_to_dir(&dir, pin).unwrap();

        let loaded = load_from_dir(&dir);
        assert_eq!(loaded[0].annotations.as_array().unwrap().len(), 2);
        assert_eq!(loaded[0].annotations[0]["type"], "arrow");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
