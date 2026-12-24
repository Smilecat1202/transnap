/**
 * Shared annotation model and canvas rendering. These are plain TypeScript
 * helpers with no React dependency, so both the inline annotator and unit tests
 * can use the exact same shape drawing and undo data model.
 */

export type Tool =
  | "rect"
  | "ellipse"
  | "arrow"
  | "pencil"
  | "highlight"
  | "mosaic"
  | "blur"
  | "number"
  | "text"
  | "eraser";

interface RectShape {
  type: "rect";
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  lineWidth: number;
}
interface EllipseShape {
  type: "ellipse";
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  lineWidth: number;
}
interface PencilShape {
  type: "pencil";
  points: { x: number; y: number }[];
  color: string;
  lineWidth: number;
}
interface LineStripShape {
  type: "lineStrip";
  // Ordered vertices; consecutive points are joined by straight segments.
  points: { x: number; y: number }[];
  color: string;
  lineWidth: number;
}
interface ArrowShape {
  type: "arrow";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  color: string;
  lineWidth: number;
}
interface HighlightShape {
  type: "highlight";
  x: number;
  y: number;
  w: number;
  h: number;
}
interface MosaicShape {
  type: "mosaic";
  x: number;
  y: number;
  w: number;
  h: number;
  /** Edge length of each pixelated cell, in physical pixels. */
  blockSize: number;
}
interface BlurShape {
  type: "blur";
  x: number;
  y: number;
  w: number;
  h: number;
  /** Gaussian blur radius, in physical pixels. */
  radius: number;
}
interface NumberShape {
  type: "number";
  x: number;
  y: number;
  value: number;
  radius: number;
  color: string;
}
interface TextShape {
  type: "text";
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize: number;
  bold: boolean;
  italic: boolean;
}

export type Shape =
  | RectShape
  | EllipseShape
  | PencilShape
  | LineStripShape
  | ArrowShape
  | MosaicShape
  | BlurShape
  | HighlightShape
  | NumberShape
  | TextShape;

export const COLORS = [
  "#ef4444",
  "#f59e0b",
  "#facc15",
  "#22c55e",
  "#14b8a6",
  "#3b82f6",
  "#6366f1",
  "#a855f7",
  "#ec4899",
  "#1f2937",
  "#6b7280",
  "#ffffff",
];
/* Mosaic cell sizes in logical pixels; the annotator multiplies them by the
   canvas scale to reach physical resolution, like stroke widths. */
export const MOSAIC_BLOCK_SIZES: Record<StrokeWeight, number> = {
  thin: 8,
  medium: 14,
  thick: 24,
};

/* Gaussian blur radii in logical pixels, scaled to physical resolution the
   same way as stroke widths. */
export const BLUR_RADII: Record<StrokeWeight, number> = {
  thin: 4,
  medium: 8,
  thick: 14,
};

/* Adjustable stroke weights, expressed in logical (CSS) pixels. The annotator
   multiplies them by the canvas scale to reach physical resolution. */
export type StrokeWeight = "thin" | "medium" | "thick";
export const STROKE_WIDTHS: Record<StrokeWeight, number> = {
  thin: 1.5,
  medium: 3,
  thick: 6,
};

/* Adjustable text sizes for the text and number tools, in logical pixels. */
export type TextSize = "small" | "medium" | "large";
export const TEXT_SIZES: Record<TextSize, number> = {
  small: 12,
  medium: 16,
  large: 24,
};

export function normRect(x: number, y: number, w: number, h: number) {
  return {
    x: Math.min(x, x + w),
    y: Math.min(y, y + h),
    w: Math.abs(w),
    h: Math.abs(h),
  };
}

/* Hit testing for the eraser. All coordinates are in the same physical pixel
   space as the stored shapes. Stroke/line shapes use a generous tolerance so
   the user does not have to click the exact drawn pixels. */
const HIT_TOLERANCE = 10; // physical px

function distToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(
    0,
    Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2),
  );
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function pointInsideBox(
  x: number,
  y: number,
  box: { x: number; y: number; w: number; h: number },
): boolean {
  return (
    x >= box.x &&
    x <= box.x + box.w &&
    y >= box.y &&
    y <= box.y + box.h
  );
}

/** Whether the point lands on the drawn area of a shape (eraser hit test). */
export function hitTestShape(shape: Shape, x: number, y: number): boolean {
  const tol = HIT_TOLERANCE;
  switch (shape.type) {
    case "rect": {
      // Hollow rectangle: hit when near one of the four edges.
      const r = shape;
      const onHorizontal =
        x >= r.x - tol &&
        x <= r.x + r.w + tol &&
        (Math.abs(y - r.y) <= tol || Math.abs(y - (r.y + r.h)) <= tol);
      const onVertical =
        y >= r.y - tol &&
        y <= r.y + r.h + tol &&
        (Math.abs(x - r.x) <= tol || Math.abs(x - (r.x + r.w)) <= tol);
      return onHorizontal || onVertical;
    }
    case "ellipse": {
      const cx = shape.x + shape.w / 2;
      const cy = shape.y + shape.h / 2;
      const rx = shape.w / 2;
      const ry = shape.h / 2;
      if (rx === 0 || ry === 0) return false;
      const normalized = Math.sqrt(
        ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2,
      );
      return Math.abs(normalized - 1) <= tol / Math.min(rx, ry);
    }
    case "arrow":
      return (
        distToSegment(x, y, shape.x1, shape.y1, shape.x2, shape.y2) <= tol
      );
    case "pencil":
    case "lineStrip":
      for (let i = 0; i < shape.points.length - 1; i++) {
        const a = shape.points[i];
        const b = shape.points[i + 1];
        if (distToSegment(x, y, a.x, a.y, b.x, b.y) <= tol) return true;
      }
      // A single vertex with no segment still counts when the cursor is on it.
      return shape.points.length === 1 &&
        Math.hypot(x - shape.points[0].x, y - shape.points[0].y) <= tol;
    case "highlight":
    case "mosaic":
    case "blur":
      return pointInsideBox(x, y, shape);
    case "number":
      return Math.hypot(x - shape.x, y - shape.y) <= shape.radius;
    case "text": {
      const width = shape.text.length * shape.fontSize;
      return (
        x >= shape.x &&
        x <= shape.x + width &&
        y >= shape.y &&
        y <= shape.y + shape.fontSize * 1.2
      );
    }
  }
}

// Colour of the eraser hover affordance. Red signals the pending deletion.
const ERASER_HIGHLIGHT = "#ef4444";

/**
 * Trace the shape's own outline (not a bounding box) in red with a glow, so
 * the highlight hugs exactly what a press will delete.
 */
