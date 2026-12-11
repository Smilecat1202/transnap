import React from "react";
import ReactDOM from "react-dom/client";
import SettingsPage from "./settings/SettingsPage";
import CaptureOverlay from "./capture/CaptureOverlay";
import "./index.css";

const isCaptureWindow = window.location.hash.startsWith("#/capture");

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isCaptureWindow ? <CaptureOverlay /> : <SettingsPage />}
  </React.StrictMode>,
);
