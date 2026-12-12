//! Offline image batch processing: format conversion, quality compression and
//! resizing, all through the bundled `image` crate. Output is written to a
//! timestamped folder under Pictures/Transnap so originals are never touched.

use std::io::Cursor;
use std::path::PathBuf;

use image::{DynamicImage, GenericImageView, ImageFormat};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchInput {
    pub name: String,
    pub bytes: Vec<u8>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchOptions {
    /// `"keep"`, `"png"`, `"jpeg"` or `"webp"`.
    pub format: String,
    /// 1..=100, applied to JPEG/WebP lossy encoding.
    pub quality: u8,
    /// `"none"`, `"percent"` or `"longest"`.
    pub resize_mode: String,
    /// Scale percentage for `percent` mode.
    pub percent: u32,
    /// Target longest-edge pixels for `longest` mode.
    pub longest_edge: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchItem {
    pub name: String,
    pub original_size: usize,
    pub output_size: usize,
    pub width: u32,
    pub height: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchSummary {
    pub output_dir: String,
    pub succeeded: Vec<BatchItem>,
    pub failed: Vec<(String, String)>,
}

fn extension_for(name: &str) -> String {
    name.rsplit('.')
        .next()
        .map(|part| part.to_lowercase())
        .unwrap_or_default()
}

fn format_from_extension(extension: &str) -> Option<ImageFormat> {
    ImageFormat::from_extension(extension)
}

/// Resize the image according to the chosen mode.
fn apply_resize(image: DynamicImage, options: &BatchOptions) -> DynamicImage {
    let (width, height) = image.dimensions();
    let (target_w, target_h) = match options.resize_mode.as_str() {
        "percent" => {
            let scale = options.percent.clamp(1, 500) as f32 / 100.0;
            (
                (width as f32 * scale).round().max(1.0) as u32,
                (height as f32 * scale).round().max(1.0) as u32,
            )
        }
        "longest" => {
            let target = options.longest_edge.clamp(1, 20000);
            let longest = width.max(height).max(1);
            let scale = target as f32 / longest as f32;
            if scale >= 1.0 {
                return image; // never upscale beyond the original
            }
            (
                (width as f32 * scale).round().max(1.0) as u32,
                (height as f32 * scale).round().max(1.0) as u32,
            )
        }
        _ => return image,
    };

    if (target_w, target_h) == (width, height) {
        return image;
    }
    image.resize_exact(target_w, target_h, image::imageops::FilterType::Lanczos3)
}

/// Encode the image to the requested format with the configured quality.
fn encode_image(image: DynamicImage, format: ImageFormat, quality: u8) -> Result<Vec<u8>, String> {
    let quality = quality.clamp(1, 100);
    let mut buffer = Cursor::new(Vec::new());

    match format {
        ImageFormat::Jpeg => {
            let rgb = image.to_rgb8();
            let encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buffer, quality);
            rgb.write_with_encoder(encoder)
                .map_err(|error| error.to_string())?;
        }
        ImageFormat::WebP => {
            // The bundled image encoder only supports lossless WebP (VP8L), which
            // still beats PNG on size. Lossy quality would require the libwebp
            // C library; the quality slider therefore applies to JPEG only.
            let rgba = image.to_rgba8();
            let encoder = image::codecs::webp::WebPEncoder::new_lossless(&mut buffer);
            let _ = quality;
            rgba.write_with_encoder(encoder)
                .map_err(|error| error.to_string())?;
        }
        _ => {
            image
                .write_to(&mut buffer, format)
                .map_err(|error| error.to_string())?;
        }
    }
    Ok(buffer.into_inner())
}

/// Process every input image and write the results into a timestamped folder.
pub fn process_batch(
    pictures_dir: PathBuf,
    inputs: Vec<BatchInput>,
    options: BatchOptions,
) -> Result<BatchSummary, String> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    let output_dir = pictures_dir.join("batch").join(format!("transnap-{stamp}"));
    std::fs::create_dir_all(&output_dir).map_err(|error| error.to_string())?;

    let mut summary = BatchSummary {
        output_dir: output_dir.to_string_lossy().to_string(),
        succeeded: Vec::new(),
        failed: Vec::new(),
    };

    for input in inputs {
        let result = (|| {
            let source_format = format_from_extension(&extension_for(&input.name));
            let target_format = match options.format.as_str() {
                "png" => ImageFormat::Png,
                "jpeg" => ImageFormat::Jpeg,
                "webp" => ImageFormat::WebP,
                _ => source_format.ok_or_else(|| "无法判断原格式".to_string())?,
            };

            let image = image::load_from_memory(&input.bytes).map_err(|error| error.to_string())?;
            let image = apply_resize(image, &options);
            let (width, height) = image.dimensions();
            let encoded = encode_image(image, target_format, options.quality)?;

            let stem = input.name.rsplit('.').nth(1).unwrap_or(&input.name);
            let extension = target_format
                .extensions_str()
                .first()
                .copied()
                .unwrap_or("img");
            let output_name = format!("{stem}-transnap.{extension}");
            let output_path = output_dir.join(&output_name);
            std::fs::write(&output_path, &encoded).map_err(|error| error.to_string())?;

            Ok(BatchItem {
                name: output_name,
                original_size: input.bytes.len(),
                output_size: encoded.len(),
                width,
                height,
            })
        })();

        match result {
            Ok(item) => summary.succeeded.push(item),
            Err(error) => summary.failed.push((input.name, error)),
        }
    }

    Ok(summary)
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use image::{GenericImageView, ImageFormat};

    use super::{BatchOptions, process_batch};

    fn png_bytes(width: u32, height: u32, color: [u8; 3]) -> Vec<u8> {
        let image = image::RgbImage::from_pixel(width, height, image::Rgb(color));
        let mut cursor = Cursor::new(Vec::new());
        image.write_to(&mut cursor, ImageFormat::Png).unwrap();
        cursor.into_inner()
    }

    fn options(format: &str, resize_mode: &str) -> BatchOptions {
        BatchOptions {
            format: format.to_string(),
            quality: 80,
            resize_mode: resize_mode.to_string(),
            percent: 50,
            longest_edge: 128,
        }
    }

    #[test]
    fn converts_and_resizes() {
        let dir = std::env::temp_dir().join(format!("transnap-test-{}", std::process::id()));
        let inputs = vec![super::BatchInput {
            name: "sample.png".to_string(),
            bytes: png_bytes(200, 100, [200, 30, 60]),
        }];
        let mut options = options("jpeg", "percent");
        options.percent = 50;

        let summary = process_batch(dir.clone(), inputs, options).expect("batch");
        assert_eq!(summary.succeeded.len(), 1);
        let item = &summary.succeeded[0];
        assert_eq!((item.width, item.height), (100, 50));
        assert!(item.name.ends_with(".jpg"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn every_format_writes_a_real_openable_file() {
        let dir = std::env::temp_dir().join(format!("transnap-fmt-{}", std::process::id()));

        for (format, expected_ext) in [("png", "png"), ("jpeg", "jpg"), ("webp", "webp")] {
            let inputs = vec![super::BatchInput {
                name: "pic.png".to_string(),
                bytes: png_bytes(160, 90, [40, 120, 200]),
            }];
            let summary =
                process_batch(dir.clone(), inputs, options(format, "none")).expect("batch");
            assert_eq!(summary.succeeded.len(), 1, "format {format}");
            let item = &summary.succeeded[0];
            assert!(item.name.ends_with(expected_ext), "name {}", item.name);

            // The written file must exist on disk and decode back to an image.
            let path = std::path::Path::new(&summary.output_dir).join(&item.name);
            let bytes = std::fs::read(&path).expect("output file exists");
            let reopened = image::load_from_memory(&bytes).expect("reopens");
            assert_eq!(reopened.dimensions(), (160, 90));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn longest_edge_shrinks_but_never_enlarges() {
        let dir = std::env::temp_dir().join(format!("transnap-long-{}", std::process::id()));

        // Large image: longest edge 400 should shrink to 128.
        let large = vec![super::BatchInput {
            name: "large.png".to_string(),
            bytes: png_bytes(400, 200, [10, 10, 10]),
        }];
        let summary = process_batch(dir.clone(), large, options("png", "longest")).expect("batch");
        let item = &summary.succeeded[0];
        assert_eq!((item.width, item.height), (128, 64));

        // Small image: longest edge 80 is already below the 128 target, so it
        // must keep its original size rather than being upscaled.
        let small = vec![super::BatchInput {
            name: "small.png".to_string(),
            bytes: png_bytes(80, 40, [250, 250, 250]),
        }];
        let summary = process_batch(dir.clone(), small, options("png", "longest")).expect("batch");
        let item = &summary.succeeded[0];
        assert_eq!((item.width, item.height), (80, 40));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
