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
    /// In-view pan offset (top-left, logical points) used when the zoomed image
    /// is larger than the window. Zero while the whole image fits.
    #[serde(default)]
    pub pan_x: f64,
    #[serde(default)]
    pub pan_y: f64,
    /// Annotation shapes added on top of the pin, stored as an opaque JSON array.
    /// The frontend owns the shape schema; the backend only round-trips it.
    #[serde(default = "default_annotations")]
    pub annotations: serde_json::Value,
}

/// Result of a pin resize: the persisted zoom plus the real window geometry and
/// the full content size, so the frontend can derive the in-view pan offset.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PinResizeResult {
    pub zoom: f64,
    pub win_left: f64,
    pub win_top: f64,
    pub win_w: f64,
    pub win_h: f64,
    pub content_w: f64,
    pub content_h: f64,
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

/// Remove every persisted pin (empty metadata plus deleting all pin PNGs) so
/// the next launch rebuilds no pinned windows. This is the escape hatch: a pin
/// that cannot be closed, or any pin left open at quit, is gone after a real
/// restart. The shelf/history data (items.json and the images/ directory) lives
/// outside the pins directory and is intentionally left untouched.
pub fn clear_all_persisted(app: &AppHandle) -> Result<(), String> {
    let dir = pins_dir(app)?;
    clear_dir(&dir)
}

/// Directory-level core of clearing all pins, free of AppHandle so it can be
/// unit-tested with a plain temporary directory.
fn clear_dir(dir: &Path) -> Result<(), String> {
    write_to_dir(dir, &[])?;
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("png"))
            {
                let _ = std::fs::remove_file(&path);
            }
        }
    }
    Ok(())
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
/// Minimum on-screen strip (logical points) retained when a pin is dragged past
/// a screen edge, so a partially off-screen window can always be grabbed back.
#[cfg(target_os = "macos")]
const MIN_PIN_VISIBLE: f64 = 40.0;
/// Allowed zoom range for a pin, matching the frontend constants.
const MIN_ZOOM: f64 = 0.15;
const MAX_ZOOM: f64 = 4.0;

/// On-screen (visual) image size for a base image at `zoom`, accounting for the
/// axis swap at 90°/270°. Logical points; the toolbar strip is excluded.
fn visual_image_size(base_w: f64, base_h: f64, zoom: f64, rotation: f64) -> (f64, f64) {
    let w = base_w * zoom;
    let h = base_h * zoom;
    if rotation == 90.0 || rotation == 270.0 {
        (h, w)
    } else {
        (w, h)
    }
}

/// Geometry of a monitor in Tauri's top-left logical coordinate space.
struct MonitorRect {
    left: f64,
    top: f64,
    width: f64,
    height: f64,
}

/// Clamp a window's size so it always fits inside `monitor` with the screen
/// margin on every side. The image keeps its own size inside the window and is
/// panned in-view; the window itself never grows beyond the display.
fn clamp_window_size_to_monitor(target_w: f64, target_h: f64, monitor: &MonitorRect) -> (f64, f64) {
    let max_w = (monitor.width - SCREEN_MARGIN * 2.0).max(80.0);
    let max_h = (monitor.height - SCREEN_MARGIN * 2.0).max(80.0);
    (target_w.min(max_w), target_h.min(max_h))
}

/// Clamp a fully on-screen window origin so the whole frame stays inside
/// `monitor` with the screen margin (no off-screen strip).
fn clamp_full_origin_to_monitor(
    origin: (f64, f64),
    win_w: f64,
    win_h: f64,
    monitor: &MonitorRect,
) -> (f64, f64) {
    let x = {
        let lo = monitor.left + SCREEN_MARGIN;
        let hi = monitor.left + monitor.width - SCREEN_MARGIN - win_w;
        if lo <= hi { origin.0.clamp(lo, hi) } else { lo }
    };
    let y = {
        let lo = monitor.top + SCREEN_MARGIN;
        let hi = monitor.top + monitor.height - SCREEN_MARGIN - win_h;
        if lo <= hi { origin.1.clamp(lo, hi) } else { lo }
    };
    (x, y)
}