function highlightShapeOutline(
  ctx: CanvasRenderingContext2D,
  shape: Shape,
): void {
  ctx.save();
  ctx.strokeStyle = ERASER_HIGHLIGHT;
  ctx.fillStyle = ERASER_HIGHLIGHT;
  ctx.shadowColor = ERASER_HIGHLIGHT;
  ctx.shadowBlur = 12;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  // Keep the highlight legible even for very thin annotations.
  const boldWidth = (width: number) => Math.max(width, 3);
  switch (shape.type) {
    case "rect":
      ctx.lineWidth = boldWidth(shape.lineWidth);
      ctx.strokeRect(shape.x, shape.y, shape.w, shape.h);
      break;
    case "ellipse":
      ctx.lineWidth = boldWidth(shape.lineWidth);
      ctx.beginPath();
      ctx.ellipse(
        shape.x + shape.w / 2,
        shape.y + shape.h / 2,
        shape.w / 2,
        shape.h / 2,
        0,
        0,
        Math.PI * 2,
      );
      ctx.stroke();
      break;
    case "pencil":
    case "lineStrip":
      if (shape.points.length > 0) {
        ctx.lineWidth = boldWidth(shape.lineWidth);
        ctx.beginPath();
        ctx.moveTo(shape.points[0].x, shape.points[0].y);
        for (const p of shape.points.slice(1)) ctx.lineTo(p.x, p.y);
        ctx.stroke();
      }
      break;
    case "arrow":
      ctx.lineWidth = boldWidth(shape.lineWidth);
      drawArrow(ctx, shape);
      break;
    case "number":
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(shape.x, shape.y, shape.radius, 0, Math.PI * 2);
      ctx.stroke();
      break;
    case "highlight":
    case "mosaic":
    case "blur":
      // Filled regions: trace their area boundary.
      ctx.lineWidth = 3;
      ctx.strokeRect(shape.x, shape.y, shape.w, shape.h);
      break;
    case "text":
      // A label has no stroke path; tint the glyphs themselves with the glow.
      ctx.font = `${shape.italic ? "italic " : ""}${shape.bold ? "700 " : "400 "}${shape.fontSize}px -apple-system, "Segoe UI", sans-serif`;
      ctx.textBaseline = "top";
      ctx.fillText(shape.text, shape.x, shape.y);
      break;
  }
  ctx.restore();
}

function drawArrow(ctx: CanvasRenderingContext2D, s: ArrowShape) {
  const angle = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
  const head = 10 + s.lineWidth * 2;
  // Stroke the shaft and each barb as separate subpaths so the tip has no line
  // join: a continuous shaft-to-barb path would add an asymmetric miter spike.
  ctx.beginPath();
  ctx.moveTo(s.x1, s.y1);
  ctx.lineTo(s.x2, s.y2);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(s.x2, s.y2);
  ctx.lineTo(
    s.x2 - head * Math.cos(angle - Math.PI / 6),
    s.y2 - head * Math.sin(angle - Math.PI / 6),
  );
  ctx.moveTo(s.x2, s.y2);
  ctx.lineTo(
    s.x2 - head * Math.cos(angle + Math.PI / 6),
    s.y2 - head * Math.sin(angle + Math.PI / 6),
  );
  ctx.stroke();
}

function drawMosaic(
  ctx: CanvasRenderingContext2D,
  s: MosaicShape,
) {
  const canvasW = ctx.canvas.width;
  const canvasH = ctx.canvas.height;

  const x = Math.max(0, Math.round(s.x));
  const y = Math.max(0, Math.round(s.y));
  const w = Math.min(canvasW - x, Math.round(s.w));
  const h = Math.min(canvasH - y, Math.round(s.h));
  if (w <= 0 || h <= 0) return;

  // Sample the composited frame (base + earlier annotations) so the mosaic
  // pixelates whatever is beneath it, not just the original screenshot.
  const frame = ctx.getImageData(x, y, w, h).data;

  const block = Math.max(2, Math.round(s.blockSize));
  for (let bx = 0; bx < w; bx += block) {
    for (let by = 0; by < h; by += block) {
      const bw = Math.min(block, w - bx);
      const bh = Math.min(block, h - by);
      const cx = Math.min(bx + (bw >> 1), w - 1);
      const cy = Math.min(by + (bh >> 1), h - 1);
      const offset = (cy * w + cx) * 4;
      ctx.fillStyle = `rgb(${frame[offset]},${frame[offset + 1]},${frame[offset + 2]})`;
      ctx.fillRect(x + bx, y + by, bw, bh);
    }
  }
}

