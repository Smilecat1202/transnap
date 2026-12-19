//! Native on-device OCR.
//!
//! macOS uses the Vision framework (`VNRecognizeTextRequest`), which runs
//! fully offline and ships with the OS. No model download is required.

use serde::Serialize;

#[cfg(target_os = "macos")]
mod macos;

#[cfg(target_os = "windows")]
mod windows;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OcrBlock {
    pub text: String,
    pub confidence: f32,
    /// Bounding box in normalized image coordinates [0, 1] with a top-left
    /// origin, ready to be consumed directly by the webview.
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

/// Recognize text inside an encoded PNG image and return text blocks with
/// their bounding boxes.
#[cfg(target_os = "macos")]
pub fn recognize_text_png(png: &[u8]) -> Result<Vec<OcrBlock>, String> {
    macos::recognize_text_png(png)
}

/// Recognize text inside an encoded PNG image and return text blocks with
/// their bounding boxes.
#[cfg(target_os = "windows")]
pub fn recognize_text_png(png: &[u8]) -> Result<Vec<OcrBlock>, String> {
    windows::recognize_text_png(png)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::recognize_text_png;
    use std::fs;

    #[test]
    fn recognizes_mixed_english_and_chinese() {
        let png = fs::read("tests/fixtures/ocr_test.png").expect("test image must exist");
        let blocks = recognize_text_png(&png).expect("ocr should succeed");

        assert!(!blocks.is_empty(), "should return at least one block");
        let joined = blocks
            .iter()
            .map(|block| block.text.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        println!("recognized blocks:\n{joined}");

        // Normalize whitespace and middle-dot variants, which OCR engines are
        // allowed to render differently; the recognized characters themselves
        // must still match every line of the fixture.
        let normalize = |text: &str| {
            text.chars()
                .filter(|character| !character.is_whitespace())
                .map(|character| {
                    if matches!(character, '\u{00b7}' | '\u{2022}' | '\u{30fb}') {
                        '\u{00b7}'
                    } else {
                        character
                    }
                })
                .collect::<String>()
        };
        let joined_normalized = normalize(&joined);

        for expected in [
            "Transnap 截屏翻译工具",
            "Snapshot, recognize and translate in one shortcut.",
            "支持中英文混合识别 Mixed Chinese & English 12345",
            "The quick brown fox jumps over the lazy dog.",
            "开源 MIT License · macOS / Windows 双端支持",
            "准确率测试 Accuracy: 99.3% （简体中文）",
        ] {
            assert!(
                joined_normalized.contains(&normalize(expected)),
                "missing expected text: {expected}\ngot:\n{joined}"
            );
        }

        // Bounding boxes must be within normalized bounds and carry confidence.
        for block in &blocks {
            assert!(block.confidence > 0.0 && block.confidence <= 1.0);
            assert!(block.x >= 0.0 && block.x + block.width <= 1.0001);
            assert!(block.y >= 0.0 && block.y + block.height <= 1.0001);
        }
    }

    /// OCR must run successfully on a worker thread. The `recognize_text`
    /// command offloads Vision through `spawn_blocking` precisely because a
    /// synchronous command runs on the main thread and would freeze (or
    /// deadlock with) the UI. This pins that contract: the function and its
    /// data are `Send`, and recognition succeeds off the main thread.
    #[test]
    fn ocr_runs_successfully_on_worker_thread() {
        let main_thread = std::thread::current().id();
        let handle = std::thread::spawn(move || {
            assert_ne!(std::thread::current().id(), main_thread);
            let png = fs::read("tests/fixtures/ocr_test.png").expect("test image");
            let blocks = recognize_text_png(&png).expect("ocr on worker thread");
            assert!(!blocks.is_empty());
        });
        handle.join().expect("worker thread panicked");
    }
}