/// Pick the monitor with the largest overlap with a frame (top-left origin,
/// logical). Falls back to the primary monitor when nothing overlaps.
fn best_monitor_for_frame(
    app: &AppHandle,
    frame_left: f64,
    frame_top: f64,
    frame_w: f64,
    frame_h: f64,
) -> MonitorRect {
    let mut monitors: Vec<(MonitorRect, f64)> = Vec::new();
    for mon in app.available_monitors().unwrap_or_default() {
        let factor = mon.scale_factor();
        let rect = MonitorRect {
            left: mon.position().x as f64 / factor,
            top: mon.position().y as f64 / factor,
            width: mon.size().width as f64 / factor,
            height: mon.size().height as f64 / factor,
        };
        let overlap_x =
            (frame_left + frame_w).min(rect.left + rect.width) - frame_left.max(rect.left);
        let overlap_y = (frame_top + frame_h).min(rect.top + rect.height) - frame_top.max(rect.top);
        let area = overlap_x.max(0.0) * overlap_y.max(0.0);
        monitors.push((rect, area));
    }
    monitors.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    if let Some((rect, area)) = monitors.first()
        && *area > 0.0
    {
        return MonitorRect {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
        };
    }
    // Fallback: primary monitor.
    if let Some(mon) = app.primary_monitor().ok().flatten() {
        let factor = mon.scale_factor();
        return MonitorRect {
            left: mon.position().x as f64 / factor,
            top: mon.position().y as f64 / factor,
            width: mon.size().width as f64 / factor,
            height: mon.size().height as f64 / factor,
        };
    }
    monitors
        .into_iter()
        .next()
        .map(|(r, _)| r)
        .unwrap_or(MonitorRect {
            left: 0.0,
            top: 0.0,
            width: f64::INFINITY,
            height: f64::INFINITY,
        })
}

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
    let chosen = chosen.or(primary.as_ref()).or_else(|| monitors.first());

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
    // separate fixed-width window, so it does not constrain this window. The
    // 44pt top drag strip is part of this window, so the inner height adds it
    // on top of the image height (base_height is the image height alone).
    .inner_size(base_width, base_height + crate::PIN_TOOLBAR_H)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .shadow(false);

    // The default DWM blur-behind transparency does not composite WebView2
    // reliably here (the window renders opaque black). WS_EX_NOREDIRECTIONBITMAP
    // drives DirectComposition, the supported path for a transparent WebView2.
    #[cfg(target_os = "windows")]
    let builder = builder.no_redirection_bitmap(true);

    if let Err(error) = builder.build() {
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
    .maximizable(false)
    .minimizable(false)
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
            pan_x: 0.0,
            pan_y: 0.0,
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

    // Windows: make the toolbar non-activating and order it above the image.
    #[cfg(target_os = "windows")]
    if let (Some(image), Some(bar)) = (
        app.get_webview_window(id.as_str()),
        app.get_webview_window(&crate::pin_bar_label(&id)),
    ) {
        win32_pin::apply(&image, &bar);
    }

    // Start the shared poller that drives toolbar visibility and click-through,
    // and make sure the long-lived drag monitor is installed.
    crate::ensure_pin_poller(&app);
    ensure_pin_drag_monitor(&app);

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
    pan_x: f64,
    pan_y: f64,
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
            pan_x,
            pan_y,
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

        // Rebuild at the persisted zoom/rotation. The window is clamped inside
        // its monitor so a large image opens fully on-screen and is panned in-view
        // (the persisted pan offset is restored by the frontend on mount).
        let (content_w, content_h) =
            visual_image_size(record.width, record.height, record.zoom, record.rotation);
        let desired_w = content_w;
        let desired_h = content_h + crate::PIN_TOOLBAR_H;
        let monitor = best_monitor_for_frame(app, record.x, record.y, desired_w, desired_h);
        let (win_w, win_h) = clamp_window_size_to_monitor(desired_w, desired_h, &monitor);
        let (win_left, win_top) =
            clamp_full_origin_to_monitor((record.x, record.y), win_w, win_h, &monitor);

        let restore_builder = WebviewWindowBuilder::new(
            app,
            record.id.as_str(),
            WebviewUrl::App(format!("index.html#/pin?id={}", record.id).into()),
        )
        .position(win_left, win_top)
        // Window stays inside the monitor; the image pans within it. The 44pt
        // top drag strip is part of this window.
        .inner_size(win_w, win_h)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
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
                // The window is already built at the saved zoom; the frontend only
                // restores rotation, opacity, flip and annotations on mount.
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
        .maximizable(false)
        .minimizable(false)
        .shadow(false);

        #[cfg(target_os = "windows")]
        let bar_builder = bar_builder.no_redirection_bitmap(true);

        match bar_builder.build() {
            Ok(bar) => {
                // Windows: make the toolbar non-activating and order it above.
                #[cfg(target_os = "windows")]
                if let Some(image) = app.get_webview_window(record.id.as_str()) {
                    win32_pin::apply(&image, &bar);
                }
                let _ = bar;
            }
            Err(error) => eprintln!(
                "[transnap] failed to restore pin bar {}: {error}",
                record.id
            ),
        }
    }

    store.ensure_next_id_at_least(highest);

    // Re-created pins need the same poller that drives hover and click-through,
    // and the long-lived drag monitor.
    crate::ensure_pin_poller(app);
    ensure_pin_drag_monitor(app);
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

// ---------------------------------------------------------------------------
// Reliable pin dragging (macOS).
//
// Tauri's `start_dragging` is an asynchronous IPC call. By the time the runtime
// handles it, `NSApp.currentEvent` can already be nil — especially when the pin
// is not the key window — which makes tao silently skip the drag. We instead
// keep one long-lived local NSEvent monitor installed and move the targeted
// window ourselves from `NSEvent.mouseLocation`. A drag command only opens a
// "session" (start geometry + pointer), so there is no monitor-registration race
// with the first drag events. The origin may move the window partially
// off-screen but is clamped to retain a MIN_PIN_VISIBLE strip, and the separate
// toolbar window is independently clamped fully inside the screen.
// ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
struct DragSession {
    /// Target window as a machine word; only the main thread dereferences it.
    win_ptr: usize,
    start_origin_x: f64,
    start_origin_y: f64,
    start_mouse_x: f64,
    start_mouse_y: f64,
    /// Allowed range for the window origin (already converted from the frame).
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
}

/// The currently active drag, if any.
#[cfg(target_os = "macos")]
static PIN_DRAG_SESSION: std::sync::Mutex<Option<DragSession>> = std::sync::Mutex::new(None);

/// Raw pointer to the long-lived monitor; `None` when not installed yet.
#[cfg(target_os = "macos")]
static PIN_DRAG_MONITOR: std::sync::Mutex<Option<usize>> = std::sync::Mutex::new(None);

