import React from "react";
import ReactDOM from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import SettingsPage from "./settings/SettingsPage";
import CaptureOverlay from "./capture/CaptureOverlay";
import PinWindow from "./pin/PinWindow";
import PinToolbar from "./pin/PinToolbar";
import ShelfWindow from "./shelf/ShelfWindow";
import EdgeWindow from "./edge/EdgeWindow";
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
// Check pinbar before the generic pin route: "#/pinbar" also starts with "#/pin".
const isPinBarWindow = hash.startsWith("#/pinbar");
const isPinWindow = hash.startsWith("#/pin?");
const isShelfWindow = hash.startsWith("#/shelf");
const isEdgeWindow = hash.startsWith("#/edge");
const isToolWindow = hash.startsWith("#/tool/");
const isSelectionWindow = hash.startsWith("#/selection");

// Pin windows are transparent overlays; tag them so the opaque Windows
// surface background (meant for solid settings/shelf windows) does not apply.
if (isPinWindow || isPinBarWindow) {
  document.documentElement.classList.add("pin-window");
}

// Capture overlays own the solid slate backing on Windows; tag them so that
// opaque background does not leak into the shelf or other solid windows.
if (isCaptureWindow) {
  document.documentElement.classList.add("capture-window");
}

// Shelf panels are transparent overlays (only the cards are opaque), matching
// macOS; tag them so the solid Windows window background does not apply.
if (isShelfWindow) {
  document.documentElement.classList.add("shelf-window");
}

// The native window starts hidden (visible: false) so a WebView2 cold start can
// never flash a white screen. The normal reveal happens from <MainWindowReady/>
// below after React's first real commit, so the window shows the actual UI (not
// the HTML splash). This timeout is only a safety net in case React never mounts.
// Secondary windows carry a hash and control their own visibility in Rust.
if (!hash) {
  window.setTimeout(() => invoke("reveal_main_window").catch(() => {}), 5000);
}

// Mounted only in the main window. useLayoutEffect runs after React has committed
// the real DOM and before paint, so the backend reveals the window onto ready UI.
function MainWindowReady() {
  React.useLayoutEffect(() => {
    invoke("reveal_main_window").catch(() => {});
  }, []);
  return null;
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {!hash && <MainWindowReady />}
    {isSelectionWindow ? (
      <SelectionWindow />
    ) : isToolWindow ? (
      <ToolWindow />
    ) : isEdgeWindow ? (
      <EdgeWindow />
    ) : isShelfWindow ? (
      <ShelfWindow />
    ) : isPinBarWindow ? (
      <PinToolbar />
    ) : isPinWindow ? (
      <PinWindow />
    ) : isCaptureWindow ? (
      <CaptureOverlay />
    ) : (
      <SettingsPage />
    )}
  </React.StrictMode>,
);
