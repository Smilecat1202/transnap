import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import type { AppSettings } from "../capture/types";
import ShortcutRecorder from "./ShortcutRecorder";
import "./settings.css";

type SaveStatus = "idle" | "saving" | "saved" | "error";

export default function SettingsPage() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [autostart, setAutostart] = useState(false);
  const [watching, setWatching] = useState(false);
  const [status, setStatus] = useState<SaveStatus>("idle");
  const firstRun = useRef(true);

  useEffect(() => {
    invoke<AppSettings>("get_settings").then(setSettings);
    isEnabled().then(setAutostart).catch(() => {});
    invoke<boolean>("is_clipboard_watching")
      .then(setWatching)
      .catch(() => {});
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
        .catch(() => setStatus("error"));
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
      invoke("update_shortcut", { shortcut: captureShortcut })
        .then(() => patch({ captureShortcut }))
        .catch(() => {});
    },
    [patch],
  );

  const changeHistoryShortcut = useCallback(
    (historyShortcut: string) => {
      invoke("update_history_shortcut", { shortcut: historyShortcut })
        .then(() => patch({ historyShortcut }))
        .catch(() => {});
    },
    [patch],
  );

  const toggleAutostart = (checked: boolean) => {
    setAutostart(checked);
    const action = checked ? enable() : disable();
    action.catch(() => setAutostart(!checked));
  };

  const toggleWatching = (checked: boolean) => {
    setWatching(checked);
    const action = checked
      ? invoke("start_clipboard_watch")
      : invoke("stop_clipboard_watch");
    action.catch(() => setWatching(!checked));
  };

  if (!settings) {
    return <div className="settings-loading">加载中…</div>;
  }

  return (
    <div className="settings-page">
      <header className="settings-header">
        <span className="settings-logo">Transnap</span>
        <span className="settings-save-state">
          {status === "saving" && "保存中…"}
          {status === "saved" && "已保存"}
          {status === "error" && "保存失败"}
        </span>
      </header>

      <div className="settings-body">
        <section className="hero-card">
          <h1>截屏快捷键</h1>
          <p>按下后框选屏幕，松手即可复制、标注或保存</p>
          <ShortcutRecorder
            current={settings.captureShortcut}
            onChange={changeCaptureShortcut}
          />
        </section>

        <section className="form-card">
          <h2>历史搜索快捷键</h2>
          <p className="card-desc">按下后唤起历史，查找复制过的内容</p>
          <ShortcutRecorder
            current={settings.historyShortcut}
            onChange={changeHistoryShortcut}
          />
        </section>

        <section className="form-card">
          <h2>启动与剪贴板</h2>

          <label className="toggle-row">
            <span>开机自动启动 Transnap</span>
            <input
              type="checkbox"
              checked={autostart}
              onChange={(event) => toggleAutostart(event.target.checked)}
            />
          </label>

          <label className="toggle-row">
            <span>自动保存剪贴板历史（密码类应用自动忽略）</span>
            <input
              type="checkbox"
              checked={watching}
              onChange={(event) => toggleWatching(event.target.checked)}
            />
          </label>
        </section>
      </div>
    </div>
  );
}
