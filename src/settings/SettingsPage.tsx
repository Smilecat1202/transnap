import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getVersion } from "@tauri-apps/api/app";
import {
  autostartEnabled,
  disableAutostart,
  enableAutostart,
} from "./autostart";
import type { AppSettings } from "../capture/types";
import { setThemePreference, type ThemePreference } from "../theme";
import ShortcutRecorder from "./ShortcutRecorder";
import { toast } from "../components/toast";
import Switch from "../components/Switch";
import FeedbackModal from "../components/FeedbackModal";
import UpdateModal from "../components/UpdateModal";
import { check as checkForUpdate, type Update } from "@tauri-apps/plugin-updater";
import BoyenoteIntegration from "../components/BoyenoteIntegration";
import ToolboxTab from "../tools/ToolboxTab";
import "./settings.css";

type TabKey =
  | "general"
  | "shortcuts"
  | "capture"
  | "clipboard"
  | "ai"
  | "translate"
  | "toolbox"
  | "advanced"
  | "about";
type SaveStatus = "idle" | "saving" | "saved" | "error";

function Icon({ name }: { name: TabKey }) {
  const common = {
    width: 17,
    height: 17,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  if (name === "general") {
    return (
      <svg {...common}>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </svg>
    );
  }
  if (name === "shortcuts") {
    return (
      <svg {...common}>
        <rect x="2.5" y="6" width="19" height="12" rx="2" />
        <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10" />
      </svg>
    );
  }
  if (name === "capture") {
    return (
      <svg {...common}>
        <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2" />
        <circle cx="12" cy="12" r="3" />
      </svg>
    );
  }
  if (name === "clipboard") {
    return (
      <svg {...common}>
        <rect x="8" y="3" width="8" height="4" rx="1" />
        <path d="M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" />
        <path d="M9 12h6M9 16h4" />
      </svg>
    );
  }
  if (name === "ai") {
    return (
      <svg {...common}>
        <path d="M12 3l1.8 4.6L18.5 9.5 13.8 11.3 12 16l-1.8-4.7L5.5 9.5l4.7-1.9z" />
        <path d="M18 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" />
      </svg>
    );
  }
  if (name === "translate") {
    return (
      <svg {...common}>
        <circle cx="7" cy="5" r="0.9" fill="currentColor" stroke="none" />
        <path d="M4 8.5h6" />
        <path d="M7 8.5C6.3 11.5 4.8 13.5 3.2 15" />
        <path d="M7 8.5C7.7 11.5 9.2 13.5 10.8 15" />
        <path d="M14 15l3-9 3 9" />
        <path d="M15.3 12h3.4" />
      </svg>
    );
  }
  if (name === "toolbox") {
    return (
      <svg {...common}>
        <rect x="3" y="7" width="18" height="13" rx="2" />
        <path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18" />
      </svg>
    );
  }
  if (name === "advanced") {
    return (
      <svg {...common}>
        <path d="M4 7h20M4 12h20M4 17h20" />
        <circle cx="9" cy="7" r="2.3" />
        <circle cx="15" cy="12" r="2.3" />
        <circle cx="7" cy="17" r="2.3" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8h.01" />
    </svg>
  );
}

const TABS: { key: TabKey; label: string }[] = [
  { key: "general", label: "通用" },
  { key: "shortcuts", label: "快捷键" },
  { key: "capture", label: "截图" },
  { key: "clipboard", label: "置物架" },
  { key: "ai", label: "AI 模型" },
  { key: "translate", label: "翻译" },
  { key: "toolbox", label: "工具箱" },
  { key: "advanced", label: "高级" },
  { key: "about", label: "关于" },
];

type AboutLinkId = "github" | "feedback" | "update";

type AboutLink = {
  id: AboutLinkId;
  label: string;
  hint: string;
  url: string | null;
};

// Public project URLs. The repository is open source, so every row points to a
// real resource instead of rendering in a disabled state.
const REPO_URL = "https://github.com/Smilecat1202/transnap";

// Windows keeps the native title bar (the Overlay title style is macOS-only), so
// the in-page titlebar is hidden there to avoid a duplicated heading.
const IS_WINDOWS = navigator.userAgent.includes("Windows");

const ABOUT_LINKS: AboutLink[] = [
  {
    id: "github",
    label: "GitHub 仓库",
    hint: "查看源码与 issue",
    url: REPO_URL,
  },
  {
    id: "feedback",
    label: "问题反馈",
    hint: "报告缺陷与功能建议",
    url: null,
  },
  {
    id: "update",
    label: "检查更新",
    hint: "查看最新版本与安装包",
    url: null,
  },
];

function AboutLinkIcon({ id }: { id: AboutLinkId }) {
  const common = {
    width: 18,
    height: 18,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  if (id === "github") {
    return (
      <svg {...common} fill="currentColor" stroke="none">
        <path d="M12 2C6.48 2 2 6.58 2 12.25c0 4.53 2.87 8.37 6.84 9.73.5.1.68-.22.68-.48 0-.24-.01-.87-.01-1.7-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.49-1.11-1.49-.91-.64.07-.62.07-.62 1 .07 1.53 1.06 1.53 1.06.89 1.56 2.34 1.11 2.91.85.09-.66.35-1.11.63-1.36-2.22-.26-4.56-1.14-4.56-5.07 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.27 2.75 1.05a9.36 9.36 0 0 1 5 0c1.91-1.32 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.94-2.34 4.81-4.57 5.06.36.32.68.94.68 1.9 0 1.37-.01 2.47-.01 2.81 0 .27.18.59.69.48A10.26 10.26 0 0 0 22 12.25C22 6.58 17.52 2 12 2z" />
      </svg>
    );
  }
  if (id === "feedback") {
    return (
      <svg {...common}>
        <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6" />
    </svg>
  );
}

// Built-in providers are loaded from the backend `ai_presets` command so the
// endpoint list has a single source of truth. The editable custom entry is
// added separately in the UI.
interface AiPreset {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
}

// First-run "not configured" state: no preset or custom endpoint chosen yet.
function isProviderUnconfigured(provider: AppSettings["provider"]) {
  return !provider.providerId && !provider.baseUrl && !provider.model;
}

export default function SettingsPage() {
  const [tab, setTab] = useState<TabKey>("general");
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [autostart, setAutostart] = useState(false);
  const [watching, setWatching] = useState(false);
  const [paused, setPaused] = useState(false);
  const [sourceApps, setSourceApps] = useState<string[]>([]);
  const [newApp, setNewApp] = useState("");
  const [version, setVersion] = useState("");
  const [permissions, setPermissions] = useState<{
    screenRecording: boolean;
  } | null>(null);
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [apiKey, setApiKey] = useState("");
  const [languages, setLanguages] = useState<[string, string][]>([]);
  const [presets, setPresets] = useState<AiPreset[]>([]);
  const [modelOptions, setModelOptions] = useState<string[]>([]);
  const [testing, setTesting] = useState(false);
  // Two-step clear: the first click arms "confirm", a second click within the
  // window really clears; it auto-cancels so a stray click can't wipe history.
  const [confirmClear, setConfirmClear] = useState(false);
  // Persistent inline error for the connection test (toasts alone disappear).
  const [connectionError, setConnectionError] = useState("");
  const [editing, setEditing] = useState(false);
  // Snapshot taken when entering edit mode, so Cancel can roll back.
  const editSnapshot = useRef<{
    settings: AppSettings;
    apiKey: string;
  } | null>(null);
  // Auto-cancels an armed clear confirmation after a short window.
  const clearTimerRef = useRef(0);
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [customModel, setCustomModel] = useState("");
  // Keyboard highlight inside the model listbox (-1 = nothing highlighted).
  const [activeModelIndex, setActiveModelIndex] = useState(-1);
  const [transStyles, setTransStyles] = useState<[string, string][]>([]);
  const [transDomains, setTransDomains] = useState<[string, string][]>([]);
  const [storagePaths, setStoragePaths] = useState<{
    configDir: string;
    quickSaveDir: string;
  } | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [showFeedback, setShowFeedback] = useState(false);
  const [pendingUpdate, setPendingUpdate] = useState<Update | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const firstRun = useRef(true);

  useEffect(() => {
    invoke<AppSettings>("get_settings")
      .then(setSettings)
      .catch((error) => toast.error(`加载设置失败：${String(error)}`));
    autostartEnabled().then(setAutostart).catch(() => {});
    invoke<boolean>("is_clipboard_watching")
      .then(setWatching)
      .catch(() => {});
    invoke<boolean>("is_watch_paused")
      .then(setPaused)
      .catch(() => {});
    invoke<string[]>("list_source_apps")
      .then(setSourceApps)
      .catch(() => {});
    getVersion().then(setVersion).catch(() => {});
    invoke<{ screenRecording: boolean }>("permission_status")
      .then(setPermissions)
      .catch(() => {});
    invoke<[string, string, string, string][]>("ai_presets")
      .then((rows) =>
        setPresets(
          rows.map(([id, label, baseUrl, defaultModel]) => ({
            id,
            label,
            baseUrl,
            defaultModel,
          })),
        ),
      )
      .catch(() => {});
    invoke<{ styles: [string, string][]; domains: [string, string][] }>(
      "translation_options",
    )
      .then((data) => {
        setTransStyles(data.styles);
        setTransDomains(data.domains);
      })
      .catch(() => {});
    invoke<[string, string][]>("target_languages")
      .then(setLanguages)
      .catch(() => {});
    invoke<{ configDir: string; quickSaveDir: string }>("get_storage_paths")
      .then(setStoragePaths)
      .catch(() => {});

    // Keep in sync when another window (e.g. the tool overview) changes
    // settings. Ignore broadcasts whose content matches what we already show,
    // otherwise our own save would echo back and loop forever.
    const unlistenPromise = listen<AppSettings>(
      "settings-changed",
      (event) => {
        setSettings((prev) => {
          if (
            prev &&
            JSON.stringify(prev) === JSON.stringify(event.payload)
          ) {
            return prev;
          }
          return event.payload;
        });
      },
    );

    return () => {
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, []);

  // Silent background check shortly after launch. Only surface when a newer
  // release exists; network failures stay quiet so offline use is undisturbed.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      checkForUpdate()
        .then((update) => {
          if (update) setPendingUpdate(update);
        })
        .catch(() => {});
    }, 4000);
    return () => window.clearTimeout(timer);
  }, []);

  const handleCheckUpdate = useCallback(async () => {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    try {
      const update = await checkForUpdate();
      if (update) {
        setPendingUpdate(update);
      } else {
        toast.info("当前已是最新版本");
      }
    } catch (error) {
      toast.error(`检查更新失败：${String(error)}`);
    } finally {
      setCheckingUpdate(false);
    }
  }, [checkingUpdate]);

  // Load the API key for the active provider and reset model-test state whenever
  // the provider changes, so each provider keeps its own key.
  const activeProviderId = settings?.provider.providerId;
  useEffect(() => {
    if (!activeProviderId) return;
    invoke<string>("get_api_key", { providerId: activeProviderId })
      .then(setApiKey)
      .catch(() => setApiKey(""));
    setModelOptions([]);
  }, [activeProviderId]);

  // First run with no provider configured: route straight into the AI provider
  // setup (and open the editor) rather than showing a preset nobody chose.
  const setupRouted = useRef(false);
  useEffect(() => {
    if (!settings || setupRouted.current) return;
    setupRouted.current = true;
    if (isProviderUnconfigured(settings.provider)) {
      setTab("ai");
      setEditing(true);
    }
  }, [settings, isProviderUnconfigured]);

  // Persist settings with a short debounce.
  useEffect(() => {
    if (!settings || firstRun.current) {
      if (settings) firstRun.current = false;
      return;
    }
    setStatus("saving");
    const timer = setTimeout(() => {
      invoke("save_settings", { settings })
        .then(() => setStatus("saved"))
        .catch((error) => {
          setStatus("error");
          toast.error(`保存失败：${String(error)}`);
        });
    }, 400);
    return () => clearTimeout(timer);
  }, [settings]);

  const patch = useCallback(
    (changes: Partial<AppSettings>) =>
      setSettings((prev) => (prev ? { ...prev, ...changes } : prev)),
    [],
  );

  // Flip a single tool's enabled state by patching the disabled list.
  const toggleToolEnabled = (key: string) => {
    const disabled = settings?.disabledTools ?? [];
    const next = disabled.includes(key)
      ? disabled.filter((item) => item !== key)
      : [...disabled, key];
    patch({ disabledTools: next });
  };

  const isToolEnabled = (key: string) =>
    !(settings?.disabledTools ?? []).includes(key);

  // Display name for a provider: a preset's fixed label, otherwise the custom
  // name the user entered, falling back to "自定义".
  const providerDisplayName = useCallback(
    (provider: AppSettings["provider"]) =>
      presets.find((preset) => preset.id === provider.providerId)?.label ??
      (provider.customName.trim() || "自定义"),
    [presets],
  );

  // Persist the key for the active provider when the field loses focus, so we
  // don't write on every keystroke. An empty value clears just that entry.
  const persistApiKey = useCallback(async () => {
    if (!activeProviderId) return;
    try {
      await invoke("save_api_key", {
        providerId: activeProviderId,
        apiKey: apiKey.trim(),
      });
      toast.success(apiKey.trim() ? "Key 已保存" : "Key 已清除");
    } catch (error) {
      toast.error(`保存失败：${String(error)}`);
    }
  }, [apiKey, activeProviderId]);

  // Switch to a preset or the custom entry, persisting the current key first.
  // Presets pin the fixed URL and their default model; custom keeps the current
  // URL/model so they remain editable.
  const switchProvider = useCallback(
    async (id: string, baseUrl: string, defaultModel: string) => {
      if (!settings || id === settings.provider.providerId) return;
      try {
        await invoke("save_api_key", {
          providerId: settings.provider.providerId,
          apiKey: apiKey.trim(),
        });
      } catch {
        // Non-fatal: continue the switch.
      }
      const isPreset = id !== "custom";
      patch({
        provider: {
          providerId: id,
          baseUrl: isPreset ? baseUrl : settings.provider.baseUrl,
          model: isPreset ? defaultModel : settings.provider.model,
          customName: isPreset ? "" : settings.provider.customName,
          apiKey: "",
        },
      });
    },
    [settings, apiKey, patch],
  );

  // Roll every edit back to the snapshot taken on entry, then leave edit mode.
  const cancelEdit = useCallback(async () => {
    const snapshot = editSnapshot.current;
    if (!snapshot) {
      setEditing(false);
      return;
    }
    // Restoring settings triggers the normal debounced save, persisting the
    // original provider id / URL / model back to disk.
    setSettings(snapshot.settings);
    // The key lives in a separate vault, so restore it for the original
    // provider explicitly.
    try {
      await invoke("save_api_key", {
        providerId: snapshot.settings.provider.providerId,
        apiKey: snapshot.apiKey.trim(),
      });
    } catch {
      // Non-fatal: the settings rollback still stands.
    }
    setApiKey(snapshot.apiKey);
    setConnectionError("");
    setModelPickerOpen(false);
    setModelOptions([]);
    setActiveModelIndex(-1);
    editSnapshot.current = null;
    setEditing(false);
  }, []);

  // Test the current endpoint and fetch the models it exposes. No request is
  // made anywhere else while editing.
  const testConnection = useCallback(async () => {
    if (!settings) return;
    const baseUrl = settings.provider.baseUrl.trim();
    if (!baseUrl) {
      setConnectionError("请先选择服务商");
      toast.error("请先选择服务商");
      return;
    }
    setTesting(true);
    setConnectionError("");
    try {
      const models = await invoke<string[]>("list_provider_models", {
        baseUrl,
        apiKey: apiKey.trim(),
      });
      setModelOptions(models);
      if (!models.includes(settings.provider.model)) {
        patch({ provider: { ...settings.provider, model: models[0] } });
      }
      setConnectionError("");
      toast.success(`连接成功，获取到 ${models.length} 个模型`);
    } catch (error) {
      const message = String(error);
      setModelOptions([]);
      setConnectionError(message);
      toast.error(message);
    } finally {
      setTesting(false);
    }
  }, [settings, apiKey, patch]);

  // Open the model listbox and move the keyboard highlight onto the current
  // model (or the first entry when the current one is not in the list).
  const openModelPicker = useCallback(() => {
    setCustomModel("");
    if (settings) {
      const idx = modelOptions.indexOf(settings.provider.model);
      setActiveModelIndex(
        idx >= 0 ? idx : modelOptions.length > 0 ? 0 : -1,
      );
    }
    setModelPickerOpen(true);
  }, [settings, modelOptions]);

  const closeModelPicker = useCallback(() => {
    setModelPickerOpen(false);
    setActiveModelIndex(-1);
  }, []);

  const selectModel = useCallback(
    (model: string) => {
      if (!settings) return;
      patch({ provider: { ...settings.provider, model } });
      setModelPickerOpen(false);
      setActiveModelIndex(-1);
    },
    [settings, patch],
  );

  // All keyboard interaction lives on the trigger button; the listbox is
  // connected through aria-activedescendant while focus stays on the trigger.
  const handleModelTriggerKeyDown = useCallback(
    (event: KeyboardEvent) => {
      const key = event.key;
      if (!modelPickerOpen) {
        if (
          key === "ArrowDown" ||
          key === "ArrowUp" ||
          key === "Enter" ||
          key === " "
        ) {
          event.preventDefault();
          openModelPicker();
        }
        return;
      }
      switch (key) {
        case "Escape":
          event.preventDefault();
          closeModelPicker();
          break;
        case "ArrowDown":
          event.preventDefault();
          setActiveModelIndex((i) =>
            modelOptions.length > 0
              ? Math.min(i + 1, modelOptions.length - 1)
              : -1,
          );
          break;
        case "ArrowUp":
          event.preventDefault();
          setActiveModelIndex((i) => Math.max(i - 1, 0));
          break;
        case "Home":
          event.preventDefault();
          setActiveModelIndex(modelOptions.length > 0 ? 0 : -1);
          break;
        case "End":
          event.preventDefault();
          setActiveModelIndex(modelOptions.length - 1);
          break;
        case "Enter":
          event.preventDefault();
          if (activeModelIndex >= 0 && modelOptions[activeModelIndex]) {
            selectModel(modelOptions[activeModelIndex]);
          }
          break;
        case "Tab":
          closeModelPicker();
          break;
      }
    },
    [
      modelPickerOpen,
      modelOptions,
      activeModelIndex,
      openModelPicker,
      closeModelPicker,
      selectModel,
    ],
  );

  const changeCaptureShortcut = useCallback(
    (captureShortcut: string) => {
      if (!settings) return;
      if (captureShortcut === settings.plainTextShortcut) {
        toast.error("该快捷键已被其他功能占用");
        return;
      }
      invoke<{ registered: boolean; message: string }>("update_shortcut", {
        shortcut: captureShortcut,
      })
        .then((result) => {
          // The choice is persisted regardless of whether it is live now.
          patch({ captureShortcut });
          if (result.registered) {
            toast.success(result.message);
          } else {
            toast.info(result.message);
          }
        })
        .catch((error) =>
          toast.error(`快捷键设置失败：${String(error)}`),
        );
    },
    [patch, settings],
  );

  const changePlainTextShortcut = useCallback(
    (plainTextShortcut: string) => {
      if (!settings) return;
      if (plainTextShortcut === settings.captureShortcut) {
        toast.error("该快捷键已被其他功能占用");
        return;
      }
      invoke<{ registered: boolean; message: string }>(
        "update_plain_text_shortcut",
        { shortcut: plainTextShortcut },
      )
        .then((result) => {
          patch({ plainTextShortcut });
          if (result.registered) {
            toast.success(result.message);
          } else {
            toast.info(result.message);
          }
        })
        .catch((error) => toast.error(`快捷键设置失败：${String(error)}`));
    },
    [patch, settings],
  );

  const togglePlainText = (enabled: boolean) => {
    invoke("set_plain_text_enabled", { enabled })
      .then(() => patch({ plainTextEnabled: enabled }))
      .catch((error) => toast.error(`设置失败：${String(error)}`));
  };

  const changeSelectionShortcut = useCallback(
    (selectionShortcut: string) => {
      if (!settings) return;
      if (
        selectionShortcut === settings.captureShortcut ||
        selectionShortcut === settings.plainTextShortcut
      ) {
        toast.error("该快捷键已被其他功能占用");
        return;
      }
      invoke<{ registered: boolean; message: string }>(
        "update_selection_shortcut",
        { shortcut: selectionShortcut },
      )
        .then((result) => {
          patch({ selectionShortcut });
          if (result.registered) {
            toast.success(result.message);
          } else {
            toast.info(result.message);
          }
        })
        .catch((error) => toast.error(`快捷键设置失败：${String(error)}`));
    },
    [patch, settings],
  );

  const toggleAutostart = (checked: boolean) => {
    setAutostart(checked);
    const action = checked ? enableAutostart() : disableAutostart();
    action.catch((error) => {
      setAutostart(!checked);
      toast.error(`设置失败：${String(error)}`);
    });
  };

  const refreshPermissions = useCallback(() => {
    invoke<{ screenRecording: boolean }>("permission_status")
      .then(setPermissions)
      .catch(() => {});
  }, []);

  // Re-poll each time the General tab opens, so a permission granted in System
  // Settings since launch is reflected without restarting the app.
  useEffect(() => {
    if (tab === "general") refreshPermissions();
  }, [tab, refreshPermissions]);

  const toggleWatching = (checked: boolean) => {
    setWatching(checked);
    const action = checked
      ? invoke("start_clipboard_watch")
      : invoke("stop_clipboard_watch");
    action.catch((error) => {
      setWatching(!checked);
      toast.error(`设置失败：${String(error)}`);
    });
  };

  const refreshSourceApps = useCallback(() => {
    invoke<string[]>("list_source_apps")
      .then(setSourceApps)
      .catch(() => {});
  }, []);

  const togglePaused = (checked: boolean) => {
    invoke<boolean>("set_watch_paused", { paused: checked })
      .then(setPaused)
      .catch((error) => toast.error(`设置失败：${String(error)}`));
  };

  const addIgnore = (name: string) => {
    const entry = name.trim();
    if (!entry) return;
    invoke("add_ignored_app", { name: entry })
      .then(() => {
        const current = settings?.ignoredApps ?? [];
        if (
          !current.some((item) => item.toLowerCase() === entry.toLowerCase())
        ) {
          patch({ ignoredApps: [...current, entry] });
        }
        setNewApp("");
        refreshSourceApps();
      })
      .catch((error) => toast.error(`添加失败：${String(error)}`));
  };

  const removeIgnore = (name: string) => {
    invoke("remove_ignored_app", { name })
      .then(() => {
        patch({
          ignoredApps: (settings?.ignoredApps ?? []).filter(
            (item) => item.toLowerCase() !== name.toLowerCase(),
          ),
        });
        refreshSourceApps();
      })
      .catch((error) => toast.error(`移除失败：${String(error)}`));
  };

  // Disarm the confirmation and drop its auto-cancel timer.
  const cancelClearConfirm = useCallback(() => {
    if (clearTimerRef.current) {
      window.clearTimeout(clearTimerRef.current);
      clearTimerRef.current = 0;
    }
    setConfirmClear(false);
  }, []);

  // First click arms; the second click within the window really clears. A stray
  // click harmlessly times out instead of wiping history.
  const handleClearClick = () => {
    if (!confirmClear) {
      setConfirmClear(true);
      clearTimerRef.current = window.setTimeout(() => {
        setConfirmClear(false);
        clearTimerRef.current = 0;
      }, 3000);
      return;
    }
    clearHistory();
  };

  const clearHistory = () => {
    cancelClearConfirm();
    invoke<number>("clear_unpinned")
      .then((count) => {
        toast.success(`已清空 ${count} 条，收藏已保留`);
        refreshSourceApps();
      })
      .catch((error) => toast.error(`清空失败：${String(error)}`));
  };

  // Leaving the shelf tab disarms any pending clear confirmation.
  useEffect(() => {
    if (tab !== "clipboard") {
      cancelClearConfirm();
    }
  }, [tab, cancelClearConfirm]);

  // One entry point for all three edge sliders. Each slider sends the full
  // triple (merging its new value with the current settings), so the native
  // window resizes/repositions in a single pass and the change is visible live.
  const applyShelfEdge = useCallback(
    (next: Partial<Pick<AppSettings, "shelfEdgeLength" | "shelfEdgeThickness" | "shelfEdgeOrigin">>) => {
      const current = settings;
      const length = Math.min(
        480,
        Math.max(60, Math.round(next.shelfEdgeLength ?? current?.shelfEdgeLength ?? 80)),
      );
      const thickness = Math.min(
        16,
        Math.max(3, next.shelfEdgeThickness ?? current?.shelfEdgeThickness ?? 5),
      );
      const origin = Math.min(
        1,
        Math.max(0, next.shelfEdgeOrigin ?? current?.shelfEdgeOrigin ?? 0.5),
      );
      invoke("update_shelf_edge", { length, thickness, origin })
        .then(() =>
          patch({
            shelfEdgeLength: length,
            shelfEdgeThickness: thickness,
            shelfEdgeOrigin: origin,
          }),
        )
        .catch((error) => toast.error(`设置失败：${String(error)}`));
    },
    [patch, settings],
  );

  // Master switch for the resident shelf. The backend creates or removes the
  // edge/panel windows and persists the preference.
  const toggleShelfEnabled = (value: boolean) => {
    invoke("set_shelf_enabled", { enabled: value })
      .then(() => patch({ shelfEnabled: value }))
      .catch((error) => toast.error(`设置失败：${String(error)}`));
  };

  const ignoredApps = settings?.ignoredApps ?? [];
  const availableApps = sourceApps.filter(
    (name) =>
      !ignoredApps.some((item) => item.toLowerCase() === name.toLowerCase()),
  );

  const changeTheme = useCallback((theme: ThemePreference) => {
    setThemePreference(theme);
    patch({ theme });
  }, [patch]);

  // Reset all preferences to defaults after an in-card confirmation. The backend
  // leaves the key vault, history and saved images untouched.
  const handleReset = useCallback(async () => {
    setResetting(true);
    try {
      const reset = await invoke<AppSettings>("reset_settings");
      setSettings(reset);
      setThemePreference(reset.theme as ThemePreference);
      setConfirmReset(false);
      toast.success("已恢复默认设置");
    } catch (error) {
      toast.error(`恢复失败：${String(error)}`);
    } finally {
      setResetting(false);
    }
  }, []);

  const beginDrag = useCallback(() => {
    void getCurrentWindow().startDragging();
  }, []);

  const saveStateText: ReactNode = (
    <span className="content-save-state">
      {status === "saving" && "保存中…"}
      {status === "saved" && "已保存"}
      {status === "error" && "保存失败"}
    </span>
  );

  return (
    <div className="settings-shell">
      <div className="glass-window">
        {!IS_WINDOWS && (
          <header
            className="app-titlebar"
            data-tauri-drag-region
            onMouseDown={beginDrag}
          >
            <span className="titlebar-brand">Transnap</span>
            {saveStateText}
          </header>
        )}

        <div className="app-body">
          <aside className="settings-nav">
            <nav>
              {TABS.map((item) => (
                <button
                  key={item.key}
                  type="button"
                  className={tab === item.key ? "nav-item active" : "nav-item"}
                  onClick={() => setTab(item.key)}
                >
                  <Icon name={item.key} />
                  {item.label}
                </button>
              ))}
            </nav>
          </aside>

          <main className="settings-content">
            {!settings ? (
              <div className="settings-loading">加载中…</div>
            ) : (
              <>
                {tab === "general" && (
                  <div className="card-stack">
                    <section className="form-card">
                      <h2>外观</h2>
                      <p className="card-desc">
                        选择浅色、深色，或跟随系统自动切换
                      </p>
                      <div className="segmented" role="group" aria-label="主题外观">
                        {(
                          [
                            { key: "system", label: "跟随系统" },
                            { key: "light", label: "浅色" },
                            { key: "dark", label: "深色" },
                          ] as { key: ThemePreference; label: string }[]
                        ).map((option) => (
                          <button
                            key={option.key}
                            type="button"
                            className={
                              (settings.theme || "system") === option.key
                                ? "active"
                                : ""
                            }
                            onClick={() => changeTheme(option.key)}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                    </section>

                    <section className="form-card">
                      <h2>启动方式</h2>
                      <div className="setting-row">
                        <span className="setting-label">
                          开机自动启动 Transnap
                        </span>
                        <Switch
                          checked={autostart}
                          onChange={toggleAutostart}
                          ariaLabel="开机自动启动 Transnap"
                        />
                      </div>
                    </section>

                    <BoyenoteIntegration />

                    {!IS_WINDOWS && (
                    <section className="form-card">
                      <h2>权限状态</h2>
                      <p className="card-desc">
                        屏幕录制权限支撑截屏、贴图、文字识别与翻译，掉权会导致对应功能失效
                      </p>
                      <div className="perm-list">
                        <div className="perm-row">
                          <div className="perm-meta">
                            <span className="perm-name">屏幕录制</span>
                            <span className="perm-use">
                              截屏、贴图、文字识别与翻译
                            </span>
                          </div>
                          {permissions?.screenRecording ? (
                            <span className="perm-badge ok">已授权</span>
                          ) : (
                            <button
                              type="button"
                              className="perm-badge missing"
                              onClick={() =>
                                openUrl(
                                  "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_ScreenCapture",
                                ).catch((error) =>
                                  toast.error(`打开失败：${String(error)}`),
                                )
                              }
                            >
                              去开启
                            </button>
                          )}
                        </div>
                      </div>
                    </section>
                    )}
                  </div>
                )}

                {tab === "shortcuts" && (
                  <div className="card-stack">
                    <section className="form-card">
                      <h2>全局快捷键</h2>
                      <p className="card-desc">
                        集中管理所有全局热键，按下组合键即触发对应功能；若按下无反应，通常是与其他应用的快捷键冲突
                      </p>

                      <div className="shortcut-group">
                        <div className="shortcut-group-head">
                          <span className="shortcut-group-title">截屏</span>
                          <span className="shortcut-group-desc">
                            框选屏幕，松手即可复制、标注或保存
                          </span>
                        </div>
                        <ShortcutRecorder
                          current={settings.captureShortcut}
                          onChange={changeCaptureShortcut}
                        />
                      </div>

                      <div className="shortcut-group">
                        <div className="shortcut-group-head">
                          <span className="shortcut-group-title">
                            纯文本粘贴
                          </span>
                          <span className="shortcut-group-desc">
                            剥离字体、颜色和表格样式，粘贴干净文本
                          </span>
                        </div>
                        <ShortcutRecorder
                          current={settings.plainTextShortcut}
                          onChange={changePlainTextShortcut}
                          disabled={!settings.plainTextEnabled}
                        />
                      </div>

                      <div className="shortcut-group">
                        <div className="shortcut-group-head">
                          <span className="shortcut-group-title">划词翻译</span>
                          <span className="shortcut-group-desc">
                            选中文字后触发，自动翻译并在光标附近弹出结果
                          </span>
                        </div>
                        <div className="shortcut-actions">
                          <ShortcutRecorder
                            current={settings.selectionShortcut}
                            onChange={changeSelectionShortcut}
                          />
                        </div>
                      </div>
                    </section>
                  </div>
                )}

                {tab === "capture" && (
                  <div className="card-stack">
                    <section className="form-card">
                      <h2>完成动作</h2>
                      <p className="card-desc">
                        框选松手后自动执行，选择「手动选择」则保留工具栏
                      </p>
                      <div
                        className="segmented"
                        role="group"
                        aria-label="截图完成默认动作"
                      >
                        {(
                          [
                            { key: "manual", label: "手动选择" },
                            { key: "copy", label: "复制" },
                            { key: "quickSave", label: "保存" },
                            { key: "pin", label: "贴图" },
                          ] as { key: string; label: string }[]
                        ).map((option) => (
                          <button
                            key={option.key}
                            type="button"
                            className={
                              (settings.captureDefaultAction || "manual") ===
                              option.key
                                ? "active"
                                : ""
                            }
                            onClick={() =>
                              patch({ captureDefaultAction: option.key })
                            }
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                    </section>

                    <section className="form-card">
                      <h2>截图偏好</h2>
                      <div className="setting-row">
                        <span className="setting-label">快门音效</span>
                        <Switch
                          checked={settings.captureShutterSound}
                          onChange={(value) =>
                            patch({ captureShutterSound: value })
                          }
                          ariaLabel="快门音效"
                        />
                      </div>
                      <div className="setting-row">
                        <span className="setting-label">
                          窗口截图保留阴影
                        </span>
                        <Switch
                          checked={settings.captureKeepShadow}
                          onChange={(value) =>
                            patch({ captureKeepShadow: value })
                          }
                          ariaLabel="窗口截图保留阴影"
                        />
                      </div>
                      <p className="field-hint">
                        旧版系统可能不支持保留窗口阴影
                      </p>
                      <div className="setting-row">
                        <span className="setting-label">
                          记住上次标注工具
                        </span>
                        <Switch
                          checked={settings.rememberAnnotationTool}
                          onChange={(value) =>
                            patch({ rememberAnnotationTool: value })
                          }
                          ariaLabel="记住上次标注工具"
                        />
                      </div>
                    </section>
                  </div>
                )}

            {tab === "clipboard" && (
              <div className="card-stack">
                <section className="form-card">
                  <h2>置物架</h2>
                  <p className="card-desc">
                    屏幕右边缘的快捷面板，鼠标移到边缘展开，查看收藏与最近内容
                  </p>
                  <div className="setting-row">
                    <span className="setting-label">启用置物架</span>
                    <Switch
                      checked={settings?.shelfEnabled !== false}
                      onChange={toggleShelfEnabled}
                      ariaLabel="启用置物架"
                    />
                  </div>

                  {settings?.shelfEnabled !== false && (
                    <div className="edge-trigger-config">
                      <p className="edge-trigger-title">边缘触发条</p>
                      <p className="card-desc">
                        右边缘的置物架入口，鼠标移到条上才展开；热区与条等长等宽
                      </p>
                      <div className="edge-block">
                        <span className="edge-label">垂直位置</span>
                        <div className="range-row">
                          <input
                            type="range"
                            min={0}
                            max={100}
                            step={1}
                            value={Math.round(
                              (settings.shelfEdgeOrigin ?? 0.5) * 100,
                            )}
                            aria-label="触发条垂直位置"
                            style={{
                              "--range-progress": `${
                                (settings.shelfEdgeOrigin ?? 0.5) * 100
                              }%`,
                            } as CSSProperties}
                            onChange={(event) =>
                              applyShelfEdge({
                                shelfEdgeOrigin: Number(event.target.value) / 100,
                              })
                            }
                          />
                          <span className="range-value">
                            {Math.round((settings.shelfEdgeOrigin ?? 0.5) * 100)}%
                          </span>
                        </div>
                      </div>

                      <div className="edge-block">
                        <span className="edge-label">长度</span>
                        <div className="range-row">
                          <input
                            type="range"
                            min={60}
                            max={480}
                            step={2}
                            value={settings.shelfEdgeLength ?? 80}
                            aria-label="触发条长度"
                            style={{
                              "--range-progress": `${
                                ((settings.shelfEdgeLength ?? 80) - 60) / 4.2
                              }%`,
                            } as CSSProperties}
                            onChange={(event) =>
                              applyShelfEdge({
                                shelfEdgeLength: Number(event.target.value),
                              })
                            }
                          />
                          <span className="range-value">
                            {Math.round(settings.shelfEdgeLength ?? 80)}
                          </span>
                        </div>
                      </div>

                      <div className="edge-block">
                        <span className="edge-label">粗细</span>
                        <div className="range-row">
                          <input
                            type="range"
                            min={3}
                            max={16}
                            step={1}
                            value={settings.shelfEdgeThickness ?? 5}
                            aria-label="触发条粗细"
                            style={{
                              "--range-progress": `${
                                ((settings.shelfEdgeThickness ?? 5) - 3) * 10
                              }%`,
                            } as CSSProperties}
                            onChange={(event) =>
                              applyShelfEdge({
                                shelfEdgeThickness: Number(event.target.value),
                              })
                            }
                          />
                          <span className="range-value">
                            {Math.round(settings.shelfEdgeThickness ?? 5)}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}
                </section>

                <section className="form-card">
                  <h2>纯文本粘贴</h2>
                  <p className="card-desc">
                    一键剥离字体、颜色和表格样式，直接粘贴干净文本
                  </p>
                  <div className="setting-row">
                    <span className="setting-label">启用纯文本粘贴</span>
                    <Switch
                      checked={settings.plainTextEnabled}
                      onChange={togglePlainText}
                      ariaLabel="启用纯文本粘贴"
                    />
                  </div>
                </section>

                <section className="form-card">
                  <h2>自动记录</h2>
                  <div className="setting-row">
                    <span className="setting-label">
                      自动保存复制的内容（密码类应用自动忽略）
                    </span>
                    <Switch
                      checked={watching}
                      onChange={toggleWatching}
                      ariaLabel="自动保存复制的内容"
                    />
                  </div>
                </section>

                <section className="form-card">
                  <h2>暂停记录</h2>
                  <p className="card-desc">
                    暂停期间不记录任何内容，复制粘贴照常可用；重启后自动恢复
                  </p>
                  <div className="setting-row">
                    <span className="setting-label">暂停记录到置物架</span>
                    <Switch
                      checked={paused}
                      onChange={togglePaused}
                      ariaLabel="暂停记录到置物架"
                    />
                  </div>
                </section>

                <section className="form-card">
                  <h2>忽略的应用</h2>
                  <p className="card-desc">
                    这些应用里复制的内容不会进入置物架，系统复制粘贴不受影响
                  </p>

                  <div className="ignore-list">
                    {ignoredApps.length === 0 && (
                      <p className="card-desc">暂无自定义忽略应用</p>
                    )}
                    {ignoredApps.map((name) => (
                      <span className="ignore-chip" key={name}>
                        {name}
                        <button
                          type="button"
                          onClick={() => removeIgnore(name)}
                          aria-label={`移除 ${name}`}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>

                  {availableApps.length > 0 && (
                    <div className="ignore-candidates">
                      <p className="card-desc">从产生过内容的应用添加：</p>
                      <div className="ignore-list">
                        {availableApps.map((name) => (
                          <button
                            type="button"
                            className="ignore-add"
                            key={name}
                            onClick={() => addIgnore(name)}
                          >
                            {name} ＋
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="ignore-input">
                    <input
                      value={newApp}
                      onChange={(event) => setNewApp(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") addIgnore(newApp);
                      }}
                      placeholder="输入应用名称，如 WeChat"
                    />
                    <button type="button" onClick={() => addIgnore(newApp)}>
                      添加
                    </button>
                  </div>
                </section>

                <section className="form-card">
                  <h2>清空历史</h2>
                  <p className="card-desc">
                    删除所有未收藏的内容，收藏的内容会保留
                  </p>
                  <button
                    type="button"
                    className={`danger-btn ${confirmClear ? "is-armed" : ""}`}
                    onClick={handleClearClick}
                  >
                    {confirmClear ? "再次点击确认清空" : "清空未收藏内容"}
                  </button>
                </section>
              </div>
            )}

            {tab === "ai" && settings && (
              <section className="form-card ai-card">
                <h2>AI 模型</h2>

                {!editing && (
                  <>
                    <p className="card-desc">
                      当前接入的模型，用于截图翻译与 AI 解释。
                    </p>
                    <div className="current-provider">
                      <div className="cp-row">
                        <span className="cp-caption">服务商</span>
                        <span className="cp-value">
                          {isProviderUnconfigured(settings.provider)
                            ? "未配置"
                            : providerDisplayName(settings.provider)}
                        </span>
                      </div>
                      <div className="cp-row">
                        <span className="cp-caption">模型</span>
                        <span className="cp-value">
                          {settings.provider.model || "未配置"}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="primary-btn"
                      onClick={() => {
                        if (settings) {
                          editSnapshot.current = {
                            settings: JSON.parse(JSON.stringify(settings)),
                            apiKey,
                          };
                        }
                        setEditing(true);
                      }}
                    >
                      {isProviderUnconfigured(settings.provider)
                        ? "开始配置"
                        : "编辑配置"}
                    </button>
                  </>
                )}

                {editing && (
                  <>
                    <p className="card-desc">
                      预设服务商只需粘贴 API Key，接口地址已内置；选择「自定义」可接入任意 OpenAI 兼容端点（含本地 Ollama）。Key 经本地加密保存，读取不弹窗。
                    </p>

                    <div className="provider-grid">
                      {presets.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          className={
                            settings.provider.providerId === preset.id
                              ? "provider-chip active"
                              : "provider-chip"
                          }
                          onClick={() =>
                            switchProvider(
                              preset.id,
                              preset.baseUrl,
                              preset.defaultModel,
                            )
                          }
                        >
                          {preset.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        className={
                          settings.provider.providerId === "custom"
                            ? "provider-chip active"
                            : "provider-chip"
                        }
                        onClick={() => switchProvider("custom", "", "")}
                      >
                        自定义
                      </button>
                    </div>

                    {settings.provider.providerId === "custom" && (
                      <>
                        <div className="ai-field">
                          <label htmlFor="ai-custom-name">服务商名称</label>
                          <input
                            id="ai-custom-name"
                            type="text"
                            spellCheck={false}
                            autoComplete="off"
                            value={settings.provider.customName}
                            onChange={(event) => {
                              setConnectionError("");
                              patch({
                                provider: {
                                  ...settings.provider,
                                  customName: event.target.value,
                                },
                              });
                            }}
                            placeholder="如：我的中转、自建服务"
                          />
                        </div>
                        <div className="ai-field">
                          <label htmlFor="ai-base-url">接口地址</label>
                          <input
                            id="ai-base-url"
                            type="text"
                            spellCheck={false}
                            autoComplete="off"
                            autoCapitalize="off"
                            value={settings.provider.baseUrl}
                            onChange={(event) => {
                              setConnectionError("");
                              patch({
                                provider: {
                                  ...settings.provider,
                                  baseUrl: event.target.value,
                                },
                              });
                            }}
                            placeholder="https://example.com/v1"
                          />
                        </div>
                      </>
                    )}

                    <div className="ai-field">
                      <label htmlFor="ai-key">API Key</label>
                      <input
                        id="ai-key"
                        type="password"
                        autoComplete="off"
                        value={apiKey}
                        onChange={(event) => {
                          setConnectionError("");
                          setApiKey(event.target.value);
                        }}
                        onBlur={persistApiKey}
                        placeholder="粘贴后点击别处保存"
                      />
                    </div>

                    <div className="ai-field">
                      <label htmlFor="ai-model">模型</label>
                      <div
                        className={
                          "model-picker" + (modelPickerOpen ? " open" : "")
                        }
                      >
                        <button
                          id="ai-model"
                          type="button"
                          className="model-trigger"
                          aria-haspopup="listbox"
                          aria-expanded={modelPickerOpen}
                          aria-controls="model-menu"
                          aria-activedescendant={
                            modelPickerOpen && activeModelIndex >= 0
                              ? `model-opt-${activeModelIndex}`
                              : undefined
                          }
                          onClick={() => {
                            if (modelPickerOpen) {
                              closeModelPicker();
                            } else {
                              openModelPicker();
                            }
                          }}
                          onKeyDown={handleModelTriggerKeyDown}
                        >
                          <span className="model-trigger-value">
                            {settings.provider.model || "先测试连接获取模型"}
                          </span>
                          <span className="model-caret" aria-hidden="true" />
                        </button>
                        {modelPickerOpen && (
                          <button
                            type="button"
                            tabIndex={-1}
                            className="model-backdrop"
                            onClick={closeModelPicker}
                            aria-label="关闭"
                          />
                        )}
                        {modelPickerOpen && (
                          <div
                            className="model-menu"
                            id="model-menu"
                            role="listbox"
                            aria-label="模型列表"
                          >
                            {modelOptions.length === 0 && (
                              <div className="model-empty" role="status">
                                先点「测试连接」获取模型
                              </div>
                            )}
                            {modelOptions.map((model, index) => (
                              <div
                                role="option"
                                id={`model-opt-${index}`}
                                key={model}
                                aria-selected={
                                  model === settings.provider.model
                                }
                                className={
                                  "model-option" +
                                  (model === settings.provider.model
                                    ? " selected"
                                    : "") +
                                  (index === activeModelIndex
                                    ? " active"
                                    : "")
                                }
                                onClick={() => selectModel(model)}
                              >
                                <span>{model}</span>
                                <span className="model-check" aria-hidden="true">
                                  ✓
                                </span>
                              </div>
                            ))}
                            <div className="model-custom">
                              <input
                                type="text"
                                spellCheck={false}
                                autoComplete="off"
                                placeholder="手动输入模型名，回车确认"
                                value={customModel}
                                onChange={(event) =>
                                  setCustomModel(event.target.value)
                                }
                                onKeyDown={(event) => {
                                  const value = customModel.trim();
                                  if (event.key === "Enter" && value) {
                                    selectModel(value);
                                  }
                                }}
                              />
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="btn-row">
                      <button
                        type="button"
                        className="ghost-btn"
                        onClick={testConnection}
                        disabled={testing}
                      >
                        {testing ? "正在连接…" : "测试连接"}
                      </button>
                      <button
                        type="button"
                        className="text-btn"
                        onClick={cancelEdit}
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        className="primary-btn inline"
                        onClick={async () => {
                          await persistApiKey();
                          editSnapshot.current = null;
                          setEditing(false);
                        }}
                      >
                        完成
                      </button>
                    </div>

                    {connectionError && (
                      <p className="inline-error" role="alert">
                        {connectionError}
                      </p>
                    )}
                  </>
                )}
              </section>
            )}

            {tab === "translate" && settings && (
              <section className="form-card translate-card">
                <h2>翻译</h2>
                <p className="card-desc">
                  控制截图翻译的语言、风格与模型表现。
                </p>

                <div
                  className={`model-banner ${
                    settings.provider.model ? "" : "is-empty"
                  }`}
                >
                  <div className="mb-info">
                    <span className="mb-caption">当前模型</span>
                    <span className="mb-value">
                      {settings.provider.model
                        ? `${providerDisplayName(
                            settings.provider,
                          )} · ${settings.provider.model}`
                        : "尚未配置模型"}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => setTab("ai")}
                  >
                    {settings.provider.model ? "更换" : "去配置"}
                  </button>
                </div>

                <div className="ai-field">
                  <label htmlFor="tr-source">源语言</label>
                  <select
                    id="tr-source"
                    value={settings.sourceLanguage}
                    onChange={(event) =>
                      patch({ sourceLanguage: event.target.value })
                    }
                  >
                    <option value="auto">自动检测</option>
                    {languages.map(([code, name]) => (
                      <option key={code} value={code}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="ai-field">
                  <label htmlFor="tr-target">目标语言</label>
                  <select
                    id="tr-target"
                    value={settings.targetLanguage}
                    onChange={(event) =>
                      patch({ targetLanguage: event.target.value })
                    }
                  >
                    {languages.map(([code, name]) => (
                      <option key={code} value={code}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="ai-field">
                  <label>译文风格</label>
                  <div className="segmented">
                    {transStyles.map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        className={
                          settings.translationStyle === id ? "active" : ""
                        }
                        onClick={() => patch({ translationStyle: id })}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="ai-field">
                  <label htmlFor="tr-domain">专业领域</label>
                  <select
                    id="tr-domain"
                    value={settings.translationDomain}
                    onChange={(event) =>
                      patch({ translationDomain: event.target.value })
                    }
                  >
                    {transDomains.map(([id, label]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="ai-field">
                  <label htmlFor="tr-temp">
                    温度
                    <span className="temp-value">
                      {settings.translationTemperature.toFixed(1)}
                    </span>
                  </label>
                  <input
                    id="tr-temp"
                    type="range"
                    min={0}
                    max={1}
                    step={0.1}
                    value={settings.translationTemperature}
                    aria-label="翻译温度"
                    style={{
                      "--range-progress": `${
                        settings.translationTemperature * 100
                      }%`,
                    } as CSSProperties}
                    onChange={(event) =>
                      patch({
                        translationTemperature: Number(event.target.value),
                      })
                    }
                  />
                  <div className="range-labels">
                    <span>精确稳定</span>
                    <span>灵活创意</span>
                  </div>
                </div>

                <div className="ai-field">
                  <label htmlFor="tr-instructions">自定义指令</label>
                  <textarea
                    id="tr-instructions"
                    rows={3}
                    value={settings.translationInstructions}
                    onChange={(event) =>
                      patch({
                        translationInstructions: event.target.value,
                      })
                    }
                    placeholder="额外规则，如：保留代码不翻译、数字单位保留原样"
                  />
                </div>
              </section>
            )}

            {tab === "toolbox" && settings && (
              <ToolboxTab
                onToggleTool={toggleToolEnabled}
                isToolEnabled={isToolEnabled}
              />
            )}

            {tab === "advanced" && (
              <div className="card-stack">
                <section className="form-card">
                  <h2>存储位置</h2>
                  <p className="card-desc">
                    设置、贴图与快速保存的文件都在这些目录
                  </p>
                  <div className="path-list">
                    <div className="path-row">
                      <div className="path-meta">
                        <span className="path-label">数据目录</span>
                        <span className="path-text">
                          {storagePaths?.configDir ?? "…"}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() =>
                          storagePaths &&
                            invoke("open_directory", {
                              path: storagePaths.configDir,
                            }).catch((error) =>
                              toast.error(`打开失败：${String(error)}`),
                            )
                        }
                      >
                        打开
                      </button>
                    </div>
                    <div className="path-row">
                      <div className="path-meta">
                        <span className="path-label">快速保存</span>
                        <span className="path-text">
                          {storagePaths?.quickSaveDir ?? "…"}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() =>
                          storagePaths &&
                            invoke("open_directory", {
                              path: storagePaths.quickSaveDir,
                            }).catch((error) =>
                              toast.error(`打开失败：${String(error)}`),
                            )
                        }
                      >
                        打开
                      </button>
                    </div>
                  </div>
                </section>

                <section className="form-card">
                  <h2>恢复默认</h2>
                  <p className="card-desc">
                    所有设置项恢复为默认值。API key、历史记录和已保存的图片不会被删除
                  </p>
                  {confirmReset ? (
                    <div className="confirm-row">
                      <span className="confirm-text">
                        确定要恢复默认设置吗？
                      </span>
                      <div className="confirm-actions">
                        <button
                          type="button"
                          className="danger-btn"
                          disabled={resetting}
                          onClick={handleReset}
                        >
                          {resetting ? "恢复中…" : "确认恢复"}
                        </button>
                        <button
                          type="button"
                          className="ghost-btn"
                          disabled={resetting}
                          onClick={() => setConfirmReset(false)}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="danger-btn"
                      onClick={() => setConfirmReset(true)}
                    >
                      恢复默认设置
                    </button>
                  )}
                </section>
              </div>
            )}

            {tab === "about" && (
              <div className="card-stack about-stack">
                <section className="about-hero">
                  <img
                    className="about-logo"
                    src={`${import.meta.env.BASE_URL}logo.png`}
                    alt="Transnap"
                  />
                  <div className="about-title">
                    <span className="about-name">Transnap</span>
                    <span className="about-version">
                      v{version || "0.1.0"}
                    </span>
                  </div>
                  <p className="about-slogan">开源截图与屏幕效率工具</p>
                </section>

                <section className="form-card about-links">
                  <h2>快捷入口</h2>
                  <div className="about-link-list">
                    {ABOUT_LINKS.map((link) => {
                      // The feedback row opens an in-app form and the update row
                      // runs the in-app checker, both clickable without a URL.
                      const enabled =
                        link.url !== null ||
                        link.id === "feedback" ||
                        link.id === "update";
                      return (
                        <button
                          key={link.id}
                          type="button"
                          className="about-link"
                          disabled={!enabled}
                          onClick={() => {
                            if (link.id === "feedback") {
                              setShowFeedback(true);
                              return;
                            }
                            if (link.id === "update") {
                              handleCheckUpdate();
                              return;
                            }
                            if (link.url) {
                              openUrl(link.url).catch((error) =>
                                toast.error(`打开失败：${String(error)}`),
                              );
                            }
                          }}
                        >
                          <span className="al-icon">
                            <AboutLinkIcon id={link.id} />
                          </span>
                          <span className="al-meta">
                            <span className="al-label">{link.label}</span>
                            <span className="al-hint">
                              {link.id === "update" && checkingUpdate
                                ? "正在检查…"
                                : link.hint}
                            </span>
                          </span>
                          {enabled ? (
                            <span className="al-arrow" aria-hidden="true">
                              ›
                            </span>
                          ) : (
                            <span className="al-soon">即将开放</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="form-card about-card">
                  <h2>基本信息</h2>
                  <dl className="about-list">
                    <div>
                      <dt>开源协议</dt>
                      <dd>MIT License</dd>
                    </div>
                    <div>
                      <dt>支持平台</dt>
                      <dd>macOS / Windows</dd>
                    </div>
                    <div>
                      <dt>技术栈</dt>
                      <dd>Tauri + Rust + React</dd>
                    </div>
                  </dl>
                </section>

                <p className="about-foot">
                  Transnap 是开源软件，基于 MIT 协议自由使用与分发。
                </p>
              </div>
            )}
              </>
            )}
          </main>
        </div>
      </div>
      {showFeedback && (
        <FeedbackModal onClose={() => setShowFeedback(false)} />
      )}
      {pendingUpdate && (
        <UpdateModal
          update={pendingUpdate}
          onClose={() => setPendingUpdate(null)}
        />
      )}
    </div>
  );
}
