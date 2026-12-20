use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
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

/// Stable runtime hash of stored bytes, used only for in-memory content
/// comparison (never persisted), so cross-version stability is irrelevant.
fn content_hash(bytes: &[u8]) -> u64 {
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    hasher.finish()
}

/// Index of an existing text item whose trimmed content matches, if any.
/// Kept as a pure function so the dedupe rule is unit-testable without a handle.
fn find_text_index(items: &[HistoryItem], trimmed: &str) -> Option<usize> {
    items.iter().position(|item| {
        item.text
            .as_deref()
            .map(|value| value.trim() == trimmed)
            .unwrap_or(false)
    })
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

    let dir = data_dir(app)?;
    let images_dir = dir.join(IMAGES_DIR);
    std::fs::create_dir_all(&images_dir).map_err(|error| error.to_string())?;

    // Content-level dedupe: an identical picture reuses the existing file and
    // record, refreshing only its timestamp so it returns to the top. Files of
    // different length cannot match, so only equal-length candidates are hashed.
    let incoming_hash = content_hash(&png);
    let existing_items = load_items(app);
    let duplicate_id = existing_items
        .iter()
        .filter(|item| item.kind == "image")
        .find_map(|candidate| {
            let file = candidate.image_file.as_ref()?;
            let path = images_dir.join(file);
            let metadata = std::fs::metadata(&path).ok()?;
            if metadata.len() as usize != png.len() {
                return None;
            }
            let bytes = std::fs::read(&path).ok()?;
            (content_hash(&bytes) == incoming_hash).then_some(candidate.id.clone())
        });

    if let Some(duplicate_id) = duplicate_id {
        let now = now_millis();
        let mut items = existing_items;
        let record = items
            .iter_mut()
            .find(|item| item.id == duplicate_id)
            .expect("duplicate record exists");
        record.created_at = now;
        record.source_app = source_app;
        let updated = record.clone();
        persist_items(app, &items)?;
        return Ok(updated);
    }

    let id = new_id();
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
    let now = now_millis();
    let mut items = load_items(app);

    // Content-level dedupe: identical text reuses the existing record and just
    // returns to the top by refreshing its timestamp; pinned state is preserved.
    if let Some(index) = find_text_index(&items, trimmed) {
        let record = &mut items[index];
        record.created_at = now;
        record.source_app = source_app;
        let updated = record.clone();
        persist_items(app, &items)?;
        return Ok(updated);
    }

    let item = HistoryItem {
        id: new_id(),
        kind: "text".to_string(),
        created_at: now,
        source_app,
        text: Some(trimmed.to_string()),
        ocr_text: None,
        image_file: None,
        pinned: false,
    };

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

/// Newest-first only, ignoring pinned state. The shelf uses this so that
/// favoriting a card does not reorder it — the card stays exactly where it was.
fn sort_by_newest(items: &mut [HistoryItem]) {
    items.sort_by_key(|item| std::cmp::Reverse(item.created_at));
}

/// List items, pinned first then newest first.
#[tauri::command]
pub fn list_items(app: AppHandle) -> Vec<HistoryItem> {
    let mut items = load_items(&app);
    sort_items(&mut items);
    items
}

/// Recent non-pinned items shown on the shelf alongside every pinned item.
const SHELF_RECENT_LIMIT: usize = 30;

/// Select shelf items from a newest-first list: keep every pinned item and only
/// the first [`SHELF_RECENT_LIMIT`] non-pinned items, preserving time order.
fn select_shelf_items(items: Vec<HistoryItem>) -> Vec<HistoryItem> {
    let mut shelf: Vec<HistoryItem> = Vec::new();
    let mut recent = 0usize;
    for item in items {
        if item.pinned {
            shelf.push(item);
        } else if recent < SHELF_RECENT_LIMIT {
            shelf.push(item);
            recent += 1;
        }
    }
    shelf
}

/// Read path for the always-on shelf: every pinned item plus only the most
/// recent non-pinned items, so the edge bar stays light instead of rendering
/// the whole history. The history window owns the full, searchable list.
#[tauri::command]
pub fn list_shelf_items(app: AppHandle) -> Vec<HistoryItem> {
    let mut items = load_items(&app);
    // Time order only, so pinning a card keeps it in place instead of jumping
    // to a pinned group at the top.
    sort_by_newest(&mut items);
    select_shelf_items(items)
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

/// Distinct source apps that have produced recorded content, newest first. This
/// backs the ignore-list picker without enumerating every running process.
/// Distinct, non-empty source apps in the given (already time-sorted) order.
/// Matching is case-insensitive so the same app can't appear under two casings.
fn distinct_source_apps(items: &[HistoryItem]) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut apps = Vec::new();
    for item in items {
        if let Some(name) = &item.source_app {
            let trimmed = name.trim();
            if !trimmed.is_empty() && seen.insert(trimmed.to_lowercase()) {
                apps.push(trimmed.to_string());
            }
        }
    }
    apps
}

#[tauri::command]
pub fn list_source_apps(app: AppHandle) -> Vec<String> {
    let mut items = load_items(&app);
    sort_items(&mut items);
    distinct_source_apps(&items)
}

/// Drop every non-pinned record in place, returning how many were removed.
/// Kept favorites keep their relative order so the shelf layout stays stable.
fn retain_pinned(items: &mut Vec<HistoryItem>) -> usize {
    let mut removed = 0usize;
    items.retain(|item| {
        if item.pinned {
            true
        } else {
            removed += 1;
            false
        }
    });
    removed
}

/// Delete every non-pinned item and its image, keeping favorites. Returns the
/// number of removed records.
#[tauri::command]
pub fn clear_unpinned(app: AppHandle) -> Result<usize, String> {
    let mut items = load_items(&app);
    let dir = data_dir(&app)?;
    for item in items.iter().filter(|item| !item.pinned) {
        if let Some(file) = &item.image_file {
            let _ = std::fs::remove_file(dir.join(IMAGES_DIR).join(file));
        }
    }
    let removed = retain_pinned(&mut items);
    persist_items(&app, &items)?;
    Ok(removed)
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

    #[test]
    fn shelf_keeps_all_pins_and_limits_recent() {
        use super::{SHELF_RECENT_LIMIT, select_shelf_items};
        // Already-sorted input: 5 pinned first, then 40 non-pinned newest first.
        let mut input: Vec<HistoryItem> = vec![];
        for n in 0..5 {
            input.push(item(&format!("pin{n}"), true, 1000 - n));
        }
        for n in 0..40 {
            input.push(item(&format!("recent{n}"), false, 900 - n));
        }
        let shelf = select_shelf_items(input);
        assert_eq!(shelf.len(), 5 + SHELF_RECENT_LIMIT);
        assert!(shelf.iter().take(5).all(|i| i.pinned));
        // The 30 kept non-pinned items are the first (newest) 30.
        assert_eq!(shelf[5].id, "recent0");
        assert_eq!(shelf[34].id, "recent29");
        assert!(!shelf.iter().any(|i| i.id == "recent30"));
    }

    #[test]
    fn shelf_keeps_everything_when_under_limit() {
        use super::select_shelf_items;
        let input: Vec<HistoryItem> = vec![
            item("p1", true, 300),
            item("r1", false, 200),
            item("r2", false, 100),
        ];
        let shelf = select_shelf_items(input);
        assert_eq!(shelf.len(), 3);
    }

    #[test]
    fn shelf_keeps_time_order_with_pins_mixed_in() {
        use super::select_shelf_items;
        // Newest-first input with pinned items interleaved. Pinning must not
        // pull a card to the top; the shelf order stays the time order.
        let input: Vec<HistoryItem> = vec![
            item("r0", false, 500),
            item("p1", true, 400),
            item("r1", false, 300),
            item("p2", true, 200),
            item("r2", false, 100),
        ];
        let shelf = select_shelf_items(input);
        let ids: Vec<&str> = shelf.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(ids, vec!["r0", "p1", "r1", "p2", "r2"]);
    }

    #[test]
    fn clear_keeps_only_pinned() {
        use super::retain_pinned;
        let mut items = vec![
            item("p1", true, 300),
            item("r1", false, 200),
            item("r2", false, 100),
        ];
        let removed = retain_pinned(&mut items);
        assert_eq!(removed, 2);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].id, "p1");
    }

    #[test]
    fn source_apps_dedup_case_insensitive() {
        use super::distinct_source_apps;
        let mut first = item("a", false, 300);
        first.source_app = Some("Safari".to_string());
        let mut second = item("b", false, 200);
        second.source_app = Some("safari".to_string());
        let mut blank = item("c", false, 100);
        blank.source_app = Some("   ".to_string());
        let apps = distinct_source_apps(&[first, second, blank]);
        assert_eq!(apps, vec!["Safari".to_string()]);
    }

    #[test]
    fn text_dedupe_matches_trimmed_existing() {
        use super::find_text_index;
        let mut first = item("a", false, 300);
        first.text = Some("  hello world  ".to_string());
        let mut second = item("b", false, 200);
        second.text = Some("other".to_string());
        let items = vec![first, second];
        // Identical content ignoring surrounding whitespace hits the first item.
        assert_eq!(find_text_index(&items, "hello world"), Some(0));
        // Different content is not treated as a duplicate.
        assert_eq!(find_text_index(&items, "missing"), None);
    }
}
