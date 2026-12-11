import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import CaptureOverlay from "./capture/CaptureOverlay";

const isCaptureWindow = window.location.hash.startsWith("#/capture");

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isCaptureWindow ? <CaptureOverlay /> : <App />}
  </React.StrictMode>,
);
