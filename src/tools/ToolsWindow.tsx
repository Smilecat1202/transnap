import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import OverviewTool from "./OverviewTool";
import QrTool from "./QrTool";
import BatchTool from "./BatchTool";
import OcrTool from "./OcrTool";
import TextTool from "./TextTool";
import SecurityTool from "./SecurityTool";
import SleepTool from "./SleepTool";
import RenameTool from "./RenameTool";
import type { AppSettings } from "../capture/types";
import "./tools.css";

type ToolKey =
  | "overview"
  | "qr"
  | "batch"
  | "ocr"
  | "text"
  | "security"
  | "sleep"
  | "rename";

const CORE_TABS: { key: ToolKey; label: string }[] = [
  { key: "overview", label: "概览" },
  { key: "qr", label: "二维码" },
  { key: "batch", label: "图片批处理" },
  { key: "ocr", label: "文字识别" },
];

const ADVANCED_TABS: { key: ToolKey; label: string }[] = [
  { key: "text", label: "文本工具" },
  { key: "security", label: "安全工具" },
  { key: "sleep", label: "防休眠" },
  { key: "rename", label: "批量重命名" },
];

function keyFromHash(valid: ToolKey[]): ToolKey {
  const part = window.location.hash.replace("#/tools/", "").split("?")[0];
  return valid.includes(part as ToolKey) ? (part as ToolKey) : "overview";
}

export default function ToolsWindow() {
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [active, setActive] = useState<ToolKey>("overview");

  useEffect(() => {
    let unlisten: (() => void) | undefined;

    const apply = (settings: AppSettings) => {
      setShowAdvanced(settings.showAdvancedTools);
      const valid = [
        ...CORE_TABS.map((tab) => tab.key),
        ...(settings.showAdvancedTools
          ? ADVANCED_TABS.map((tab) => tab.key)
          : []),
      ];
      setActive((current) => {
        if (valid.includes(current)) return current;
        // The active tool was hidden; fall back to the overview.
        window.location.hash = "#/tools/overview";
        return "overview";
      });
    };

    invoke<AppSettings>("get_settings")
      .then((settings) => {
        apply(settings);
        setActive(keyFromHash([
          ...CORE_TABS.map((tab) => tab.key),
          ...(settings.showAdvancedTools
            ? ADVANCED_TABS.map((tab) => tab.key)
            : []),
        ]));
      })
      .catch(() => undefined);

    listen<AppSettings>("settings-changed", (event) =>
      apply(event.payload),
    ).then((cleanup) => {
      unlisten = cleanup;
    });

    return () => unlisten?.();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") getCurrentWindow().close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const select = (key: ToolKey) => {
    window.location.hash = `#/tools/${key}`;
    setActive(key);
  };

  const tabs = showAdvanced ? [...CORE_TABS, ...ADVANCED_TABS] : CORE_TABS;

  return (
    <div className="tools-shell">
      <header
        className="tools-header"
        data-tauri-drag-region
        onMouseDown={(event) => {
          if (event.target === event.currentTarget)
            void getCurrentWindow().startDragging();
        }}
      >
        <nav className="tools-tabs">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              className={active === tab.key ? "tools-tab active" : "tools-tab"}
              onClick={() => select(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="tools-content">
        {active === "overview" && (
          <OverviewTool onNavigate={(key) => select(key as ToolKey)} />
        )}
        {active === "qr" && <QrTool />}
        {active === "batch" && <BatchTool />}
        {active === "ocr" && <OcrTool />}
        {active === "text" && <TextTool />}
        {active === "security" && <SecurityTool />}
        {active === "sleep" && <SleepTool />}
        {active === "rename" && <RenameTool />}
      </main>
    </div>
  );
}
