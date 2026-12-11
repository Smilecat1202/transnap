import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import type { AppSettings } from "../capture/types";
import ShortcutRecorder from "./ShortcutRecorder";
import "./settings.css";

const SOURCE_LANGUAGES: { value: string; label: string }[] = [
  { value: "auto", label: "自动检测" },
  { value: "zh-Hans", label: "简体中文" },
  { value: "en", label: "English" },
  { value: "ja", label: "日本語" },
  { value: "ko", label: "한국어" },
];

type SaveStatus = "idle" | "saving" | "saved" | "error";

export default function SettingsPage() {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [targetLanguages, setTargetLanguages] = useState<
    { value: string; label: string }[]
  >([]);
  const [apiKey, setApiKey] = useState("");
  const [autostart, setAutostart] = useState(false);
  const [keyStatus, setKeyStatus] = useState<SaveStatus>("idle");
  const [status, setStatus] = useState<SaveStatus>("idle");
  const firstRun = useRef(true);

  useEffect(() => {
    invoke<AppSettings>("get_settings").then((loaded) => {
      setSettings(loaded);
    });
    invoke<[string, string][]>("target_languages").then((languages) => {
      setTargetLanguages(
        languages.map(([value, label]) => ({ value, label })),
      );
    });
    invoke<string>("get_api_key").then(setApiKey);
    isEnabled().then(setAutostart).catch(() => {});
  }, []);

  // Auto-save non-secret settings with a short debounce.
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

  if (!settings) {
    return <div className="settings-loading">加载中…</div>;
  }

  const patch = (changes: Partial<AppSettings>) =>
    setSettings((prev) => (prev ? { ...prev, ...changes } : prev));

  const saveKey = () => {
    setKeyStatus("saving");
    invoke("save_api_key", { apiKey })
      .then(() => setKeyStatus("saved"))
      .catch(() => setKeyStatus("error"));
  };

  const toggleAutostart = (checked: boolean) => {
    setAutostart(checked);
    const action = checked ? enable() : disable();
    action.catch(() => setAutostart(!checked));
  };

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
          <p>按下后框选屏幕，松手即可识别并翻译</p>
          <ShortcutRecorder
            current={settings.captureShortcut}
            onChange={(captureShortcut) => patch({ captureShortcut })}
          />
        </section>

        <section className="form-card">
          <h2>翻译服务</h2>
          <p className="card-desc">
            兼容 OpenAI 接口，密钥仅保存在本机系统钥匙串，不会上传
          </p>

          <label className="field">
            <span>接口地址</span>
            <input
              value={settings.provider.baseUrl}
              onChange={(event) =>
                patch({
                  provider: {
                    ...settings.provider,
                    baseUrl: event.target.value,
                  },
                })
              }
              placeholder="https://api.openai.com/v1"
            />
          </label>

          <label className="field">
            <span>模型</span>
            <input
              value={settings.provider.model}
              onChange={(event) =>
                patch({
                  provider: {
                    ...settings.provider,
                    model: event.target.value,
                  },
                })
              }
              placeholder="gpt-4o-mini"
            />
          </label>

          <div className="field">
            <span>API 密钥</span>
            <div className="key-row">
              <input
                type="password"
                value={apiKey}
                onChange={(event) => {
                  setApiKey(event.target.value);
                  setKeyStatus("idle");
                }}
                placeholder="sk-…"
              />
              <button type="button" className="primary-btn" onClick={saveKey}>
                {keyStatus === "saving" ? "保存中…" : "保存密钥"}
              </button>
            </div>
            {keyStatus === "saved" && (
              <span className="inline-ok">密钥已存入系统钥匙串</span>
            )}
            {keyStatus === "error" && (
              <span className="inline-error">保存失败，请重试</span>
            )}
          </div>
        </section>

        <section className="form-card">
          <h2>翻译语言</h2>
          <div className="two-col">
            <label className="field">
              <span>源语言</span>
              <select
                value={settings.sourceLanguage}
                onChange={(event) => patch({ sourceLanguage: event.target.value })}
              >
                {SOURCE_LANGUAGES.map((language) => (
                  <option key={language.value} value={language.value}>
                    {language.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span>目标语言</span>
              <select
                value={settings.targetLanguage}
                onChange={(event) =>
                  patch({ targetLanguage: event.target.value })
                }
              >
                {targetLanguages.map((language) => (
                  <option key={language.value} value={language.value}>
                    {language.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </section>

        <section className="form-card">
          <h2>通用</h2>
          <label className="toggle-row">
            <span>开机自动启动 Transnap</span>
            <input
              type="checkbox"
              checked={autostart}
              onChange={(event) => toggleAutostart(event.target.checked)}
            />
          </label>
        </section>
      </div>
    </div>
  );
}