/** One horizontal box-blur pass with a sliding window and edge clamping. */
function boxBlurHorizontal(
  src: Uint8ClampedArray,
  dst: Uint8ClampedArray,
  w: number,
  h: number,
  r: number,
) {
  const div = r * 2 + 1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumA = 0;
    for (let k = -r; k <= r; k++) {
      const idx = row + Math.min(w - 1, Math.max(0, k)) * 4;
      sumR += src[idx];
      sumG += src[idx + 1];
      sumB += src[idx + 2];
      sumA += src[idx + 3];
    }
    for (let x = 0; x < w; x++) {
      const cur = row + x * 4;
      dst[cur] = sumR / div;
      dst[cur + 1] = sumG / div;
      dst[cur + 2] = sumB / div;
      dst[cur + 3] = sumA / div;
      const xOut = Math.min(w - 1, Math.max(0, x - r));
      const xIn = Math.min(w - 1, Math.max(0, x + r + 1));
      const iOut = row + xOut * 4;
      const iIn = row + xIn * 4;
      sumR += src[iIn] - src[iOut];
      sumG += src[iIn + 1] - src[iOut + 1];
      sumB += src[iIn + 2] - src[iOut + 2];
      sumA += src[iIn + 3] - src[iOut + 3];
    }
  }
}

/** One vertical box-blur pass with a sliding window and edge clamping. */
function boxBlurVertical(
  src: Uint8ClampedArray,
  dst: Uint8ClampedArray,
  w: number,
  h: number,
  r: number,
) {
  const div = r * 2 + 1;
  for (let x = 0; x < w; x++) {
    const col = x * 4;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumA = 0;
    for (let k = -r; k <= r; k++) {
      const idx = col + Math.min(h - 1, Math.max(0, k)) * w * 4;
      sumR += src[idx];
      sumG += src[idx + 1];
      sumB += src[idx + 2];
      sumA += src[idx + 3];
    }
    for (let y = 0; y < h; y++) {
      const cur = col + y * w * 4;
      dst[cur] = sumR / div;
      dst[cur + 1] = sumG / div;
      dst[cur + 2] = sumB / div;
      dst[cur + 3] = sumA / div;
      const yOut = Math.min(h - 1, Math.max(0, y - r));
      const yIn = Math.min(h - 1, Math.max(0, y + r + 1));
      const iOut = col + yOut * w * 4;
      const iIn = col + yIn * w * 4;
      sumR += src[iIn] - src[iOut];
      sumG += src[iIn + 1] - src[iOut + 1];
      sumB += src[iIn + 2] - src[iOut + 2];
      sumA += src[iIn + 3] - src[iOut + 3];
    }
  }
}

function drawBlur(
  ctx: CanvasRenderingContext2D,
  s: BlurShape,
) {
  const canvasW = ctx.canvas.width;
  const canvasH = ctx.canvas.height;
  const x = Math.max(0, Math.round(s.x));
  const y = Math.max(0, Math.round(s.y));
  const w = Math.min(canvasW - x, Math.round(s.w));
  const h = Math.min(canvasH - y, Math.round(s.h));
  if (w <= 0 || h <= 0) return;

  const radius = Math.max(1, Math.round(s.radius));
  // Sample a margin around the target so the blur can pull in pixels just
  // outside the region; this keeps the region edges soft instead of hard.
  const sx0 = Math.max(0, x - radius);
  const sy0 = Math.max(0, y - radius);
  const sx1 = Math.min(canvasW, x + w + radius);
  const sy1 = Math.min(canvasH, y + h + radius);
  const sw = sx1 - sx0;
  const sh = sy1 - sy0;

  // Sample the composited frame (base + earlier annotations) so the blur
  // obscures whatever is beneath it, not just the original screenshot.
  const frame = ctx.getImageData(sx0, sy0, sw, sh);
  const src = frame.data;
  const buf = new Uint8ClampedArray(src.length);
  // Three stacked box passes approximate a Gaussian while staying a separable,
  // linear-time filter; ctx.filter is unavailable in WKWebView.
  for (let pass = 0; pass < 3; pass++) {
    boxBlurHorizontal(src, buf, sw, sh, radius);
    boxBlurVertical(buf, src, sw, sh, radius);
  }

  // Copy only the requested rectangle back onto the destination.
  const ox = x - sx0;
  const oy = y - sy0;
  const out = ctx.createImageData(w, h);
  for (let row = 0; row < h; row++) {
    const from = ((oy + row) * sw + ox) * 4;
    out.data.set(src.subarray(from, from + w * 4), row * w * 4);
  }
  ctx.putImageData(out, x, y);
}

