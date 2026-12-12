import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import {
  COLORS,
  MOSAIC_BLOCK_SIZES,
  STROKE_WIDTHS,
  TEXT_SIZES,
  moveShape,
  normRect,
  render,
  shapeBounds,
  type Shape,
  type StrokeWeight,
  type TextSize,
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
  /** Which primary entry opened the annotator; controls the tool set shown. */
  entry: "annotate" | "mosaic";
  /** Screen position (logical) of the primary toolbar, used for alignment. */
  primaryLeft: number;
  primaryTop: number;
  primaryHeight: number;
  /** True when the primary toolbar sits below the selection, else above it. */
  primaryBelow: boolean;
  /** Offset of the owning selection from the screen origin (logical). */
  anchorX: number;
  anchorY: number;
  /** Logical width of the screen, used to keep the toolbar on screen. */
  screenWidth: number;
  /** Called with the annotated PNG when the user confirms. */
  onFinish: (png: Uint8Array<ArrayBuffer>) => void;
  onCancel: () => void;
}

type ToolItem = { id: Tool; title: string; Icon: typeof IconRect };

// Tools exposed by the "annotate" entry. The standalone select/mosaic modes are
// intentionally omitted: mosaic has its own entry, and shape moving is handled
// without a dedicated mode.
const ANNOTATE_TOOLS: ToolItem[] = [
  { id: "rect", title: "矩形", Icon: IconRect },
  { id: "ellipse", title: "椭圆", Icon: IconEllipse },
  { id: "arrow", title: "箭头", Icon: IconArrow },
  { id: "pencil", title: "画笔", Icon: IconPencil },
  { id: "highlight", title: "高亮", Icon: IconHighlight },
  { id: "number", title: "序号", Icon: IconNumber },
  { id: "text", title: "文字", Icon: IconText },
];

const MOSAIC_TOOLS: ToolItem[] = [
  { id: "mosaic", title: "马赛克", Icon: IconMosaic },
];

const STROKE_OPTIONS: { id: StrokeWeight; label: string }[] = [
  { id: "thin", label: "细" },
  { id: "medium", label: "中" },
  { id: "thick", label: "粗" },
];

const TEXT_OPTIONS: { id: TextSize; label: string }[] = [
  { id: "small", label: "小" },
  { id: "medium", label: "中" },
  { id: "large", label: "大" },
];

