use serde_json::Value;

use crate::config::AppSettings;
use crate::ocr::OcrBlock;

/// Translate every OCR text block through an OpenAI-compatible chat
/// completions endpoint. The returned vector always matches the input block
/// count; blocks the model omits fall back to the source text.
pub async fn translate_blocks(
    client: &reqwest::Client,
    blocks: &[OcrBlock],
    settings: &AppSettings,
) -> Result<Vec<String>, String> {
    if blocks.is_empty() {
        return Ok(Vec::new());
    }

    let target = language_display(&settings.target_language);
    let source_hint = if settings.source_language == "auto" {
        "detect the source language automatically".to_string()
    } else {
        format!(
            "the source language is {}",
            language_display(&settings.source_language)
        )
    };

    let style = style_directive(&settings.translation_style);
    let domain = domain_directive(&settings.translation_domain);
    let user_rules = settings.translation_instructions.trim();

    let mut system_prompt = format!(
        "You are a precise translation engine. {source_hint}. \
         The user sends a JSON array of objects each with an integer \"id\" and a string \"text\". \
         Translate every \"text\" into {target}, keeping the same id for each item. \
         {style} {domain} \
         Preserve numbers, punctuation, line breaks and proper nouns. \
         Respond with a single JSON array of objects with the same ids and translated text, \
         and nothing else. Do not add explanations or markdown."
    );
    if !user_rules.is_empty() {
        system_prompt.push_str(&format!(" Additional requirements: {user_rules}"));
    }

    let payload_items: Vec<Value> = blocks
        .iter()
        .enumerate()
        .map(|(id, block)| serde_json::json!({ "id": id, "text": block.text }))
        .collect();

    let body = serde_json::json!({
        "model": settings.provider.model,
        "temperature": settings.translation_temperature,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": Value::Array(payload_items).to_string() },
        ],
    });

    let url = crate::http_util::join_endpoint(&settings.provider.base_url, "chat/completions")?;
    let api_key = settings.provider.api_key.clone();

    // Retry transient gateway/network failures and normalize the final error.
    let response = crate::http_util::send_with_retry(|| {
        let mut request = client.post(url.clone());
        if !api_key.is_empty() {
            request = request.bearer_auth(&api_key);
        }
        request.json(&body)
    })
    .await?;

    let parsed: Value = response
        .json()
        .await
        .map_err(|error| format!("invalid response JSON: {error}"))?;

    let content = parsed
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .ok_or("response missing choices[0].message.content")?;

    let translations = parse_translation_array(content)?;

    // Map results back by id, defaulting to source text when an id is absent.
    let mut result: Vec<String> = blocks.iter().map(|block| block.text.clone()).collect();
    for item in translations {
        let Some(id) = item.get("id").and_then(Value::as_u64) else {
            continue;
        };
        let Some(text) = item.get("text").and_then(Value::as_str) else {
            continue;
        };
        if (id as usize) < result.len() {
            result[id as usize] = text.to_string();
        }
    }

    Ok(result)
}

/// Translate a single plain-text segment, used by hotkey selection and the
/// input-translation entry. Reuses the same provider, target language, style,
/// domain and temperature as the OCR path, but sends one string and returns one
/// string instead of an id-keyed array.
pub async fn translate_text(
    client: &reqwest::Client,
    text: &str,
    settings: &AppSettings,
) -> Result<String, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("没有可翻译的内容".to_string());
    }

    let target = language_display(&settings.target_language);
    let source_hint = if settings.source_language == "auto" {
        "detect the source language automatically".to_string()
    } else {
        format!(
            "the source language is {}",
            language_display(&settings.source_language)
        )
    };
    let style = style_directive(&settings.translation_style);
    let domain = domain_directive(&settings.translation_domain);
    let user_rules = settings.translation_instructions.trim();

    let mut system_prompt = format!(
        "You are a precise translation engine. {source_hint}. \
         Translate the user's text into {target}. \
         {style} {domain} \
         Preserve numbers, punctuation, line breaks and proper nouns. \
         Return only the translated text with no explanations, quotes or markdown."
    );
    if !user_rules.is_empty() {
        system_prompt.push_str(&format!(" Additional requirements: {user_rules}"));
    }

    let body = serde_json::json!({
        "model": settings.provider.model,
        "temperature": settings.translation_temperature,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": trimmed },
        ],
    });

    let url = crate::http_util::join_endpoint(&settings.provider.base_url, "chat/completions")?;
    let api_key = settings.provider.api_key.clone();

    let response = crate::http_util::send_with_retry(|| {
        let mut request = client.post(url.clone());
        if !api_key.is_empty() {
            request = request.bearer_auth(&api_key);
        }
        request.json(&body)
    })
    .await?;

    let parsed: Value = response
        .json()
        .await
        .map_err(|error| format!("invalid response JSON: {error}"))?;

    let content = parsed
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .ok_or("response missing choices[0].message.content")?;

    // The model is asked for plain text, but tolerate a stray code fence.
    Ok(strip_fence(content).unwrap_or_else(|| content.trim().to_string()))
}

