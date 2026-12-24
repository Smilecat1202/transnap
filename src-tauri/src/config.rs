use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const SETTINGS_FILE: &str = "settings.json";

/// Identifier used for the editable, user-supplied endpoint.
pub const CUSTOM_PROVIDER_ID: &str = "custom";

/// A built-in provider whose endpoint is fixed and cannot be edited. The user
/// only supplies an API key and picks a model returned by the provider.
#[derive(Debug, Clone, Copy)]
pub struct ProviderPreset {
    pub id: &'static str,
    pub label: &'static str,
    pub base_url: &'static str,
    pub default_model: &'static str,
}

/// Built-in providers. Their endpoints are fixed and hidden from the UI; the
/// user only pastes an API key. Any other OpenAI-compatible service (a former
/// preset such as Agnes, or a local Ollama) is configured through the single
/// `custom` entry, where the URL and a display name are editable.
pub const PROVIDER_PRESETS: &[ProviderPreset] = &[
    ProviderPreset {
        id: "deepseek",
        label: "DeepSeek",
        base_url: "https://api.deepseek.com/v1",
        default_model: "deepseek-v4-flash",
    },
    ProviderPreset {
        id: "openai",
        label: "OpenAI",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
    },
    ProviderPreset {
        id: "qwen",
        label: "通义千问",
        base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        default_model: "qwen-plus",
    },
    ProviderPreset {
        id: "zhipu",
        label: "智谱 GLM",
        base_url: "https://open.bigmodel.cn/api/paas/v4",
        default_model: "glm-4.5-flash",
    },
];

/// Connection settings for the OpenAI-compatible provider.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProviderConfig {
    /// Built-in preset id, or `custom` for an editable endpoint. Field-level
    /// default stays empty for configs written before this field existed so
    /// `normalize` can derive it from the URL.
    #[serde(default)]
    pub provider_id: String,
    /// Base URL holding the `chat/completions` endpoint, e.g.
    /// `https://api.openai.com/v1` or a local `http://localhost:11434/v1`.
    /// For presets this is always the preset's fixed URL.
    pub base_url: String,
    pub model: String,
    /// User-supplied display name for the `custom` provider (e.g. "Agnes").
    /// Always empty for built-in presets, which use their fixed label.
    #[serde(default)]
    pub custom_name: String,
    /// API key. Never serialized to disk; it is kept in the local encrypted
    /// vault via the `secrets` module and injected at runtime.
    #[serde(skip, default)]
    pub api_key: String,
}

impl ProviderConfig {
    /// The matching built-in preset, if any.
    pub fn preset(&self) -> Option<&'static ProviderPreset> {
        PROVIDER_PRESETS
            .iter()
            .find(|preset| preset.id == self.provider_id)
    }

    /// Whether the provider has never been configured (a blank first-run state).
    pub fn is_unconfigured(&self) -> bool {
        self.provider_id.is_empty() && self.base_url.is_empty() && self.model.is_empty()
    }

    /// Backfill `provider_id` for configs written before this field existed,
    /// pin preset URLs back to their authoritative value, and migrate any
    /// provider that is no longer a preset (e.g. the former Agnes) to custom.
    /// A fully blank config is left untouched as the first-run "not configured"
    /// state so the UI can route the user straight into provider setup.
    pub fn normalize(&mut self) {
        if self.is_unconfigured() {
            return;
        }
        if self.provider_id.is_empty() {
            self.provider_id = match PROVIDER_PRESETS
                .iter()
                .find(|p| p.base_url == self.base_url)
            {
                Some(preset) => preset.id.to_string(),
                None => CUSTOM_PROVIDER_ID.to_string(),
            };
        }
        if let Some(preset) = self.preset() {
            self.base_url = preset.base_url.to_string();
            // Presets never carry a custom name.
            self.custom_name.clear();
        } else {
            // Unknown id (a removed preset, or anything unrecognized) becomes a
            // custom endpoint, keeping its URL and display name editable.
            self.provider_id = CUSTOM_PROVIDER_ID.to_string();
        }
    }
}