/// Install the single long-lived drag monitor once. Safe to call repeatedly.
#[cfg(target_os = "macos")]
pub(crate) fn ensure_pin_drag_monitor(app: &AppHandle) {
    if PIN_DRAG_MONITOR.lock().unwrap().is_some() {
        return;
    }
    let app_for_block = app.clone();
    let _ = app.run_on_main_thread(move || {
        use block2::RcBlock;
        use objc2::rc::Retained;
        use objc2::runtime::AnyObject;
        use objc2_app_kit::{NSEvent, NSEventMask, NSEventType, NSWindow};
        use objc2_foundation::NSPoint;
        use std::ptr::NonNull;

        // Another call may have installed it while this closure was queued.
        if PIN_DRAG_MONITOR.lock().unwrap().is_some() {
            return;
        }

        let app = app_for_block.clone();
        let block = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
            let ev = unsafe { event.as_ref() };
            if ev.r#type() == NSEventType::LeftMouseDown {
                // Shift + left-drag is the in-window pan gesture handled by the
                // frontend; only a plain left-drag opens a window-move session.
                let is_shift = ev
                    .modifierFlags()
                    .contains(objc2_app_kit::NSEventModifierFlags::Shift);
                // Open the drag session synchronously on mouse-down, before any
                // dragged event can arrive. The async IPC path used to build the
                // session too late, so the first drag moves were silently dropped.
                let mtm = objc2::MainThreadMarker::new().unwrap();
                if !is_shift && let Some(ns_win) = ev.window(mtm) {
                    let raw = Retained::as_ptr(&ns_win) as *mut NSWindow;
                    if pin_window_is_main(&app, raw) {
                        // Viewer mode: when the zoomed content overflows the
                        // viewport, leave the event for the frontend to pan the
                        // in-view image. Only when the content fits do we open a
                        // native window-move session (reliable, no dropped first
                        // frames).
                        let label_opt = pin_label_for_ns_window(&app, raw);
                        let wants_pan = label_opt
                            .as_ref()
                            .map(|label| pin_is_pannable(&app, label))
                            .unwrap_or(false);
                        if !wants_pan {
                            // Use the event's own position so the session anchors
                            // to the mouse-down instant even if the pointer has
                            // already moved by the time this monitor closure runs.
                            let loc = ev.locationInWindow();
                            let win_frame = ns_win.frame();
                            let global_mouse = NSPoint::new(
                                win_frame.origin.x + loc.x,
                                win_frame.origin.y + loc.y,
                            );
                            open_drag_session(&ns_win, global_mouse);
                        }
                    }
                }
            } else if ev.r#type() == NSEventType::LeftMouseDragged {
                let mut guard = PIN_DRAG_SESSION.lock().unwrap();
                if let Some(session) = guard.as_mut() {
                    let now = NSEvent::mouseLocation();
                    let new_x = (session.start_origin_x + (now.x - session.start_mouse_x))
                        .clamp(session.min_x, session.max_x);
                    let new_y = (session.start_origin_y + (now.y - session.start_mouse_y))
                        .clamp(session.min_y, session.max_y);
                    let win = session.win_ptr as *mut NSWindow;
                    if let Some(win) = unsafe { win.as_ref() } {
                        win.setFrameOrigin(NSPoint::new(new_x, new_y));
                    }
                }
            } else if ev.r#type() == NSEventType::LeftMouseUp {
                // End the session but keep the monitor installed.
                PIN_DRAG_SESSION.lock().unwrap().take();
            }
            event.as_ptr()
        });

        let mask =
            NSEventMask::LeftMouseDown | NSEventMask::LeftMouseDragged | NSEventMask::LeftMouseUp;
        if let Some(token) =
            unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &block) }
        {
            let raw: *mut AnyObject = Retained::into_raw(token);
            *PIN_DRAG_MONITOR.lock().unwrap() = Some(raw as usize);
        }
    });
}

/// Non-macOS builds move pins through Tauri's `start_dragging()` inside
/// `pin_native_drag`, so no long-lived native event monitor is required.
#[cfg(not(target_os = "macos"))]
pub(crate) fn ensure_pin_drag_monitor(_app: &AppHandle) {}

/// Whether the given native window is a pin's main image window (not its
/// toolbar, and not any other app window).
#[cfg(target_os = "macos")]
fn pin_window_is_main(app: &AppHandle, raw: *mut objc2_app_kit::NSWindow) -> bool {
    for (label, win) in app.webview_windows() {
        if !label.starts_with("pin-") || label.ends_with("-bar") {
            continue;
        }
        if let Ok(ptr) = win.ns_window()
            && ptr as *mut objc2_app_kit::NSWindow == raw
        {
            return true;
        }
    }
    false
}

/// Map a native window pointer back to its pin label (the main image window
/// only; never the toolbar or another app window).
#[cfg(target_os = "macos")]
fn pin_label_for_ns_window(app: &AppHandle, raw: *mut objc2_app_kit::NSWindow) -> Option<String> {
    for (label, win) in app.webview_windows() {
        if !label.starts_with("pin-") || label.ends_with("-bar") {
            continue;
        }
        if let Ok(ptr) = win.ns_window()
            && ptr as *mut objc2_app_kit::NSWindow == raw
        {
            return Some(label);
        }
    }
    None
}

/// Whether a pin's zoomed content is larger than its viewport (stage), so a
/// left drag should pan the in-view content rather than move the window. This
/// mirrors the frontend's automatic switch and uses the live window size plus
/// the persisted base size/zoom/rotation.
#[cfg(target_os = "macos")]
fn pin_is_pannable(app: &AppHandle, label: &str) -> bool {
    let Some(window) = app.get_webview_window(label) else {
        return false;
    };
    let factor = window.scale_factor().unwrap_or(1.0);
    let Ok(inner) = window.inner_size() else {
        return false;
    };
    let stage_w = inner.width as f64 / factor;
    let stage_h = inner.height as f64 / factor - crate::PIN_TOOLBAR_H;

    let Some(record) = load_persisted(app)
        .into_iter()
        .find(|item| item.id == label)
    else {
        return false;
    };
    let (content_w, content_h) =
        visual_image_size(record.width, record.height, record.zoom, record.rotation);
    content_w > stage_w || content_h > stage_h
}

