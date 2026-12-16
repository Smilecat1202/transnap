/// Render plain text into a transparent PNG for pinning. The text wraps at the
/// available width (per character for CJK, per word for Latin) and is drawn at
/// device pixel ratio so it stays crisp on HiDPI screens. Only the glyphs are
/// painted — there is no opaque background covering the desktop.

export interface TextPinResult {
  png: Uint8Array;
  width: number;
  height: number;
}

const FONT_SIZE = 16;
const LINE_HEIGHT = 22;
const PADDING = 14;
const MAX_WIDTH = 520;

function fontStack(): string {
  return `${FONT_SIZE}px -apple-system, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif`;
}

/// Split one paragraph into visual lines that fit within maxWidth.
function wrapParagraph(
  context: CanvasRenderingContext2D,
  paragraph: string,
  maxWidth: number,
): string[] {
  if (paragraph === "") return [""];
  const lines: string[] = [];
  let line = "";

  for (const char of paragraph) {
    const candidate = line + char;
    if (line !== "" && context.measureText(candidate).width > maxWidth) {
      lines.push(line);
      line = char;
    } else {
      line = candidate;
    }
  }
  lines.push(line);
  return lines;
}

export async function renderTextToPng(text: string): Promise<TextPinResult> {
  const dpr = window.devicePixelRatio || 1;
  const measureCanvas = document.createElement("canvas");
  const context = measureCanvas.getContext("2d");
  if (!context) throw new Error("canvas context unavailable");
  context.font = fontStack();

  const maxTextWidth = MAX_WIDTH - PADDING * 2;

  // Honour explicit line breaks, then wrap each paragraph.
  const paragraphs = text.split("\n");
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    lines.push(...wrapParagraph(context, paragraph, maxTextWidth));
  }

  // Width fits the longest line, capped to the max width.
  const textWidth = Math.min(
    maxTextWidth,
    Math.max(...lines.map((line) => context.measureText(line).width)),
  );

  const logicalWidth = Math.ceil(textWidth + PADDING * 2);
  const logicalHeight = Math.ceil(lines.length * LINE_HEIGHT + PADDING * 2);

  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(logicalWidth * dpr);
  canvas.height = Math.ceil(logicalHeight * dpr);
  const drawContext = canvas.getContext("2d");
  if (!drawContext) throw new Error("canvas context unavailable");
  drawContext.scale(dpr, dpr);
  drawContext.font = fontStack();
  drawContext.textBaseline = "top";
  drawContext.fillStyle = "#1f2937";

  lines.forEach((line, index) => {
    drawContext.fillText(line, PADDING, PADDING + index * LINE_HEIGHT);
  });

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png"),
  );
  if (!blob) throw new Error("png encoding failed");

  return {
    png: new Uint8Array(await blob.arrayBuffer()),
    width: logicalWidth,
    height: logicalHeight,
  };
}
