use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const ITEMS_FILE: &str = "items.json";
const IMAGES_DIR: &str = "images";
/// Non-pinned items expire after three days.
const EXPIRY_MILLIS: u128 = 3_u128 * 24 * 60 * 60 * 1000;

static COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItem {
    pub id: String,
    /// `"text"` or `"image"`.
    pub kind: String,
    pub created_at: u64,
    #[serde(default)]
    pub source_app: Option<String>,
    /// Text content for text items.
    #[serde(default)]
    pub text: Option<String>,
    /// OCR text attached to image items for full-text search.
    #[serde(default)]
    pub ocr_text: Option<String>,
    /// File name inside the `images/` directory for image items.
    #[serde(default)]
    pub image_file: Option<String>,
    /// Pinned items never expire and stay at the top.
    #[serde(default)]
    pub pinned: bool,
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn new_id() -> String {
    let sequence = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{}-{}", now_millis(), sequence)
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir)
}

fn load_items(app: &AppHandle) -> Vec<HistoryItem> {
    let Ok(dir) = data_dir(app) else {
        return Vec::new();
    };
    let Ok(bytes) = std::fs::read(dir.join(ITEMS_FILE)) else {
        return Vec::new();
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

fn persist_items(app: &AppHandle, items: &[HistoryItem]) -> Result<(), String> {
    let dir = data_dir(app)?;
    let bytes = serde_json::to_vec_pretty(items).map_err(|error| error.to_string())?;
    std::fs::write(dir.join(ITEMS_FILE), bytes).map_err(|error| error.to_string())
}

/// Remove expired, non-pinned items and their image files.
pub fn prune_expired(app: &AppHandle) {
    let mut items = load_items(app);
    let cutoff = (now_millis() as u128).saturating_sub(EXPIRY_MILLIS);
    let Ok(dir) = data_dir(app) else {
        return;
    };

    items.retain(|item| {
        let expired = !item.pinned && (item.created_at as u128) < cutoff;
        if expired && let Some(file) = &item.image_file {
            let _ = std::fs::remove_file(dir.join(IMAGES_DIR).join(file));
        }
        !expired
    });

    let _ = persist_items(app, &items);
}

/// Core storage for an image: write the PNG, attach OCR text, and append a
/// record. Does not touch any window so it can be reused by the watcher.
pub fn insert_image(
    app: &AppHandle,
    png: Vec<u8>,
    source_app: Option<String>,
) -> Result<HistoryItem, String> {
    prune_expired(app);

    let id = new_id();
    let dir = data_dir(app)?;
    let images_dir = dir.join(IMAGES_DIR);
    std::fs::create_dir_all(&images_dir).map_err(|error| error.to_string())?;

    let image_file = format!("{id}.png");
    std::fs::write(images_dir.join(&image_file), &png).map_err(|error| error.to_string())?;

    // OCR is not run inline: it is spawned on a background thread after the
    // record is persisted so it adds no latency to the capture/copy path. The
    // item starts with an empty `ocr_text`, then becomes searchable once the
    // background recognition finishes.
    // Clone the id before it moves into the record so the OCR task can reference
    // the same item later.
    let ocr_id = id.clone();
    let item = HistoryItem {
        id,
        kind: "image".to_string(),
        created_at: now_millis(),
        source_app,
        text: None,
        ocr_text: None,
        image_file: Some(image_file),
        pinned: false,
    };

    let mut items = load_items(app);
    items.push(item.clone());
    persist_items(app, &items)?;

    // OCR runs off the hot path. The image is already stored and the caller can
    // continue immediately; once recognition finishes, the text is attached so
    // the image becomes full-text searchable without blocking capture or copy.
    let ocr_app = app.clone();
    let ocr_png = png.clone();
    std::thread::spawn(move || {
        if let Ok(blocks) = crate::ocr::recognize_text_png(&ocr_png) {
            let recognized = blocks
                .iter()
                .map(|block| block.text.trim())
                .filter(|line| !line.is_empty())
                .collect::<Vec<_>>()
                .join("\n");
            if !recognized.is_empty()
                && let Err(error) = set_ocr_text(&ocr_app, &ocr_id, recognized)
            {
                eprintln!("[transnap] ocr backfill failed for {ocr_id}: {error}");
            }
        }
    });

    Ok(item)
}

/// Attach recognized OCR text to one item, reloading the current list first so
/// concurrent inserts are not overwritten.
fn set_ocr_text(app: &AppHandle, target_id: &str, recognized: String) -> Result<(), String> {
    let mut items = load_items(app);
    if let Some(item) = items.iter_mut().find(|item| item.id == target_id) {
        item.ocr_text = Some(recognized);
    }
    persist_items(app, &items)
}

/// Core storage for a text snippet. Does not touch any window.
pub fn insert_text(
    app: &AppHandle,
    text: String,
    source_app: Option<String>,
) -> Result<HistoryItem, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("empty text".to_string());
    }

    prune_expired(app);
    let item = HistoryItem {
        id: new_id(),
        kind: "text".to_string(),
        created_at: now_millis(),
        source_app,
        text: Some(trimmed.to_string()),
        ocr_text: None,
        image_file: None,
        pinned: false,
    };

    let mut items = load_items(app);
    items.push(item.clone());
    persist_items(app, &items)?;
    Ok(item)
}

