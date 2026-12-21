import { invoke } from "@tauri-apps/api/core";

/// Snapshot of the Boyenote integration reported by the backend.
export interface BoyenoteStatus {
  installed: boolean;
  running: boolean;
  port: number | null;
  paired: boolean;
}

/// Content needed to create one Boyenote note.
export interface BoyenotePayload {
  title: string;
  markdown: string;
  tags?: string[];
  /// Absolute path to the captured image; text-only results omit it.
  imagePath?: string | null;
}

export const BOYENOTE_SITE = "https://boyenote.com";

export async function fetchBoyenoteStatus(): Promise<BoyenoteStatus> {
  return invoke<BoyenoteStatus>("boyenote_status");
}

export async function saveToBoyenote(payload: BoyenotePayload): Promise<unknown> {
  return invoke("save_to_boyenote", {
    title: payload.title,
    markdown: payload.markdown,
    tags: payload.tags ?? null,
    imagePath: payload.imagePath ?? null,
  });
}

/// Open the settings window to guide pairing.
export async function openAppSettings(): Promise<void> {
  await invoke("open_settings");
}
