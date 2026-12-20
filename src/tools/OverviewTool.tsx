import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { formatAccelerator } from "./accelerator";
import type { AppSettings } from "../capture/types";

interface OverviewToolProps {
  onNavigate: (tool: string) => void;
}

const GLOBAL_KEYS: {
  field: keyof Pick<
    AppSettings,
    "captureShortcut" | "historyShortcut" | "plainTextShortcut"
  >;
  label: string;
  desc: string;
}[] = [
  {
    field: "captureShortcut",
    label: "截图",
    desc: "冻结屏幕并选择区域",
  },
  {
    field: "historyShortcut",
    label: "剪贴板历史",
    desc: "搜索复制过的文本与图片",
  },
  {
    field: "plainTextShortcut",
    label: "纯文本粘贴",
    desc: "剥离格式，粘贴干净文本",
  },
];

const CAPTURE_KEYS: { keys: string; label: string }[] = [
  { keys: "Escape", label: "取消截图；标注时先返回选区" },
  { keys: "Enter", label: "复制选区" },
  { keys: "Tab", label: "切换窗口自动检测" },
  { keys: "方向键", label: "移动选区" },
  { keys: "Shift+方向键", label: "调整选区大小" },
  { keys: "KeyC", label: "取色时复制颜色" },
  { keys: "Shift", label: "取色时切换 HEX / RGB" },
];

const MOUSE_KEYS: { keys: string; label: string }[] = [
  { keys: "双击", label: "复制选区" },
  { keys: "右键", label: "取消截图" },
];

const CORE_TOOLS: { key: string; label: string; desc: string }[] = [
  { key: "qr", label: "二维码", desc: "文本或链接生成二维码，识别图片中的码" },
  { key: "batch", label: "图片批处理", desc: "批量转换格式、压缩、调整尺寸" },
  { key: "ocr", label: "文字识别", desc: "离线 OCR，提取图片中的文字" },
];

const ADVANCED_TOOLS: { key: string; label: string; desc: string }[] = [
  { key: "text", label: "文本工具", desc: "JSON、Base64、URL、命名、简繁" },
  { key: "security", label: "安全工具", desc: "密码生成与文件哈希校验" },
  { key: "sleep", label: "防休眠", desc: "阻止系统睡眠或屏幕熄灭" },
  { key: "rename", label: "批量重命名", desc: "规则化批量改名，可预览" },
];

export default function OverviewTool({ onNavigate }: OverviewToolProps) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [revealing, setRevealing] = useState(false);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let alive = true;

    invoke<AppSettings>("get_settings")
      .then((value) => {
        if (alive) setSettings(value);
      })
      .catch(() => undefined);

    listen<AppSettings>("settings-changed", (event) => {
      if (alive) setSettings(event.payload);
    }).then((cleanup) => {
      unlisten = cleanup;
    });

    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  const revealAdvanced = async () => {
    setRevealing(true);
    try {
      const current = await invoke<AppSettings>("get_settings");
      await invoke("save_settings", {
        settings: { ...current, showAdvancedTools: true },
      });
    } finally {
      setRevealing(false);
    }
  };

  const showAdvanced = settings?.showAdvancedTools ?? false;
  const visibleTools = showAdvanced
    ? [...CORE_TOOLS, ...ADVANCED_TOOLS]
    : CORE_TOOLS;

  return (
    <div className="tool-body overview-body">
      <section className="tool-card">
        <h2>全局快捷键</h2>
        <ul className="overview-key-list">
          {GLOBAL_KEYS.map((item) => {
            const disabled =
              item.field === "plainTextShortcut" &&
              settings !== null &&
              !settings.plainTextEnabled;
            return (
              <li key={item.field}>
                <div className="overview-key-meta">
                  <span className="overview-key-label">{item.label}</span>
                  <span className="overview-key-desc">{item.desc}</span>
                </div>
                <kbd className="overview-kbd" data-disabled={disabled}>
                  {settings
                    ? formatAccelerator(settings[item.field])
                    : "…"}
                </kbd>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="tool-card">
        <h2>截图界面</h2>
        <ul className="overview-key-list">
          {CAPTURE_KEYS.map((item) => (
            <li key={item.keys}>
              <span className="overview-key-desc">{item.label}</span>
              <kbd className="overview-kbd">{formatAccelerator(item.keys)}</kbd>
            </li>
          ))}
          {MOUSE_KEYS.map((item) => (
            <li key={item.keys}>
              <span className="overview-key-desc">{item.label}</span>
              <kbd className="overview-kbd">{item.keys}</kbd>
            </li>
          ))}
        </ul>
      </section>

      <section className="tool-card">
        <h2>小工具</h2>
        <div className="overview-tool-grid">
          {visibleTools.map((tool) => (
            <button
              key={tool.key}
              type="button"
              className="overview-tool-card"
              onClick={() => onNavigate(tool.key)}
            >
              <span className="overview-tool-label">{tool.label}</span>
              <span className="overview-tool-desc">{tool.desc}</span>
            </button>
          ))}
        </div>
        {!showAdvanced && (
          <button
            type="button"
            className="overview-more"
            disabled={revealing}
            onClick={() => void revealAdvanced()}
          >
            {revealing ? "开启中…" : "显示更多工具（文本 / 安全 / 防休眠 / 重命名）"}
          </button>
        )}
      </section>
    </div>
  );
}
