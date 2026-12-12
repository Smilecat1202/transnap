import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getVersion } from "@tauri-apps/api/app";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import type { AppSettings } from "../capture/types";
import { setThemePreference, type ThemePreference } from "../theme";
import ShortcutRecorder from "./ShortcutRecorder";
import { toast } from "../components/toast";
import "./settings.css";

type TabKey = "capture" | "clipboard" | "ai" | "about";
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
  return (
    <svg {...common}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 8h.01" />
    </svg>
  );
}

const TABS: { key: TabKey; label: string }[] = [
  { key: "capture", label: "截图" },
  { key: "clipboard", label: "剪贴板" },
  { key: "ai", label: "AI" },
  { key: "about", label: "关于" },
];

export default function SettingsPage() {
  const [tab, setTab] = useState<TabKey>("capture");
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [autostart, setAutostart] = useState(false);
  const [watching, setWatching] = useState(false);
  const [version, setVersion] = useState("");
  const [status, setStatus] = useState<SaveStatus>("idle");
  const firstRun = useRef(true);

  useEffect(() => {
    invoke<AppSettings>("get_settings")
      .then(setSettings)
      .catch((error) => toast.error(`加载设置失败：${String(error)}`));
    isEnabled().then(setAutostart).catch(() => {});
    invoke<boolean>("is_clipboard_watching")
      .then(setWatching)
      .catch(() => {});
    getVersion().then(setVersion).catch(() => {});
  }, []);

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

  const changeCaptureShortcut = useCallback(
    (captureShortcut: string) => {
      if (!settings) return;
      if (
        captureShortcut === settings.historyShortcut ||
        captureShortcut === settings.plainTextShortcut
      ) {
        toast.error("该快捷键已被其他功能占用");
        return;
      }
      invoke("update_shortcut", { shortcut: captureShortcut })
        .then(() => patch({ captureShortcut }))
        .catch((error) => toast.error(`设置失败：${String(error)}`));
    },
    [patch, settings],
  );

  const changeHistoryShortcut = useCallback(
    (historyShortcut: string) => {
      if (!settings) return;
      if (
        historyShortcut === settings.captureShortcut ||
        historyShortcut === settings.plainTextShortcut
      ) {
        toast.error("该快捷键已被其他功能占用");
        return;
      }
      invoke("update_history_shortcut", { shortcut: historyShortcut })
        .then(() => patch({ historyShortcut }))
        .catch((error) => toast.error(`设置失败：${String(error)}`));
    },
    [patch, settings],
  );

  const changePlainTextShortcut = useCallback(
    (plainTextShortcut: string) => {
      if (!settings) return;
      if (
        plainTextShortcut === settings.captureShortcut ||
        plainTextShortcut === settings.historyShortcut
      ) {
        toast.error("该快捷键已被其他功能占用");
        return;
      }
      invoke("update_plain_text_shortcut", { shortcut: plainTextShortcut })
        .then(() => patch({ plainTextShortcut }))
        .catch((error) => toast.error(`设置失败：${String(error)}`));
    },
    [patch, settings],
  );

  const togglePlainText = (enabled: boolean) => {
    invoke("set_plain_text_enabled", { enabled })
      .then(() => patch({ plainTextEnabled: enabled }))
      .catch((error) => toast.error(`设置失败：${String(error)}`));
  };

  const toggleAutostart = (checked: boolean) => {
    setAutostart(checked);
    const action = checked ? enable() : disable();
    action.catch((error) => {
      setAutostart(!checked);
      toast.error(`设置失败：${String(error)}`);
    });
  };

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

  const changeTheme = useCallback((theme: ThemePreference) => {
    setThemePreference(theme);
    patch({ theme });
  }, [patch]);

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
      <aside className="settings-nav">
        <div
          className="settings-brand"
          data-tauri-drag-region
          onMouseDown={beginDrag}
        >
          Transnap
        </div>
        <nav>
          {TABS.map((item) => (
            <button
              key={item.key}
              type="button"
              className={
                tab === item.key ? "nav-item active" : "nav-item"
              }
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
            <div
              className="content-topbar"
              data-tauri-drag-region
              onMouseDown={beginDrag}
            >
              {saveStateText}
            </div>

            {tab === "capture" && (
              <div className="card-stack">
                <section className="form-card">
                  <h2>外观</h2>
                  <p className="card-desc">选择浅色、深色，或跟随系统自动切换</p>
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
                  <h2>截屏快捷键</h2>
                  <p className="card-desc">
                    按下后框选屏幕，松手即可复制、标注或保存
                  </p>
                  <ShortcutRecorder
                    current={settings.captureShortcut}
                    onChange={changeCaptureShortcut}
                  />
                </section>

                <section className="form-card">
                  <h2>启动方式</h2>
                  <label className="toggle-row">
                    <span>开机自动启动 Transnap</span>
                    <input
                      type="checkbox"
                      checked={autostart}
                      onChange={(event) =>
                        toggleAutostart(event.target.checked)
                      }
                    />
                  </label>
                </section>
              </div>
            )}

            {tab === "clipboard" && (
              <div className="card-stack">
                <section className="form-card">
                  <h2>历史搜索快捷键</h2>
                  <p className="card-desc">
                    按下后唤起历史，查找复制过的内容
                  </p>
                  <ShortcutRecorder
                    current={settings.historyShortcut}
                    onChange={changeHistoryShortcut}
                  />
                </section>

                <section className="form-card">
                  <h2>纯文本粘贴</h2>
                  <p className="card-desc">
                    一键剥离字体、颜色和表格样式，直接粘贴干净文本
                  </p>
                  <label className="toggle-row">
                    <span>启用纯文本粘贴</span>
                    <input
                      type="checkbox"
                      checked={settings.plainTextEnabled}
                      onChange={(event) =>
                        togglePlainText(event.target.checked)
                      }
                    />
                  </label>
                  <ShortcutRecorder
                    current={settings.plainTextShortcut}
                    onChange={changePlainTextShortcut}
                    disabled={!settings.plainTextEnabled}
                  />
                </section>

                <section className="form-card">
                  <h2>剪贴板历史</h2>
                  <label className="toggle-row">
                    <span>自动保存剪贴板历史（密码类应用自动忽略）</span>
                    <input
                      type="checkbox"
                      checked={watching}
                      onChange={(event) =>
                        toggleWatching(event.target.checked)
                      }
                    />
                  </label>
                </section>
              </div>
            )}

            {tab === "ai" && (
              <div className="placeholder-card">
                <span className="placeholder-badge">即将推出</span>
                <h2>AI 能力</h2>
                <p>
                  文字识别（OCR）已在截图与工具中可用。AI 翻译、解释与追问将在后续版本加入，
                  当前先把基础截图与剪贴板能力做扎实。
                </p>
              </div>
            )}

            {tab === "about" && (
              <section className="form-card about-card">
                <h2>关于 Transnap</h2>
                <dl className="about-list">
                  <div>
                    <dt>版本</dt>
                    <dd>{version || "0.1.0"}</dd>
                  </div>
                  <div>
                    <dt>定位</dt>
                    <dd>跨平台开源屏幕效率工具箱</dd>
                  </div>
                  <div>
                    <dt>开源协议</dt>
                    <dd>MIT License</dd>
                  </div>
                  <div>
                    <dt>支持平台</dt>
                    <dd>macOS / Windows</dd>
                  </div>
                </dl>
                <p className="about-note">
                  Transnap 先做可靠的截图、标注与剪贴板能力，AI 翻译等功能后续迭代。
                </p>
              </section>
            )}
          </>
        )}
      </main>
      </div>
    </div>
  );
}