/// Build a fresh drag session for a pin window, capturing its current frame,
/// the global mouse position, and the off-screen-tolerant movement bounds.
/// `mouse` is the event's own global position (frame origin + locationInWindow),
/// not a live mouseLocation query, so it stays pinned to the mouse-down instant.
#[cfg(target_os = "macos")]
fn open_drag_session(ns_window: &objc2_app_kit::NSWindow, mouse: objc2_foundation::NSPoint) {
    let frame = ns_window.frame();

    // Default to the window's current frame if it has no associated screen.
    let visible = ns_window
        .screen()
        .map(|screen| screen.visibleFrame())
        .unwrap_or(frame);

    // Allow the window to move mostly off-screen, but keep at least
    // MIN_PIN_VISIBLE points on each axis so it never disappears entirely.
    // If the window is larger than the display (min > max), pin it to its
    // current origin instead of letting f64::clamp panic.
    let (min_x, max_x) = {
        let lo = visible.origin.x - frame.size.width + MIN_PIN_VISIBLE;
        let hi = visible.origin.x + visible.size.width - MIN_PIN_VISIBLE;
        if lo <= hi {
            (lo, hi)
        } else {
            (frame.origin.x, frame.origin.x)
        }
    };
    let (min_y, max_y) = {
        let lo = visible.origin.y - frame.size.height + MIN_PIN_VISIBLE;
        let hi = visible.origin.y + visible.size.height - MIN_PIN_VISIBLE;
        if lo <= hi {
            (lo, hi)
        } else {
            (frame.origin.y, frame.origin.y)
        }
    };

    let win_ptr = ns_window as *const objc2_app_kit::NSWindow as usize;
    let session = DragSession {
        win_ptr,
        start_origin_x: frame.origin.x,
        start_origin_y: frame.origin.y,
        start_mouse_x: mouse.x,
        start_mouse_y: mouse.y,
        min_x,
        min_y,
        max_x,
        max_y,
    };
    *PIN_DRAG_SESSION.lock().unwrap() = Some(session);
}

/// Begin moving a pin window. The monitor normally opens the session on
/// mouse-down before this async command reaches the main thread; this command
/// only installs the monitor and provides a fallback session.
#[cfg(target_os = "macos")]
#[tauri::command]
pub fn pin_native_drag(app: AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    ensure_pin_drag_monitor(&app);
    let _ = app.run_on_main_thread(move || {
        if PIN_DRAG_SESSION.lock().unwrap().is_some() {
            return;
        }
        let Ok(ptr) = window.ns_window() else {
            return;
        };
        let win_ptr = ptr as *mut objc2_app_kit::NSWindow;
        if let Some(ns_window) = unsafe { win_ptr.as_ref() } {
            // Fallback path has no event in hand; the live location is fine here.
            let mouse = objc2_app_kit::NSEvent::mouseLocation();
            open_drag_session(ns_window, mouse);
        }
    });
    Ok(())
}

/// On non-macOS platforms, fall back to the standard window drag.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub fn pin_native_drag(window: tauri::WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|error| error.to_string())
}

/// Resize a pin around an anchor point. The zoomed image keeps its full size
/// (content), but the window itself is clamped inside the monitor; when the
/// image grows beyond the window it is panned in-view rather than pushing the
/// frame off-screen. `factor` scales the current zoom; `anchor_x`/`anchor_y`
/// normalize the anchor over the image (0-1); `pointer_x`/`pointer_y` are the
/// anchor's screen position in logical points (top-left origin). Returns the
/// new zoom and the real window/content geometry so the frontend can place the
/// image and derive its pan offset.
#[tauri::command]
pub fn pin_resize(
    app: AppHandle,
    id: String,
    factor: f64,
    anchor_x: f64,
    anchor_y: f64,
    pointer_x: f64,
    pointer_y: f64,
) -> Result<PinResizeResult, String> {
    let window = app
        .get_webview_window(id.as_str())
        .ok_or_else(|| "pin window not found".to_string())?;

    // Base geometry and current transform come from the persisted record.
    let record = load_persisted(&app)
        .into_iter()
        .find(|item| item.id == id)
        .ok_or_else(|| "pin record not found".to_string())?;
    let rotation = record.rotation;
    let new_zoom = (record.zoom * factor).clamp(MIN_ZOOM, MAX_ZOOM);

    // Full content (image) size and the desired window size.
    let (content_w, content_h) = visual_image_size(record.width, record.height, new_zoom, rotation);
    let desired_win_w = content_w;
    let desired_win_h = content_h + crate::PIN_TOOLBAR_H;

    // Current window geometry (top-left logical), used to choose the monitor.
    let scale_factor = window.scale_factor().unwrap_or(1.0);
    let cur_pos = window.outer_position().map_err(|error| error.to_string())?;
    let cur_left = cur_pos.x as f64 / scale_factor;
    let cur_top = cur_pos.y as f64 / scale_factor;

    let monitor = best_monitor_for_frame(&app, cur_left, cur_top, desired_win_w, desired_win_h);

    // The window never exceeds the monitor; clamp its size before positioning.
    let (new_win_w, new_win_h) =
        clamp_window_size_to_monitor(desired_win_w, desired_win_h, &monitor);

    // Keep the anchor's screen point stationary while the image grows.
    let ax = anchor_x.clamp(0.0, 1.0);
    let ay = anchor_y.clamp(0.0, 1.0);
    let target_img_left = pointer_x - ax * content_w;
    let target_img_top = pointer_y - ay * content_h;
    let target_origin = (target_img_left, target_img_top - crate::PIN_TOOLBAR_H);

    // The whole window stays fully on-screen.
    let (new_left, new_top) =
        clamp_full_origin_to_monitor(target_origin, new_win_w, new_win_h, &monitor);

    window
        .set_size(tauri::LogicalSize::new(new_win_w, new_win_h))
        .map_err(|error| error.to_string())?;
    window
        .set_position(tauri::LogicalPosition::new(new_left, new_top))
        .map_err(|error| error.to_string())?;

    Ok(PinResizeResult {
        zoom: new_zoom,
        win_left: new_left,
        win_top: new_top,
        win_w: new_win_w,
        win_h: new_win_h,
        content_w,
        content_h,
    })
}

