import React from "react";
import ReactDOM from "react-dom/client";
import SettingsPage from "./settings/SettingsPage";
import CaptureOverlay from "./capture/CaptureOverlay";
import PinWindow from "./pin/PinWindow";
import ShelfWindow from "./shelf/ShelfWindow";
import "./index.css";

const hash = window.location.hash;
const isCaptureWindow = hash.startsWith("#/capture");
const isPinWindow = hash.startsWith("#/pin");
const isShelfWindow = hash.startsWith("#/shelf");

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isShelfWindow ? (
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
