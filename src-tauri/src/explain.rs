use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use base64::Engine;
use futures_util::StreamExt;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

static COUNTER: AtomicU64 = AtomicU64::new(0);

fn new_session_id() -> String {
    let sequence = COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("explain-{}-{}", chrono_like_millis(), sequence)
}

fn chrono_like_millis() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}

const SYSTEM_PROMPT: &str = "You are a helpful assistant that explains screenshots. \
     Describe what the screenshot shows and explain errors, charts, interfaces or slides clearly and concisely \
     in the user's language. For follow-up questions, answer from the image and prior conversation.";

/// Holds each explanation session's accumulated messages.
#[derive(Default)]
pub struct ExplainState(Mutex<HashMap<String, Vec<Value>>>);

fn vision_user_message(question: &str, png: &[u8]) -> Value {
    let data_uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png)
    );
    json!({
        "role": "user",
        "content": [
            { "type": "text", "text": question },
            { "type": "image_url", "image_url": { "url": data_uri } }
        ]
    })
}

fn text_user_message(question: &str) -> Value {
    json!({ "role": "user", "content": question })
}

/// Explain a screenshot or answer a follow-up. The first call for a session
/// carries the image; later calls reuse the stored history. Tokens are streamed
/// to the frontend through `explain-token` events.
#[tauri::command]
pub async fn explain_capture(
    app: AppHandle,
    png: Option<Vec<u8>>,
    question: String,
    session_id: Option<String>,
) -> Result<String, String> {
    // Keep the capture session alive for the whole (possibly long) explanation.
    let capture_state = app.state::<crate::capture::CaptureState>();
    let _ai_guard = capture_state.begin_ai();
    let mut settings = crate::config::load(&app);
    settings.provider.api_key = crate::secrets::load_api_key(&app, &settings.provider.provider_id);

    let id = session_id.unwrap_or_else(new_session_id);
    let is_new = !app
        .state::<ExplainState>()
        .0
        .lock()
        .map_err(|_| "lock poisoned".to_string())?
        .contains_key(&id);

    let user_message = match (is_new, png) {
        (true, Some(bytes)) => vision_user_message(&question, &bytes),
        _ => {
            if question.trim().is_empty() {
                return Err("question is empty".to_string());
            }
            text_user_message(&question)
        }
    };

    // Snapshot the history before appending the new question.
    let history_snapshot: Vec<Value> = app
        .state::<ExplainState>()
        .0
        .lock()
        .map_err(|_| "lock poisoned".to_string())?
        .get(&id)
        .cloned()
        .unwrap_or_default();

    let mut messages = vec![json!({ "role": "system", "content": SYSTEM_PROMPT })];
    messages.extend(history_snapshot);
    messages.push(user_message.clone());

    let body = json!({
        "model": settings.provider.model,
        "stream": true,
        "messages": messages,
    });

    let endpoint =
        crate::http_util::join_endpoint(&settings.provider.base_url, "chat/completions")?;

    let client = app_state_client()?;
    let api_key = settings.provider.api_key.clone();

    // Retry transient gateway/network failures and normalize the final error.
    let response = crate::http_util::send_with_retry(|| {
        let mut request = client.post(endpoint.clone());
        if !api_key.is_empty() {
            request = request.bearer_auth(&api_key);
        }
        request.json(&body)
    })
    .await?;

    let mut buffer = String::new();
    let mut answer = String::new();
    let mut stream = response.bytes_stream();

    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|error| format!("stream error: {error}"))?;
        buffer.push_str(&String::from_utf8_lossy(&bytes));

        // SSE events are separated by blank lines; process each complete line.
        while let Some(position) = buffer.find('\n') {
            let line = buffer.drain(..=position).collect::<String>();
            let payload = line.trim();
            let Some(data) = payload.strip_prefix("data:") else {
                continue;
            };
            let data = data.trim();
            if data == "[DONE]" {
                continue;
            }
            let Ok(event) = serde_json::from_str::<Value>(data) else {
                continue;
            };
            if let Some(token) = event
                .pointer("/choices/0/delta/content")
                .and_then(Value::as_str)
            {
                answer.push_str(token);
                let _ = app.emit("explain-token", json!({ "sessionId": id, "token": token }));
            }
        }
    }

    // Persist the new question and the assistant answer for follow-ups.
    let state_guard = app.state::<ExplainState>();
    let mut state = state_guard
        .0
        .lock()
        .map_err(|_| "lock poisoned".to_string())?;
    let history = state.entry(id.clone()).or_default();
    history.push(user_message);
    history.push(json!({ "role": "assistant", "content": answer }));

    let _ = app.emit("explain-done", json!({ "sessionId": id }));
    Ok(id)
}

fn app_state_client() -> Result<reqwest::Client, String> {
    // Streaming: cap the connection and the idle gap between reads, but not the
    // total duration, so a long answer that keeps producing tokens is allowed
    // to finish while a stalled connection still fails promptly.
    crate::http_util::build_client(
        std::time::Duration::from_secs(10),
        None,
        Some(std::time::Duration::from_secs(60)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_message_shape() {
        let message = text_user_message("hello");
        assert_eq!(message["role"], "user");
        assert_eq!(message["content"], "hello");
    }

    #[test]
    fn vision_message_includes_data_uri() {
        let message = vision_user_message("explain", &[0x89, 0x50, 0x4e, 0x47]);
        let content = message["content"].as_array().unwrap();
        assert_eq!(content.len(), 2);
        let url = content[1]["image_url"]["url"].as_str().unwrap();
        assert!(url.starts_with("data:image/png;base64,"));
    }

    #[test]
    fn sessions_are_isolated() {
        let state = ExplainState::default();
        state.0.lock().unwrap().insert("a".to_string(), vec![]);
        assert!(state.0.lock().unwrap().get("a").is_some());
        assert!(state.0.lock().unwrap().get("b").is_none());
    }
}
