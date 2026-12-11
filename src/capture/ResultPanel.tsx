import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { AppSettings, OcrBlock } from "./types";

interface ResultPanelProps {
  blocks: OcrBlock[];
  translations: string[];
  onRetry: () => void;
  onPin: () => void;
  onAnnotate: () => void;
  onExplain: () => void;
  onClose: () => void;
}

export default function ResultPanel({
  blocks,
  translations,
  onRetry,
  onPin,
  onAnnotate,
  onExplain,
  onClose,
}: ResultPanelProps) {
  const [languages, setLanguages] = useState<[string, string][]>([]);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    invoke<[string, string][]>("target_languages").then(setLanguages).catch(() => undefined);
    invoke<AppSettings>("get_settings").then(setSettings).catch(() => undefined);
  }, []);

  const copyTranslations = async () => {
    try {
      await navigator.clipboard.writeText(translations.join("\n"));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  const switchLanguage = async (code: string) => {
    if (!settings || code === settings.targetLanguage) return;
    const next: AppSettings = { ...settings, targetLanguage: code };
    await invoke("save_settings", { settings: next });
    setSettings(next);
    onRetry();
  };

  return (
    <div className="result-panel">
      <div className="result-panel-toolbar">
        <select
          className="result-language"
          value={settings?.targetLanguage ?? ""}
          onChange={(event) => switchLanguage(event.target.value)}
        >
          {languages.map(([code, name]) => (
            <option key={code} value={code}>
              {name}
            </option>
          ))}
        </select>
        <button type="button" onClick={copyTranslations}>
          {copied ? "已复制" : "复制译文"}
        </button>
        <button type="button" onClick={onPin}>
          贴到屏幕
        </button>
        <button type="button" onClick={onAnnotate}>
          标注
        </button>
        <button type="button" onClick={onExplain}>
          AI 解释
        </button>
        <button type="button" onClick={onRetry}>
          重新翻译
        </button>
        <button type="button" onClick={onClose}>
          完成
        </button>
      </div>

      <div className="result-pairs">
        {blocks.map((block, index) => (
          <div className="result-pair" key={index}>
            <div className="result-source">{block.text}</div>
            <div className="result-target">{translations[index]}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
