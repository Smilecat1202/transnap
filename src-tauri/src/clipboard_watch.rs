use std::collections::VecDeque;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use arboard::Clipboard;
use serde::Serialize;
use tauri::AppHandle;

/// Built-in ignore list matched (case-insensitive substring) against the
/// frontmost application name while content is copied.
const IGNORED_APPS: &[&str] = &[
    "1password",
    "bitwarden",
    "keepass",
    "enpass",
    "lastpass",
    "dashlane",
    "keeper",
    "nordpass",
    "keychain access",
    "authy",
    "password",
    "secret",
];

/// Temporary privacy switch. Not persisted: recording always resumes after a
/// restart so the user can't accidentally leave the shelf muted forever.
static PAUSED: AtomicBool = AtomicBool::new(false);

pub fn is_paused() -> bool {
    PAUSED.load(Ordering::SeqCst)
}

pub fn set_paused(paused: bool) {
    PAUSED.store(paused, Ordering::SeqCst);
}

// ---------------------------------------------------------------------------
// Selection-borrow suppression (G91)
//
// The hotkey selection path synthesises copy, which briefly overwrites the
// clipboard with the selected text, then restores the original clipboard. The
// one-second poll below could otherwise catch the intermediate or restored
// content and record it as a fresh shelf entry (the duplicate-item root cause).
// A guard suppresses recording for the whole borrow plus a tail window that
// covers at least one later poll, while the loop realigns its rolling baseline
// to the restored content so nothing is re-recorded afterwards.
// ---------------------------------------------------------------------------

/// How long suppression stays active after the guard drops (the restore is
/// already complete). Longer than the one-second poll interval guarantees at
/// least one poll lands after the restore, letting the baseline realign.
const SELECTION_SUPPRESS_TAIL: Duration = Duration::from_millis(1500);

static SELECTION_SUPPRESS_UNTIL: Mutex<Option<Instant>> = Mutex::new(None);

/// RAII guard that suppresses clipboard recording for one selection
/// borrow/restore cycle.
pub struct SelectionSuppress {
    _private: (),
}

impl SelectionSuppress {
    pub fn engage() -> Self {
        if let Ok(mut until) = SELECTION_SUPPRESS_UNTIL.lock() {
            // Cover the whole borrow immediately; the real tail is set on drop.
            *until = Some(Instant::now() + Duration::from_secs(2));
        }
        SelectionSuppress { _private: () }
    }
}

impl Drop for SelectionSuppress {
    fn drop(&mut self) {
        if let Ok(mut until) = SELECTION_SUPPRESS_UNTIL.lock() {
            *until = Some(Instant::now() + SELECTION_SUPPRESS_TAIL);
        }
    }
}

fn is_selection_suppressed(now: Instant) -> bool {
    if let Ok(until) = SELECTION_SUPPRESS_UNTIL.lock() {
        matches!(*until, Some(deadline) if now < deadline)
    } else {
        false
    }
}

fn fingerprint(bytes: &[u8]) -> u64 {
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    hasher.finish()
}

/// Fingerprints of images the app itself just wrote to the clipboard, paired
/// with the marking instant. The watch loop skips these so a capture is not
/// recorded twice: once by the capture path, once by the clipboard poll.
static SELF_IMAGE_FPS: Mutex<VecDeque<(u64, Instant)>> = Mutex::new(VecDeque::new());

/// The watcher polls once a second; a few seconds comfortably covers the next
/// poll after the app writes the image, while keeping the queue short.
const SELF_SUPPRESS_WINDOW: Duration = Duration::from_secs(5);

/// Remember that the app itself just put these raw image pixels on the
/// clipboard. The bytes must be the same RGBA buffer handed to the clipboard
/// (and therefore the same bytes `get_image` returns) so the fingerprints match.
pub fn mark_self_image(bytes: &[u8]) {
    let fp = fingerprint(bytes);
    let now = Instant::now();
    if let Ok(mut queue) = SELF_IMAGE_FPS.lock() {
        while let Some((_, marked_at)) = queue.front()
            && now.duration_since(*marked_at) > SELF_SUPPRESS_WINDOW
        {
            queue.pop_front();
        }
        queue.push_back((fp, now));
    }
}

