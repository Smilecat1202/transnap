import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import OverviewTool from "./OverviewTool";
import QrTool from "./QrTool";
import BatchTool from "./BatchTool";
import OcrTool from "./OcrTool";
import TextTool from "./TextTool";
import SecurityTool from "./SecurityTool";
import SleepTool from "./SleepTool";
import RenameTool from "./RenameTool";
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

const TABS: { key: ToolKey; label: string }[] = [
  { key: "overview", label: "概览" },
  { key: "qr", label: "二维码" },
  { key: "batch", label: "图片批处理" },
  { key: "ocr", label: "文字识别" },
  { key: "text", label: "文本工具" },
  { key: "security", label: "安全工具" },
  { key: "sleep", label: "防休眠" },
  { key: "rename", label: "批量重命名" },
];

function keyFromHash(): ToolKey {
  const part = window.location.hash.replace("#/tools/", "").split("?")[0];
  return TABS.some((tab) => tab.key === part)
    ? (part as ToolKey)
    : "overview";
}

export default function ToolsWindow() {
  const [active, setActive] = useState<ToolKey>(keyFromHash);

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
          {TABS.map((tab) => (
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
