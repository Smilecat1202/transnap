import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { markActivity } from "./activity";
import {
  BLUR_RADII,
  COLORS,
  MOSAIC_BLOCK_SIZES,
  STROKE_WIDTHS,
  TEXT_SIZES,
  normRect,
  hitTestShape,
  render,
  type Shape,
  type StrokeWeight,
  type TextSize,
  type Tool,
} from "./annotate";
import { IconRect, IconEllipse, IconUndo, IconRedo } from "./icons";
import Tooltip from "../components/Tooltip";
import "./annotation.css";

// The two webview engines anchor editable text differently. On Windows
// (Chromium) the intrinsic input height is taller than the font and centers the
// glyphs, so the box must be pinned to the font size; on macOS (WebKit) the
// default line-height already aligns with the canvas and forcing a height adds
// a half-pixel offset.
const IS_WINDOWS = navigator.userAgent.includes("Windows");

// Measured on Windows (WebView2): how far the input must move up so its glyphs
// sit exactly on the canvas label's top anchor. Values are per text size
// because the sub-pixel rounding does not scale perfectly linearly.
const WINDOWS_INPUT_Y_OFFSET: Record<TextSize, number> = {
  small: -2.5,
  medium: -3,
  large: -4,
};

interface InlineAnnotatorProps {
  imageUrl: string;
  logicalWidth: number;
  logicalHeight: number;
  initialTool: Tool;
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
  /** Called with the composited PNG when the annotator is left (Esc/back). */
  onFinish: (png: Uint8Array<ArrayBuffer>) => void;
}

/** Imperative surface the parent uses to flush the current composite. */
export interface InlineAnnotatorHandle {
  /** Export the current canvas (base + annotations) as a PNG. */
  commit: () => Promise<Uint8Array<ArrayBuffer> | null>;
  /** Export the current canvas (base + annotations) as raw RGBA pixels. */
  commitRGBA: () => {
    data: Uint8ClampedArray<ArrayBuffer>;
    width: number;
    height: number;
  } | null;
}

const STROKE_OPTIONS: { id: StrokeWeight; label: string }[] = [
  { id: "thin", label: "细" },
  { id: "medium", label: "中" },
  { id: "thick", label: "粗" },
];

// A compact rubber glyph with a dark outline so it stays visible on both light
// and dark frames. A PNG data URI is used instead of SVG because WebKit's
// rendering of SVG cursor URLs is unreliable. The 28px image is small enough to
// stay unobtrusive.
//
// We do NOT use the PNG as a CSS `cursor: url(...)`. WebKit drops a custom
// cursor image and falls back to the keyword whenever the cursor rect leaves
// the frame's visible content rect (WebKit bug #328595 and friends), which
// made the eraser flicker to an arrow/crosshair near the selection edges.
// Instead the native cursor is hidden (`cursor: none`) while a normal <img>
// element is positioned under the pointer. DOM elements have no such edge
// restriction, so the eraser stays stable everywhere. The hotspot below is
// the glyph's bottom-left working tip and is used to offset the <img>.
const ERASER_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAABwAAAAcCAYAAAByDd+UAAAAm0lEQVR4nGNgGAWjYLADRloaLq9p/h/Gfnj9JNguFlpbhA6YGGho2c2LR8EYWZyFVr66CbUIHbDQyyKKEw2pFqnrW5PvQ3yJApdFZPkQ3aKSOcfAdE+KFVZfqiNZRlG2gFlErK8eQi0jKw5hvkS2FOZDdIBsEQzQJOM/xGIR1TI+uu8e4rGM7GyBLZUSsohqQUqsRaNgFIyCwQMAab8+ftGetY8AAAAASUVORK5CYII=";
const ERASER_HOTSPOT_X = 11;
const ERASER_HOTSPOT_Y = 14;

const TEXT_OPTIONS: { id: TextSize; label: string }[] = [
  { id: "small", label: "小" },
  { id: "medium", label: "中" },
  { id: "large", label: "大" },
];

// Which settings each tool exposes. The secondary toolbar shows only the
// controls relevant to the active tool, so it never lists unrelated options.
const TOOLS_WITH_COLOR: Tool[] = [
  "rect",
  "ellipse",
  "arrow",
  "pencil",
  "number",
  "text",
];
const TOOLS_WITH_STROKE: Tool[] = ["rect", "ellipse", "arrow", "pencil"];
const TOOLS_WITH_FONT: Tool[] = ["number", "text"];
// Highlight has a fixed style and mosaic only adjusts its block size.

