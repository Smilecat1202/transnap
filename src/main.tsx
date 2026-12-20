import React from "react";
import ReactDOM from "react-dom/client";
import SettingsPage from "./settings/SettingsPage";
import CaptureOverlay from "./capture/CaptureOverlay";
import PinWindow from "./pin/PinWindow";
import ShelfWindow from "./shelf/ShelfWindow";
import EdgeWindow from "./edge/EdgeWindow";
import HistoryWindow from "./history/HistoryWindow";
import ToolsWindow from "./tools/ToolsWindow";
import SelectionWindow from "./selection/SelectionWindow";
import SelectionBar from "./selection-bar/SelectionBar";
import { initTheme } from "./theme";
import "./theme.css";
import "./index.css";

initTheme();

const hash = window.location.hash;
const isCaptureWindow = hash.startsWith("#/capture");
const isPinWindow = hash.startsWith("#/pin");
const isShelfWindow = hash.startsWith("#/shelf");
const isEdgeWindow = hash.startsWith("#/edge");
const isHistoryWindow = hash.startsWith("#/history");
const isToolsWindow = hash.startsWith("#/tools");
const isSelectionWindow = hash.startsWith("#/selection");
const isSelectionBar = hash.startsWith("#/selection-bar");

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isSelectionBar ? (
      <SelectionBar />
    ) : isSelectionWindow ? (
      <SelectionWindow />
    ) : isToolsWindow ? (
      <ToolsWindow />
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