/// Return true when this fingerprint was written by the app itself rather than
/// copied externally. One match is consumed so a later genuine copy of the same
/// image is not suppressed forever.
fn take_self_image(fp: u64) -> bool {
    let now = Instant::now();
    if let Ok(mut queue) = SELF_IMAGE_FPS.lock() {
        while let Some((_, marked_at)) = queue.front()
            && now.duration_since(*marked_at) > SELF_SUPPRESS_WINDOW
        {
            queue.pop_front();
        }
        if let Some(position) = queue.iter().position(|(candidate, _)| *candidate == fp) {
            queue.remove(position);
            return true;
        }
    }
    false
}

/// Fingerprints of text the app itself just wrote to the clipboard (e.g. the
/// user clicking a shelf card to re-copy it). The watch loop skips these so
/// re-copying inside the shelf does not add the same content again.
static SELF_TEXT_FPS: Mutex<VecDeque<(u64, Instant)>> = Mutex::new(VecDeque::new());

/// Remember that the app itself just put this string on the clipboard.
pub fn mark_self_text(text: &str) {
    let fp = fingerprint(text.as_bytes());
    let now = Instant::now();
    if let Ok(mut queue) = SELF_TEXT_FPS.lock() {
        while let Some((_, marked_at)) = queue.front()
            && now.duration_since(*marked_at) > SELF_SUPPRESS_WINDOW
        {
            queue.pop_front();
        }
        queue.push_back((fp, now));
    }
}

/// Consumable check mirroring [`take_self_image`], but for text.
fn take_self_text(fp: u64) -> bool {
    let now = Instant::now();
    if let Ok(mut queue) = SELF_TEXT_FPS.lock() {
        while let Some((_, marked_at)) = queue.front()
            && now.duration_since(*marked_at) > SELF_SUPPRESS_WINDOW
        {
            queue.pop_front();
        }
        if let Some(position) = queue.iter().position(|(candidate, _)| *candidate == fp) {
            queue.remove(position);
            return true;
        }
    }
    false
}

fn frontmost_name() -> Option<String> {
    active_win_pos_rs::get_active_window()
        .ok()
        .map(|window| window.app_name)
}

/// Whether a copy from the current frontmost app should be skipped. Pausing
/// blocks everything; otherwise the built-in list and the user's custom names
/// are matched case-insensitively as substrings. The system clipboard itself is
/// never touched, so copy/paste keeps working normally.
fn should_skip(app: &AppHandle) -> bool {
    if is_paused() {
        return true;
    }
    let Some(name) = frontmost_name() else {
        return false;
    };
    let lowered = name.to_lowercase();
    let builtin = IGNORED_APPS.iter().any(|needle| lowered.contains(needle));
    let custom = crate::config::load(app).ignored_apps.iter().any(|entry| {
        let needle = entry.trim().to_lowercase();
        !needle.is_empty() && lowered.contains(&needle)
    });
    builtin || custom
}

fn encode_png(image: arboard::ImageData) -> Option<Vec<u8>> {
    let rgba = image::RgbaImage::from_raw(
        image.width as u32,
        image.height as u32,
        image.bytes.to_vec(),
    )?;
    let mut buffer = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(rgba)
        .write_to(&mut buffer, image::ImageFormat::Png)
        .ok()?;
    Some(buffer.into_inner())
}

struct WatchState {
    running: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

/// Background watcher that polls the system clipboard once a second.
#[derive(Default)]
pub struct ClipboardWatcher(Mutex<WatchState>);

impl Default for WatchState {
    fn default() -> Self {
        Self {
            running: Arc::new(AtomicBool::new(false)),
            handle: None,
        }
    }
}

impl ClipboardWatcher {
    pub fn start(&self, app: AppHandle) -> Result<(), String> {
        let mut state = self.0.lock().map_err(|_| "lock poisoned".to_string())?;
        if state.handle.is_some() {
            return Ok(());
        }

        let running = Arc::new(AtomicBool::new(true));
        let thread_running = running.clone();
        let handle = thread::Builder::new()
            .name("clipboard-watch".to_string())
            .spawn(move || watch_loop(app, thread_running))
            .map_err(|error| error.to_string())?;

        state.running = running;
        state.handle = Some(handle);
        Ok(())
    }

    pub fn stop(&self) -> Result<(), String> {
        let mut state = self.0.lock().map_err(|_| "lock poisoned".to_string())?;
        state.running.store(false, Ordering::SeqCst);
        if let Some(handle) = state.handle.take() {
            let _ = handle.join();
        }
        Ok(())
    }

