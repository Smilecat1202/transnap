import { invoke } from "@tauri-apps/api/core";

// The idle timeout is measured in minutes, so a 1s throttle keeps the IPC
// overhead negligible even on pointer moves while staying well within tolerance.
const THROTTLE_MS = 1000;

let lastSent = 0;
let trailingScheduled = false;

function send() {
  lastSent = Date.now();
  invoke("mark_capture_activity").catch(() => undefined);
}

/**
 * Report a user interaction so the backend watchdog keeps the capture session
 * alive. Leading-edge fires immediately; a trailing call guarantees the final
 * interaction is recorded even when events arrive in a burst.
 */
export function markActivity() {
  const now = Date.now();
  const elapsed = now - lastSent;
  if (elapsed >= THROTTLE_MS) {
    send();
    return;
  }
  if (trailingScheduled) {
    return;
  }
  trailingScheduled = true;
  window.setTimeout(() => {
    trailingScheduled = false;
    send();
  }, THROTTLE_MS - elapsed);
}
