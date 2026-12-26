//! Shared HTTP helpers for OpenAI-compatible cloud calls.
//!
//! Transient failures (connection/timeout errors and 5xx/429 responses) are
//! retried with a short backoff so a momentary gateway hiccup does not surface
//! as an error. Final errors are normalized into concise messages and never
//! dump a provider's HTML error page back to the user.

use std::time::Duration;

use reqwest::{Response, StatusCode};

/// Retries after the initial attempt (two attempts in total). A single retry is
/// enough to ride out a momentary gateway hiccup while keeping the user's wait
/// short on a genuinely unreachable service.
pub const MAX_RETRIES: u32 = 1;
/// Backoff before the retry, in milliseconds.
const RETRY_DELAYS_MS: [u64; 1] = [500];
/// Characters kept from a non-HTML error body.
const MAX_DETAIL_CHARS: usize = 200;

/// Build an HTTP client with a short connect timeout so an unreachable host
/// fails fast instead of stalling on the default timeout. `total_timeout` caps
/// the whole request (use for non-streaming calls); `read_timeout` caps the gap
/// between two reads (use for streaming, where a long overall duration is fine
/// as long as data keeps arriving).
pub fn build_client(
    connect_timeout: Duration,
    total_timeout: Option<Duration>,
    read_timeout: Option<Duration>,
) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder().connect_timeout(connect_timeout);
    if let Some(total) = total_timeout {
        builder = builder.timeout(total);
    }
    if let Some(read) = read_timeout {
        builder = builder.read_timeout(read);
    }
    builder.build().map_err(|error| error.to_string())
}

/// Send a request built by `build`, retrying transient failures. The closure is
/// invoked again for every attempt because a `RequestBuilder` is single-use.
/// On success the caller owns the response; otherwise a normalized, user-facing
/// error is returned.
pub async fn send_with_retry<F>(mut build: F) -> Result<Response, String>
where
    F: FnMut() -> reqwest::RequestBuilder,
{
    for attempt in 0..=MAX_RETRIES {
        let response = match build().send().await {
            Ok(response) => response,
            Err(error) => {
                if attempt < MAX_RETRIES && is_transient_send_error(&error) {
                    backoff(attempt).await;
                    continue;
                }
                // Out of retries, or a non-transient builder/request error.
                return Err(normalize_send_error(&error));
            }
        };

        let status = response.status();
        if status.is_success() {
            return Ok(response);
        }

        if attempt < MAX_RETRIES && is_retryable_status(status) {
            // Release the unsuccessful body before trying again.
            drop(response);
            backoff(attempt).await;
            continue;
        }

        return Err(normalize_error(response).await);
    }

    // Unreachable: the loop always returns, but keep a safe fallback.
    Err("服务暂时不可用，请稍后重试".to_string())
}

/// Retry server/gateway errors and rate limiting. Cloudflare's 52x family all
/// report as 5xx. Client errors such as 400/401/403 are not retried because
/// repeating the identical request cannot fix them.
fn is_retryable_status(status: StatusCode) -> bool {
    status.is_server_error() || status == StatusCode::TOO_MANY_REQUESTS
}

/// Connection and timeout failures are transient; malformed request or builder
/// errors are not worth retrying.
fn is_transient_send_error(error: &reqwest::Error) -> bool {
    error.is_timeout() || error.is_connect()
}

fn normalize_send_error(error: &reqwest::Error) -> String {
    if is_transient_send_error(error) {
        "网络连接失败，请检查网络后重试".to_string()
    } else {
        format!("请求失败：{error}")
    }
}

/// Map a non-success response to a concise message. HTML error pages (the
/// typical Cloudflare 5xx body) are deliberately not read.
async fn normalize_error(response: Response) -> String {
    let status = response.status();
    if status == StatusCode::UNAUTHORIZED || status == StatusCode::FORBIDDEN {
        return "API Key 无效或已过期，请检查".to_string();
    }
    if status.is_server_error() {
        return "服务暂时不可用，请稍后重试".to_string();
    }
    if status == StatusCode::TOO_MANY_REQUESTS {
        return "请求过于频繁，请稍后再试".to_string();
    }

    let detail = response.text().await.unwrap_or_default();
    let snippet: String = detail.trim().chars().take(MAX_DETAIL_CHARS).collect();
    if snippet.is_empty() {
        format!("请求失败：{status}")
    } else {
        format!("请求失败（{status}）：{snippet}")
    }
}

async fn backoff(attempt: u32) {
    tokio::time::sleep(Duration::from_millis(RETRY_DELAYS_MS[attempt as usize])).await;
}

