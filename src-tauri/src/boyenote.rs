//! Boyenote (拨叶笔记) local integration.
//!
//! Transnap reuses the loopback `clipper` HTTP service already built into the
//! Boyenote desktop app, so no Boyenote change is required. The service binds
//! 127.0.0.1 only and authenticates every write with a Bearer token that the
//! user copies once from Boyenote Settings (the same pairing model used by its
//! browser extension). The token is sealed in Transnap's existing encrypted
//! vault, never stored in plain text.
//!
//! Flow: detect the running port (launch Boyenote when needed) -> POST /clip
//! with title, Markdown, tags and an optional base64 image.

use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde::Serialize;
use tauri::AppHandle;

const BUNDLE_ID: &str = "com.cloudnote.app";
const PORT_START: u16 = 27891;
const PORT_END: u16 = 27900;
/// Vault key under which the Boyenote clipper Bearer token is sealed. The vault
/// is a generic encrypted map, so a dedicated id keeps this entry distinct
/// from provider API keys.
const TOKEN_VAULT_KEY: &str = "boyenote-clipper-token";
/// Tag applied to every saved note so the source is visible inside Boyenote.
const SOURCE_TAG: &str = "Transnap";

#[derive(Serialize)]
struct ClipImage {
    filename: String,
    #[serde(rename = "contentType")]
    content_type: String,
    #[serde(rename = "dataBase64")]
    data_base64: String,
}

#[derive(Serialize)]
struct ClipRequest {
    title: String,
    #[serde(rename = "siteName")]
    site_name: String,
    tags: Vec<String>,
    markdown: String,
    #[serde(rename = "targetFolder", skip_serializing_if = "Option::is_none")]
    target_folder: Option<String>,
    images: Vec<ClipImage>,
}

/// Build an HTTP client. The ring CryptoProvider is installed once at startup;
/// the call here is idempotent and harmless if it already ran.
fn build_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    // ring lacks post-quantum support, which this tool does not need.
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|error| error.to_string())
}

/// Whether the Boyenote desktop app is installed.
fn app_installed() -> bool {
    #[cfg(target_os = "macos")]
    {
        let candidates = [
            "/Applications/拨叶笔记.app".to_string(),
            format!(
                "{}/Applications/拨叶笔记.app",
                std::env::var("HOME").unwrap_or_default()
            ),
        ];
        candidates
            .iter()
            .any(|path| std::path::Path::new(path).is_dir())
    }
    #[cfg(target_os = "windows")]
    {
        // Boyenote has no fixed install path; rely on the protocol handler
        // registration. Detection is refined during Windows device testing.
        std::path::Path::new("C:/Program Files/拨叶笔记").is_dir()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        false
    }
}

/// Launch Boyenote without bringing a console window or blocking.
fn launch_app() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-b")
            .arg(BUNDLE_ID)
            .output()
            .map_err(|error| format!("无法启动拨叶笔记：{error}"))?;
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        // Launch via the registered bundle; resolved path is confirmed on device.
        std::process::Command::new("cmd")
            .args([
                "/C",
                "start",
                "",
                "explorer.exe",
                &format!("shell:AppsFolder\\{BUNDLE_ID}"),
            ])
            .spawn()
            .map_err(|error| format!("无法启动拨叶笔记：{error}"))?;
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Err("当前平台暂不支持拨叶集成".to_string())
    }
}

/// Probe one port with the unauthenticated `/ping` endpoint.
async fn ping_port(port: u16) -> bool {
    let Ok(client) = build_client(2) else {
        return false;
    };
    matches!(
        client.get(format!("http://127.0.0.1:{port}/ping")).send().await,
        Ok(response) if response.status().is_success()
    )
}

/// Check whether the pairing token is accepted on a port that is already
/// known to be listening.
///
/// - `Some(true)`: the token authenticates (any status other than 401,
///   including 409 "vault not open", which still proves the token is valid).
/// - `Some(false)`: the service rejected the token (401).
/// - `None`: the request could not be completed at all.
async fn token_accepted(port: u16, token: &str) -> Option<bool> {
    let client = build_client(3).ok()?;
    let response = client
        .get(format!("http://127.0.0.1:{port}/folders"))
        .bearer_auth(token)
        .send()
        .await
        .ok()?;
    Some(response.status() != reqwest::StatusCode::UNAUTHORIZED)
}

/// Find the port Boyenote's clipper service is listening on, if any.
async fn find_port() -> Option<u16> {
    for port in PORT_START..=PORT_END {
        if ping_port(port).await {
            return Some(port);
        }
    }
    None
}