#[tauri::command]
pub fn add_image_item(
    app: AppHandle,
    png: Vec<u8>,
    source_app: Option<String>,
) -> Result<HistoryItem, String> {
    // Persist silently: the capture overlay and its toolbar stay the only thing
    // on screen. The shelf can be opened on demand from the tray or shortcut.
    insert_image(&app, png, source_app)
}

#[tauri::command]
pub fn add_text_item(
    app: AppHandle,
    text: String,
    source_app: Option<String>,
) -> Result<HistoryItem, String> {
    insert_text(&app, text, source_app)
}

/// Full-text search over text content and image OCR text. When `kind` is
/// `"all"` every type matches; otherwise it filters by `"text"` or `"image"`.
#[tauri::command]
pub fn search_items(app: AppHandle, query: String, kind: String) -> Vec<HistoryItem> {
    let needle = query.trim().to_lowercase();
    let mut results: Vec<HistoryItem> = load_items(&app)
        .into_iter()
        .filter(|item| kind == "all" || item.kind == kind)
        .filter(|item| {
            if needle.is_empty() {
                return true;
            }
            [item.text.as_deref(), item.ocr_text.as_deref()]
                .iter()
                .filter_map(|value| *value)
                .any(|value| value.to_lowercase().contains(&needle))
        })
        .collect();
    // Match list_items: pinned first, then newest first.
    sort_items(&mut results);
    results
}

/// Sort pinned items first, then newest first. Shared by every read path.
fn sort_items(items: &mut [HistoryItem]) {
    items.sort_by(|a, b| {
        b.pinned
            .cmp(&a.pinned)
            .then_with(|| b.created_at.cmp(&a.created_at))
    });
}

/// List items, pinned first then newest first.
#[tauri::command]
pub fn list_items(app: AppHandle) -> Vec<HistoryItem> {
    let mut items = load_items(&app);
    sort_items(&mut items);
    items
}

/// Delete an item and its image file.
#[tauri::command]
pub fn delete_item(app: AppHandle, id: String) -> Result<(), String> {
    let mut items = load_items(&app);
    let dir = data_dir(&app)?;

    if let Some(position) = items.iter().position(|item| item.id == id) {
        let removed = items.remove(position);
        if let Some(file) = removed.image_file {
            let _ = std::fs::remove_file(dir.join(IMAGES_DIR).join(file));
        }
    }
    persist_items(&app, &items)
}

/// Pin or unpin an item for permanent retention.
#[tauri::command]
pub fn set_item_pinned(app: AppHandle, id: String, pinned: bool) -> Result<(), String> {
    let mut items = load_items(&app);
    if let Some(item) = items.iter_mut().find(|item| item.id == id) {
        item.pinned = pinned;
    }
    persist_items(&app, &items)
}

/// Return the absolute path of an image file so the frontend can load it.
#[tauri::command]
pub fn image_path(app: AppHandle, file: String) -> Result<String, String> {
    let dir = data_dir(&app)?;
    let path = dir.join(IMAGES_DIR).join(file);
    if path.exists() {
        Ok(path.to_string_lossy().to_string())
    } else {
        Err("image not found".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::HistoryItem;

    fn item(id: &str, pinned: bool, created_at: u64) -> HistoryItem {
        HistoryItem {
            id: id.to_string(),
            kind: "text".to_string(),
            created_at,
            source_app: None,
            text: Some("x".to_string()),
            ocr_text: None,
            image_file: None,
            pinned,
        }
    }

    #[test]
    fn json_round_trips() {
        let original = item("abc", true, 12345);
        let json = serde_json::to_string(&original).unwrap();
        let decoded: HistoryItem = serde_json::from_str(&json).unwrap();
        assert_eq!(decoded.id, "abc");
        assert!(decoded.pinned);
        assert_eq!(decoded.created_at, 12345);
    }

    #[test]
    fn missing_fields_default() {
        let json = r#"{"id":"z","kind":"text","createdAt":1}"#;
        let decoded: HistoryItem = serde_json::from_str(json).unwrap();
        assert!(!decoded.pinned);
        assert!(decoded.text.is_none());
    }
}