/// Rotate a pin by `delta` degrees (typically ±90). The window is clamped
/// inside the monitor and re-centered across the axis swap; the image keeps its
/// full size and is panned in-view when it exceeds the window. Returns the new
/// rotation in degrees. The frontend resets its pan offset after rotation.
#[tauri::command]
pub fn pin_rotate(app: AppHandle, id: String, delta: f64) -> Result<f64, String> {
    let window = app
        .get_webview_window(id.as_str())
        .ok_or_else(|| "pin window not found".to_string())?;

    let record = load_persisted(&app)
        .into_iter()
        .find(|item| item.id == id)
        .ok_or_else(|| "pin record not found".to_string())?;
    let new_rotation = (record.rotation + delta + 360.0) % 360.0;

    let (new_img_w, new_img_h) =
        visual_image_size(record.width, record.height, record.zoom, new_rotation);
    let desired_win_w = new_img_w;
    let desired_win_h = new_img_h + crate::PIN_TOOLBAR_H;

    // Keep the window's center stationary across the axis swap.
    let factor = window.scale_factor().unwrap_or(1.0);
    let cur_pos = window.outer_position().map_err(|error| error.to_string())?;
    let cur_size = window.outer_size().map_err(|error| error.to_string())?;
    let cur_left = cur_pos.x as f64 / factor;
    let cur_top = cur_pos.y as f64 / factor;
    let cur_w = cur_size.width as f64 / factor;
    let cur_h = cur_size.height as f64 / factor;
    let center_x = cur_left + cur_w / 2.0;
    let center_y = cur_top + cur_h / 2.0;

    let monitor = best_monitor_for_frame(&app, cur_left, cur_top, desired_win_w, desired_win_h);
    let (new_win_w, new_win_h) =
        clamp_window_size_to_monitor(desired_win_w, desired_win_h, &monitor);
    let target_origin = (center_x - new_win_w / 2.0, center_y - new_win_h / 2.0);
    let (new_left, new_top) =
        clamp_full_origin_to_monitor(target_origin, new_win_w, new_win_h, &monitor);

    window
        .set_size(tauri::LogicalSize::new(new_win_w, new_win_h))
        .map_err(|error| error.to_string())?;
    window
        .set_position(tauri::LogicalPosition::new(new_left, new_top))
        .map_err(|error| error.to_string())?;

    Ok(new_rotation)
}

/// display, so a window stranded across screen edges (where its narrow visible
/// strip can fall outside WindowServer's hit routing) is always recoverable.
/// Pins already fully visible on a display are left untouched. Returns the
/// number of windows moved.
#[cfg(target_os = "macos")]
#[tauri::command]
pub fn recover_offscreen_pins(app: AppHandle) -> Result<usize, String> {
    use objc2_app_kit::NSScreen;

    let mtm = objc2::MainThreadMarker::new().ok_or("main thread only")?;
    let all_screens = NSScreen::screens(mtm);
    // The first element of `screens` is the primary display.
    let primary = all_screens.firstObject().ok_or("no primary display")?;
    let target_visible = primary.visibleFrame();

    let mut recovered = 0usize;

    for (label, win) in app.webview_windows() {
        if !label.starts_with("pin-") || label.ends_with("-bar") {
            continue;
        }
        let Ok(raw) = win.ns_window() else {
            continue;
        };
        let ns_ptr = raw as *mut objc2_app_kit::NSWindow;
        let Some(ns_window) = (unsafe { ns_ptr.as_ref() }) else {
            continue;
        };
        let frame = ns_window.frame();

        // Fully visible = the whole frame lies inside one display's visible frame.
        let fully_visible = all_screens.iter().any(|screen| {
            let v = screen.visibleFrame();
            frame.origin.x >= v.origin.x
                && frame.origin.y >= v.origin.y
                && frame.origin.x + frame.size.width <= v.origin.x + v.size.width
                && frame.origin.y + frame.size.height <= v.origin.y + v.size.height
        });

        if fully_visible {
            continue;
        }

        // Place it on the primary display, centered, clamped inside the visible
        // frame; oversized windows are aligned to the visible origin/top.
        let target_x = {
            let centered =
                target_visible.origin.x + (target_visible.size.width - frame.size.width) / 2.0;
            let lo = target_visible.origin.x + SCREEN_MARGIN;
            let hi = target_visible.origin.x + target_visible.size.width
                - frame.size.width
                - SCREEN_MARGIN;
            if lo <= hi {
                centered.clamp(lo, hi)
            } else {
                target_visible.origin.x + SCREEN_MARGIN
            }
        };
        let target_y = {
            let centered =
                target_visible.origin.y + (target_visible.size.height - frame.size.height) / 2.0;
            let lo = target_visible.origin.y + SCREEN_MARGIN;
            let hi = target_visible.origin.y + target_visible.size.height
                - frame.size.height
                - SCREEN_MARGIN;
            if lo <= hi {
                centered.clamp(lo, hi)
            } else {
                // Taller than the display: align its top to the visible top.
                target_visible.origin.y + target_visible.size.height - frame.size.height
            }
        };

        ns_window.setFrameOrigin(objc2_foundation::NSPoint::new(target_x, target_y));
        recovered += 1;
    }

    Ok(recovered)
}