/// Rewrite or explain a single plain-text segment for the selection action bar.
/// `mode` is `"polish"` (improve fluency while keeping meaning and language) or
/// `"explain"` (clarify the meaning, translating first when it is foreign).
pub async fn rewrite_text(
    client: &reqwest::Client,
    text: &str,
    mode: &str,
    settings: &AppSettings,
) -> Result<String, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("没有可处理的内容".to_string());
    }

    let system_prompt = match mode {
        "polish" => "You are a professional writing editor. Improve the user's text so it reads \
             more fluently and naturally while keeping the original meaning, language and tone. \
             Fix grammar and wording only. Return only the rewritten text with no explanations or markdown.",
        _ => "You are a helpful tutor. Explain the meaning of the user's text clearly and concisely \
             in the user's language. If the text is in a foreign language, first give an accurate \
             translation and then explain it. Return plain text with no markdown.",
    };

    let body = serde_json::json!({
        "model": settings.provider.model,
        "temperature": settings.translation_temperature,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": trimmed },
        ],
    });

    let url = crate::http_util::join_endpoint(&settings.provider.base_url, "chat/completions")?;
    let api_key = settings.provider.api_key.clone();

    let response = crate::http_util::send_with_retry(|| {
        let mut request = client.post(url.clone());
        if !api_key.is_empty() {
            request = request.bearer_auth(&api_key);
        }
        request.json(&body)
    })
    .await?;

    let parsed: Value = response
        .json()
        .await
        .map_err(|error| format!("invalid response JSON: {error}"))?;

    let content = parsed
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .ok_or("response missing choices[0].message.content")?;

    Ok(strip_fence(content).unwrap_or_else(|| content.trim().to_string()))
}

/// Parse the model's JSON array, tolerating surrounding prose or markdown
/// fences and extracting the first balanced array.
fn parse_translation_array(content: &str) -> Result<Vec<Value>, String> {
    let trimmed = content.trim();
    let candidates = [
        trimmed.to_string(),
        strip_fence(trimmed).unwrap_or_default(),
    ];

    for candidate in candidates {
        if let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&candidate) {
            return Ok(items);
        }
    }

    // Last resort: locate the outermost [...] span and parse it.
    let start = trimmed.find('[').ok_or("no JSON array in response")?;
    let end = trimmed.rfind(']').ok_or("unterminated JSON array")?;
    match serde_json::from_str::<Value>(&trimmed[start..=end]) {
        Ok(Value::Array(items)) => Ok(items),
        _ => Err("could not parse translated JSON array".to_string()),
    }
}

fn strip_fence(content: &str) -> Option<String> {
    let lines: Vec<&str> = content.lines().collect();
    if lines.first()?.trim().starts_with("```") {
        let inner: Vec<&str> = lines[1..]
            .iter()
            .take_while(|line| !line.trim().starts_with("```"))
            .copied()
            .collect();
        return Some(inner.join("\n"));
    }
    None
}

fn language_display(code: &str) -> String {
    crate::config::TARGET_LANGUAGES
        .iter()
        .find(|(candidate, _)| candidate == &code)
        .map(|(_, name)| name.to_string())
        .unwrap_or_else(|| code.to_string())
}

/// Map a style id to the matching instruction injected in the system prompt.
fn style_directive(id: &str) -> &'static str {
    match id {
        "faithful" => {
            "Translate literally and faithfully, staying close to the source wording even when the result is less idiomatic."
        }
        "formal" => "Use a formal, polished, written register suited to professional documents.",
        "casual" => "Use a relaxed, colloquial, spoken register.",
        // Default: natural, idiomatic fluency.
        _ => "Translate naturally and idiomatically, prioritizing fluency in the target language.",
    }
}