/// Find the first listening port whose pairing token is accepted. When several
/// Boyenote instances run at once (e.g. release and dev), this skips the ones
/// that reject the token instead of blindly trusting the lowest port number.
async fn find_authorized_port(token: &str) -> Option<u16> {
    for port in PORT_START..=PORT_END {
        if ping_port(port).await && matches!(token_accepted(port, token).await, Some(true)) {
            return Some(port);
        }
    }
    None
}

/// Resolve a clipper port that accepts the pairing token, launching Boyenote
/// and waiting for it when nothing is running. When an instance is already up
/// but rejects the token, report a re-pairing error rather than launching a
/// duplicate.
async fn ensure_authorized_port(token: &str) -> Result<u16, String> {
    if let Some(port) = find_authorized_port(token).await {
        return Ok(port);
    }
    if find_port().await.is_some() {
        return Err("令牌不正确，请重新配对".to_string());
    }
    if !app_installed() {
        return Err("未安装拨叶笔记".to_string());
    }
    launch_app()?;
    // The service starts during Boyenote setup; poll for up to ~20 seconds.
    for _ in 0..20 {
        tokio::time::sleep(Duration::from_secs(1)).await;
        if let Some(port) = find_authorized_port(token).await {
            return Ok(port);
        }
    }
    Err("拨叶笔记已启动，但剪藏服务未就绪，请稍后重试".to_string())
}

/// Read the sealed pairing token (empty when not paired).
fn load_token(app: &AppHandle) -> String {
    crate::secrets::load_api_key(app, TOKEN_VAULT_KEY)
}

fn content_type_for(file_name: &str) -> &'static str {
    let lower = file_name.to_lowercase();
    if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".gif") {
        "image/gif"
    } else {
        "image/png"
    }
}

/// Ensure the body carries one `clip-img:N` token per image so Boyenote can
/// swap in the saved image link. Tokens already present are left untouched, and
/// a non-empty body is separated from the images with a blank line.
///
/// Each token is emitted inside Markdown image syntax `![](clip-img:N)`. Boyenote
/// replaces the token with the library-relative path, so the note renders the
/// picture inline; a bare token would collapse to a plain-text path.
fn ensure_image_tokens(mut markdown: String, image_count: usize) -> String {
    for index in 0..image_count {
        let token = format!("clip-img:{index:04}");
        if !markdown.contains(&token) {
            if !markdown.trim().is_empty() {
                markdown.push_str("\n\n");
            }
            markdown.push_str(&format!("![]({token})"));
        }
    }
    markdown
}

/// Snapshot of the integration state for the UI.
#[tauri::command]
pub async fn boyenote_status(app: AppHandle) -> serde_json::Value {
    let installed = app_installed();
    let port = find_port().await;
    serde_json::json!({
        "installed": installed,
        "running": port.is_some(),
        "port": port,
        "paired": !load_token(&app).is_empty(),
    })
}

/// Persist the Bearer token copied from Boyenote Settings. An empty value
/// clears the pairing.
#[tauri::command]
pub fn boyenote_save_token(app: AppHandle, token: String) -> Result<(), String> {
    crate::secrets::save_api_key(&app, TOKEN_VAULT_KEY, token.trim())
}

/// List the folders in the currently open Boyenote vault so the user can pick
/// a clip destination. Requires a running, paired Boyenote.
#[tauri::command]
pub async fn boyenote_folders(app: AppHandle) -> Result<serde_json::Value, String> {
    let token = load_token(&app);
    if token.is_empty() {
        return Err("尚未配对拨叶笔记，请先在设置中粘贴令牌".to_string());
    }
    let port = ensure_authorized_port(&token).await?;
    let client = build_client(15)?;
    let response = client
        .get(format!("http://127.0.0.1:{port}/folders"))
        .bearer_auth(token)
        .send()
        .await
        .map_err(|error| format!("获取文件夹失败：{error}"))?;
    let status = response.status();
    let payload: serde_json::Value = response
        .json()
        .await
        .map_err(|error| format!("解析拨叶响应失败：{error}"))?;
    if !status.is_success() || payload.get("ok").and_then(|value| value.as_bool()) != Some(true) {
        let message = payload
            .get("error")
            .and_then(|value| value.as_str())
            .unwrap_or("获取文件夹失败");
        return Err(message.to_string());
    }
    Ok(payload)
}

