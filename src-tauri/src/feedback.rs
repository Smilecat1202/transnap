//! In-app feedback submission to the Boyenote cloud feedback service.
//!
//! The form lives in Transnap's About page; this module posts it to the same
//! anonymous `/feedback` endpoint used by Boyenote itself. A `source` field
//! fixed to `transnap` lets the admin console separate these reports from
//! Boyenote feedback. No admin credential is embedded: the endpoint is public
//! and rate limited per device.
//!
//! Device id, platform and app version are collected automatically so the user
//! only fills the report itself.

use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager};

const FEEDBACK_URL: &str = "https://license.boyenote.com/feedback";
/// File holding a stable per-install device id, kept in the app config dir.
const DEVICE_ID_FILE: &str = "device-id";

#[derive(Serialize)]
struct FeedbackPayload {
    category: String,
    /// Always Transnap; the backend uses it to distinguish client apps.
    source: String,
    content: String,
    contact: String,
    #[serde(rename = "deviceId")]
    device_id: String,
    platform: String,
    #[serde(rename = "appVersion")]
    app_version: String,
}

/// Platform identifier matching the backend's platform whitelist.
fn current_platform() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "macos"
    }
    #[cfg(target_os = "windows")]
    {
        "windows"
    }
    #[cfg(target_os = "linux")]
    {
        "linux"
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        "unknown"
    }
}

/// Return the stable device id, generating and persisting it on first use. The
/// backend rate-limits feedback by this id, so it must stay stable across runs.
fn load_or_create_device_id(app: &AppHandle) -> Result<String, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let path = dir.join(DEVICE_ID_FILE);

    if let Ok(value) = std::fs::read_to_string(&path) {
        let trimmed = value.trim();
        if !trimmed.is_empty() {
            return Ok(trimmed.to_string());
        }
    }

    // 128 random bits rendered as 32 hex chars, well under the backend's 64 cap.
    let id = format!("{:032x}", rand::random::<u128>());
    std::fs::write(&path, &id).map_err(|error| error.to_string())?;
    Ok(id)
}

/// Build an HTTPS client. The ring CryptoProvider is installed once at startup;
/// the call here is idempotent and harmless if it already ran.
fn build_client() -> Result<reqwest::Client, String> {
    // ring lacks post-quantum support, which this tool does not need.
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|error| error.to_string())
}

/// Submit one feedback entry. `category` is normalized to the backend whitelist
/// (bug/suggest/other); empty content is rejected before any network call.
#[tauri::command]
pub async fn submit_feedback(
    app: AppHandle,
    category: String,
    content: String,
    contact: Option<String>,
) -> Result<serde_json::Value, String> {
    let trimmed_content = content.trim();
    if trimmed_content.is_empty() {
        return Err("反馈内容不能为空".to_string());
    }
    let normalized_category = match category.as_str() {
        "bug" | "suggest" | "other" => category,
        _ => "other".to_string(),
    };

    let device_id = load_or_create_device_id(&app)?;
    let payload = FeedbackPayload {
        category: normalized_category,
        source: "transnap".to_string(),
        content: trimmed_content.to_string(),
        contact: contact.unwrap_or_default().trim().to_string(),
        device_id,
        platform: current_platform().to_string(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
    };

    let client = build_client()?;
    let response = client
        .post(FEEDBACK_URL)
        .json(&payload)
        .send()
        .await
        .map_err(|error| {
            if error.is_timeout() || error.is_connect() {
                "网络连接失败，请检查网络后重试".to_string()
            } else {
                format!("提交失败：{error}")
            }
        })?;

    let status = response.status();
    let body: serde_json::Value = response.json().await.unwrap_or_default();
    if status.is_success() && body.get("ok").and_then(|value| value.as_bool()) == Some(true) {
        return Ok(body);
    }

    // The backend returns { ok:false, error:"..." } for validation and 429
    // rate-limit failures; surface that readable message directly.
    let error = body
        .get("error")
        .and_then(|value| value.as_str())
        .unwrap_or("提交失败，请稍后重试");
    Err(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn platform_uses_backend_whitelist_ids() {
        let platform = current_platform();
        assert!(["macos", "windows", "linux", "unknown"].contains(&platform));
    }
}
