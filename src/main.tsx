import React from "react";
import ReactDOM from "react-dom/client";
import SettingsPage from "./settings/SettingsPage";
import CaptureOverlay from "./capture/CaptureOverlay";
import PinWindow from "./pin/PinWindow";
import ShelfWindow from "./shelf/ShelfWindow";
import EdgeWindow from "./edge/EdgeWindow";
import HistoryWindow from "./history/HistoryWindow";
import ToolWindow from "./tools/ToolWindow";
import SelectionWindow from "./selection/SelectionWindow";
import { initTheme } from "./theme";
import "./theme.css";
import "./index.css";

initTheme();

// Tag the root so platform-specific CSS can switch Windows to opaque surfaces.
if (navigator.userAgent.includes("Windows")) {
  document.documentElement.classList.add("os-windows");
}

const hash = window.location.hash;
const isCaptureWindow = hash.startsWith("#/capture");
const isPinWindow = hash.startsWith("#/pin");
const isShelfWindow = hash.startsWith("#/shelf");
const isEdgeWindow = hash.startsWith("#/edge");
const isHistoryWindow = hash.startsWith("#/history");
const isToolWindow = hash.startsWith("#/tool/");
const isSelectionWindow = hash.startsWith("#/selection");

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isSelectionWindow ? (
      <SelectionWindow />
    ) : isToolWindow ? (
      <ToolWindow />
    ) : isHistoryWindow ? (
      <HistoryWindow />
    ) : isEdgeWindow ? (
      <EdgeWindow />
    ) : isShelfWindow ? (
      <ShelfWindow />
    ) : isPinWindow ? (
      <PinWindow />
    ) : isCaptureWindow ? (
      <CaptureOverlay />
    ) : (
      <SettingsPage />
    )}
  </React.StrictMode>,
);