/// Cross-platform counterpart to the macOS recovery command: move any pin that
/// is not fully inside one monitor back onto the primary monitor, centered and
/// clamped so a reachable strip always stays visible. Returns the count moved.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub fn recover_offscreen_pins(app: AppHandle) -> Result<usize, String> {
    // Logical rectangles for every monitor.
    let mut monitor_rects: Vec<MonitorRect> = Vec::new();
    for mon in app.available_monitors().unwrap_or_default() {
        let factor = mon.scale_factor();
        monitor_rects.push(MonitorRect {
            left: mon.position().x as f64 / factor,
            top: mon.position().y as f64 / factor,
            width: mon.size().width as f64 / factor,
            height: mon.size().height as f64 / factor,
        });
    }

    let primary = app
        .primary_monitor()
        .map_err(|error| error.to_string())?
        .map(|mon| {
            let factor = mon.scale_factor();
            MonitorRect {
                left: mon.position().x as f64 / factor,
                top: mon.position().y as f64 / factor,
                width: mon.size().width as f64 / factor,
                height: mon.size().height as f64 / factor,
            }
        })
        .ok_or_else(|| "no primary monitor".to_string())?;

    let mut recovered = 0usize;

    for (label, win) in app.webview_windows() {
        if !label.starts_with("pin-") || label.ends_with("-bar") {
            continue;
        }
        let factor = win.scale_factor().unwrap_or(1.0);
        let Ok(pos) = win.outer_position() else {
            continue;
        };
        let Ok(size) = win.outer_size() else {
            continue;
        };
        let left = pos.x as f64 / factor;
        let top = pos.y as f64 / factor;
        let win_w = size.width as f64 / factor;
        let win_h = size.height as f64 / factor;

        // Fully visible when the whole frame lies inside one monitor.
        let fully_visible = monitor_rects.iter().any(|rect| {
            left >= rect.left
                && top >= rect.top
                && left + win_w <= rect.left + rect.width
                && top + win_h <= rect.top + rect.height
        });
        if fully_visible {
            continue;
        }

        // Center on the primary monitor, then keep the whole window on-screen.
        let centered = (
            primary.left + (primary.width - win_w) / 2.0,
            primary.top + (primary.height - win_h) / 2.0,
        );
        let (new_left, new_top) = clamp_full_origin_to_monitor(centered, win_w, win_h, &primary);
        win.set_position(tauri::LogicalPosition::new(new_left, new_top))
            .map_err(|error| error.to_string())?;
        recovered += 1;
    }

    Ok(recovered)
}

