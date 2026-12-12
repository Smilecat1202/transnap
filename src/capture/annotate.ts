/**
 * Shared annotation model and canvas rendering. These are plain TypeScript
 * helpers with no React dependency, so both the inline annotator and unit tests
 * can use the exact same shape drawing and undo data model.
 */

export type Tool =
  | "select"
  | "rect"
  | "ellipse"
  | "arrow"
  | "pencil"
  | "highlight"
  | "mosaic"
  | "number"
  | "text";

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
}

export type Shape =
  | RectShape
  | EllipseShape
  | PencilShape
  | ArrowShape
  | MosaicShape
  | HighlightShape
  | NumberShape
  | TextShape;

export const COLORS = [
  "#ef4444",
  "#f59e0b",
  "#22c55e",
  "#3b82f6",
  "#ffffff",
];
/* Mosaic cell sizes in logical pixels; the annotator multiplies them by the
   canvas scale to reach physical resolution, like stroke widths. */
export const MOSAIC_BLOCK_SIZES: Record<StrokeWeight, number> = {
  thin: 8,
  medium: 14,
  thick: 24,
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

/* Return the bounding box of a shape in canvas coordinates, used for hit
   testing when the user selects an already-committed shape. */
export function shapeBounds(shape: Shape): {
  x: number;
  y: number;
  w: number;
  h: number;
} {
  switch (shape.type) {
    case "rect":
    case "ellipse":
    case "highlight":
    case "mosaic":
      return { x: shape.x, y: shape.y, w: shape.w, h: shape.h };
    case "number":
      return {
        x: shape.x - shape.radius,
        y: shape.y - shape.radius,
        w: shape.radius * 2,
        h: shape.radius * 2,
      };
    case "text":
      return { x: shape.x, y: shape.y, w: 200, h: shape.fontSize * 1.4 };
    case "arrow":
      return normRect(
        shape.x1,
        shape.y1,
        shape.x2 - shape.x1,
        shape.y2 - shape.y1,
      );
    case "pencil": {
      const xs = shape.points.map((p) => p.x);
      const ys = shape.points.map((p) => p.y);
      const minX = Math.min(...xs);
      const minY = Math.min(...ys);
      return {
        x: minX,
        w: Math.max(...xs) - minX,
        y: minY,
        h: Math.max(...ys) - minY,
      };
    }
  }
}

/** Translate a shape by a delta, returning a moved copy. Shapes hold only plain
    data, so a JSON round trip is a safe deep copy here. */
export function moveShape(shape: Shape, dx: number, dy: number): Shape {
  const moved = JSON.parse(JSON.stringify(shape)) as Shape;
  switch (moved.type) {
    case "rect":
    case "ellipse":
    case "highlight":
    case "mosaic":
    case "number":
    case "text":
      moved.x += dx;
      moved.y += dy;
      break;
    case "arrow":
      moved.x1 += dx;
      moved.y1 += dy;
      moved.x2 += dx;
      moved.y2 += dy;
      break;
    case "pencil":
      moved.points = moved.points.map((p) => ({ x: p.x + dx, y: p.y + dy }));
      break;
  }
  return moved;
}

export function normRect(x: number, y: number, w: number, h: number) {
  return {
    x: Math.min(x, x + w),
    y: Math.min(y, y + h),
    w: Math.abs(w),
    h: Math.abs(h),
  };
}

function drawArrow(ctx: CanvasRenderingContext2D, s: ArrowShape) {
  const angle = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
  const head = 10 + s.lineWidth * 2;
  ctx.beginPath();
  ctx.moveTo(s.x1, s.y1);
  ctx.lineTo(s.x2, s.y2);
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
  base: HTMLCanvasElement,
  s: MosaicShape,
) {
  const source = base.getContext("2d");
  if (!source) return;

  const x = Math.max(0, Math.round(s.x));
  const y = Math.max(0, Math.round(s.y));
  const w = Math.min(base.width - x, Math.round(s.w));
  const h = Math.min(base.height - y, Math.round(s.h));
  if (w <= 0 || h <= 0) return;

  // Read the whole region once and sample block centres from memory.
  const frame = source.getImageData(x, y, w, h).data;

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

/** Paint the base image then every committed shape onto the annotation canvas. */
export function render(
  ctx: CanvasRenderingContext2D,
  base: HTMLCanvasElement,
  shapes: Shape[],
  canvasWidth: number,
  canvasHeight: number,
  selectedIndex: number | null = null,
) {
  ctx.clearRect(0, 0, canvasWidth, canvasHeight);
  ctx.drawImage(base, 0, 0);

  for (const shape of shapes) {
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
        drawMosaic(ctx, base, shape);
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
        ctx.font = `${shape.fontSize}px -apple-system, sans-serif`;
        ctx.textBaseline = "top";
        ctx.fillText(shape.text, shape.x, shape.y);
        break;
    }
    ctx.restore();
  }

  // Dashed selection outline around the shape the user is editing.
  if (selectedIndex !== null && shapes[selectedIndex]) {
    const b = shapeBounds(shapes[selectedIndex]);
    ctx.save();
    ctx.strokeStyle = "#3b6cf6";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(b.x - 5, b.y - 5, b.w + 10, b.h + 10);
    ctx.restore();
  }
}