export default function InlineAnnotator({
  imageUrl,
  logicalWidth,
  logicalHeight,
  initialTool,
  entry,
  primaryLeft,
  primaryTop,
  primaryHeight,
  primaryBelow,
  anchorX,
  anchorY,
  screenWidth,
  onFinish,
  onCancel,
}: InlineAnnotatorProps) {
  const toolItems = entry === "mosaic" ? MOSAIC_TOOLS : ANNOTATE_TOOLS;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement | null>(null);
  const shapesRef = useRef<Shape[]>([]);
  const redoRef = useRef<Shape[]>([]);
  const drawing = useRef(false);
  const startPoint = useRef({ x: 0, y: 0 });
  const lastPoint = useRef({ x: 0, y: 0 });
  const pencilRef = useRef<{ x: number; y: number }[]>([]);
  const selectMove = useRef<{ index: number } | null>(null);
  const scaleRef = useRef(1);

  const [tool, setTool] = useState<Tool>(initialTool);
  const [color, setColor] = useState(COLORS[0]);
  const [strokeWeight, setStrokeWeight] = useState<StrokeWeight>("medium");
  const [textSize, setTextSize] = useState<TextSize>("medium");
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [shapeCount, setShapeCount] = useState(0);
  const [canRedo, setCanRedo] = useState(false);
  const [textDraft, setTextDraft] = useState<{
    x: number;
    y: number;
    value: string;
  } | null>(null);
  const [toolbarStyle, setToolbarStyle] = useState<{
    left: number;
    top: number;
  }>({ left: 0, top: 0 });

  // Align the secondary toolbar flush against the outer edge of the primary
  // toolbar (below it when the primary is under the selection, above it when it
  // is over the selection), keeping it inside the screen horizontally.
  useLayoutEffect(() => {
    const el = toolbarRef.current;
    if (!el) return;
    const width = el.offsetWidth;
    const screenLeft = Math.max(
      0,
      Math.min(primaryLeft, screenWidth - width),
    );
    const screenTop = primaryBelow
      ? primaryTop + primaryHeight + 8
      : primaryTop - 8 - el.offsetHeight;
    setToolbarStyle({
      left: screenLeft - anchorX,
      top: screenTop - anchorY,
    });
  }, [
    entry,
    primaryLeft,
    primaryTop,
    primaryHeight,
    primaryBelow,
    anchorX,
    anchorY,
    screenWidth,
  ]);

  // Resolve the adjustable stroke width / font size at physical resolution.
  const currentLineWidth = () =>
    Math.max(1, STROKE_WIDTHS[strokeWeight] * scaleRef.current);
  const currentFontSize = () =>
    Math.max(10, TEXT_SIZES[textSize] * scaleRef.current);
  const currentBlockSize = () =>
    Math.max(2, MOSAIC_BLOCK_SIZES[strokeWeight] * scaleRef.current);

  const repaint = useCallback(() => {
    const canvas = canvasRef.current;
    const base = baseRef.current;
    if (!canvas || !base) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    render(
      ctx,
      base,
      shapesRef.current,
      canvas.width,
      canvas.height,
      selectedIndex,
    );
  }, [selectedIndex]);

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
    setSelectedIndex(null);
    setShapeCount(shapesRef.current.length);
    setCanRedo(false);
    repaint();
  };

  // Find the topmost shape under a point, with a small hit tolerance.
  const hitTestShape = (point: { x: number; y: number }): number | null => {
    for (let i = shapesRef.current.length - 1; i >= 0; i--) {
      const b = shapeBounds(shapesRef.current[i]);
      if (
        point.x >= b.x - 5 &&
        point.x <= b.x + b.w + 5 &&
        point.y >= b.y - 5 &&
        point.y <= b.y + b.h + 5
      ) {
        return i;
      }
    }
    return null;
  };

  const handlePointerDown = (event: ReactPointerEvent) => {
    if (event.button !== 0 || !baseRef.current) return;
    const point = toCanvasPoint(event);

    if (tool === "select") {
      const hit = hitTestShape(point);
      setSelectedIndex(hit);
      if (hit !== null) {
        event.currentTarget.setPointerCapture?.(event.pointerId);
        drawing.current = true;
        lastPoint.current = point;
        selectMove.current = { index: hit };
      }
      return;
    }

    if (tool === "number") {
      // Place a self-incrementing badge at the click, without starting a drag.
      const next =
        shapesRef.current.filter((shape) => shape.type === "number").length + 1;
      commitShape({
        type: "number",
        x: point.x,
        y: point.y,
        value: next,
        radius: currentFontSize(),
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
    const point = toCanvasPoint(event);

    // Drag the selected shape to move it.
    if (tool === "select" && drawing.current && selectMove.current) {
      const dx = point.x - lastPoint.current.x;
      const dy = point.y - lastPoint.current.y;
      lastPoint.current = point;
      const index = selectMove.current.index;
      shapesRef.current[index] = moveShape(
        shapesRef.current[index],
        dx,
        dy,
      );
      repaint();
      return;
    }

    if (!drawing.current) return;
    const lineWidth = currentLineWidth();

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
        draft = { type: "mosaic", ...r, blockSize: currentBlockSize() };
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
    selectMove.current = null;

    if (tool === "select") return;

    if (tool === "pencil") {
      const points = pencilRef.current;
      pencilRef.current = [];
      if (points.length >= 2) {
        commitShape({
          type: "pencil",
          points,
          color,
          lineWidth: currentLineWidth(),
        });
      } else {
        repaint();
      }
      return;
    }

    const point = toCanvasPoint(event);
    const start = startPoint.current;
    const lineWidth = currentLineWidth();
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
        commitShape({ type: "mosaic", ...r, blockSize: currentBlockSize() });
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
        fontSize: currentFontSize(),
      });
    }
    setTextDraft(null);
  };

  // Delete the selected shape with the keyboard.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        tool === "select" &&
        selectedIndex !== null &&
        (event.key === "Delete" || event.key === "Backspace")
      ) {
        event.preventDefault();
        shapesRef.current.splice(selectedIndex, 1);
        setSelectedIndex(null);
        setShapeCount(shapesRef.current.length);
        repaint();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [tool, selectedIndex, repaint]);

  const undo = () => {
    const shape = shapesRef.current.pop();
    if (shape) {
      redoRef.current.push(shape);
      setSelectedIndex(null);
      setShapeCount(shapesRef.current.length);
      setCanRedo(true);
      repaint();
    }
  };

  const redo = () => {
    const shape = redoRef.current.pop();
    if (shape) {
      shapesRef.current.push(shape);
      setSelectedIndex(null);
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
        className="inline-toolbar"
        style={toolbarStyle}
        onPointerDown={(event) => event.stopPropagation()}
        onPointerUp={(event) => event.stopPropagation()}
      >
        {toolItems.map(({ id, title, Icon }) => (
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
        {entry === "annotate" && (
          <>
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
            <label className="custom-color" title="自定义颜色">
              <input
                type="color"
                value={/^#[0-9a-f]{6}$/i.test(color) ? color : "#3b82f6"}
                onChange={(event) => setColor(event.target.value)}
              />
            </label>
          </>
        )}
        <span className="inline-divider" />
        <div className="mini-segmented">
          {STROKE_OPTIONS.map((option) => (
            <button
              key={option.id}
              type="button"
              className={
                strokeWeight === option.id ? "mini-seg active" : "mini-seg"
              }
              title={
                entry === "mosaic"
                  ? `块大小${option.label}`
                  : `线宽${option.label}`
              }
              onClick={() => setStrokeWeight(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
        {entry === "annotate" && (
          <div className="mini-segmented">
            {TEXT_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                className={
                  textSize === option.id ? "mini-seg active" : "mini-seg"
                }
                title={`字号${option.label}`}
                onClick={() => setTextSize(option.id)}
              >
                {option.label}
              </button>
            ))}
          </div>
        )}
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
