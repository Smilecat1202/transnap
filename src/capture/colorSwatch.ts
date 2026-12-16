/// Render a colour swatch (rounded block with its hex label) into a transparent
/// PNG for pinning. The label colour is chosen from the swatch's relative
/// luminance so it stays readable on both light and dark picked colours. The
/// whole card is painted at device pixel ratio for crisp HiDPI output.

import { rgbToHex } from "./color";

export interface SwatchPinResult {
  png: Uint8Array;
  width: number;
  height: number;
}

const CARD_WIDTH = 150;
const CARD_HEIGHT = 104;
const CORNER_RADIUS = 12;
const LABEL_SIZE = 19;

/// Relative luminance (0..1) using the sRGB Rec. 709 coefficients.
export function relativeLuminance(r: number, g: number, b: number): number {
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

/// Pick a readable label colour for a fill of the given channels.
export function contrastTextColor(r: number, g: number, b: number): string {
  return relativeLuminance(r, g, b) > 0.55
    ? "rgba(15, 23, 42, 0.92)"
    : "rgba(255, 255, 255, 0.95)";
}

function roundedRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  context.beginPath();
  context.moveTo(x + radius, y);
  context.arcTo(x + width, y, x + width, y + height, radius);
  context.arcTo(x + width, y + height, x, y + height, radius);
  context.arcTo(x, y + height, x, y, radius);
  context.arcTo(x, y, x + width, y, radius);
  context.closePath();
}

export async function renderColorSwatchToPng(
  r: number,
  g: number,
  b: number,
): Promise<SwatchPinResult> {
  const dpr = window.devicePixelRatio || 1;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(CARD_WIDTH * dpr);
  canvas.height = Math.ceil(CARD_HEIGHT * dpr);

  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas context unavailable");
  context.scale(dpr, dpr);

  // Filled rounded card.
  roundedRect(context, 0.5, 0.5, CARD_WIDTH - 1, CARD_HEIGHT - 1, CORNER_RADIUS);
  context.fillStyle = rgbToHex(r, g, b);
  context.fill();

  // Subtle outline keeps the card edge visible on matching backgrounds.
  context.lineWidth = 1;
  context.strokeStyle = "rgba(0, 0, 0, 0.28)";
  context.stroke();

  // Hex label near the bottom, in a contrast colour.
  context.font = `600 ${LABEL_SIZE}px -apple-system, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillStyle = contrastTextColor(r, g, b);
  context.fillText(rgbToHex(r, g, b), CARD_WIDTH / 2, CARD_HEIGHT - 26);

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png"),
  );
  if (!blob) throw new Error("png encoding failed");

  return {
    png: new Uint8Array(await blob.arrayBuffer()),
    width: CARD_WIDTH,
    height: CARD_HEIGHT,
  };
}