const InlineAnnotator = forwardRef<InlineAnnotatorHandle, InlineAnnotatorProps>(
  function InlineAnnotator(
    {
      imageUrl,
      logicalWidth,
      logicalHeight,
      initialTool,
      primaryLeft,
      primaryTop,
      primaryHeight,
      primaryBelow,
      anchorX,
      anchorY,
      screenWidth,
      onFinish,
    },
    ref,
  ) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const eraserCursorRef = useRef<HTMLImageElement>(null);
  // True while an input method (e.g. Pinyin) holds an active composition. The
  // controlled value must not be written during it or the IME candidate gets
  // interrupted and the pinyin letters are inserted raw, repeatedly.
  const composingRef = useRef(false);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement | null>(null);
  const shapesRef = useRef<Shape[]>([]);
  const redoRef = useRef<Shape[]>([]);
  const drawing = useRef(false);
  const startPoint = useRef({ x: 0, y: 0 });
  const pencilRef = useRef<{ x: number; y: number }[]>([]);
  // A press on an existing label. It starts "inactive": a plain click opens
  // the editor, while a move beyond the threshold upgrades it into a drag.
  // offsetX/offsetY keep the grab point relative to the label so it does not
  // jump under the cursor; startX/startY measure the threshold.
  const textDragRef = useRef<{
    index: number;
    offsetX: number;
    offsetY: number;
    startX: number;
    startY: number;
    active: boolean;
  } | null>(null);
  const scaleRef = useRef(1);
  // Index of the label currently open in the DOM input. While editing, that
  // shape is hidden on the canvas so the input is the only visible copy (no
  // double-stacked glyphs). -1 when nothing is being edited.
  const editingIndexRef = useRef(-1);
  // Monotonic counter giving each text draft a unique id/key.
  const draftIdRef = useRef(0);
  // Minimum travel (physical px) before a press becomes a drag rather than a
  // click-to-edit.
  const DRAG_THRESHOLD = 6;
  // Keep the latest onFinish without re-running the unmount effect below.
  const onFinishRef = useRef(onFinish);
  onFinishRef.current = onFinish;

  // Export the current base image plus every annotation as PNG.
  //
  // React 19 unmounts child DOM nodes (detaching their refs) before running this
  // component's effect cleanup, so canvasRef.current is already null here. The
  // offscreen `base` (a manually created canvas, not React-managed) and the
  // shapes array are still alive, so re-render them onto a fresh offscreen
  // canvas instead of reading the detached on-screen one.
  // Render base + every annotation onto a fresh offscreen canvas.
  const buildOutput = useCallback((): HTMLCanvasElement | null => {
    const base = baseRef.current;
    if (!base) return null;
    const output = document.createElement("canvas");
    output.width = base.width;
    output.height = base.height;
    const ctx = output.getContext("2d");
    if (!ctx) return null;
    render(
      ctx,
      base,
      shapesRef.current,
      output.width,
      output.height,
    );
    return output;
  }, []);

  const commit = useCallback(async (): Promise<
    Uint8Array<ArrayBuffer> | null
  > => {
    const output = buildOutput();
    if (!output) return null;
    const blob = await new Promise<Blob | null>((resolve) =>
      output.toBlob(resolve, "image/png"),
    );
    if (!blob) return null;
    return new Uint8Array(await blob.arrayBuffer());
  }, [buildOutput]);

  const commitRGBA = useCallback(() => {
    const output = buildOutput();
    if (!output) return null;
    const ctx = output.getContext("2d");
    if (!ctx) return null;
    const image = ctx.getImageData(0, 0, output.width, output.height);
    return { data: image.data, width: output.width, height: output.height };
  }, [buildOutput]);

  useImperativeHandle(ref, () => ({ commit, commitRGBA }), [commit, commitRGBA]);

  const [tool, setTool] = useState<Tool>(initialTool);
  // The primary toolbar owns tool selection. Follow it without remounting, so
  // already-drawn shapes and the undo history are preserved on switch.
  useEffect(() => {
    setTool(initialTool);
  }, [initialTool]);
  const [color, setColor] = useState(COLORS[0]);
  const [strokeWeight, setStrokeWeight] = useState<StrokeWeight>("medium");
  const [textSize, setTextSize] = useState<TextSize>("medium");
  const [bold, setBold] = useState(false);
  const [italic, setItalic] = useState(false);
  // Rectangle vs ellipse for the combined shape tool; "rect" is the default.
  const [shapeKind, setShapeKind] = useState<"rect" | "ellipse">("rect");
  const [shapeCount, setShapeCount] = useState(0);
  const [canRedo, setCanRedo] = useState(false);
  const [textDraft, setTextDraft] = useState<{
    /** Unique id used as the React key so each draft mounts a fresh input. */
    id: number;
    x: number;
    y: number;
    value: string;
    /** Index of the label being edited; undefined for a brand-new label. */
    editIndex?: number;
  } | null>(null);
  // Width of the uncontrolled draft input in CSS pixels. Measured from the
  // real glyph metrics (not the HTML `size` attribute, which assumes average
  // half-width characters and clips full-width Chinese glyphs).
  const [inputWidth, setInputWidth] = useState(TEXT_SIZES.medium);
  // True while the pointer hovers a committed label, so the cursor can switch
  // from the caret to the move (grab) cursor.
  const [hoverText, setHoverText] = useState(false);
  // TEMP diagnostic: capture real geometry on the Windows machine.
  const [diag, setDiag] = useState("");
  // Index of the shape the eraser would delete, or -1 when nothing is targeted.
  const eraserHoverRef = useRef(-1);
  // Offscreen context used only for measureText; created lazily.
  const measureRef = useRef<CanvasRenderingContext2D | null>(null);
  const [toolbarStyle, setToolbarStyle] = useState<{
    left: number;
    top: number;
  }>({ left: 0, top: 0 });

  // The draft input is mounted on demand after a canvas click. In a full-screen
  // WKWebView overlay the plain `autoFocus` attribute often fails to take
  // keyboard focus, so we force it from several points in time and also pull
  // the owning window forward first. The layout effect runs synchronously
  // before paint; the rAF/timeouts cover window-activation and animation
  // timing; the window focus listener re-asserts after the app is reactivated.
  useEffect(() => {
    if (!textDraft) return;
    setInputWidth(measureInputWidth(textDraft.value));
    const win = getCurrentWindow();
    const timers: number[] = [];

    const focusInput = () => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      // Place the caret at the end (no-op for an empty draft).
      const len = el.value.length;
      try {
        el.setSelectionRange(len, len);
      } catch {
        // Some input types do not support selection; ignore.
      }
    };

    const activate = () => {
      win.setFocus().catch(() => undefined);
      focusInput();
    };

    activate();
    timers.push(window.requestAnimationFrame(() => focusInput()));
    timers.push(window.setTimeout(focusInput, 50));
    timers.push(window.setTimeout(focusInput, 150));

    const onWindowFocus = () => timers.push(window.setTimeout(focusInput, 30));
    window.addEventListener("focus", onWindowFocus);

    return () => {
      timers.forEach((id) => {
        if (id < 1000) window.cancelAnimationFrame(id);
        else window.clearTimeout(id);
      });
      window.removeEventListener("focus", onWindowFocus);
    };
  }, [textDraft]);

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
    tool,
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
  const currentBlurRadius = () =>
    Math.max(1, BLUR_RADII[strokeWeight] * scaleRef.current);

  // Measure the on-screen width of a draft value in logical (CSS) pixels. The
  // draft input lives in CSS space, so use the unscaled font size and the same
  // font stack as the input and the painted label.
  const measureInputWidth = (value: string) => {
    const fontSize = TEXT_SIZES[textSize];
    if (!measureRef.current) {
      measureRef.current = document.createElement("canvas").getContext("2d");
    }
    const ctx = measureRef.current;
    if (ctx) {
      ctx.font = `${italic ? "italic " : ""}${bold ? "700 " : "400 "}${fontSize}px -apple-system, "Segoe UI", sans-serif`;
      // A little headroom so the last glyph and caret never touch the edge.
      return Math.max(fontSize, ctx.measureText(value).width) + 2;
    }
    return Math.max(fontSize, value.length * fontSize) + 2;
  };

  // Recompute the draft width from the live DOM value.
  const syncInputWidth = () => {
    const el = inputRef.current;
    if (el) setInputWidth(measureInputWidth(el.value));
  };

  const repaint = useCallback(() => {
    const canvas = canvasRef.current;
    const base = baseRef.current;
    if (!canvas || !base) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    // Hide the label currently open in the input so it is not painted twice.
    const hidden = editingIndexRef.current;
    const shapes =
      hidden >= 0
        ? shapesRef.current.filter((_, index) => index !== hidden)
        : shapesRef.current;
    render(
      ctx,
      base,
      shapes,
      canvas.width,
      canvas.height,
      eraserHoverRef.current >= 0 ? eraserHoverRef.current : undefined,
    );
  }, []);

  // Keep the canvas in sync with the editing state: hide the label open in the
  // input, and repaint it back once the input closes (confirm, cancel, unmount).
  useEffect(() => {
    editingIndexRef.current = textDraft?.editIndex ?? -1;
    repaint();
  }, [textDraft, repaint]);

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

  // On unmount (Esc returns to the selection), composite the current canvas —
  // base plus every annotation — back to the parent so the work is preserved.
  // There is no separate confirm button; leaving the annotator commits it.
  useEffect(() => {
    return () => {
      void commit().then((png) => {
        if (png) onFinishRef.current(png);
      });
    };
  }, [commit]);

  const toCanvasPoint = (event: ReactPointerEvent) => {
    const box = canvasRef.current!.getBoundingClientRect();
    return {
      x: (event.clientX - box.left) * scaleRef.current,
      y: (event.clientY - box.top) * scaleRef.current,
    };
  };

  // Position the DOM-followed eraser glyph so its hotspot sits on the pointer.
  // A transform (GPU-composited) keeps it in lockstep without layout work.
  const moveEraserCursor = (clientX: number, clientY: number) => {
    const el = eraserCursorRef.current;
    if (!el) return;
    el.style.transform = `translate3d(${clientX - ERASER_HOTSPOT_X}px, ${clientY - ERASER_HOTSPOT_Y}px, 0)`;
  };

  const commitShape = (shape: Shape) => {
    shapesRef.current.push(shape);
    redoRef.current = [];
    setShapeCount(shapesRef.current.length);
    setCanRedo(false);
    repaint();
  };

  const handlePointerDown = (event: ReactPointerEvent) => {
    markActivity();
    if (event.button !== 0 || !baseRef.current) return;
    const point = toCanvasPoint(event);

    if (tool === "eraser") {
      // Remove the topmost shape under the cursor; a miss changes nothing.
      for (let i = shapesRef.current.length - 1; i >= 0; i--) {
        if (!hitTestShape(shapesRef.current[i], point.x, point.y)) continue;
        shapesRef.current.splice(i, 1);
        redoRef.current = [];
        setCanRedo(false);
        setShapeCount(shapesRef.current.length);
        // The targeted index no longer exists; clear the highlight until the
        // next move re-tests whatever is now under the cursor.
        eraserHoverRef.current = -1;
        repaint();
        break;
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
      // Commit any label currently being edited first, so clicking elsewhere —
      // another label or empty frame — never silently drops its text. This has
      // to run before the hit test because committing can append a new shape.
      if (textDraft) confirmText();
      // Press an existing label: decide on release whether it was a click
      // (edit) or a drag (move). Search top-most first so the uppermost wins.
      for (let i = shapesRef.current.length - 1; i >= 0; i--) {
        const shape = shapesRef.current[i];
        if (shape.type !== "text" || !hitTestShape(shape, point.x, point.y)) {
          continue;
        }
        event.currentTarget.setPointerCapture?.(event.pointerId);
        textDragRef.current = {
          index: i,
          offsetX: point.x - shape.x,
          offsetY: point.y - shape.y,
          startX: point.x,
          startY: point.y,
          active: false,
        };
        return;
      }
      // A press on empty frame opens a brand-new empty draft.
      setHoverText(false);
      setTextDraft({
        id: ++draftIdRef.current,
        x: point.x,
        y: point.y,
        value: "",
      });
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
    markActivity();
    const point = toCanvasPoint(event);
    moveEraserCursor(event.clientX, event.clientY);

    // TEMP: collect geometry so the Windows offset can be diagnosed.
    {
      const canvas = canvasRef.current!;
      const box = canvas.getBoundingClientRect();
      const robust = {
        x: ((event.clientX - box.left) / box.width) * canvas.width,
        y: ((event.clientY - box.top) / box.height) * canvas.height,
      };
      setDiag(
        [
          `DPR=${window.devicePixelRatio}`,
          `canvas=${canvas.width}x${canvas.height}`,
          `box=${box.width.toFixed(2)}x${box.height.toFixed(2)}`,
          `scaleRef=${scaleRef.current.toFixed(4)}`,
          `logical=${logicalWidth}x${logicalHeight}`,
          `client=${event.clientX.toFixed(1)},${event.clientY.toFixed(1)}`,
          `pt=${point.x.toFixed(1)},${point.y.toFixed(1)}`,
          `robust=${robust.x.toFixed(1)},${robust.y.toFixed(1)}`,
          `hover=${eraserHoverRef.current}`,
        ].join("\n"),
      );
    }

    // Eraser: highlight the topmost shape under the cursor so the user knows
    // exactly which annotation a press will delete.
    if (tool === "eraser") {
      let target = -1;
      for (let i = shapesRef.current.length - 1; i >= 0; i--) {
        if (hitTestShape(shapesRef.current[i], point.x, point.y)) {
          target = i;
          break;
        }
      }
      if (target !== eraserHoverRef.current) {
        eraserHoverRef.current = target;
        repaint();
      }
      return;
    }

    // Handle a press on an existing label: arm the drag after the threshold,
    // then move the label with the pointer.
    const drag = textDragRef.current;
    if (drag) {
      if (!drag.active) {
        if (
          Math.hypot(point.x - drag.startX, point.y - drag.startY) <
          DRAG_THRESHOLD
        ) {
          return;
        }
        drag.active = true;
      }
      const shape = shapesRef.current[drag.index];
      if (shape && shape.type === "text") {
        shape.x = point.x - drag.offsetX;
        shape.y = point.y - drag.offsetY;
        repaint();
      }
      return;
    }

    // Idle text tool: no canvas work. Detect whether the pointer is over a
    // committed label so the cursor can show the move (grab) affordance.
    if (!drawing.current && tool === "text") {
      if (textDraft) return;
      let over = false;
      for (let i = shapesRef.current.length - 1; i >= 0; i--) {
        const shape = shapesRef.current[i];
        if (shape.type === "text" && hitTestShape(shape, point.x, point.y)) {
          over = true;
          break;
        }
      }
      setHoverText((prev) => (prev === over ? prev : over));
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
      case "blur":
        draft = { type: "blur", ...r, radius: currentBlurRadius() };
        break;
      default:
        // The combined shape tool emits a rectangle or an ellipse based on
        // the shape kind selected in the secondary toolbar.
        draft =
          shapeKind === "ellipse"
            ? { type: "ellipse", ...r, color, lineWidth }
            : { type: "rect", ...r, color, lineWidth };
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
    // Resolve a press on an existing label.
    const drag = textDragRef.current;
    if (drag) {
      textDragRef.current = null;
      if (!drag.active) {
        // A press without travel is a click: open the label for editing in
        // place, pre-filled with its current text.
        const shape = shapesRef.current[drag.index];
        if (shape && shape.type === "text") {
          setTextDraft({
            id: ++draftIdRef.current,
            x: shape.x,
            y: shape.y,
            value: shape.text,
            editIndex: drag.index,
          });
        }
      }
      return;
    }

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
      case "blur":
        commitShape({ type: "blur", ...r, radius: currentBlurRadius() });
        break;
      default:
        commitShape(
          shapeKind === "ellipse"
            ? { type: "ellipse", ...r, color, lineWidth }
            : { type: "rect", ...r, color, lineWidth },
        );
    }
  };

  const confirmText = () => {
    const draft = textDraft;
    if (!draft) return;
    // The input is uncontrolled so the IME can update marked text freely.
    // Read the finalized value straight from the DOM instead of React state.
    const value = inputRef.current?.value ?? "";

    if (draft.editIndex !== undefined) {
      // Editing an existing label in place.
      const existing = shapesRef.current[draft.editIndex];
      if (existing && existing.type === "text") {
        if (value.trim()) {
          existing.text = value;
          existing.color = color;
          existing.fontSize = currentFontSize();
          existing.bold = bold;
          existing.italic = italic;
        } else {
          // Cleared to empty: remove the label.
          shapesRef.current.splice(draft.editIndex, 1);
          setShapeCount(shapesRef.current.length);
        }
        redoRef.current = [];
        setCanRedo(false);
        repaint();
      }
    } else if (value.trim()) {
      commitShape({
        type: "text",
        x: draft.x,
        y: draft.y,
        text: value,
        color,
        fontSize: currentFontSize(),
        bold,
        italic,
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

  // Highlight has a fixed style and the eraser takes no parameters; neither
  // owns any settings, so no secondary toolbar is shown for them.
  const hasSettings = tool !== "highlight" && tool !== "eraser";

  // Keyboard undo/redo always work, even for tools whose secondary toolbar
  // (which carries the buttons) is hidden. Cmd on macOS, Ctrl elsewhere.
  const undoFnRef = useRef(undo);
  undoFnRef.current = undo;
  const redoFnRef = useRef(redo);
  redoFnRef.current = redo;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      markActivity();
      // E toggles rectangle/ellipse for the combined shape tool (Snipaste).
      if (
        event.key.toLowerCase() === "e" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        tool === "rect"
      ) {
        event.preventDefault();
        event.stopPropagation();
        setShapeKind((kind) => (kind === "ellipse" ? "rect" : "ellipse"));
        return;
      }
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        undoFnRef.current();
      } else if (key === "y" || (key === "z" && event.shiftKey)) {
        event.preventDefault();
        event.stopPropagation();
        redoFnRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [tool]);

  // Follow the pointer at the window level so the eraser stays attached even when
  // the move's target is another element (e.g. near the canvas edge). The canvas
  // React handler only fires while the pointer is over the canvas itself.
  useEffect(() => {
    if (tool !== "eraser") return;
    const onMove = (event: PointerEvent) => {
      moveEraserCursor(event.clientX, event.clientY);
    };
    window.addEventListener("pointermove", onMove, true);
    return () => window.removeEventListener("pointermove", onMove, true);
  }, [tool]);

  // Make the native cursor transparent while the eraser is active inside the
  // canvas; the DOM eraser glyph is the only visible cursor. The focus monitor
  // otherwise re-applies the crosshair on every move, which would double up
  // with the glyph. Restoring on cleanup covers switching tools or unmounting.
  useEffect(() => {
    if (tool !== "eraser") return;
    invoke("set_eraser_cursor", { active: true, inside: true }).catch(
      () => undefined,
    );
    return () => {
      invoke("set_eraser_cursor", { active: false, inside: false }).catch(
        () => undefined,
      );
    };
  }, [tool]);

  // Clear hover affordances when leaving the relevant tool.
  useEffect(() => {
    if (tool !== "text") setHoverText(false);
    if (tool !== "eraser" && eraserHoverRef.current >= 0) {
      eraserHoverRef.current = -1;
      repaint();
    }
  }, [tool, repaint]);

  const canvasCursor =
    tool === "eraser"
      ? // Hidden: the DOM-followed eraser glyph stands in for the native cursor.
        "none"
      : tool === "text"
        ? // Grabbing while dragging; grab (move) when hovering a label;
          // otherwise the text caret for starting a new label.
          textDragRef.current?.active
          ? "grabbing"
          : hoverText
            ? "grab"
            : "text"
        : "crosshair";

  return (
    <div className="inline-annotator">
      {diag && (
        <pre
          style={{
            position: "fixed",
            right: 8,
            top: 60,
            zIndex: 9999,
            margin: 0,
            padding: 8,
            background: "rgba(0,0,0,0.85)",
            color: "#34d399",
            font: "11px/1.5 monospace",
            whiteSpace: "pre",
            pointerEvents: "none",
            borderRadius: 6,
          }}
        >
          {diag}
        </pre>
      )}
      <div
        className="inline-stage"
        style={{ width: logicalWidth, height: logicalHeight }}
      >
        <canvas
          ref={canvasRef}
          className="annotation-canvas"
          style={{ cursor: canvasCursor }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerEnter={() => {
            // Eraser: hide the native pointer again when re-entering the canvas.
            if (tool === "eraser") {
              invoke("set_eraser_cursor", { active: true, inside: true }).catch(
                () => undefined,
              );
            }
          }}
          onPointerLeave={() => {
            setHoverText(false);
            if (eraserHoverRef.current >= 0) {
              eraserHoverRef.current = -1;
              repaint();
            }
            // Eraser: restore the native crosshair outside the canvas so the
            // pointer is never left missing.
            if (tool === "eraser") {
              invoke("set_eraser_cursor", { active: true, inside: false }).catch(
                () => undefined,
              );
            }
            // Park the followed glyph; the native cursor reapplies outside.
            if (eraserCursorRef.current) {
              eraserCursorRef.current.style.transform =
                "translate3d(-100px,-100px,0)";
            }
          }}
        />
        {textDraft && (
          <input
            key={textDraft.id}
            ref={inputRef}
            className="annotation-text-input"
            autoFocus
            // Uncontrolled: React never rewrites the DOM value, so the IME can
            // keep and update its marked text without being interrupted.
            defaultValue={textDraft.value}
            style={{
              left: textDraft.x / scaleRef.current,
              top: textDraft.y / scaleRef.current,
              width: inputWidth,
              // On Windows, pin the box to the font size so the intrinsic
              // input height cannot drop the centered glyphs, and lift it by
              // the measured offset to match the canvas label's top anchor.
              // On macOS the default line-height is used.
              ...(IS_WINDOWS
                ? {
                    height: TEXT_SIZES[textSize],
                    lineHeight: TEXT_SIZES[textSize],
                    transform: `translateY(${WINDOWS_INPUT_Y_OFFSET[textSize]}px)`,
                  }
                : {}),
              color,
              fontSize: TEXT_SIZES[textSize],
              fontWeight: bold ? 700 : 400,
              fontStyle: italic ? "italic" : "normal",
            }}
            onPointerDown={(event) => event.stopPropagation()}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
              // Measure the final committed (possibly full-width) text.
              syncInputWidth();
            }}
            onChange={() => {
              syncInputWidth();
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              // A key consumed by the IME (marked text) is not a command.
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter") confirmText();
              if (event.key === "Escape") setTextDraft(null);
            }}
          />
        )}
      </div>

      {hasSettings && (
        <div
          ref={toolbarRef}
          className="inline-toolbar"
          style={toolbarStyle}
          onPointerDown={(event) => event.stopPropagation()}
          onPointerUp={(event) => event.stopPropagation()}
        >
        {tool === "rect" && (
          <div className="mini-segmented">
            <Tooltip label="矩形" placement={primaryBelow ? "up" : "down"}>
              <button
                type="button"
                className={shapeKind === "rect" ? "mini-seg active" : "mini-seg"}
                aria-label="矩形"
                onClick={() => setShapeKind("rect")}
              >
                <IconRect />
              </button>
            </Tooltip>
            <Tooltip label="椭圆" placement={primaryBelow ? "up" : "down"}>
              <button
                type="button"
                className={shapeKind === "ellipse" ? "mini-seg active" : "mini-seg"}
                aria-label="椭圆"
                onClick={() => setShapeKind("ellipse")}
              >
                <IconEllipse />
              </button>
            </Tooltip>
          </div>
        )}
        {TOOLS_WITH_COLOR.includes(tool) && (
          <>
            {COLORS.map((value) => (
              <Tooltip
                key={value}
                label={value}
                placement={primaryBelow ? "up" : "down"}
              >
                <button
                  type="button"
                  aria-label={value}
                  className={`color-dot ${color === value ? "active" : ""}`}
                  style={{ background: value }}
                  onClick={() => setColor(value)}
                />
              </Tooltip>
            ))}
            <Tooltip
              label="自定义颜色"
              placement={primaryBelow ? "up" : "down"}
            >
              <label
                className={`custom-color ${
                  COLORS.includes(color) ? "" : "active"
                }`}
              >
                <span
                  className="custom-color-swatch"
                  style={{ background: color }}
                  aria-hidden="true"
                />
                <span className="custom-color-plus" aria-hidden="true">
                  +
                </span>
                <input
                  type="color"
                  value={/^#[0-9a-f]{6}$/i.test(color) ? color : "#3b82f6"}
                  onChange={(event) => setColor(event.target.value)}
                  aria-label="选择自定义颜色"
                />
              </label>
            </Tooltip>
            <span className="inline-divider" />
          </>
        )}
        {TOOLS_WITH_STROKE.includes(tool) && (
          <div className="mini-segmented">
            {STROKE_OPTIONS.map((option) => (
              <Tooltip
                key={option.id}
                label={`线宽${option.label}`}
                placement={primaryBelow ? "up" : "down"}
              >
                <button
                  type="button"
                  className={
                    strokeWeight === option.id ? "mini-seg active" : "mini-seg"
                  }
                  aria-label={`线宽${option.label}`}
                  onClick={() => setStrokeWeight(option.id)}
                >
                  {option.label}
                </button>
              </Tooltip>
            ))}
          </div>
        )}
        {(tool === "mosaic" || tool === "blur") && (
          <div className="mini-segmented">
            {STROKE_OPTIONS.map((option) => (
              <Tooltip
                key={option.id}
                label={`${tool === "blur" ? "模糊强度" : "块大小"}${option.label}`}
                placement={primaryBelow ? "up" : "down"}
              >
                <button
                  type="button"
                  className={
                    strokeWeight === option.id ? "mini-seg active" : "mini-seg"
                  }
                  aria-label={`${tool === "blur" ? "模糊强度" : "块大小"}${option.label}`}
                  onClick={() => setStrokeWeight(option.id)}
                >
                  {option.label}
                </button>
              </Tooltip>
            ))}
          </div>
        )}
        {TOOLS_WITH_FONT.includes(tool) && (
          <div className="mini-segmented">
            {TEXT_OPTIONS.map((option) => (
              <Tooltip
                key={option.id}
                label={`字号${option.label}`}
                placement={primaryBelow ? "up" : "down"}
              >
                <button
                  type="button"
                  className={
                    textSize === option.id ? "mini-seg active" : "mini-seg"
                  }
                  aria-label={`字号${option.label}`}
                  onClick={() => setTextSize(option.id)}
                >
                  {option.label}
                </button>
              </Tooltip>
            ))}
          </div>
        )}
        {tool === "text" && (
          <div className="mini-segmented">
            <Tooltip label="加粗" placement={primaryBelow ? "up" : "down"}>
              <button
                type="button"
                className={bold ? "mini-seg active" : "mini-seg"}
                aria-label="加粗"
                style={{ fontWeight: 700 }}
                onClick={() => setBold((v) => !v)}
              >
                B
              </button>
            </Tooltip>
            <Tooltip label="斜体" placement={primaryBelow ? "up" : "down"}>
              <button
                type="button"
                className={italic ? "mini-seg active" : "mini-seg"}
                aria-label="斜体"
                style={{ fontStyle: "italic" }}
                onClick={() => setItalic((v) => !v)}
              >
                I
              </button>
            </Tooltip>
          </div>
        )}
        <span className="inline-divider" />
        <Tooltip label="撤销" placement={primaryBelow ? "up" : "down"}>
          <button
            type="button"
            className="tool-btn"
            aria-label="撤销"
            disabled={shapeCount === 0}
            onClick={undo}
          >
            <IconUndo />
          </button>
        </Tooltip>
        <Tooltip label="重做" placement={primaryBelow ? "up" : "down"}>
          <button
            type="button"
            className="tool-btn"
            aria-label="重做"
            disabled={!canRedo}
            onClick={redo}
          >
            <IconRedo />
          </button>
        </Tooltip>
        </div>
      )}
      {tool === "eraser" && (
        <img
          ref={eraserCursorRef}
          src={`data:image/png;base64,${ERASER_PNG}`}
          alt=""
          draggable={false}
          style={{
            position: "fixed",
            left: 0,
            top: 0,
            width: 28,
            height: 28,
            zIndex: 9999,
            pointerEvents: "none",
            // Parked off-screen until the first pointer move positions it.
            transform: "translate3d(-100px,-100px,0)",
            willChange: "transform",
          }}
        />
      )}
    </div>
  );
  }
);

export default InlineAnnotator;