/**
 * Paint every committed shape onto the canvas, assuming the base image is
 * already drawn. Mosaic/blur sample the composited target canvas, so earlier
 * annotations beneath them are covered as well.
 */
export function renderShapes(
  ctx: CanvasRenderingContext2D,
  shapes: Shape[],
  highlightIndex?: number,
) {
  shapes.forEach((shape, i) => {
    ctx.save();
    switch (shape.type) {
      case "rect":
        ctx.strokeStyle = shape.color;
        ctx.lineWidth = shape.lineWidth;
        ctx.strokeRect(shape.x, shape.y, shape.w, shape.h);
        break;
      case "ellipse":
        ctx.strokeStyle = shape.color;
        ctx.lineWidth = shape.lineWidth;
        ctx.beginPath();
        ctx.ellipse(
          shape.x + shape.w / 2,
          shape.y + shape.h / 2,
          shape.w / 2,
          shape.h / 2,
          0,
          0,
          Math.PI * 2,
        );
        ctx.stroke();
        break;
      case "pencil":
        if (shape.points.length > 0) {
          ctx.strokeStyle = shape.color;
          ctx.lineWidth = shape.lineWidth;
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          ctx.beginPath();
          ctx.moveTo(shape.points[0].x, shape.points[0].y);
          for (const p of shape.points.slice(1)) ctx.lineTo(p.x, p.y);
          ctx.stroke();
        }
        break;
      case "lineStrip":
        if (shape.points.length > 0) {
          ctx.strokeStyle = shape.color;
          ctx.lineWidth = shape.lineWidth;
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          ctx.beginPath();
          ctx.moveTo(shape.points[0].x, shape.points[0].y);
          for (const p of shape.points.slice(1)) ctx.lineTo(p.x, p.y);
          ctx.stroke();
        }
        break;
      case "arrow":
        ctx.strokeStyle = shape.color;
        ctx.lineWidth = shape.lineWidth;
        ctx.lineCap = "round";
        drawArrow(ctx, shape);
        break;
      case "highlight":
        ctx.globalAlpha = 0.4;
        ctx.fillStyle = "#facc15";
        ctx.fillRect(shape.x, shape.y, shape.w, shape.h);
        break;
      case "mosaic":
        drawMosaic(ctx, shape);
        break;
      case "blur":
        drawBlur(ctx, shape);
        break;
      case "number":
        ctx.fillStyle = shape.color;
        ctx.beginPath();
        ctx.arc(shape.x, shape.y, shape.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.font = `700 ${Math.round(shape.radius * 1.25)}px -apple-system, sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(String(shape.value), shape.x, shape.y + 1);
        break;
      case "text":
        ctx.fillStyle = shape.color;
        ctx.font = `${shape.italic ? "italic " : ""}${shape.bold ? "700 " : "400 "}${shape.fontSize}px -apple-system, "Segoe UI", sans-serif`;
        ctx.textBaseline = "top";
        ctx.fillText(shape.text, shape.x, shape.y);
        break;
    }
    ctx.restore();
    if (i === highlightIndex) highlightShapeOutline(ctx, shape);
  });
}

/** Paint the base image then every committed shape onto the annotation canvas. */
export function render(
  ctx: CanvasRenderingContext2D,
  base: HTMLCanvasElement,
  shapes: Shape[],
  canvasWidth: number,
  canvasHeight: number,
  highlightIndex?: number,
) {
  ctx.clearRect(0, 0, canvasWidth, canvasHeight);
  ctx.drawImage(base, 0, 0);
  renderShapes(ctx, shapes, highlightIndex);
}
