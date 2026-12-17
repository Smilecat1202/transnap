use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const SETTINGS_FILE: &str = "settings.json";

/// Connection settings for the OpenAI-compatible translation provider.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProviderConfig {
    /// Base URL holding the `chat/completions` endpoint, e.g.
    /// `https://api.openai.com/v1` or a local `http://localhost:11434/v1`.
    pub base_url: String,
    pub model: String,
    /// API key. Never serialized to disk; it is kept in the OS keychain via
    /// the `secrets` module and injected at runtime.
    #[serde(skip, default)]
    pub api_key: String,
}

impl Default for ProviderConfig {
    fn default() -> Self {
        Self {
            base_url: "https://api.openai.com/v1".to_string(),
            model: "gpt-4o-mini".to_string(),
            api_key: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub provider: ProviderConfig,
    /// Global shortcut accelerator that opens the capture overlay.
    pub capture_shortcut: String,
    /// Global shortcut accelerator that opens the clipboard history search.
    pub history_shortcut: String,
    /// Global shortcut that pastes clipboard content as plain text.
    pub plain_text_shortcut: String,
    /// Whether the plain-text paste shortcut is active.
    pub plain_text_enabled: bool,
    /// Whether the clipboard watcher runs automatically (including after restart).
    pub clipboard_watch_enabled: bool,
    /// BCP-47 style target language code.
    pub target_language: String,
    /// Source language; `"auto"` lets the model decide.
    pub source_language: String,
    /// Appearance preference: `"system"`, `"light"` or `"dark"`.
    pub theme: String,
    /// User-defined frontmost-app names whose copies are never recorded. The
    /// system clipboard still works; these entries are matched case-insensitively
    /// as substrings, on top of the built-in password-manager list.
    pub ignored_apps: Vec<String>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            provider: ProviderConfig::default(),
            capture_shortcut: "CommandOrControl+Shift+X".to_string(),
            history_shortcut: "CommandOrControl+Shift+V".to_string(),
            // Alt (not Shift) avoids colliding with the history shortcut above.
            plain_text_shortcut: "CommandOrControl+Alt+V".to_string(),
            plain_text_enabled: true,
            // Off by default: recording clipboard history is opt-in for privacy.
            clipboard_watch_enabled: false,
            target_language: "zh-Hans".to_string(),
            source_language: "auto".to_string(),
            theme: "system".to_string(),
            ignored_apps: Vec::new(),
        }
    }
}

/// Supported target languages offered in the UI.
pub const TARGET_LANGUAGES: &[(&str, &str)] = &[
    ("zh-Hans", "简体中文"),
    ("zh-Hant", "繁體中文"),
    ("en", "English"),
    ("ja", "日本語"),
    ("ko", "한국어"),
    ("fr", "Français"),
    ("de", "Deutsch"),
    ("es", "Español"),
];

fn settings_path(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|error| error.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    Ok(dir.join(SETTINGS_FILE))
}

/// Load settings, falling back to defaults when the file is missing or invalid.
pub fn load(app: &AppHandle) -> AppSettings {
    let Ok(path) = settings_path(app) else {
        return AppSettings::default();
    };
    let Ok(bytes) = std::fs::read(path) else {
        return AppSettings::default();
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

/// Persist settings as JSON inside the app config directory.
pub fn save(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    let path = settings_path(app)?;
    let bytes = serde_json::to_vec_pretty(settings).map_err(|error| error.to_string())?;
    std::fs::write(path, bytes).map_err(|error| error.to_string())
}
