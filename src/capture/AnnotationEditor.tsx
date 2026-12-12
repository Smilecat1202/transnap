import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import "./annotation.css";

type Tool =
  | "rect"
  | "ellipse"
  | "arrow"
  | "pencil"
  | "highlight"
  | "mosaic"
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
}
interface TextShape {
  type: "text";
  x: number;
  y: number;
  text: string;
  color: string;
  fontSize: number;
}
type Shape =
  | RectShape
  | EllipseShape
  | PencilShape
  | ArrowShape
  | MosaicShape
  | HighlightShape
  | TextShape;

interface EditorProps {
  imageUrl: string;
  logicalWidth: number;
  logicalHeight: number;
  initialTool?: Tool;
  onClose: () => void;
}

const COLORS = ["#ef4444", "#f59e0b", "#22c55e", "#3b82f6", "#ffffff"];
const MOSAIC_BLOCK = 12;

function normRect(x: number, y: number, w: number, h: number) {
  return {
    x: Math.min(x, x + w),
    y: Math.min(y, y + h),
    w: Math.abs(w),
    h: Math.abs(h),
  };
}

function drawArrow(
  ctx: CanvasRenderingContext2D,
  s: ArrowShape,
) {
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

  // Clamp to the base bounds in integer pixels.
  const x = Math.max(0, Math.round(s.x));
  const y = Math.max(0, Math.round(s.y));
  const w = Math.min(base.width - x, Math.round(s.w));
  const h = Math.min(base.height - y, Math.round(s.h));
  if (w <= 0 || h <= 0) return;

  // Read the whole region once and sample block centres from memory, instead
  // of issuing one getImageData call per block.
  const frame = source.getImageData(x, y, w, h).data;

  for (let bx = 0; bx < w; bx += MOSAIC_BLOCK) {
    for (let by = 0; by < h; by += MOSAIC_BLOCK) {
      const bw = Math.min(MOSAIC_BLOCK, w - bx);
      const bh = Math.min(MOSAIC_BLOCK, h - by);
      const cx = Math.min(bx + (bw >> 1), w - 1);
      const cy = Math.min(by + (bh >> 1), h - 1);
      const offset = (cy * w + cx) * 4;
      ctx.fillStyle = `rgb(${frame[offset]},${frame[offset + 1]},${frame[offset + 2]})`;
      ctx.fillRect(x + bx, y + by, bw, bh);
    }
  }
}

function render(
  ctx: CanvasRenderingContext2D,
  base: HTMLCanvasElement,
  shapes: Shape[],
  canvasWidth: number,
  canvasHeight: number,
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
      case "text":
        ctx.fillStyle = shape.color;
        ctx.font = `${shape.fontSize}px -apple-system, sans-serif`;
        ctx.textBaseline = "top";
        ctx.fillText(shape.text, shape.x, shape.y);
        break;
    }
    ctx.restore();
  }
}