/// Join a provider base URL with an endpoint path without losing the base's
/// trailing path segment. `Url::join` treats the last segment of a path as a
/// file and replaces it, so `https://host/v1`.join("models") wrongly yields
/// `https://host/models`. Normalizing the slashes makes the result identical
/// whether the base ends in `/` or the path starts with one.
pub fn join_endpoint(base_url: &str, path: &str) -> Result<reqwest::Url, String> {
    let base = base_url.trim_end_matches('/');
    let segment = path.trim_start_matches('/');
    reqwest::Url::parse(&format!("{base}/{segment}"))
        .map_err(|error| format!("invalid endpoint: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn join_endpoint_keeps_base_path_segment() {
        assert_eq!(
            join_endpoint("https://api.my-relay.example/v1", "models")
                .unwrap()
                .as_str(),
            "https://api.my-relay.example/v1/models",
        );
        assert_eq!(
            join_endpoint("https://api.my-relay.example/v1/", "/models")
                .unwrap()
                .as_str(),
            "https://api.my-relay.example/v1/models",
        );
        assert_eq!(
            join_endpoint("https://api.my-relay.example/v1", "chat/completions")
                .unwrap()
                .as_str(),
            "https://api.my-relay.example/v1/chat/completions",
        );
        assert_eq!(
            join_endpoint("http://localhost:11434/v1", "models")
                .unwrap()
                .as_str(),
            "http://localhost:11434/v1/models",
        );
        assert_eq!(
            join_endpoint("https://api.example.com", "models")
                .unwrap()
                .as_str(),
            "https://api.example.com/models",
        );
    }

    #[test]
    fn retries_gateway_and_rate_limit_statuses() {
        for code in [429, 500, 502, 503, 504, 520, 522, 524] {
            assert!(
                is_retryable_status(StatusCode::from_u16(code).unwrap()),
                "{code} should be retryable",
            );
        }
    }

    #[test]
    fn does_not_retry_client_statuses() {
        for code in [400, 401, 403, 404, 422] {
            assert!(
                !is_retryable_status(StatusCode::from_u16(code).unwrap()),
                "{code} should not be retried",
            );
        }
    }

    #[test]
    fn retry_table_has_a_delay_for_every_retry() {
        assert_eq!(RETRY_DELAYS_MS.len() as u32, MAX_RETRIES);
    }

    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::thread;

    /// Start a local HTTP server. `responder(attempt_number)` returns
    /// `(status, content_type, body)` for each hit, 1-based.
    fn spawn_mock<F>(mut responder: F) -> (String, Arc<AtomicU32>)
    where
        F: FnMut(u32) -> (u16, &'static str, String) + Send + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let hits = Arc::new(AtomicU32::new(0));
        let server_hits = hits.clone();
        thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf);
                let attempt = server_hits.fetch_add(1, Ordering::SeqCst) + 1;
                let (status, content_type, body) = responder(attempt);
                let response = format!(
                    "HTTP/1.1 {status} STATUS\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len(),
                );
                let _ = stream.write_all(response.as_bytes());
            }
        });
        (format!("http://{addr}"), hits)
    }

    /// Build a client with the ring crypto provider installed, matching the
    /// `rustls-no-provider` setup the app uses at startup.
    fn test_client() -> reqwest::Client {
        // ring lacks post-quantum support, which this tool does not need.
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        reqwest::Client::new()
    }

    #[tokio::test]
    async fn retries_then_normalizes_gateway_html() {
        let (base, hits) = spawn_mock(|_| {
            (
                500,
                "text/html",
                "<html><body>Cloudflare 5xx error, Ray ID abc123</body></html>".to_string(),
            )
        });
        let client = test_client();
        let url = format!("{base}/chat/completions");

        let err = send_with_retry(|| client.post(&url))
            .await
            .expect_err("should fail after retries");

        assert_eq!(hits.load(Ordering::SeqCst), 2, "initial + one retry");
        assert_eq!(err, "服务暂时不可用，请稍后重试");
        assert!(!err.contains("Cloudflare"), "HTML must not leak: {err}");
        assert!(!err.to_lowercase().contains("<html"));
    }

    #[tokio::test]
    async fn succeeds_after_transient_failures() {
        let (base, hits) = spawn_mock(|attempt| {
            if attempt <= 1 {
                (500, "text/html", "<html>gateway error</html>".to_string())
            } else {
                (
                    200,
                    "application/json",
                    "{\"ok\":true,\"answer\":\"done\"}".to_string(),
                )
            }
        });
        let client = test_client();
        let url = format!("{base}/chat/completions");

        let response = send_with_retry(|| client.post(&url))
            .await
            .expect("second attempt should succeed");
        assert!(response.status().is_success());
        assert_eq!(hits.load(Ordering::SeqCst), 2);
    }
}
