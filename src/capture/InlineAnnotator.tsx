import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import {
  COLORS,
  normRect,
  render,
  type Shape,
  type Tool,
} from "./annotate";
import {
  IconRect,
  IconEllipse,
  IconArrow,
  IconPencil,
  IconHighlight,
  IconMosaic,
  IconNumber,
  IconText,
  IconUndo,
  IconRedo,
  IconCheck,
  IconClose,
} from "./icons";
import "./annotation.css";

interface InlineAnnotatorProps {
  imageUrl: string;
  logicalWidth: number;
  logicalHeight: number;
  initialTool: Tool;
  /** True places the secondary toolbar below the selection, else above it. */
  placeBelow: boolean;
  /** Logical width of the screen, used to keep the toolbar on screen. */
  screenWidth: number;
  /** Called with the annotated PNG when the user confirms. */
  onFinish: (png: Uint8Array<ArrayBuffer>) => void;
  onCancel: () => void;
}

const TOOL_ITEMS: { id: Tool; title: string; Icon: typeof IconRect }[] = [
  { id: "rect", title: "矩形", Icon: IconRect },
  { id: "ellipse", title: "椭圆", Icon: IconEllipse },
  { id: "arrow", title: "箭头", Icon: IconArrow },
  { id: "pencil", title: "画笔", Icon: IconPencil },
  { id: "highlight", title: "高亮", Icon: IconHighlight },
  { id: "mosaic", title: "马赛克", Icon: IconMosaic },
  { id: "number", title: "序号", Icon: IconNumber },
  { id: "text", title: "文字", Icon: IconText },
];

export default function InlineAnnotator({
  imageUrl,
  logicalWidth,
  logicalHeight,
  initialTool,
  placeBelow,
  screenWidth,
  onFinish,
  onCancel,
}: InlineAnnotatorProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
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
  const [textDraft, setTextDraft] = useState<{
    x: number;
    y: number;
    value: string;
  } | null>(null);
  const [toolbarLeft, setToolbarLeft] = useState(0);

  // Keep the whole toolbar on screen when the selection hugs the right edge.
  useLayoutEffect(() => {
    const el = toolbarRef.current;
    if (!el) return;
    const overflow = el.offsetWidth - screenWidth;
    setToolbarLeft(overflow > 0 ? -overflow : 0);
  }, [screenWidth]);

  const repaint = useCallback(() => {
    const canvas = canvasRef.current;
    const base = baseRef.current;
    if (!canvas || !base) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    render(ctx, base, shapesRef.current, canvas.width, canvas.height);
  }, []);

  // Load the capture into an offscreen base at natural (physical) resolution.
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
    const box = canvasRef.current!.getBoundingClientRect();
    return {
      x: (event.clientX - box.left) * scaleRef.current,
      y: (event.clientY - box.top) * scaleRef.current,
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

    if (tool === "number") {
      // Place a self-incrementing badge at the click, without starting a drag.
      const next =
        shapesRef.current.filter((shape) => shape.type === "number").length + 1;
      commitShape({
        type: "number",
        x: point.x,
        y: point.y,
        value: next,
        radius: Math.max(12, 16 * scaleRef.current),
        color,
      });
      return;
    }

    if (tool === "text") {
      setTextDraft({ x: point.x, y: point.y, value: "" });
      return;
    }

    event.currentTarget.setPointerCapture?.(event.pointerId);
    drawing.current = true;

    if (tool === "pencil") {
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
      const draft: Shape = {
        type: "pencil",
        points: pencilRef.current,
        color,
        lineWidth,
      };
      const ctx = canvasRef.current!.getContext("2d")!;
      render(
        ctx,
        baseRef.current!,
        [...shapesRef.current, draft],
        canvasRef.current!.width,
        canvasRef.current!.height,
      );
      return;
    }

    const start = startPoint.current;
    const r = normRect(start.x, start.y, point.x - start.x, point.y - start.y);

    let draft: Shape;
    switch (tool) {
      case "arrow":
        draft = { type: "arrow", x1: start.x, y1: start.y, x2: point.x, y2: point.y, color, lineWidth };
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

    const ctx = canvasRef.current!.getContext("2d")!;
    render(
      ctx,
      baseRef.current!,
      [...shapesRef.current, draft],
      canvasRef.current!.width,
      canvasRef.current!.height,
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
        commitShape({ type: "arrow", x1: start.x, y1: start.y, x2: point.x, y2: point.y, color, lineWidth });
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
      commitShape({
        type: "text",
        x: textDraft.x,
        y: textDraft.y,
        text: textDraft.value,
        color,
        fontSize: Math.max(12, 16 * scaleRef.current),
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

  const confirm = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.toBlob((blob) => {
      if (!blob) return;
      void blob.arrayBuffer().then((buffer) => {
        onFinish(new Uint8Array(buffer));
      });
    }, "image/png");
  };

  return (
    <div className="inline-annotator">
      <div
        className="inline-stage"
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

      <div
        ref={toolbarRef}
        className={`inline-toolbar ${placeBelow ? "below" : "above"}`}
        style={{ left: toolbarLeft }}
        onPointerDown={(event) => event.stopPropagation()}
        onPointerUp={(event) => event.stopPropagation()}
      >
        {TOOL_ITEMS.map(({ id, title, Icon }) => (
          <button
            key={id}
            type="button"
            className={`tool-btn ${tool === id ? "active" : ""}`}
            title={title}
            onClick={() => setTool(id)}
          >
            <Icon />
          </button>
        ))}
        <span className="inline-divider" />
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
        <span className="inline-divider" />
        <button
          type="button"
          className="tool-btn"
          title="撤销"
          disabled={shapeCount === 0}
          onClick={undo}
        >
          <IconUndo />
        </button>
        <button
          type="button"
          className="tool-btn"
          title="重做"
          disabled={!canRedo}
          onClick={redo}
        >
          <IconRedo />
        </button>
        <span className="inline-divider" />
        <button
          type="button"
          className="tool-btn confirm"
          title="完成"
          onClick={confirm}
        >
          <IconCheck />
        </button>
        <button
          type="button"
          className="tool-btn"
          title="取消"
          onClick={onCancel}
        >
          <IconClose />
        </button>
      </div>
    </div>
  );
}
