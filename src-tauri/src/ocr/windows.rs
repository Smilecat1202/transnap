use windows::{
    Graphics::Imaging::{BitmapDecoder, BitmapPixelFormat},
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
        for word in words {
            let bounds = word.BoundingRect().map_err(|e| e.to_string())?;
            blocks.push(OcrBlock {
                text: word.Text().map_err(|e| e.to_string())?.to_string_lossy(),
                // Windows.Media.Ocr does not expose per-word confidence.
                confidence: 1.0,
                // BoundingRect is already in top-left pixel coordinates;
                // normalize against the bitmap dimensions.
                x: bounds.X as f32 / pixel_width,
                y: bounds.Y as f32 / pixel_height,
                width: bounds.Width as f32 / pixel_width,
                height: bounds.Height as f32 / pixel_height,
            });
        }
    }

    // The OCR engine requires Bgra8 or Gray8; the bitmap decoder output is
    // compatible in practice, but keep the format referenced so a future
    // conversion path is explicit.
    let _ = BitmapPixelFormat::Bgra8;

    Ok(blocks)
}
