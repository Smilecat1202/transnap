use windows::{
    Graphics::Imaging::BitmapDecoder,
    Media::Ocr::OcrEngine,
    Storage::Streams::{DataWriter, InMemoryRandomAccessStream},
};

use super::OcrBlock;

/// Recognize text inside an encoded PNG using Windows.Media.Ocr.
///
/// The engine ships with Windows; recognition languages beyond the system
/// display language require the corresponding OCR language pack to be
/// installed in Windows settings (a system-level pack, never bundled here).
pub fn recognize_text_png(png: &[u8]) -> Result<Vec<OcrBlock>, String> {
    // Load the PNG bytes into an in-memory random access stream.
    let stream = InMemoryRandomAccessStream::new().map_err(|e| e.to_string())?;
    let output_stream = stream.GetOutputStreamAt(0).map_err(|e| e.to_string())?;
    let writer = DataWriter::CreateDataWriter(&output_stream).map_err(|e| e.to_string())?;
    writer.WriteBytes(png).map_err(|e| e.to_string())?;
    writer
        .StoreAsync()
        .map_err(|e| e.to_string())?
        .join()
        .map_err(|e| e.to_string())?;
    writer
        .FlushAsync()
        .map_err(|e| e.to_string())?
        .join()
        .map_err(|e| e.to_string())?;
    stream.Seek(0).map_err(|e| e.to_string())?;

    // Decode the stream into a software bitmap.
    let decoder = BitmapDecoder::CreateAsync(&stream)
        .map_err(|e| e.to_string())?
        .join()
        .map_err(|e| e.to_string())?;
    let bitmap = decoder
        .GetSoftwareBitmapAsync()
        .map_err(|e| e.to_string())?
        .join()
        .map_err(|e| e.to_string())?;

    let engine = OcrEngine::TryCreateFromUserProfileLanguages().map_err(|e| e.to_string())?;
    let result = engine
        .RecognizeAsync(&bitmap)
        .map_err(|e| e.to_string())?
        .join()
        .map_err(|e| e.to_string())?;

    let pixel_width = bitmap.PixelWidth().map_err(|e| e.to_string())? as f32;
    let pixel_height = bitmap.PixelHeight().map_err(|e| e.to_string())? as f32;

    let mut blocks = Vec::new();
    let lines = result.Lines().map_err(|e| e.to_string())?;
    for line in lines {
        let words = line.Words().map_err(|e| e.to_string())?;

        // Merge the line's words into one line-level block, matching the macOS
        // Vision granularity where each observation is a whole line. Windows
        // splits CJK text into one word per character.
        let mut line_text = String::new();
        let mut min_x = f32::MAX;
        let mut min_y = f32::MAX;
        let mut max_x = f32::MIN;
        let mut max_y = f32::MIN;
        let mut prev_right: Option<f32> = None;

        for word in words {
            let bounds = word.BoundingRect().map_err(|e| e.to_string())?;
            let text = word.Text().map_err(|e| e.to_string())?.to_string_lossy();

            // Insert a space only when adjacent boxes have a visible gap (a Latin
            // word boundary). CJK glyphs sit nearly flush and are concatenated.
            if let Some(prev) = prev_right {
                if bounds.X - prev > bounds.Height * 0.3 {
                    line_text.push(' ');
                }
            }
            line_text.push_str(&text);
            prev_right = Some(bounds.X + bounds.Width);

            min_x = min_x.min(bounds.X);
            min_y = min_y.min(bounds.Y);
            max_x = max_x.max(bounds.X + bounds.Width);
            max_y = max_y.max(bounds.Y + bounds.Height);
        }

        if !line_text.is_empty() {
            blocks.push(OcrBlock {
                text: line_text,
                // Windows.Media.Ocr does not expose per-word confidence.
                confidence: 1.0,
                // BoundingRect is already in top-left pixel coordinates;
                // normalize against the bitmap dimensions.
                x: min_x / pixel_width,
                y: min_y / pixel_height,
                width: (max_x - min_x) / pixel_width,
                height: (max_y - min_y) / pixel_height,
            });
        }
    }

    Ok(blocks)
}
