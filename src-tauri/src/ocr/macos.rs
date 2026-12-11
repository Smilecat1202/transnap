use core::ffi::c_void;

use objc2::AnyThread;
use objc2_core_foundation::CGRect;
use objc2_foundation::{NSArray, NSData, NSDictionary, NSString};
use objc2_vision::{
    VNImageRequestHandler, VNRecognizeTextRequest, VNRequestTextRecognitionLevel,
};

use super::OcrBlock;

/// Recognition languages, in priority order. Revision 3 of the request
/// supports Chinese and English simultaneously, and automatic language
/// detection handles mixed scripts beyond this list.
const RECOGNITION_LANGUAGES: &[&str] = &["zh-Hans", "en-US"];

pub fn recognize_text_png(png: &[u8]) -> Result<Vec<OcrBlock>, String> {
    let data = unsafe {
        NSData::dataWithBytes_length(png.as_ptr() as *const c_void, png.len())
    };

    let handler = VNImageRequestHandler::initWithData_options(
        VNImageRequestHandler::alloc(),
        &data,
        &NSDictionary::new(),
    );

    let request = VNRecognizeTextRequest::new();
    request.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
    let languages = NSArray::from_retained_slice(
        &RECOGNITION_LANGUAGES
            .iter()
            .map(|code| NSString::from_str(code))
            .collect::<Vec<_>>(),
    );
    request.setRecognitionLanguages(&languages);
    request.setUsesLanguageCorrection(true);
    request.setAutomaticallyDetectsLanguage(true);

    let request_for_array = request.clone().into_super().into_super();
    let requests = NSArray::from_retained_slice(&[request_for_array]);
    handler
        .performRequests_error(&requests)
        .map_err(|error| error.localizedDescription().to_string())?;

    let mut blocks = Vec::new();
    unsafe {
        if let Some(observations) = request.results() {
            for observation in observations.iter() {
                let candidates = observation.topCandidates(1);
                let Some(candidate) = candidates.firstObject() else {
                    continue;
                };

                // Vision uses a bottom-left origin with an upward y axis.
                // Convert to a top-left origin to match webview layout.
                let box_rect: CGRect = observation.boundingBox();
                blocks.push(OcrBlock {
                    text: candidate.string().to_string(),
                    confidence: candidate.confidence(),
                    x: box_rect.origin.x as f32,
                    y: (1.0 - box_rect.origin.y - box_rect.size.height) as f32,
                    width: box_rect.size.width as f32,
                    height: box_rect.size.height as f32,
                });
            }
        }
    }

    Ok(blocks)
}