/// Map a subject domain id to terminology guidance. Unknown/general adds none.
fn domain_directive(id: &str) -> &'static str {
    match id {
        "it" => {
            "The content is information technology or software material; use standard technical terminology and keep code identifiers, APIs and product names intact."
        }
        "medical" => {
            "The content is medical or pharmaceutical material; use precise, standard clinical terminology."
        }
        "legal" => {
            "The content is legal or contractual material; use precise, formal legal terminology."
        }
        "finance" => {
            "The content is business or finance material; use standard financial and commercial terminology."
        }
        "subtitle" => {
            "The content is subtitles; keep lines concise and natural for on-screen reading."
        }
        "game" => {
            "The content is game localization; keep it engaging and consistent with an in-game tone."
        }
        _ => "",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_plain_json_array() {
        let content = r#"[{"id":0,"text":"你好"},{"id":1,"text":"世界"}]"#;
        let items = parse_translation_array(content).unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["text"], "你好");
    }

    #[test]
    fn parses_markdown_fenced_array() {
        let content = "```json\n[{\"id\":0,\"text\":\"hello\"}]\n```";
        let items = parse_translation_array(content).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["id"], 0);
    }

    #[test]
    fn parses_array_with_surrounding_prose() {
        let content = "Sure! Here is the result:\n[{\"id\":0,\"text\":\"译文\"}]\nLet me know.";
        let items = parse_translation_array(content).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["text"], "译文");
    }

    #[test]
    fn errors_without_array() {
        assert!(parse_translation_array("no json here").is_err());
    }

    #[test]
    fn every_style_id_has_a_directive() {
        for (id, _) in crate::config::TRANSLATION_STYLES {
            assert!(!style_directive(id).is_empty(), "style {id} needs text");
        }
    }

    #[test]
    fn every_domain_id_resolves() {
        for (id, _) in crate::config::TRANSLATION_DOMAINS {
            // general is allowed to map to an empty directive.
            let _ = domain_directive(id);
        }
    }

    #[test]
    fn unknown_ids_fall_back_safely() {
        assert!(!style_directive("nope").is_empty());
        assert_eq!(domain_directive("nope"), "");
    }

    #[tokio::test]
    async fn text_rejects_empty_input_before_network() {
        let client = test_client();
        let settings = AppSettings::default();
        // Blank/whitespace input fails fast without touching the network.
        assert!(translate_text(&client, "   ", &settings)
            .await
            .is_err());
    }

    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

    /// Build a client with the ring crypto provider installed, matching the
    /// `rustls-no-provider` setup the app uses at startup.
    #[allow(deprecated)]
    fn test_client() -> reqwest::Client {
        let _ = rustls::crypto::ring::default_provider().install_default();
        reqwest::Client::new()
    }

    /// Minimal local server returning a fixed JSON body for every request, so
    /// the single-segment HTTP path can be exercised without a real key or
    /// external network.
    fn spawn_text_mock(body: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf);
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len(),
                );
                let _ = stream.write_all(response.as_bytes());
            }
        });
        format!("http://{addr}")
    }

    fn settings_pointing_at(base: &str) -> AppSettings {
        let mut settings = AppSettings::default();
        settings.provider.base_url = base.to_string();
        settings
    }

    #[tokio::test]
    async fn text_translates_plain_response() {
        let body = r#"{"choices":[{"message":{"content":"你好，世界"}}]}"#;
        let base = spawn_text_mock(body);
        let client = test_client();
        let settings = settings_pointing_at(&base);
        let out = translate_text(&client, "Hello world", &settings)
            .await
            .unwrap();
        assert_eq!(out, "你好，世界");
    }

    #[tokio::test]
    async fn text_tolerates_fenced_response() {
        let body = "{\"choices\":[{\"message\":{\"content\":\"```\\n你好\\n```\"}}]}";
        let base = spawn_text_mock(body);
        let client = test_client();
        let settings = settings_pointing_at(&base);
        let out = translate_text(&client, "Hi", &settings).await.unwrap();
        assert_eq!(out, "你好");
    }

    #[tokio::test]
    async fn text_errors_on_missing_content() {
        let body = r#"{"choices":[{"message":{}}]}"#;
        let base = spawn_text_mock(body);
        let client = test_client();
        let settings = settings_pointing_at(&base);
        assert!(translate_text(&client, "Hi", &settings)
            .await
            .is_err());
    }
}
