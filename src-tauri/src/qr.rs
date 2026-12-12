//! QR code generation and decoding, fully offline. Generation renders the
//! `qrcode` module matrix through the existing `image` crate; decoding uses the
//! embedded `quirc` library via `quircs`.

use std::io::Cursor;

use image::{ImageFormat, Rgb, RgbImage};
use qrcode::{Color, QrCode};

/// Render `text` into a PNG QR code. `module_px` is the pixel size of each
/// module and `margin` the quiet-zone width in modules.
pub fn generate_qr_png(text: &str, module_px: u32, margin: u32) -> Result<Vec<u8>, String> {
    if text.is_empty() {
        return Err("内容不能为空".to_string());
    }
    let code = QrCode::new(text.as_bytes()).map_err(|error| error.to_string())?;
    let modules = code.width() as u32;
    let colors = code.to_colors();

    // Pixel size of the full square, quiet zone included.
    let span_modules = modules + margin * 2;
    let size_px = span_modules * module_px;
    let mut image = RgbImage::from_pixel(size_px, size_px, Rgb([255, 255, 255]));

    for row in 0..modules {
        for col in 0..modules {
            if colors[(row * modules + col) as usize] == Color::Dark {
                for dy in 0..module_px {
                    for dx in 0..module_px {
                        let px = (col + margin) * module_px + dx;
                        let py = (row + margin) * module_px + dy;
                        image.put_pixel(px, py, Rgb([0, 0, 0]));
                    }
                }
            }
        }
    }

    let mut bytes = Cursor::new(Vec::new());
    image
        .write_to(&mut bytes, ImageFormat::Png)
        .map_err(|error| error.to_string())?;
    Ok(bytes.into_inner())
}

/// Decode every QR code found in an encoded image (PNG/JPG/...), returning the
/// payload strings. An empty vector means no code was found.
pub fn decode_image_bytes(bytes: &[u8]) -> Result<Vec<String>, String> {
    let image = image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .or_else(|_| image::load_from_memory(bytes))
        .map_err(|error| error.to_string())?;
    let gray = image.into_luma8();

    let mut decoder = quircs::Quirc::default();
    let mut results = Vec::new();
    let codes = decoder.identify(gray.width() as usize, gray.height() as usize, &gray);

    for code in codes {
        let code = match code {
            Ok(code) => code,
            Err(_) => continue,
        };
        let data = match code.decode() {
            Ok(data) => data,
            Err(_) => continue,
        };
        // Payloads are usually UTF-8; fall back to lossy conversion rather than
        // dropping a code that uses a different encoding.
        let text = String::from_utf8(data.payload)
            .unwrap_or_else(|error| String::from_utf8_lossy(error.as_bytes()).into_owned());
        if !results.contains(&text) {
            results.push(text);
        }
    }
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::{decode_image_bytes, generate_qr_png};

    #[test]
    fn round_trips_text() {
        let png = generate_qr_png("https://transnap.app", 8, 4).expect("generate");
        let decoded = decode_image_bytes(&png).expect("decode");
        assert_eq!(decoded, vec!["https://transnap.app".to_string()]);
    }

    #[test]
    fn round_trips_chinese() {
        let png = generate_qr_png("纯文本粘贴 123", 10, 4).expect("generate");
        let decoded = decode_image_bytes(&png).expect("decode");
        assert_eq!(decoded, vec!["纯文本粘贴 123".to_string()]);
    }

    #[test]
    fn rejects_empty() {
        assert!(generate_qr_png("", 8, 4).is_err());
    }
}