/// Save a Transnap result as a Boyenote note.
///
/// `image_path` is an absolute path to the captured image; text-only results
/// pass `None`. `markdown` is assembled by the frontend (source text and
/// translation), and extra tags are merged with the source tag.
#[tauri::command]
pub async fn save_to_boyenote(
    app: AppHandle,
    title: String,
    markdown: String,
    tags: Option<Vec<String>>,
    image_path: Option<String>,
    png: Option<Vec<u8>>,
) -> Result<serde_json::Value, String> {
    let token = load_token(&app);
    if token.is_empty() {
        return Err("尚未配对拨叶笔记，请先在设置中粘贴令牌".to_string());
    }
    let port = ensure_authorized_port(&token).await?;

    let mut images = Vec::new();
    // In-memory capture bytes take precedence; otherwise read a saved path.
    let image_source: Option<(Vec<u8>, String)> = if let Some(bytes) = png {
        Some((bytes, "transnap.png".to_string()))
    } else if let Some(path) = image_path {
        let bytes = std::fs::read(&path).map_err(|error| format!("读取截图失败：{error}"))?;
        let file_name = std::path::Path::new(&path)
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| "transnap.png".to_string());
        Some((bytes, file_name))
    } else {
        None
    };
    if let Some((bytes, file_name)) = image_source {
        images.push(ClipImage {
            content_type: content_type_for(&file_name).to_string(),
            data_base64: STANDARD.encode(&bytes),
            filename: file_name,
        });
    }

    let mut all_tags = vec![SOURCE_TAG.to_string()];
    if let Some(extra) = tags {
        for tag in extra {
            let trimmed = tag.trim();
            if !trimmed.is_empty() && !all_tags.iter().any(|existing| existing == trimmed) {
                all_tags.push(trimmed.to_string());
            }
        }
    }

    // Boyenote swaps each `clip-img:N` token in the body for the saved image
    // link. The frontend does not emit these tokens, so ensure one per image;
    // otherwise the picture is stored under `_assets` but never referenced and
    // the note shows text only.
    let markdown = ensure_image_tokens(markdown, images.len());

    let settings = crate::config::load(&app);
    let target_folder = settings.boyenote_target_folder.clone();

    let body = ClipRequest {
        title: title.trim().to_string(),
        site_name: "Transnap".to_string(),
        tags: all_tags,
        markdown,
        target_folder,
        images,
    };

    let client = build_client(60)?;
    let response = client
        .post(format!("http://127.0.0.1:{port}/clip"))
        .bearer_auth(token)
        .json(&body)
        .send()
        .await
        .map_err(|error| format!("提交拨叶失败：{error}"))?;

    let status = response.status();
    let payload: serde_json::Value = response
        .json()
        .await
        .map_err(|error| format!("解析拨叶响应失败：{error}"))?;
    if !status.is_success() || payload.get("ok").and_then(|value| value.as_bool()) != Some(true) {
        let message = payload
            .get("error")
            .and_then(|value| value.as_str())
            .unwrap_or("拨叶保存失败");
        return Err(message.to_string());
    }
    Ok(payload)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn content_type_maps_by_extension() {
        assert_eq!(content_type_for("shot.PNG"), "image/png");
        assert_eq!(content_type_for("shot.jpg"), "image/jpeg");
        assert_eq!(content_type_for("shot.jpeg"), "image/jpeg");
        assert_eq!(content_type_for("shot.webp"), "image/webp");
        assert_eq!(content_type_for("shot.gif"), "image/gif");
        assert_eq!(content_type_for("unknown"), "image/png");
    }

    #[test]
    fn image_tokens_appended_for_each_image() {
        // One image, non-empty body: the image is separated by a blank line and
        // emitted as Markdown image syntax so Boyenote renders it inline.
        assert_eq!(
            ensure_image_tokens("正文".to_string(), 1),
            "正文\n\n![](clip-img:0000)"
        );
        // Two images get zero-padded sequential tokens.
        assert_eq!(
            ensure_image_tokens(String::new(), 2),
            "![](clip-img:0000)\n\n![](clip-img:0001)"
        );
        // Pure image clip: empty body yields only the image token, no leftover
        // text and no leading blank line.
        assert_eq!(ensure_image_tokens(String::new(), 1), "![](clip-img:0000)");
    }

    #[test]
    fn existing_image_token_is_not_duplicated() {
        let body = "正文\n\n![](clip-img:0000)".to_string();
        assert_eq!(ensure_image_tokens(body.clone(), 1), body);
    }

    #[test]
    fn tags_dedupe_and_keep_source() {
        let mut all_tags = vec![SOURCE_TAG.to_string()];
        for tag in [
            Some(SOURCE_TAG),
            Some("工作"),
            Some(" 工作 "),
            Some(""),
            None,
        ] {
            if let Some(tag) = tag {
                let trimmed = tag.trim();
                if !trimmed.is_empty() && !all_tags.iter().any(|existing| existing == trimmed) {
                    all_tags.push(trimmed.to_string());
                }
            }
        }
        assert_eq!(all_tags, vec!["Transnap".to_string(), "工作".to_string()]);
    }
}
