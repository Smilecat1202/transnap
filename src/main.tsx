import React from "react";
import ReactDOM from "react-dom/client";
import SettingsPage from "./settings/SettingsPage";
import CaptureOverlay from "./capture/CaptureOverlay";
import PinWindow from "./pin/PinWindow";
import "./index.css";

const hash = window.location.hash;
const isCaptureWindow = hash.startsWith("#/capture");
const isPinWindow = hash.startsWith("#/pin");

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isPinWindow ? (
      <PinWindow />
    ) : isCaptureWindow ? (
      <CaptureOverlay />
    ) : (
      <SettingsPage />
    )}
  </React.StrictMode>,
);