impl Default for ProviderConfig {
    /// Blank first-run state: no provider is chosen until the user picks one.
    /// The settings UI detects this and opens provider setup automatically.
    fn default() -> Self {
        Self {
            provider_id: String::new(),
            base_url: String::new(),
            model: String::new(),
            custom_name: String::new(),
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
    /// Global shortcut that pastes clipboard content as plain text.
    pub plain_text_shortcut: String,
    /// Whether the plain-text paste shortcut is active.
    pub plain_text_enabled: bool,
    /// Global shortcut that translates the currently selected text.
    pub selection_shortcut: String,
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
    /// Height of the edge handle in logical points. The window, visible bar and
    /// hit-test area all share this height.
    pub shelf_edge_length: f64,
    /// Vertical position of the handle as a fraction (0.0 = top, 1.0 = bottom)
    /// of the track between the top and bottom margins.
    pub shelf_edge_origin: f64,
    /// Width (thickness) of the handle in logical points. The window and the
    /// visible bar share this width, so the hit area matches the bar.
    pub shelf_edge_thickness: f64,
    /// Keys of tools the user has switched off. An empty list means every tool
    /// is enabled. Storing the disabled set (rather than the enabled set) keeps
    /// newly added tools on by default and stays compatible with old configs.
    pub disabled_tools: Vec<String>,
    /// Translation style id (see `TRANSLATION_STYLES`).
    pub translation_style: String,
    /// Subject domain id (see `TRANSLATION_DOMAINS`).
    pub translation_domain: String,
    /// Sampling temperature used for the translation request.
    pub translation_temperature: f64,
    /// Free-form extra rules appended to the translation system prompt.
    pub translation_instructions: String,
    /// What happens automatically once a region is picked: `"manual"` keeps the
    /// toolbar open; `"copy"`, `"quickSave"` and `"pin"` run that action at once.
    pub capture_default_action: String,
    /// Play the system shutter sound when a capture is finalized (copy/save/pin).
    pub capture_shutter_sound: bool,
    /// Keep window drop shadows in window captures where the OS supports it.
    pub capture_keep_shadow: bool,
    /// Last annotation tool, restored on the next capture.
    pub last_annotation_tool: String,
    /// Whether the last annotation tool should be restored on the next capture.
    pub remember_annotation_tool: bool,
    /// Whether the shelf edge handle is enabled. Defaults to true so the
    /// out-of-the-box experience keeps working; users who do not want it can
    /// turn it off.
    pub shelf_enabled: bool,
    /// Target Boyenote folder id for clips ("root" or a vault-relative path).
    /// None falls back to Boyenote's default destination (vault root).
    pub boyenote_target_folder: Option<String>,
}

impl AppSettings {
    /// Whether a tool is enabled. A tool is enabled unless its key appears in
    /// `disabled_tools`.
    pub fn is_tool_enabled(&self, tool: &str) -> bool {
        !self.disabled_tools.iter().any(|item| item == tool)
    }
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            provider: ProviderConfig::default(),
            capture_shortcut: "CommandOrControl+Shift+X".to_string(),
            // Alt keeps this shortcut distinct from the capture accelerator.
            plain_text_shortcut: "CommandOrControl+Alt+V".to_string(),
            plain_text_enabled: true,
            // T for Translate; Alt keeps it clear of the browser's
            // reopen-tab shortcut and the other capture accelerators.
            selection_shortcut: "CommandOrControl+Alt+T".to_string(),
            // On by default so the shelf captures copies out of the box. It can
            // be switched off or paused, and password apps are always ignored.
            clipboard_watch_enabled: true,
            target_language: "zh-Hans".to_string(),
            source_language: "auto".to_string(),
            theme: "system".to_string(),
            ignored_apps: Vec::new(),
            shelf_edge_length: 80.0,
            shelf_edge_origin: 0.5,
            shelf_edge_thickness: 5.0,
            disabled_tools: Vec::new(),
            translation_style: "natural".to_string(),
            translation_domain: "general".to_string(),
            translation_temperature: 0.2,
            translation_instructions: String::new(),
            // Stay on the toolbar and stay silent by default so existing
            // behaviour does not change; shadow keeping is the modern default.
            capture_default_action: "manual".to_string(),
            capture_shutter_sound: false,
            capture_keep_shadow: true,
            last_annotation_tool: "rect".to_string(),
            remember_annotation_tool: false,
            shelf_enabled: true,
            boyenote_target_folder: None,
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

/// Overall translation style, injected into the system prompt.
pub const TRANSLATION_STYLES: &[(&str, &str)] = &[
    ("faithful", "忠实直译"),
    ("natural", "自然流畅"),
    ("formal", "正式书面"),
    ("casual", "口语化"),
];

/// Subject domain, biasing terminology and register in the system prompt.
pub const TRANSLATION_DOMAINS: &[(&str, &str)] = &[
    ("general", "通用"),
    ("it", "信息技术"),
    ("medical", "医学医药"),
    ("legal", "法律合同"),
    ("finance", "商务金融"),
    ("subtitle", "影视字幕"),
    ("game", "游戏本地化"),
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
    let Ok(bytes) = std::fs::read(&path) else {
        // A missing file on first launch is expected, so stay silent here.
        return AppSettings::default();
    };
    match serde_json::from_slice::<AppSettings>(&bytes) {
        Ok(mut settings) => {
            settings.provider.normalize();
            settings
        }
        Err(error) => {
            // Never fall back silently: a corrupted file would otherwise look
            // exactly like the shortcuts "resetting themselves" to defaults.
            eprintln!("[transnap] settings.json 解析失败，已回退默认设置（文件可能损坏）: {error}");
            AppSettings::default()
        }
    }
}

/// Persist settings atomically inside the app config directory.
///
/// The bytes are first written to a temporary file in the same directory and
/// then renamed over the target. A same-directory rename is atomic, so a crash
/// or a full disk can never leave a half-written `settings.json` (which the
/// next launch would parse and silently reset to defaults).
pub fn save(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    let path = settings_path(app)?;
    let bytes = serde_json::to_vec_pretty(settings).map_err(|error| error.to_string())?;

    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or(SETTINGS_FILE);
    let tmp_path = path.with_file_name(format!(".{file_name}.{}.tmp", std::process::id()));

    std::fs::write(&tmp_path, &bytes).map_err(|error| error.to_string())?;
    std::fs::rename(&tmp_path, &path).map_err(|error| {
        let _ = std::fs::remove_file(&tmp_path);
        error.to_string()
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_settings_keep_every_tool_enabled() {
        let settings = AppSettings::default();
        assert!(settings.disabled_tools.is_empty());
        for tool in ["capture", "ocr", "shelf", "sleep"] {
            assert!(settings.is_tool_enabled(tool), "默认应启用 {tool}");
        }
    }

    #[test]
    fn only_listed_tools_are_disabled() {
        let settings = AppSettings {
            disabled_tools: vec!["sleep".to_string(), "shelf".to_string()],
            ..Default::default()
        };
        assert!(!settings.is_tool_enabled("sleep"));
        assert!(!settings.is_tool_enabled("shelf"));
        // 未列入禁用名单的工具保持启用。
        assert!(settings.is_tool_enabled("capture"));
        assert!(settings.is_tool_enabled("ocr"));
    }

    #[test]
    fn legacy_config_without_disabled_tools_defaults_to_enabled() {
        // 旧版本写出的 settings.json 没有 disabledTools 字段。
        let legacy = r#"{"captureShortcut":"Cmd+Shift+X","theme":"dark"}"#;
        let settings: AppSettings = serde_json::from_str(legacy).expect("旧配置应能反序列化");
        assert!(settings.disabled_tools.is_empty());
        assert!(settings.is_tool_enabled("capture"));
    }

    #[test]
    fn legacy_provider_url_is_mapped_to_its_preset() {
        let legacy = r#"{"provider":{"baseUrl":"https://api.deepseek.com/v1","model":"x"}}"#;
        let mut settings: AppSettings = serde_json::from_str(legacy).expect("旧配置应能解析");
        settings.provider.normalize();
        assert_eq!(settings.provider.provider_id, "deepseek");
        assert_ne!(settings.provider.provider_id, CUSTOM_PROVIDER_ID);
        assert_eq!(settings.provider.base_url, "https://api.deepseek.com/v1");
    }

    #[test]
    fn removed_preset_agnes_migrates_to_custom_keeping_url() {
        // Agnes was dropped from built-in presets. A saved Agnes config becomes
        // a custom endpoint and keeps its URL so the connection still works.
        let legacy = r#"{"provider":{"providerId":"agnes","baseUrl":"https://api.agnes-ai.cn/v1","model":"x","customName":"Agnes"}}"#;
        let mut settings: AppSettings = serde_json::from_str(legacy).expect("旧配置应能解析");
        settings.provider.normalize();
        assert_eq!(settings.provider.provider_id, CUSTOM_PROVIDER_ID);
        assert_eq!(settings.provider.base_url, "https://api.agnes-ai.cn/v1");
        assert_eq!(settings.provider.custom_name, "Agnes");
    }

    #[test]
    fn default_provider_stays_unconfigured() {
        let provider = ProviderConfig::default();
        assert!(provider.is_unconfigured());
        // Normalizing a blank first-run config must not invent a provider.
        let mut clone = provider.clone();
        clone.normalize();
        assert!(clone.is_unconfigured());
    }

    #[test]
    fn blank_provider_roundtrip_remains_unconfigured() {
        // A reset writes the default (blank) provider to settings.json; reading
        // it back must still be recognized as "not configured" so the first-run
        // routing fires.
        let json = serde_json::to_string(&ProviderConfig::default()).unwrap();
        let mut parsed: ProviderConfig = serde_json::from_str(&json).unwrap();
        parsed.normalize();
        assert!(parsed.is_unconfigured());
    }

    #[test]
    fn unknown_provider_url_migrates_to_custom() {
        let legacy = r#"{"provider":{"baseUrl":"http://localhost:11434/v1","model":"qwen"}}"#;
        let mut settings: AppSettings = serde_json::from_str(legacy).expect("旧配置应能解析");
        settings.provider.normalize();
        assert_eq!(settings.provider.provider_id, CUSTOM_PROVIDER_ID);
        // 自定义地址保持可编辑、不被覆盖。
        assert_eq!(settings.provider.base_url, "http://localhost:11434/v1");
    }

    #[test]
    fn preset_url_is_pinned_back_on_normalize() {
        let mut provider = ProviderConfig {
            provider_id: "deepseek".to_string(),
            base_url: "https://tampered.example/v1".to_string(),
            model: "m".to_string(),
            custom_name: String::new(),
            api_key: String::new(),
        };
        provider.normalize();
        assert_eq!(provider.base_url, "https://api.deepseek.com/v1");
    }

    #[test]
    fn default_translation_fields_reference_known_ids() {
        let settings = AppSettings::default();
        let style_ids: Vec<&str> = TRANSLATION_STYLES.iter().map(|(id, _)| *id).collect();
        let domain_ids: Vec<&str> = TRANSLATION_DOMAINS.iter().map(|(id, _)| *id).collect();
        assert!(style_ids.contains(&settings.translation_style.as_str()));
        assert!(domain_ids.contains(&settings.translation_domain.as_str()));
        assert!(settings.translation_temperature >= 0.0);
    }
}