// ===========================================================================
// Windows 专用：固定图片窗/工具栏的层级与命中，从源头取消 Aero Snap。
//
// 图片窗在创建时就设为 resizable/maximizable/minimizable(false)，因此 tao 不会
// 给它 WS_THICKFRAME/WS_MAXIMIZEBOX（Aero Snap 的必要样式），拖拽只移动、不贴边
// 最大化，也不需要事后改样式或子类化。
//
// 工具栏加 WS_EX_NOACTIVATE：点击按钮不抢焦点。关键命中由 SetWindowRgn 保证：
// 把图片窗顶部 44pt 的透明拖拽条从窗口区域裁掉，该区域图片窗既不绘制也不接收
// 鼠标，事件确定落到下面的工具栏，于是按钮（含关闭）稳定可点，不再依赖两个窗口
// 的 z-order（图片窗被激活后会自动置顶，单纯 SetWindowPos 无法把工具栏持久压在
// 上面）。工具栏空白处由前端 pin_begin_drag 拖动图片窗。
// ===========================================================================
#[cfg(target_os = "windows")]
mod win32_pin {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOSIZE, WINDOW_EX_STYLE, WS_EX_NOACTIVATE,
    };

    /// 用窗口区域把图片窗顶部 44pt 的透明拖拽条裁掉。被裁区域既不绘制也不
    /// 接收鼠标，于是该区域的事件确定落到下面的工具栏窗口，按钮（含关闭）
    /// 稳定可点，不依赖两个窗口的 z-order，也不需要子类化消息循环。
    pub fn punch_top_strip(image: &tauri::WebviewWindow) {
        use windows::Win32::Graphics::Gdi::{CreateRectRgn, SetWindowRgn};

        let Ok(raw) = image.hwnd() else {
            return;
        };
        let hwnd = HWND(raw.0);
        let scale = image.scale_factor().unwrap_or(1.0);
        let Ok(size) = image.outer_size() else {
            return;
        };
        let strip_h = (crate::PIN_TOOLBAR_H * scale).round() as i32;
        let width = size.width as i32;
        let height = size.height as i32;
        unsafe {
            let region = CreateRectRgn(0, strip_h, width, height);
            if region.is_invalid() {
                eprintln!("[pin-diag] CreateRectRgn failed image={}", hwnd.0 as isize);
                return;
            }
            // SetWindowRgn takes ownership of the region; do not delete it.
            let result = SetWindowRgn(hwnd, Some(region), true);
            if result == 0 {
                eprintln!("[pin-diag] SetWindowRgn failed image={}", hwnd.0 as isize);
            } else {
                eprintln!(
                    "[pin-diag] punched top strip image={} size={width}x{height} strip_h={strip_h}",
                    hwnd.0 as isize
                );
            }
        }
    }

    /// 对一对刚创建好的图片窗 + 工具栏窗应用后处理。
    pub fn apply(image: &tauri::WebviewWindow, bar: &tauri::WebviewWindow) {
        let Ok(image_raw) = image.hwnd() else {
            return;
        };
        let Ok(bar_raw) = bar.hwnd() else {
            return;
        };
        let image_hwnd = HWND(image_raw.0);
        let bar_hwnd = HWND(bar_raw.0);

        unsafe {
            // 工具栏不参与激活：点击它不改变前台/层级，图片窗保持交互状态。
            let before_ex = GetWindowLongPtrW(bar_hwnd, GWL_EXSTYLE) as u32;
            let mut bar_ex = WINDOW_EX_STYLE(before_ex);
            bar_ex |= WS_EX_NOACTIVATE;
            let _ = SetWindowLongPtrW(bar_hwnd, GWL_EXSTYLE, bar_ex.0 as isize);
            eprintln!(
                "[pin-diag] apply bar={} image={} exstyle 0x{before_ex:08X} -> 0x{:08X}",
                bar_hwnd.0 as isize, image_hwnd.0 as isize, bar_ex.0
            );

            // 工具栏固定在图片窗之上（bar 以 image 为参照，排在 image 前面）。
            // 两者都不激活，z-order 一次设置后保持稳定。
            let result = SetWindowPos(
                bar_hwnd,
                Some(image_hwnd),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
            if let Err(error) = result {
                eprintln!("[pin-diag] apply SetWindowPos FAILED: {error}");
            }
        }

        // Cut the top strip out of the image window so toolbar clicks land on it.
        punch_top_strip(image);
    }

    /// 维持工具栏在图片窗之上。由 poller 周期调用，纠正图片窗被激活后
    /// SetForegroundWindow 可能带来的层级变化。
    pub fn keep_bar_above(image: &tauri::WebviewWindow, bar: &tauri::WebviewWindow) {
        let Ok(image_raw) = image.hwnd() else {
            return;
        };
        let Ok(bar_raw) = bar.hwnd() else {
            return;
        };
        let image_hwnd = HWND(image_raw.0);
        let bar_hwnd = HWND(bar_raw.0);
        unsafe {
            let result = SetWindowPos(
                bar_hwnd,
                Some(image_hwnd),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
            if let Err(error) = result {
                eprintln!(
                    "[pin-diag] keep_bar_above SetWindowPos FAILED bar={} image={}: {error}",
                    bar_hwnd.0 as isize, image_hwnd.0 as isize
                );
            }
        }
    }

    /// 枚举当前进程所有顶级窗口（按 z-order 从顶到底），记录每个 pin 窗口的
    /// 标签、可见性、样式与扩展样式，用于定位工具栏为何收不到鼠标。
    pub fn log_window_diagnostics(app: &tauri::AppHandle) {
        use tauri::Manager;
        use windows::Win32::UI::WindowsAndMessaging::{
            GetWindow, GetWindowLongPtrW, GetWindowThreadProcessId, GetTopWindow, IsWindowVisible,
            GW_HWNDNEXT, GWL_EXSTYLE, GWL_STYLE,
        };

        let current_pid = std::process::id();
        let webview_windows = app.webview_windows();
        eprintln!("[pin-diag] ---- process top-level windows (top to bottom) ----");
        unsafe {
            let Ok(top) = GetTopWindow(None) else {
                eprintln!("[pin-diag] GetTopWindow failed");
                return;
            };
            let mut current: Option<HWND> = Some(top);
            let mut order = 0;
            while let Some(hwnd) = current {
                let mut pid = 0u32;
                let _ = GetWindowThreadProcessId(hwnd, Some(&mut pid));
                if pid == current_pid {
                    let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as u32;
                    let exstyle = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
                    let visible = IsWindowVisible(hwnd).as_bool();
                    let label = webview_windows
                        .iter()
                        .find(|(_, win)| win.hwnd().map(|raw| raw.0 == hwnd.0).unwrap_or(false))
                        .map(|(l, _)| l.clone())
                        .unwrap_or_else(|| "(non-webview)".to_string());
                    eprintln!(
                        "[pin-diag] #{order} hwnd={} label={label} visible={visible} style=0x{style:08X} exstyle=0x{exstyle:08X}",
                        hwnd.0 as isize
                    );
                    order += 1;
                }
                current = GetWindow(hwnd, GW_HWNDNEXT).ok();
            }
            eprintln!("[pin-diag] ---- end of window list ----");
        }
    }

}

/// 工具栏空白处发起拖拽：对图片窗（而非工具栏自己）启动原生拖拽。
/// 图片窗创建时即不可调整大小，移动过程不会贴边最大化。
#[cfg(target_os = "windows")]
#[tauri::command]
pub fn pin_begin_drag(app: AppHandle, id: String) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(&id) {
        window
            .start_dragging()
            .map_err(|error| error.to_string())?;
    }
    Ok(())
}

/// 非 Windows 平台无需该命令，保持 no-op，前端调用无副作用。
#[cfg(not(target_os = "windows"))]
#[tauri::command]
pub fn pin_begin_drag(_app: AppHandle, _id: String) -> Result<(), String> {
    Ok(())
}

