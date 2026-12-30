// Unified launch-at-login API.
//
// macOS drives a modern Service Management agent (SMAppService) through the
// custom commands in login_item.rs. Windows keeps tauri-plugin-autostart, which
// writes the current-user Run registry key. The UI only sees these three
// functions and never branches on platform itself.

import { invoke } from "@tauri-apps/api/core";
import {
  disable as windowsDisable,
  enable as windowsEnable,
  isEnabled as windowsIsEnabled,
} from "@tauri-apps/plugin-autostart";

const isMac = () => /mac/i.test(navigator.userAgent);

/** Turn launch-at-login on. */
export async function enableAutostart(): Promise<void> {
  if (isMac()) {
    await invoke("enable_login_item");
  } else {
    await windowsEnable();
  }
}

/** Turn launch-at-login off. */
export async function disableAutostart(): Promise<void> {
  if (isMac()) {
    await invoke("disable_login_item");
  } else {
    await windowsDisable();
  }
}

/** Whether launch-at-login is currently enabled and approved. */
export async function autostartEnabled(): Promise<boolean> {
  if (isMac()) {
    return invoke<boolean>("login_item_is_enabled");
  }
  return windowsIsEnabled();
}
