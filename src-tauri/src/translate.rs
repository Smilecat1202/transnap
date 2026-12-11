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

    let system_prompt = format!(
        "You are a precise translation engine. {source_hint}. \
         The user sends a JSON array of objects each with an integer \"id\" and a string \"text\". \
         Translate every \"text\" into {target}, keeping the same id for each item. \
         Preserve numbers, punctuation, line breaks and proper nouns. \
         Respond with a single JSON array of objects with the same ids and translated text, \
         and nothing else. Do not add explanations or markdown."
    );

    let payload_items: Vec<Value> = blocks
        .iter()
        .enumerate()
        .map(|(id, block)| serde_json::json!({ "id": id, "text": block.text }))
        .collect();

    let body = serde_json::json!({
        "model": settings.provider.model,
        "temperature": 0.2,
        "messages": [
            { "role": "system", "content": system_prompt },
            { "role": "user", "content": Value::Array(payload_items).to_string() },
        ],
    });

    let mut request = client.post(
        reqwest::Url::parse(&settings.provider.base_url)
            .map_err(|error| format!("invalid endpoint: {error}"))?
            .join("chat/completions")
            .map_err(|error| format!("invalid endpoint: {error}"))?,
    );
    if !settings.provider.api_key.is_empty() {
        request = request.bearer_auth(&settings.provider.api_key);
    }

    let response = request
        .json(&body)
        .send()
        .await
        .map_err(|error| format!("request failed: {error}"))?;

    if !response.status().is_success() {
        let status = response.status();
        let detail = response.text().await.unwrap_or_default();
        return Err(format!("provider returned {status}: {detail}"));
    }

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

#[cfg(test)]
mod tests {
    use super::parse_translation_array;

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
}