export default function AnnotationEditor({
  imageUrl,
  logicalWidth,
  logicalHeight,
  initialTool = "rect",
  onClose,
}: EditorProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const baseRef = useRef<HTMLCanvasElement | null>(null);
  const shapesRef = useRef<Shape[]>([]);
  const redoRef = useRef<Shape[]>([]);
  const drawing = useRef(false);
  const startPoint = useRef({ x: 0, y: 0 });
  const pencilRef = useRef<{ x: number; y: number }[]>([]);
  const scaleRef = useRef(1);

  const [tool, setTool] = useState<Tool>(initialTool);
  const [color, setColor] = useState(COLORS[0]);
  const [shapeCount, setShapeCount] = useState(0);
  const [canRedo, setCanRedo] = useState(false);
  const [copied, setCopied] = useState(false);
  const [textDraft, setTextDraft] = useState<{
    x: number;
    y: number;
    value: string;
  } | null>(null);

  const repaint = useCallback(() => {
    const canvas = canvasRef.current;
    const base = baseRef.current;
    if (!canvas || !base) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    render(ctx, base, shapesRef.current, canvas.width, canvas.height);
  }, []);

  // Load the capture into an offscreen base canvas at natural resolution.
  useEffect(() => {
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      if (cancelled) return;
      const base = document.createElement("canvas");
      base.width = image.naturalWidth;
      base.height = image.naturalHeight;
      base.getContext("2d")?.drawImage(image, 0, 0);
      baseRef.current = base;
      scaleRef.current = image.naturalWidth / logicalWidth;

      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
      }
      repaint();
    };
    image.src = imageUrl;
    return () => {
      cancelled = true;
    };
  }, [imageUrl, logicalWidth, repaint]);

  const toCanvasPoint = (event: ReactPointerEvent) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * scaleRef.current,
      y: (event.clientY - rect.top) * scaleRef.current,
    };
  };

  const commitShape = (shape: Shape) => {
    shapesRef.current.push(shape);
    redoRef.current = [];
    setShapeCount(shapesRef.current.length);
    setCanRedo(false);
    repaint();
  };

  const handlePointerDown = (event: ReactPointerEvent) => {
    if (event.button !== 0 || !baseRef.current) return;
    const point = toCanvasPoint(event);

    if (tool === "text") {
      setTextDraft({ x: point.x, y: point.y, value: "" });
      return;
    }

    // Keep receiving move/up even if the pointer leaves the canvas.
    event.currentTarget.setPointerCapture?.(event.pointerId);
    drawing.current = true;

    if (tool === "pencil") {
      // Freehand is a live polyline, not a start-to-end rectangle.
      pencilRef.current = [point];
      return;
    }

    startPoint.current = point;
  };

  const handlePointerMove = (event: ReactPointerEvent) => {
    if (!drawing.current) return;
    const point = toCanvasPoint(event);
    const scale = scaleRef.current;
    const lineWidth = Math.max(2, 3 * scale);

    if (tool === "pencil") {
      pencilRef.current.push(point);
      const draft: PencilShape = {
        type: "pencil",
        points: pencilRef.current,
        color,
        lineWidth,
      };
      const canvas = canvasRef.current!;
      const ctx = canvas.getContext("2d")!;
      render(
        ctx,
        baseRef.current!,
        [...shapesRef.current, draft],
        canvas.width,
        canvas.height,
      );
      return;
    }

    const start = startPoint.current;
    const r = normRect(start.x, start.y, point.x - start.x, point.y - start.y);

    let draft: Shape;
    switch (tool) {
      case "arrow":
        draft = {
          type: "arrow",
          x1: start.x,
          y1: start.y,
          x2: point.x,
          y2: point.y,
          color,
          lineWidth,
        };
        break;
      case "highlight":
        draft = { type: "highlight", ...r };
        break;
      case "mosaic":
        draft = { type: "mosaic", ...r };
        break;
      case "ellipse":
        draft = { type: "ellipse", ...r, color, lineWidth };
        break;
      default:
        draft = { type: "rect", ...r, color, lineWidth };
    }

    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    render(
      ctx,
      baseRef.current!,
      [...shapesRef.current, draft],
      canvas.width,
      canvas.height,
    );
  };

  const handlePointerUp = (event: ReactPointerEvent) => {
    if (!drawing.current) return;
    drawing.current = false;

    if (tool === "pencil") {
      const points = pencilRef.current;
      pencilRef.current = [];
      if (points.length >= 2) {
        commitShape({
          type: "pencil",
          points,
          color,
          lineWidth: Math.max(2, 3 * scaleRef.current),
        });
      } else {
        repaint();
      }
      return;
    }

    const point = toCanvasPoint(event);
    const start = startPoint.current;
    const scale = scaleRef.current;
    const lineWidth = Math.max(2, 3 * scale);
    const r = normRect(start.x, start.y, point.x - start.x, point.y - start.y);

    if (r.w < 3 || r.h < 3) {
      repaint();
      return;
    }

    switch (tool) {
      case "arrow":
        commitShape({
          type: "arrow",
          x1: start.x,
          y1: start.y,
          x2: point.x,
          y2: point.y,
          color,
          lineWidth,
        });
        break;
      case "highlight":
        commitShape({ type: "highlight", ...r });
        break;
      case "mosaic":
        commitShape({ type: "mosaic", ...r });
        break;
      case "ellipse":
        commitShape({ type: "ellipse", ...r, color, lineWidth });
        break;
      default:
        commitShape({ type: "rect", ...r, color, lineWidth });
    }
  };

  const confirmText = () => {
    if (textDraft && textDraft.value.trim()) {
      const fontSize = Math.max(12, 16 * scaleRef.current);
      commitShape({
        type: "text",
        x: textDraft.x,
        y: textDraft.y,
        text: textDraft.value,
        color,
        fontSize,
      });
    }
    setTextDraft(null);
  };

  const undo = () => {
    const shape = shapesRef.current.pop();
    if (shape) {
      redoRef.current.push(shape);
      setShapeCount(shapesRef.current.length);
      setCanRedo(true);
      repaint();
    }
  };

  const redo = () => {
    const shape = redoRef.current.pop();
    if (shape) {
      shapesRef.current.push(shape);
      setShapeCount(shapesRef.current.length);
      setCanRedo(redoRef.current.length > 0);
      repaint();
    }
  };

  const clearAll = () => {
    shapesRef.current = [];
    redoRef.current = [];
    setShapeCount(0);
    setCanRedo(false);
    repaint();
  };

  // Esc cancels the whole editor. The text input stops propagation so its own
  // Esc only dismisses the draft instead of closing the editor.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  // Encode the annotated canvas, then copy through the Rust backend (arboard),
  // which is reliable across webviews and avoids the async-gesture pitfalls of
  // navigator.clipboard image writes inside WKWebView.
  const finish = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.toBlob((blob) => {
      if (!blob) return;
      void blob.arrayBuffer().then((buffer) => {
        const png = Array.from(new Uint8Array(buffer));
        invoke("copy_png_to_clipboard", { png })
          .then(() => {
            // Record the final annotated image the user copied.
            invoke("add_image_item", { png }).catch(() => undefined);
            setCopied(true);
            setTimeout(onClose, 600);
          })
          .catch(() => setCopied(false));
      });
    }, "image/png");
  };

  const tools: { id: Tool; label: string }[] = [
    { id: "rect", label: "矩形" },
    { id: "ellipse", label: "椭圆" },
    { id: "arrow", label: "箭头" },
    { id: "pencil", label: "画笔" },
    { id: "highlight", label: "高亮" },
    { id: "mosaic", label: "马赛克" },
    { id: "text", label: "文字" },
  ];

  return (
    <div className="annotation-wrap">
      <div className="annotation-toolbar">
        <div className="annotation-tools">
          {tools.map((item) => (
            <button
              key={item.id}
              type="button"
              className={tool === item.id ? "active" : ""}
              onClick={() => setTool(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="annotation-colors">
          {COLORS.map((value) => (
            <button
              key={value}
              type="button"
              aria-label={value}
              className={`color-dot ${color === value ? "active" : ""}`}
              style={{ background: value }}
              onClick={() => setColor(value)}
            />
          ))}
        </div>

        <div className="annotation-actions">
          <button type="button" onClick={undo} disabled={shapeCount === 0}>
            撤销
          </button>
          <button type="button" onClick={redo} disabled={!canRedo}>
            重做
          </button>
          <button type="button" onClick={clearAll} disabled={shapeCount === 0}>
            清空
          </button>
          <button type="button" className="primary" onClick={finish}>
            {copied ? "已复制" : "完成复制"}
          </button>
          <button type="button" onClick={onClose}>
            取消
          </button>
        </div>
      </div>

      <div
        className="annotation-stage"
        style={{ width: logicalWidth, height: logicalHeight }}
      >
        <canvas
          ref={canvasRef}
          className="annotation-canvas"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
        />
        {textDraft && (
          <input
            className="annotation-text-input"
            autoFocus
            value={textDraft.value}
            style={{
              left: textDraft.x / scaleRef.current,
              top: textDraft.y / scaleRef.current,
            }}
            onChange={(event) =>
              setTextDraft({ ...textDraft, value: event.target.value })
            }
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Enter") confirmText();
              if (event.key === "Escape") setTextDraft(null);
            }}
          />
        )}
      </div>
    </div>
  );
}
