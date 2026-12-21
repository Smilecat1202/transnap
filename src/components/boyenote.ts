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
  /// In-memory capture bytes for a selection that has not been saved to disk.
  png?: Uint8Array | null;
}

export const BOYENOTE_SITE = "https://boyenote.com";

/// One selectable folder in the open Boyenote vault.
export interface BoyenoteFolder {
  id: string;
  name: string;
  path: string;
  parentId: string | null;
  noteCount: number;
}

/// Folders payload returned by the backend (includes the vault metadata).
export interface BoyenoteFoldersResult {
  vaultName: string;
  folders: BoyenoteFolder[];
}

export async function fetchBoyenoteStatus(): Promise<BoyenoteStatus> {
  return invoke<BoyenoteStatus>("boyenote_status");
}

export async function fetchBoyenoteFolders(): Promise<BoyenoteFoldersResult> {
  return invoke<BoyenoteFoldersResult>("boyenote_folders");
}

export async function saveToBoyenote(payload: BoyenotePayload): Promise<unknown> {
  return invoke("save_to_boyenote", {
    title: payload.title,
    markdown: payload.markdown,
    tags: payload.tags ?? null,
    imagePath: payload.imagePath ?? null,
    png: payload.png ? Array.from(payload.png) : null,
  });
}

/// Open the settings window to guide pairing.
export async function openAppSettings(): Promise<void> {
  await invoke("open_settings");
}