    pub fn is_running(&self) -> bool {
        self.0
            .lock()
            .map(|state| state.handle.is_some())
            .unwrap_or(false)
    }
}

fn watch_loop(app: AppHandle, running: Arc<AtomicBool>) {
    let Ok(mut clipboard) = Clipboard::new() else {
        return;
    };
    let mut last_fingerprint: Option<u64> = None;

    while running.load(Ordering::SeqCst) {
        thread::sleep(Duration::from_millis(1000));

        // While a selection borrow/restore is in flight, never record. Realign
        // the rolling baseline to the current clipboard so the restored content
        // is not treated as a new entry once suppression ends.
        if is_selection_suppressed(Instant::now()) {
            if let Ok(text) = clipboard.get_text() {
                last_fingerprint = Some(fingerprint(text.as_bytes()));
            } else if let Ok(image) = clipboard.get_image() {
                last_fingerprint = Some(fingerprint(&image.bytes));
            }
            continue;
        }

        // Plain text first; when it is not text, try an image. Both paths
        // dedupe through the rolling fingerprint.
        if let Ok(text) = clipboard.get_text() {
            let current = fingerprint(text.as_bytes());
            if last_fingerprint != Some(current) {
                last_fingerprint = Some(current);
                // Skip text the app itself just wrote (e.g. re-copy from the
                // shelf) so the same content is not recorded again.
                if !take_self_text(current) && !should_skip(&app) {
                    let _ = crate::store::insert_text(&app, text, frontmost_name());
                }
            }
            continue;
        }

        if let Ok(image) = clipboard.get_image() {
            let current = fingerprint(&image.bytes);
            if last_fingerprint != Some(current) {
                last_fingerprint = Some(current);
                // Skip images the app itself just placed on the clipboard so a
                // capture is not recorded a second time.
                if !take_self_image(current)
                    && !should_skip(&app)
                    && let Some(png) = encode_png(image)
                {
                    let _ = crate::store::insert_image(&app, png, frontmost_name());
                }
            }
        }
    }
}

/// Current clipboard content prepared for direct pinning, without taking a
/// screenshot first. Images come back as PNG with logical dimensions; text is
/// returned as-is and rendered by the frontend.
#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum ClipboardPinContent {
    Image {
        png: Vec<u8>,
        width: f64,
        height: f64,
    },
    Text {
        text: String,
    },
    Empty,
}

/// Read the current clipboard for one-click pinning.
#[tauri::command]
pub fn read_clipboard_for_pin() -> Result<ClipboardPinContent, String> {
    let mut clipboard = Clipboard::new().map_err(|e| e.to_string())?;

    if let Ok(text) = clipboard.get_text()
        && !text.is_empty()
    {
        return Ok(ClipboardPinContent::Text { text });
    }

    if let Ok(image) = clipboard.get_image() {
        let (pixel_width, pixel_height) = (image.width, image.height);
        let scale = xcap::Monitor::all()
            .ok()
            .and_then(|monitors| {
                monitors
                    .iter()
                    .find(|monitor| monitor.is_primary().unwrap_or(false))
                    .and_then(|monitor| monitor.scale_factor().ok())
                    .map(|scale| scale as f64)
            })
            .unwrap_or(1.0)
            .max(1.0);

        if let Some(png) = encode_png(image) {
            return Ok(ClipboardPinContent::Image {
                png,
                width: pixel_width as f64 / scale,
                height: pixel_height as f64 / scale,
            });
        }
    }

    Ok(ClipboardPinContent::Empty)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn selection_suppress_lifecycle() {
        // Start from a clean global state.
        if let Ok(mut until) = SELECTION_SUPPRESS_UNTIL.lock() {
            *until = None;
        }
        assert!(!is_selection_suppressed(Instant::now()));

        // Recording is suppressed for the whole borrow.
        let guard = SelectionSuppress::engage();
        assert!(is_selection_suppressed(Instant::now()));

        // The tail window keeps suppression active immediately after drop.
        drop(guard);
        assert!(is_selection_suppressed(Instant::now()));

        // Once the tail window passes, suppression clears.
        let later = Instant::now() + SELECTION_SUPPRESS_TAIL + Duration::from_millis(20);
        assert!(!is_selection_suppressed(later));
    }
}
