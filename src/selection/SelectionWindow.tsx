import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { toast } from "../components/toast";
import BoyenoteButton from "../components/BoyenoteButton";
import "./selection.css";

interface SelectionResult {
  source: string;
  target: string | null;
  error: string | null;
}

/// Keep in sync with config::TARGET_LANGUAGES.
const LANGUAGES: { value: string; label: string }[] = [
  { value: "zh-Hans", label: "简体中文" },
  { value: "zh-Hant", label: "繁體中文" },
  { value: "en", label: "English" },
  { value: "ja", label: "日本語" },
  { value: "ko", label: "한국어" },
  { value: "fr", label: "Français" },
  { value: "de", label: "Deutsch" },
  { value: "es", label: "Español" },
];

export default function SelectionWindow() {
  const [source, setSource] = useState("");
  const [target, setTarget] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [language, setLanguage] = useState("zh-Hans");

  const applyResult = useCallback((result: SelectionResult) => {
    setSource(result.source);
    setTarget(result.target);
    setError(result.error);
    setLoading(false);
  }, []);

  // Pull the payload once (new window) and subscribe to later refreshes.
  useEffect(() => {
    invoke<SelectionResult | null>("get_selection_result")
      .then((result) => {
        if (result) applyResult(result);
      })
      .catch(() => undefined);

    const unlisten = listen<SelectionResult>("selection-result", (event) => {
      applyResult(event.payload);
    });

    return () => {
      unlisten.then((stop) => stop());
    };
  }, [applyResult]);

  // Reflect the saved target language on mount.
  useEffect(() => {
    invoke<{ targetLanguage: string }>("get_settings")
      .then((settings) => setLanguage(settings.targetLanguage))
      .catch(() => undefined);
  }, []);

  // Esc closes the window.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") getCurrentWindow().close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const runTranslation = useCallback(
    async (text: string) => {
      setLoading(true);
      setError(null);
      try {
        const translated = await invoke<string>("translate_text", { text });
        setTarget(translated);
      } catch (reason) {
        setError(String(reason));
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  const handleRetry = () => {
    if (source) void runTranslation(source);
  };

  const handleLanguage = async (value: string) => {
    setLanguage(value);
    try {
      const settings = await invoke<Record<string, unknown>>("get_settings");
      const updated = { ...settings, targetLanguage: value };
      await invoke("save_settings", { settings: updated });
      if (source) await runTranslation(source);
    } catch (reason) {
      toast.error(`切换失败：${String(reason)}`);
    }
  };

  const handleCopy = async () => {
    if (!target) return;
    try {
      await invoke("copy_text_to_clipboard", { text: target });
      // File the translation in the shelf, mirroring the capture flow. A
      // storage failure is isolated so it can't undo the clipboard copy.
      invoke("record_translation_text", { text: target }).catch(() => {});
      toast.success("已复制");
    } catch {
      toast.error("复制失败");
    }
  };

  return (
    <div className="selection-root">
      <div
        className="selection-titlebar"
        data-tauri-drag-region
        onMouseDown={(event) => {
          if (event.target === event.currentTarget)
            void getCurrentWindow().startDragging();
        }}
      >
        <span className="selection-title">划词翻译</span>
      </div>

      {error ? (
        <div className="selection-error">
          <p className="selection-error-text">{error}</p>
          {source ? (
            <button type="button" className="selection-btn" onClick={handleRetry}>
              重试
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <div className="selection-pane">
            <p className="selection-label">原文</p>
            <div className="selection-text source">{source || "—"}</div>
          </div>

          <div className="selection-pane">
            <p className="selection-label">译文</p>
            <div className="selection-text target">
              {loading ? (
                <span className="selection-loading">翻译中…</span>
              ) : (
                target || "—"
              )}
            </div>
          </div>

          <div className="selection-actions">
            <select
              className="selection-lang"
              value={language}
              onChange={(event) => void handleLanguage(event.target.value)}
            >
              {LANGUAGES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="selection-btn ghost"
              onClick={handleRetry}
              disabled={!source || loading}
            >
              重译
            </button>
            <button
              type="button"
              className="selection-btn primary"
              onClick={() => void handleCopy()}
              disabled={!target}
            >
              复制译文
            </button>
            <BoyenoteButton
              className="selection-btn ghost"
              disabled={!source}
              payload={() => {
                const parts = [`原文：\n\n${source}`];
                if (target) parts.push(`译文：\n\n${target}`);
                return {
                  title:
                    source.length > 30 ? `${source.slice(0, 30)}…` : source,
                  markdown: parts.join("\n\n"),
                };
              }}
            />
          </div>
        </>
      )}
    </div>
  );
}
