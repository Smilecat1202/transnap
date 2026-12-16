/**
 * Color helpers for the on-screen color picker. Kept as pure functions so the
 * hex conversion and frame sampling are unit-testable without a webview.
 */

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Clamp a numeric channel into an integer byte in 0..255. */
export function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

/** Convert RGB channels to an uppercase `#RRGGBB` string. */
export function rgbToHex(r: number, g: number, b: number): string {
  const hex = (value: number) => clampByte(value).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`.toUpperCase();
}

/** Format channels as an `r, g, b` triple (Snipaste style). */
export function rgbToText(r: number, g: number, b: number): string {
  return `${clampByte(r)}, ${clampByte(g)}, ${clampByte(b)}`;
}

/** Read the pixel at a physical (frame) coordinate, clamped to the frame.
 * Coordinates are frame-space and can far exceed 255, so they must not use
 * the byte-channel clamp. */
export function sampleRgba(
  data: ImageData,
  physicalX: number,
  physicalY: number,
): Rgba {
  const x = Math.max(0, Math.min(data.width - 1, Math.round(physicalX)));
  const y = Math.max(0, Math.min(data.height - 1, Math.round(physicalY)));
  const offset = (y * data.width + x) * 4;
  const d = data.data;
  return { r: d[offset], g: d[offset + 1], b: d[offset + 2], a: d[offset + 3] };
}