/// 维持贴图工具栏在图片窗之上（Windows 专用）。由 poller 在工具栏可见时
/// 调用，纠正图片窗被激活后可能出现的层级变化。
#[cfg(target_os = "windows")]
pub(crate) fn keep_toolbar_above(image: &tauri::WebviewWindow, bar: &tauri::WebviewWindow) {
    win32_pin::keep_bar_above(image, bar);
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn keep_toolbar_above(_image: &tauri::WebviewWindow, _bar: &tauri::WebviewWindow) {}

/// 图片窗尺寸变化（缩放/旋转）后，重新裁剪顶部拖拽条，保证工具栏仍可点
/// （Windows 专用；其他平台 no-op）。
#[cfg(target_os = "windows")]
pub(crate) fn repunch_top_strip(image: &tauri::WebviewWindow) {
    win32_pin::punch_top_strip(image);
}

#[cfg(not(target_os = "windows"))]
#[allow(dead_code)]
pub(crate) fn repunch_top_strip(_image: &tauri::WebviewWindow) {}

/// 输出贴图窗口层级诊断（Windows 专用；其他平台 no-op）。
#[cfg(target_os = "windows")]
pub(crate) fn log_pin_diagnostics(app: &tauri::AppHandle) {
    win32_pin::log_window_diagnostics(app);
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn log_pin_diagnostics(_app: &tauri::AppHandle) {}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::{
        MonitorRect, PersistedPin, PinStore, clamp_full_origin_to_monitor,
        clamp_window_size_to_monitor, clear_dir, delete_from_dir, load_from_dir, upsert_to_dir,
    };

    fn monitor(left: f64, top: f64, width: f64, height: f64) -> MonitorRect {
        MonitorRect {
            left,
            top,
            width,
            height,
        }
    }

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
            pan_x: 0.0,
            pan_y: 0.0,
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
    fn clear_drops_every_pin_metadata_and_png() {
        let dir = temp_pins_dir();
        upsert_to_dir(&dir, sample_pin("pin-1", 1.0, 1.0)).unwrap();
        upsert_to_dir(&dir, sample_pin("pin-2", 2.0, 2.0)).unwrap();
        std::fs::write(dir.join("pin-1.png"), [1u8, 2]).unwrap();
        std::fs::write(dir.join("pin-2.png"), [3u8, 4]).unwrap();
        assert_eq!(load_from_dir(&dir).len(), 2);

        clear_dir(&dir).unwrap();
        assert!(load_from_dir(&dir).is_empty());
        assert!(!dir.join("pin-1.png").exists());
        assert!(!dir.join("pin-2.png").exists());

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

    #[test]
    fn pan_offsets_round_trip_through_disk() {
        let dir = temp_pins_dir();
        let mut pin = sample_pin("pin-1", 10.0, 20.0);
        pin.pan_x = -120.5;
        pin.pan_y = -340.0;
        upsert_to_dir(&dir, pin).unwrap();

        let loaded = load_from_dir(&dir);
        assert_eq!(loaded[0].pan_x, -120.5);
        assert_eq!(loaded[0].pan_y, -340.0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn legacy_record_defaults_pan_to_zero() {
        let json = r#"[{"id":"pin-9","x":10,"y":20,"width":100,"height":50}]"#;
        let records: Vec<PersistedPin> = serde_json::from_str(json).expect("parse legacy");
        assert_eq!(records[0].pan_x, 0.0);
        assert_eq!(records[0].pan_y, 0.0);
    }

    #[test]
    fn window_size_smaller_than_screen_is_unchanged() {
        let mon = monitor(0.0, 0.0, 1920.0, 1080.0);
        assert_eq!(
            clamp_window_size_to_monitor(100.0, 100.0, &mon),
            (100.0, 100.0)
        );
    }

    #[test]
    fn oversized_window_is_shrunk_to_fit_with_margin() {
        let mon = monitor(0.0, 0.0, 1920.0, 1080.0);
        // max = monitor - 2 * margin(16) = 1888 x 1048.
        assert_eq!(
            clamp_window_size_to_monitor(3000.0, 3000.0, &mon),
            (1888.0, 1048.0),
        );
    }

    #[test]
    fn tiny_monitor_keeps_minimum_window_size() {
        let mon = monitor(0.0, 0.0, 50.0, 50.0);
        // (50 - 32) would be 18, floored to the 80 minimum.
        assert_eq!(
            clamp_window_size_to_monitor(100.0, 100.0, &mon),
            (80.0, 80.0)
        );
    }

    #[test]
    fn full_origin_inside_monitor_is_unchanged() {
        let mon = monitor(0.0, 0.0, 1920.0, 1080.0);
        assert_eq!(
            clamp_full_origin_to_monitor((100.0, 100.0), 400.0, 300.0, &mon),
            (100.0, 100.0),
        );
    }

    #[test]
    fn full_origin_off_edges_is_pulled_back_with_margin() {
        let mon = monitor(0.0, 0.0, 1920.0, 1080.0);
        // Past the top-left: clamped to the margin.
        assert_eq!(
            clamp_full_origin_to_monitor((-50.0, -50.0), 400.0, 300.0, &mon),
            (16.0, 16.0),
        );
        // Past the bottom-right: clamped to width/height - margin - window.
        assert_eq!(
            clamp_full_origin_to_monitor((2000.0, 2000.0), 400.0, 300.0, &mon),
            (1504.0, 764.0),
        );
    }

    #[test]
    fn full_origin_pins_to_margin_when_window_exceeds_monitor() {
        let mon = monitor(0.0, 0.0, 1920.0, 1080.0);
        // Window larger than the monitor: range inverts, pin to the low edge.
        assert_eq!(
            clamp_full_origin_to_monitor((500.0, 500.0), 2000.0, 2000.0, &mon),
            (16.0, 16.0),
        );
    }
}
