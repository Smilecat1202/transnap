import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ToolKey } from "./tool-meta";
import QrTool from "./QrTool";
import BatchTool from "./BatchTool";
import OcrTool from "./OcrTool";
import TextTool from "./TextTool";
import SecurityTool from "./SecurityTool";
import SleepTool from "./SleepTool";
import RenameTool from "./RenameTool";
import "./tools.css";

function keyFromHash(): ToolKey {
  const part = window.location.hash.replace("#/tool/", "").split("?")[0];
  return part as ToolKey;
}

export default function ToolWindow() {
  const tool = keyFromHash();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        void getCurrentWindow().close();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  switch (tool) {
    case "qr":
      return <QrTool />;
    case "batch":
      return <BatchTool />;
    case "ocr":
      return <OcrTool />;
    case "text":
      return <TextTool />;
    case "security":
      return <SecurityTool />;
    case "sleep":
      return <SleepTool />;
    case "rename":
      return <RenameTool />;
    default:
      return <QrTool />;
  }
}
