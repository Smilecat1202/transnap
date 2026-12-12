import { invoke } from "@tauri-apps/api/core";
import type { AppSettings } from "./capture/types";

export type ThemePreference = "light" | "dark" | "system";
type ResolvedTheme = "light" | "dark";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function isThemePreference(value: unknown): value is ThemePreference {
  return value === "light" || value === "dark" || value === "system";
}

function resolve(preference: ThemePreference): ResolvedTheme {
  if (preference === "system") {
    return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
  }
  return preference;
}

function render(preference: ThemePreference) {
  document.documentElement.dataset.theme = resolve(preference);
}

/** The active preference, kept in sync across the settings page. */
let activePreference: ThemePreference = "system";

/** Apply a user-chosen preference immediately (used by the settings page). */
export function setThemePreference(preference: ThemePreference) {
  activePreference = preference;
  render(preference);
  // Keep the native material appearance in sync with the in-page theme.
  invoke("set_native_theme", { theme: preference }).catch(() => {});
}

/**
 * Initialise theming for any window: paint a concrete light/dark value before
 * the first paint, follow the system appearance while in "system" mode, then
 * load the persisted preference.
 */
export function initTheme() {
  // Paint a concrete value straight away so no window is left without a theme.
  render(activePreference);

  window.matchMedia(DARK_QUERY).addEventListener("change", () => {
    if (activePreference === "system") render("system");
  });

  invoke<AppSettings>("get_settings")
    .then((settings) => {
      if (isThemePreference(settings.theme)) {
        setThemePreference(settings.theme);
      }
    })
    .catch(() => {});
}
