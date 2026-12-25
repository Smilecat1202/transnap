import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { markActivity } from "./activity";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { openUrl } from "@tauri-apps/plugin-opener";
import { toast } from "../components/toast";
import Tooltip from "../components/Tooltip";
import BoyenoteButton from "../components/BoyenoteButton";
import InlineAnnotator from "./InlineAnnotator";
import type { InlineAnnotatorHandle } from "./InlineAnnotator";
import ErrorBoundary from "./ErrorBoundary";
import type { AppSettings, OcrBlock } from "./types";
import type { Tool } from "./annotate";
import {
  hitTest,
  moveRect,
  resizeRect,
  handlePositions,
  magnifierPosition,
  nudgeRect,
} from "./selection";
import type { HandleId, Point } from "./selection";
import { rgbToHex, rgbToText, sampleRgba } from "./color";
import { renderColorSwatchToPng } from "./colorSwatch";
import {
  formatDistance,
  formatDelta,
  midpoint,
  type MeasureLine,
} from "./measure";
import { detectWindow, rectsEqual, type GlobalRect } from "./detect";
import {
  IconRect,
  IconArrow,
  IconPencil,
  IconHighlight,
  IconNumber,
  IconText,
  IconMosaic,
  IconBlur,
  IconEraser,
  IconPicker,
  IconRuler,
  IconCopy,
  IconPin,
  IconSave,
  IconClose,
  IconOcr,
  IconTranslate,
  IconQr,
  IconExplain,
} from "./icons";
import "./capture.css";

interface ScreenMeta {
  index: number;
  x: number;
  y: number;
  logicalWidth: number;
  logicalHeight: number;
  physicalWidth: number;
  physicalHeight: number;
  scaleFactor: number;
  isPrimary: boolean;
  frameUrl: string;
  nativeFrame: boolean;
}

type Phase =
  | "loading"
  | "selecting"
  | "selected"
  | "picking"
  | "measuring"
  | "annotate"
  | "ocr"
  | "ocr-result"
  | "translate"
  | "translate-result"
  | "explain"
  | "explain-result"
  | "qr-result";

/// Modal result/busy panels that own the pointer while open. The canvas must
/// ignore every pointer event in these phases: otherwise the pointerdown that
/// closes an OCR/translation panel bubbles into the canvas and starts a fresh
/// selection (which a no-drag release then resolves to the whole screen),
/// clobbering the region the user actually had.
const PANEL_PHASES: ReadonlySet<Phase> = new Set([
  "ocr",
  "ocr-result",
  "translate",
  "translate-result",
  "explain",
  "explain-result",
  "qr-result",
]);

interface LogicalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

// Outline shape of the region itself (not the annotation shape tool).
type SelectionShape = "rect" | "ellipse";

type AdjustState =
  | { mode: "move"; origin: Point; startRect: LogicalRect }
  | { mode: "resize"; handle: HandleId; startRect: LogicalRect };

const MIN_SIZE = 3;
// The primary toolbar now lays every annotation tool out flat. Its width is
// measured at runtime, so this is only a fallback used before the first measure.
const TOOLBAR_WIDTH = 530;
const TOOLBAR_HEIGHT = 44;

// Annotation tools are first-class, peer buttons on the primary toolbar rather
// than children hidden behind a single "annotate" entry. Order matches the
// natural flow of marking up a screenshot.
const ANNOTATE_TOOL_ITEMS: {
  id: Tool;
  title: string;
  Icon: typeof IconRect;
  group: "shape" | "text" | "cover" | "edit";
}[] = [
  // Rectangle and ellipse are two shapes of the same tool; the secondary bar
  // switches between them, mirroring Snipaste's combined shape button.
  // —— 图形组：形状、箭头、画笔、序号
  { id: "rect", title: "形状", Icon: IconRect, group: "shape" },
  { id: "arrow", title: "箭头", Icon: IconArrow, group: "shape" },
  { id: "pencil", title: "画笔", Icon: IconPencil, group: "shape" },
  { id: "number", title: "序号", Icon: IconNumber, group: "shape" },
  // —— 文字组
  { id: "text", title: "文字", Icon: IconText, group: "text" },
  // —— 遮盖组：高亮、马赛克、模糊
  { id: "highlight", title: "高亮", Icon: IconHighlight, group: "cover" },
  { id: "mosaic", title: "马赛克", Icon: IconMosaic, group: "cover" },
  { id: "blur", title: "模糊", Icon: IconBlur, group: "cover" },
  // —— 编辑组
  { id: "eraser", title: "橡皮擦", Icon: IconEraser, group: "edit" },
];
// Pixel magnifier shown while dragging (QQ/Snipaste style).
const MAG_ZOOM = 8; // physical pixels are enlarged this many times
const MAG_SAMPLE = 15; // physical pixels sampled around the cursor (odd)
const MAG_SIZE = MAG_SAMPLE * MAG_ZOOM; // logical px, square (120)

/** Map a hit-test result to the cursor that previews the resulting action. */
function cursorForHit(
  hit: ReturnType<typeof hitTest>,
): string {
  if (hit.kind === "inside") return "move";
  if (hit.kind === "outside") return "crosshair";
  switch (hit.handle) {
    case "nw":
    case "se":
      return "nwse-resize";
    case "ne":
    case "sw":
      return "nesw-resize";
    case "n":
    case "s":
      return "ns-resize";
    case "e":
    case "w":
      return "ew-resize";
  }
}

export default function CaptureOverlay() {
  const [meta, setMeta] = useState<ScreenMeta | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [rect, setRect] = useState<LogicalRect | null>(null);
  // Selection outline shape. Rectangle and ellipse share the same bounding
  // geometry; only the mask, border and encoded alpha differ. Toggled with E.
  const [shape, setShape] = useState<SelectionShape>("rect");
  const shapeRef = useRef<SelectionShape>("rect");
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [ocrText, setOcrText] = useState("");
  const [ocrError, setOcrError] = useState("");
  const [ocrCopied, setOcrCopied] = useState(false);
  const [translatePairs, setTranslatePairs] = useState<
    { source: string; target: string }[]
  >([]);
  const [translateError, setTranslateError] = useState("");
  const [translateCopied, setTranslateCopied] = useState(false);
  const [translateStage, setTranslateStage] = useState("");
  // Languages offered in the translate panel's target-language selector.
  const [targetLanguages, setTargetLanguages] = useState<[string, string][]>(
    [],
  );
  // Current target language; mirrors settingsRef so the selector can render.
  const [targetLanguage, setTargetLanguage] = useState("");
  // AI explain: each turn pairs the user's question with the streamed answer;
  // the session id lets follow-ups reuse the image and prior conversation.
  const [explainTurns, setExplainTurns] = useState<
    { question: string; answer: string }[]
  >([]);
  const [explainError, setExplainError] = useState("");
  const [explainBusy, setExplainBusy] = useState(false);
  const [explainInput, setExplainInput] = useState("");
  // QR codes detected in the current selection; empty means no code, so the
  // toolbar entry stays hidden.
  const [qrPayloads, setQrPayloads] = useState<string[]>([]);
  // Tracks the exact PNG object already inspected, so returning from a modal
  // panel to "selected" does not re-run detection on the unchanged image.
  const qrCheckedPng = useRef<Uint8Array | null>(null);
  const qrDetectSeq = useRef(0);

  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameData = useRef<ImageData | null>(null);
  const pngBytes = useRef<Uint8Array<ArrayBuffer> | null>(null);
  // Active AI-explain session and its busy flag. Refs (not state) so the
  // streaming listener and submit guard read the freshest values without
  // re-subscribing.
  const explainSessionRef = useRef<string | null>(null);
  const explainBusyRef = useRef(false);
  const explainListRef = useRef<HTMLDivElement | null>(null);
  // Whether the transcript is pinned to the latest token. Stays true until the
  // user scrolls up to read history, so auto-scroll never fights them.
  const explainStickRef = useRef(true);
  // Whether the current region's PNG has finished encoding. The toolbar renders
  // immediately on release; actions that need the bytes enable once this flips.
  const [pngReady, setPngReady] = useState(false);
  const dragging = useRef(false);
  const startPoint = useRef({ x: 0, y: 0 });
  // State (not a ref): switching tools while already in the annotate phase must
  // re-render and push the new tool into InlineAnnotator; a ref would not.
  const [annotateTool, setAnnotateTool] = useState<Tool>("rect");
  // Loaded once on mount so the overlay can honour default action, shutter
  // sound and annotation-tool memory. A ref is enough because nothing in the
  // overlay renders these values directly.
  const settingsRef = useRef<AppSettings | null>(null);
  // Set only when a fresh region is picked (drag release or single-click window),
  // so returning from OCR/annotate does not retrigger the default action.
  const autoActionRef = useRef(false);
  // Primary toolbar is conditionally rendered, so a one-shot mount effect would
  // run before the element exists and never measure it. A callback ref fires when
  // the node actually mounts and keeps a ResizeObserver alive for later resizes.
  const toolbarObserverRef = useRef<ResizeObserver | null>(null);
  const setPrimaryToolbarRef = useCallback((el: HTMLDivElement | null) => {
    toolbarObserverRef.current?.disconnect();
    toolbarObserverRef.current = null;
    if (!el) return;
    const update = () => setToolbarWidth(el.offsetWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    toolbarObserverRef.current = observer;
  }, []);
  // Imperative handle to flush the in-progress annotation before copy/save.
  const annotatorRef = useRef<InlineAnnotatorHandle | null>(null);
  // Whether the current annotation session has already been baked into the
  // native frame. Prevents a second flush from the unmount cleanup.
  const annotateFlushedRef = useRef(false);
  // Guards the terminal finish actions (copy / save / pin). On macOS one
  // physical Enter can reach the handler twice (native focus monitor and the
  // DOM keydown, and a focused button also fires click); the duplicate lands
  // within a few milliseconds. Throttle by timestamp so only a repeat inside
  // the window is ignored, while later genuine actions always pass. Unlike a
  // boolean lock this can never get stuck if an async step throws.
  const lastFinishActionAtRef = useRef(-1000);
  const guardFinishAction = useCallback((): boolean => {
    const now = Date.now();
    if (now - lastFinishActionAtRef.current < 400) return false;
    lastFinishActionAtRef.current = now;
    return true;
  }, []);
  const [toolbarWidth, setToolbarWidth] = useState(TOOLBAR_WIDTH);
  // Bumped on every new drag so a stale async encode from a previous selection
  // can never overwrite the current one.
  const encodeSeq = useRef(0);

  // An in-progress move/resize of an existing selection. Mutually exclusive
  // with `dragging` (which draws a brand-new rectangle).
  const adjustRef = useRef<AdjustState | null>(null);
  // Always mirrors the latest rect so event handlers avoid stale state closures.
  const rectRef = useRef<LogicalRect | null>(null);
  // Always points at the latest key handler so the once-only listeners never
  // invoke a stale closure. Updated by the keyboard effect on every render.
  const keyHandlerRef = useRef<
    (event: {
      key: string;
      metaKey: boolean;
      ctrlKey: boolean;
      shiftKey: boolean;
      altKey: boolean;
      preventDefault: () => void;
    }) => void
  >(() => undefined);
  // Holds the selection before a new drag, so a plain click outside can restore
  // it instead of leaving an empty, stuck selection.
  const previousRectRef = useRef<LogicalRect | null>(null);
  // Selection history for the current session: comma/period walk back and forth
  // through rectangles the user has committed. The index points at the active
  // entry; committing a new rect while browsing the past truncates the future.
  const selectionHistoryRef = useRef<LogicalRect[]>([]);
  const historyIndexRef = useRef<number>(-1);
  const [hoverCursor, setHoverCursor] = useState("crosshair");
  const [magnifier, setMagnifier] = useState<{ x: number; y: number } | null>(
    null,
  );
  const magCanvasRef = useRef<HTMLCanvasElement | null>(null);
  // rAF coalescing for the magnifier: a flood of pointer moves schedules at most
  // one pixel repaint per display frame. magPointRef holds the latest cursor.
  const magFrameRef = useRef<number | null>(null);
  const magPointRef = useRef<{ x: number; y: number } | null>(null);
  // Latest pointer position regardless of buttons, used to show the magnifier
  // the instant a tool (e.g. colour picker) is entered without a mouse move.
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  // Physical coordinate and colour of the pixel under the magnifier centre.
  const [pixelInfo, setPixelInfo] = useState<{
    x: number;
    y: number;
    r: number;
    g: number;
    b: number;
  } | null>(null);
  // True shows HEX, false shows RGB; Shift toggles (Snipaste convention).
  const [showHex, setShowHex] = useState(true);
  // Active ruler line while the measurement tool is in use.
  const [measureLine, setMeasureLine] = useState<MeasureLine | null>(null);
  const measuringRef = useRef(false);
  // All top-level windows in global coordinates, plus the window currently
  // detected under the cursor. autoDetect is toggled with Tab (Snipaste).
  const [windowRects, setWindowRects] = useState<GlobalRect[]>([]);
  const [detectedRect, setDetectedRect] = useState<LogicalRect | null>(null);
  const detectedRef = useRef<LogicalRect | null>(null);
  // Window highlighted just before a press; a plain click selects it because
  // pointerdown itself clears the live detected rectangle.
  const pendingDetectedRef = useRef<LogicalRect | null>(null);
  // Sequence number so only the latest async hit-test result is applied.
  const hitSeqRef = useRef(0);
  const [autoDetect, setAutoDetect] = useState(true);
  // rAF coalescing for hover detection: a flood of mouse-move events schedules
  // at most one window-detect and state update per display frame.
  const hoverFrameRef = useRef<number | null>(null);
  const hoverPointRef = useRef<{ x: number; y: number } | null>(null);

  // Cancel any pending magnifier frame and hide it. Declared early so the mount
  // reset effect below can reference it.
  const hideMagnifier = useCallback(() => {
    if (magFrameRef.current !== null) {
      cancelAnimationFrame(magFrameRef.current);
      magFrameRef.current = null;
    }
    magPointRef.current = null;
    setMagnifier(null);
  }, []);

  // Re-read persisted settings without touching the in-session annotation
  // tool, so changes made in the Settings window apply to the next capture.
  const refreshSettings = useCallback(() => {
    invoke<AppSettings>("get_settings")
      .then((loaded) => {
        // Keep the live annotation-tool field; only the disk copy owns it.
        settingsRef.current = loaded;
      })
      .catch(() => undefined);
  }, []);

  // Load persisted settings once and restore the remembered annotation tool.
  useEffect(() => {
    let cancelled = false;
    invoke<AppSettings>("get_settings")
      .then((loaded) => {
        if (cancelled) return;
        settingsRef.current = loaded;
        setTargetLanguage(loaded.targetLanguage);
        if (loaded.rememberAnnotationTool) {
          setAnnotateTool(loaded.lastAnnotationTool as Tool);
        }
      })
      .catch(() => undefined);
    invoke<[string, string][]>("target_languages")
      .then((languages) => {
        if (!cancelled) setTargetLanguages(languages);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // Overlay windows are created once and kept hidden; frames only exist after a
  // hotkey. Load on mount and reload whenever a fresh session opens, instead of
  // erroring on the first frame-less attempt.
  useEffect(() => {
    let cancelled = false;

    async function loadFrame() {
      try {
        const screen = await invoke<ScreenMeta>("get_capture_meta");

        if (cancelled) return;

        const response = await fetch(screen.frameUrl, { cache: "no-store" });
        const buffer = await response.arrayBuffer();

        if (cancelled) return;

        const data = new ImageData(
          new Uint8ClampedArray(buffer),
          screen.physicalWidth,
          screen.physicalHeight,
        );
        frameData.current = data;
        setMeta(screen);
        setErrorMessage("");

        // Reset per-session state so a reused window starts clean.
        // A previous session can leave a move/resize hover cursor; the fresh
        // region-selection screen must start with the crosshair.
        setHoverCursor("crosshair");
        setRect(null);
        setImageUrl(null);
        selectionHistoryRef.current = [];
        historyIndexRef.current = -1;
        // Each session starts as a rectangle even if the last one was an ellipse.
        setShape("rect");
        shapeRef.current = "rect";
        hideMagnifier();
        setPixelInfo(null);
        setMeasureLine(null);
        measuringRef.current = false;
        setDetectedRect(null);
        pendingDetectedRef.current = null;
        // Window geometry drives automatic detection; a failure is non-fatal.
        try {
          setWindowRects(await invoke<GlobalRect[]>("get_window_rects"));
        } catch {
          setWindowRects([]);
        }
        setAutoDetect(true);
        setPhase("selecting");
      } catch (error) {
        const detail = String(error);
        // Frame-less attempts are expected: stay neutral and wait for the event.
        if (detail.includes("not ready")) return;
        if (!cancelled) {
          setErrorMessage(detail);
          setMeta(null);
          setPhase("loading");
        }
      }
    }

    void loadFrame();

    const readyPromise = listen("capture-ready", () => {
      refreshSettings();
      void loadFrame();
    });
    const dismissPromise = listen("capture-dismiss", () => {
      if (cancelled) return;
      frameData.current = null;
      setMeta(null);
      setHoverCursor("crosshair");
      setRect(null);
      setImageUrl(null);
      selectionHistoryRef.current = [];
      historyIndexRef.current = -1;
      setShape("rect");
      shapeRef.current = "rect";
      hideMagnifier();
      setPixelInfo(null);
      setMeasureLine(null);
      measuringRef.current = false;
      setDetectedRect(null);
      setWindowRects([]);
      setAutoDetect(true);
      setErrorMessage("");
      setPhase("loading");
    });

    return () => {
      cancelled = true;
      void readyPromise.then((unlisten) => unlisten());
      void dismissPromise.then((unlisten) => unlisten());
    };
  }, [hideMagnifier, refreshSettings]);

  // Paint the cached frame once the canvas is mounted and sized. It does not
  // exist during the loading phase, so drawing happens after React commits.
  useEffect(() => {
    if (phase !== "selecting" && phase !== "selected") return;
    const canvas = bgCanvasRef.current;
    const currentMeta = meta;
    if (!frameData.current || !canvas || !currentMeta) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // The opaque native frame view owns the frozen still image. Keep the web
    // canvas transparent so it can never cover it or leak live content;
    // frameData stays loaded for the magnifier, colour picker and cropping.
    if (currentMeta.nativeFrame) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    // Web-canvas path: blit the already-loaded raw frame straight into the
    // canvas. putImageData writes physical pixels (the canvas is physical-sized
    // and CSS-stretched to fill), avoiding a PNG encode/decode round-trip.
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.putImageData(frameData.current, 0, 0);

    // Reveal the hidden overlay now that the frame is painted. This is invoked
    // synchronously from the effect rather than via requestAnimationFrame,
    // because rAF is throttled while the window is hidden and would delay (or
    // stall) the reveal. Repeated calls after the window is already visible are
    // harmless on the Rust side.
    invoke("reveal_capture").catch((error) => {
      console.warn("[capture] reveal failed", error);
    });
  }, [phase, meta]);

  // Keep the ref in lockstep so pointer handlers always read the current rect.
  useEffect(() => {
    rectRef.current = rect;
  }, [rect]);

  // Mirror the detected window the same way pointer handlers can read it.
  useEffect(() => {
    detectedRef.current = detectedRect;
  }, [detectedRect]);

  // Cancel pending frames (hover detection and magnifier) on unmount.
  useEffect(
    () => () => {
      if (hoverFrameRef.current !== null) {
        cancelAnimationFrame(hoverFrameRef.current);
        hoverFrameRef.current = null;
      }
      if (magFrameRef.current !== null) {
        cancelAnimationFrame(magFrameRef.current);
        magFrameRef.current = null;
      }
    },
    [],
  );

  const finish = useCallback(() => {
    invoke("cancel_capture").catch(() => undefined);
  }, []);

  const normalize = useCallback((x: number, y: number): LogicalRect => {
    const startX = startPoint.current.x;
    const startY = startPoint.current.y;
    return {
      x: Math.min(startX, x),
      y: Math.min(startY, y),
      width: Math.abs(x - startX),
      height: Math.abs(y - startY),
    };
  }, []);

  // Encode the selected region (physical pixels) as a small PNG, entirely local.
  const encodeRegion = useCallback(
    (region: LogicalRect): Promise<Uint8Array<ArrayBuffer>> => {
      const current = meta;
      const data = frameData.current;
      if (!current || !data) throw new Error("frame not ready");

      const sx = Math.round(region.x * current.scaleFactor);
      const sy = Math.round(region.y * current.scaleFactor);
      const sw = Math.round(region.width * current.scaleFactor);
      const sh = Math.round(region.height * current.scaleFactor);

      // Source canvas holds the full frame; drawImage crops the rectangle and
      // handles the per-row stride (a flat byte slice would not).
      const source = document.createElement("canvas");
      source.width = data.width;
      source.height = data.height;
      source.getContext("2d")?.putImageData(data, 0, 0);

      const canvas = document.createElement("canvas");
      canvas.width = sw;
      canvas.height = sh;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("canvas context unavailable");
      // Ellipse regions keep the area outside the oval fully transparent:
      // clip to the ellipse before drawing so no pixels land outside it.
      if (shapeRef.current === "ellipse") {
        context.beginPath();
        context.ellipse(sw / 2, sh / 2, sw / 2, sh / 2, 0, 0, Math.PI * 2);
        context.clip();
      }
      context.drawImage(source, sx, sy, sw, sh, 0, 0, sw, sh);

      return new Promise((resolve, reject) => {
        canvas.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error("failed to encode PNG"));
              return;
            }
            blob
              .arrayBuffer()
              .then((bytes) => resolve(new Uint8Array(bytes)));
          },
          "image/png",
        );
      });
    },
    [meta],
  );

  // Crop the region straight out of the in-memory frame as raw RGBA, with no
  // canvas/toBlob round-trip. Rows are copied with the full-frame stride, and
  // ellipse regions have the pixels outside the oval fully transparent.
  const extractRegionRGBA = useCallback(
    (region: LogicalRect): {
      data: Uint8Array<ArrayBuffer>;
      width: number;
      height: number;
    } => {
      const current = meta;
      const source = frameData.current;
      if (!current || !source) throw new Error("frame not ready");

      const sx = Math.round(region.x * current.scaleFactor);
      const sy = Math.round(region.y * current.scaleFactor);
      const sw = Math.round(region.width * current.scaleFactor);
      const sh = Math.round(region.height * current.scaleFactor);

      const out = new Uint8Array(sw * sh * 4);
      for (let row = 0; row < sh; row++) {
        const sourceStart = ((sy + row) * source.width + sx) * 4;
        const targetStart = row * sw * 4;
        out.set(
          source.data.subarray(sourceStart, sourceStart + sw * 4),
          targetStart,
        );
      }

      if (shapeRef.current === "ellipse") {
        const cx = sw / 2;
        const cy = sh / 2;
        const rx = sw / 2;
        const ry = sh / 2;
        for (let y = 0; y < sh; y++) {
          for (let x = 0; x < sw; x++) {
            const dx = (x + 0.5 - cx) / rx;
            const dy = (y + 0.5 - cy) / ry;
            if (dx * dx + dy * dy > 1) {
              out[(y * sw + x) * 4 + 3] = 0;
            }
          }
        }
      }

      return { data: out, width: sw, height: sh };
    },
    [meta],
  );

  // Composite the annotated region back onto the full-screen frozen frame at
  // its original position, returning a full-resolution (physical) full-screen
  // PNG. The native frame view is full-screen, so feeding it the region-sized
  // PNG would stretch it to fill the display; this keeps the correct size and
  // position and stays at full resolution (no upscaling, no softening).
  const composeFullFrame = useCallback(
    async (
      regionPng: Uint8Array<ArrayBuffer>,
    ): Promise<Uint8Array<ArrayBuffer> | null> => {
      const current = meta;
      const data = frameData.current;
      const region = rectRef.current;
      if (!current || !data || !region) return null;

      const full = document.createElement("canvas");
      full.width = data.width;
      full.height = data.height;
      const fctx = full.getContext("2d");
      if (!fctx) return null;
      fctx.putImageData(data, 0, 0);

      const regionUrl = URL.createObjectURL(
        new Blob([regionPng], { type: "image/png" }),
      );
      try {
        const img = new Image();
        img.src = regionUrl;
        await img.decode();
        const dx = Math.round(region.x * current.scaleFactor);
        const dy = Math.round(region.y * current.scaleFactor);
        const dw = Math.round(region.width * current.scaleFactor);
        const dh = Math.round(region.height * current.scaleFactor);
        fctx.drawImage(img, dx, dy, dw, dh);
      } finally {
        URL.revokeObjectURL(regionUrl);
      }

      const blob = await new Promise<Blob | null>((resolve) =>
        full.toBlob(resolve, "image/png"),
      );
      if (!blob) return null;
      return new Uint8Array(await blob.arrayBuffer());
    },
    [meta],
  );

  // Push a committed rectangle onto the session history. When the user is
  // viewing an older entry, drop the branch ahead of it first. Duplicates of the
  // current top entry only move the pointer and do not grow the stack.
  const commitToHistory = useCallback((region: LogicalRect) => {
    const list = selectionHistoryRef.current;
    if (historyIndexRef.current < list.length - 1) {
      list.length = historyIndexRef.current + 1;
    }
    const last = list[list.length - 1];
    if (last && rectsEqual(last, region)) {
      historyIndexRef.current = list.length - 1;
      return;
    }
    list.push(region);
    historyIndexRef.current = list.length - 1;
  }, []);

  // Restore a rectangle from the history stack at newIndex and re-encode it so
  // copy/pin/save operate on the recalled region. Out-of-range indices are a
  // no-op (already at the oldest/newest entry).
  const restoreFromHistory = useCallback(
    async (newIndex: number) => {
      const list = selectionHistoryRef.current;
      if (newIndex < 0 || newIndex >= list.length) return;
      historyIndexRef.current = newIndex;
      const region = list[newIndex];
      setRect(region);
      rectRef.current = region;
      setDetectedRect(null);
      setMeasureLine(null);
      setPngReady(false);
      setPhase("selected");

      encodeSeq.current += 1;
      const seq = encodeSeq.current;
      try {
        const png = await encodeRegion(region);
        if (seq !== encodeSeq.current) return;
        pngBytes.current = png;
        setImageUrl((url) => {
          if (url) URL.revokeObjectURL(url);
          return URL.createObjectURL(new Blob([png], { type: "image/png" }));
        });
        setPngReady(true);
      } catch {
        /* non-fatal: the recalled border still shows */
      }
    },
    [encodeRegion],
  );

  // Clamp a point to this screen so a drag that runs past the window edge still
  // produces a selection bounded by the screen rather than overflowing it.
  const clampPoint = useCallback(
    (x: number, y: number) => {
      if (!meta) return { x, y };
      return {
        x: Math.max(0, Math.min(x, meta.logicalWidth)),
        y: Math.max(0, Math.min(y, meta.logicalHeight)),
      };
    },
    [meta],
  );

  // Paint the enlarged, blocky pixels around the latest scheduled point. Runs
  // inside an animation frame so a burst of pointer moves triggers one repaint.
  const runMagnifier = useCallback(() => {
    magFrameRef.current = null;
    const client = magPointRef.current;
    const current = meta;
    const data = frameData.current;
    const canvas = magCanvasRef.current;
    if (!client || !current || !data || !canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    const scale = current.scaleFactor;
    const focusX = Math.round(client.x * scale);
    const focusY = Math.round(client.y * scale);
    const half = (MAG_SAMPLE - 1) / 2;
    const source = data.data;
    const frameWidth = data.width;
    const frameHeight = data.height;

    for (let dy = -half; dy <= half; dy++) {
      for (let dx = -half; dx <= half; dx++) {
        const sx = Math.max(0, Math.min(focusX + dx, frameWidth - 1));
        const sy = Math.max(0, Math.min(focusY + dy, frameHeight - 1));
        const offset = (sy * frameWidth + sx) * 4;
        context.fillStyle = `rgba(${source[offset]},${source[offset + 1]},${source[offset + 2]},${source[offset + 3] / 255})`;
        context.fillRect(
          (dx + half) * MAG_ZOOM,
          (dy + half) * MAG_ZOOM,
          MAG_ZOOM,
          MAG_ZOOM,
        );
      }
    }

    const px = sampleRgba(data, focusX, focusY);
    setPixelInfo({ x: focusX, y: focusY, r: px.r, g: px.g, b: px.b });
    setMagnifier(
      magnifierPosition(
        client,
        MAG_SIZE,
        { width: current.logicalWidth, height: current.logicalHeight },
      ),
    );
  }, [meta]);

  // Record the latest cursor and schedule a repaint for the next frame.
  const scheduleMagnifier = useCallback(
    (clientX: number, clientY: number) => {
      magPointRef.current = { x: clientX, y: clientY };
      if (magFrameRef.current === null) {
        magFrameRef.current = requestAnimationFrame(runMagnifier);
      }
    },
    [runMagnifier],
  );

  const handlePointerDown = (event: ReactPointerEvent) => {
    markActivity();
    if (event.button !== 0 || !meta) return;
    // The inline annotator owns every pointer event while it is open; letting
    // these bubble through would tear the annotator down and reset the selection.
    if (phase === "annotate") return;
    // OCR/translation panels are modal: their buttons handle the press, and the
    // canvas must not start a new selection from the bubbling pointerdown.
    if (PANEL_PHASES.has(phase)) return;
    // Route every subsequent pointer event, including a release outside the
    // window, back to this element so the drag can never get stuck.
    event.currentTarget.setPointerCapture?.(event.pointerId);
    encodeSeq.current += 1;

    const pointer = { x: event.clientX, y: event.clientY };

    // Picking mode: a left click copies the colour under the cursor and exits.
    if (phase === "picking") {
      const data = frameData.current;
      if (data) {
        const px = sampleRgba(
          data,
          Math.round(event.clientX * meta.scaleFactor),
          Math.round(event.clientY * meta.scaleFactor),
        );
        const value = showHex
          ? rgbToHex(px.r, px.g, px.b)
          : rgbToText(px.r, px.g, px.b);
        invoke("copy_text_to_clipboard", { text: value })
          .then(() => {
            toast.success(`已复制 ${value}`);
            // Persist the colour to the shelf. copy_text_to_clipboard marks the
            // clipboard as self-written so the watcher would skip it, hence the
            // explicit insert.
            invoke("add_text_item", { text: value }).catch(() => undefined);
          })
          .catch(() => toast.error("复制失败"));
        hideMagnifier();
        setPixelInfo(null);
        setPhase("selected");
      }
      return;
    }

    // Measuring mode: each press starts a fresh ruler line.
    if (phase === "measuring") {
      measuringRef.current = true;
      setMeasureLine({ start: pointer, end: pointer });
      return;
    }

    // An existing selection can be moved or resized; a press outside it starts
    // a fresh rectangle.
    if (phase === "selected" && rectRef.current) {
      const current = rectRef.current;
      const hit = hitTest(pointer, current);
      if (hit.kind === "handle") {
        adjustRef.current = {
          mode: "resize",
          handle: hit.handle,
          startRect: current,
        };
        return;
      }
      if (hit.kind === "inside") {
        adjustRef.current = {
          mode: "move",
          origin: pointer,
          startRect: current,
        };
        return;
      }
    }

    // Press outside (or no selection yet): draw a new rectangle. A fresh
    // region is always rectangular even if the previous one was an ellipse;
    // this also guards against any stray shape state carrying over.
    if (shapeRef.current !== "rect") {
      setShape("rect");
      shapeRef.current = "rect";
    }
    adjustRef.current = null;
    previousRectRef.current = rectRef.current;
    // Capture the highlighted window before the press clears it; a plain click
    // uses it to select the window, a drag ignores it.
    pendingDetectedRef.current = detectedRef.current;
    dragging.current = true;
    startPoint.current = pointer;
    setDetectedRect(null);
    setRect({ x: pointer.x, y: pointer.y, width: 0, height: 0 });
    setPhase("selecting");
    setImageUrl((url) => {
      if (url) URL.revokeObjectURL(url);
      return null;
    });
  };

  const handlePointerMove = (event: ReactPointerEvent) => {
    markActivity();
    if (!meta) return;
    if (phase === "annotate") return;
    // Modal panels own pointer movement; never run selection/drag logic.
    if (PANEL_PHASES.has(phase)) return;
    lastPointerRef.current = { x: event.clientX, y: event.clientY };
    const bounds = { width: meta.logicalWidth, height: meta.logicalHeight };

    const adjust = adjustRef.current;
    if (adjust) {
      const pointer = { x: event.clientX, y: event.clientY };
      if (adjust.mode === "move") {
        const delta = {
          x: pointer.x - adjust.origin.x,
          y: pointer.y - adjust.origin.y,
        };
        setRect(moveRect(adjust.startRect, delta, bounds));
      } else {
        setRect(resizeRect(adjust.startRect, adjust.handle, pointer, bounds));
      }
      // Keep the pixel magnifier visible while moving/resizing an existing
      // selection, matching the new-drag behaviour.
      scheduleMagnifier(event.clientX, event.clientY);
      return;
    }

    // Measuring: extend the ruler line while the button is held.
    if (phase === "measuring" && measuringRef.current) {
      const point = clampPoint(event.clientX, event.clientY);
      setMeasureLine((line) => (line ? { ...line, end: point } : line));
      return;
    }

    // Hover with no button pressed.
    if (event.buttons === 0) {
      if (phase === "picking") {
        // Follow the cursor with the magnifier so every pixel can be inspected.
        scheduleMagnifier(event.clientX, event.clientY);
        return;
      }
      if (phase === "selecting" && autoDetect) {
        // Coalesce detection to one update per frame; the frame callback reads
        // the latest cursor position, so intermediate moves are never rendered.
        hoverPointRef.current = { x: event.clientX, y: event.clientY };
        if (hoverFrameRef.current === null) {
          hoverFrameRef.current = requestAnimationFrame(() => {
            hoverFrameRef.current = null;
            const point = hoverPointRef.current;
            const screen = meta;
            if (!point || !screen) return;
            const globalX = point.x + screen.x;
            const globalY = point.y + screen.y;

            const resolveLocal = async (): Promise<LogicalRect | null> =>
              detectWindow(
                windowRects,
                globalX,
                globalY,
                screen.x,
                screen.y,
              );

            const seq = ++hitSeqRef.current;
            resolveLocal()
              .then((found) => {
                // Drop stale results from earlier cursor positions.
                if (seq !== hitSeqRef.current) return;
                // Bail out of the render when the highlight is unchanged.
                setDetectedRect((prev) =>
                  prev && found && rectsEqual(prev, found) ? prev : found,
                );
              })
              .catch(() => undefined);
          });
        }
        return;
      }
      if (rectRef.current && phase === "selected") {
        // Signal what a press at this spot will do.
        const hit = hitTest({ x: event.clientX, y: event.clientY }, rectRef.current);
        setHoverCursor(cursorForHit(hit));
      }
    }

    if (dragging.current) {
      const point = clampPoint(event.clientX, event.clientY);
      setRect(normalize(point.x, point.y));
      scheduleMagnifier(event.clientX, event.clientY);
    }
  };

  const handlePointerUp = async (event: ReactPointerEvent) => {
    if (!meta) return;
    if (phase === "annotate") return;
    // Ignore releases that belong to a modal OCR/translation panel.
    if (PANEL_PHASES.has(phase)) return;
    hideMagnifier();

    // Measuring: finish the drag but keep the ruler on screen for reading.
    if (phase === "measuring") {
      measuringRef.current = false;
      return;
    }

    const adjust = adjustRef.current;
    if (adjust) {
      adjustRef.current = null;
      const region = rectRef.current;
      if (!region || region.width < MIN_SIZE || region.height < MIN_SIZE) {
        // Collapsed adjustment: drop the selection entirely.
        setRect(null);
        return;
      }
      const seq = encodeSeq.current;
      try {
        const png = await encodeRegion(region);
        if (seq !== encodeSeq.current) return;
        pngBytes.current = png;
        setImageUrl((url) => {
          if (url) URL.revokeObjectURL(url);
          return URL.createObjectURL(new Blob([png], { type: "image/png" }));
        });
        // Same region, just corrected: do not add another shelf item.
        setPhase("selected");
        setPngReady(true);
      } catch (error) {
        if (seq === encodeSeq.current)
          toast.error(`生成截图失败：${String(error)}`);
      }
      return;
    }

    if (!dragging.current) return;
    dragging.current = false;
    const point = clampPoint(event.clientX, event.clientY);
    const region = normalize(point.x, point.y);

    if (region.width < MIN_SIZE || region.height < MIN_SIZE) {
      // A plain click (no drag): accept the window highlighted before the press.
      const detected = pendingDetectedRef.current;
      pendingDetectedRef.current = null;
      if (detected && autoDetect) {
        setRect(detected);
        commitToHistory(detected);
        setPngReady(false);
        setPhase("selected");
        const seq = encodeSeq.current;
        try {
          const png = await encodeRegion(detected);
          if (seq !== encodeSeq.current) return;
          pngBytes.current = png;
          setImageUrl(
            URL.createObjectURL(new Blob([png], { type: "image/png" })),
          );
          setDetectedRect(null);
          autoActionRef.current = true;
          setPngReady(true);
        } catch (error) {
          if (seq === encodeSeq.current)
          toast.error(`生成截图失败：${String(error)}`);
        }
        return;
      }
      // No detected window: restore the previous selection instead of leaving
      // an empty rectangle stuck in the selecting phase.
      const previous = previousRectRef.current;
      if (previous) {
        setRect(previous);
        setPngReady(true);
        setPhase("selected");
      } else {
        setRect(null);
      }
      return;
    }
    setRect(region);
    commitToHistory(region);

    // Show the toolbar at once; PNG encoding finishes in the background and
    // flips pngReady, which enables the byte-dependent actions.
    pngBytes.current = null;
    setPngReady(false);
    setPhase("selected");

    const seq = encodeSeq.current;
    try {
      const png = await encodeRegion(region);
      // A newer drag may have started while the encode was in flight.
      if (seq !== encodeSeq.current) return;
      pngBytes.current = png;
      setImageUrl(
        URL.createObjectURL(new Blob([png], { type: "image/png" })),
      );
      // No automatic persistence: the item is recorded only when the user
      // actually copies or saves the final selection.
      autoActionRef.current = true;
      setPngReady(true);
    } catch (error) {
      if (seq === encodeSeq.current)
        toast.error(`生成截图失败：${String(error)}`);
    }
  };

  // Composite an annotated region PNG back into the full-frame pixel buffer so
  // the magnifier and colour picker show and can sample the annotations too,
  // not just the original frame.
  const mergePngIntoFrame = useCallback(
    async (png: Uint8Array<ArrayBuffer>) => {
      const data = frameData.current;
      const region = rectRef.current;
      if (!data || !region || !meta) return;
      const scale = meta.scaleFactor;
      const ox = Math.round(region.x * scale);
      const oy = Math.round(region.y * scale);

      const url = URL.createObjectURL(new Blob([png], { type: "image/png" }));
      try {
        const img = new Image();
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = reject;
          img.src = url;
        });
        const tmp = document.createElement("canvas");
        tmp.width = img.naturalWidth;
        tmp.height = img.naturalHeight;
        const context = tmp.getContext("2d");
        if (!context) return;
        context.drawImage(img, 0, 0);
        const patch = context.getImageData(0, 0, tmp.width, tmp.height);

        for (let y = 0; y < patch.height; y++) {
          const dy = oy + y;
          if (dy < 0 || dy >= data.height) continue;
          const sourceIndex = y * patch.width * 4;
          if (ox >= 0 && ox + patch.width <= data.width) {
            // Fast path: copy the whole row in one typed-array set.
            data.data.set(
              patch.data.subarray(sourceIndex, sourceIndex + patch.width * 4),
              (dy * data.width + ox) * 4,
            );
          } else {
            for (let x = 0; x < patch.width; x++) {
              const dx = ox + x;
              if (dx < 0 || dx >= data.width) continue;
              const ti = sourceIndex + x * 4;
              const di = (dy * data.width + dx) * 4;
              data.data[di] = patch.data[ti];
              data.data[di + 1] = patch.data[ti + 1];
              data.data[di + 2] = patch.data[ti + 2];
              data.data[di + 3] = patch.data[ti + 3];
            }
          }
        }
      } finally {
        URL.revokeObjectURL(url);
      }
    },
    [meta],
  );

  // Bake a committed annotation PNG into the selection data and the native
  // full-screen frame. Idempotent: a repeat call (e.g. from the unmount
  // cleanup after an explicit leave) is a no-op.
  const applyCommittedPng = useCallback(
    async (png: Uint8Array<ArrayBuffer>) => {
      if (annotateFlushedRef.current) return;
      annotateFlushedRef.current = true;
      pngBytes.current = png;
      // Keep the pixel buffer in sync so picking/magnifier include annotations.
      await mergePngIntoFrame(png);
      setImageUrl((url) => {
        if (url) URL.revokeObjectURL(url);
        return URL.createObjectURL(
          new Blob([png], { type: "image/png" }),
        );
      });
      setPngReady(true);
      // The native frame view (macOS) is updated through a dedicated command.
      // The web-canvas path (Windows) blits the merged pixel buffer straight
      // into the on-screen canvas so annotations stay visible after the
      // annotator unmounts, and no macOS-only command is invoked.
      if (meta?.nativeFrame) {
        try {
          const fullPng = await composeFullFrame(png);
          if (fullPng) {
            await invoke("update_native_frame", {
              label: getCurrentWebviewWindow().label,
              png: fullPng,
            });
          }
        } catch (error) {
          toast.error(`更新画面失败：${String(error)}`);
        }
      } else {
        const canvas = bgCanvasRef.current;
        const context = canvas?.getContext("2d");
        if (canvas && context && frameData.current) {
          context.clearRect(0, 0, canvas.width, canvas.height);
          context.putImageData(frameData.current, 0, 0);
        }
      }
    },
    [composeFullFrame, mergePngIntoFrame, meta],
  );

  // Leave the annotator for another phase without a visible flicker: the
  // annotated frame is written underneath the still-mounted canvas first, so
  // removing the canvas reveals an identical frame instead of a stale one.
  const leaveAnnotate = useCallback(
    async (target: Phase) => {
      if (!annotateFlushedRef.current) {
        try {
          const png = await annotatorRef.current?.commit();
          if (png) await applyCommittedPng(png);
        } catch (error) {
          // Do not trap the user in the annotator if the flush fails.
          console.error(error);
        }
      }
      setPhase(target);
    },
    [applyCommittedPng],
  );

  // Record the chosen annotation tool so it can be restored later. We always
  // record it even when memory is off, so turning the preference on has an
  // immediate history to use.
  const persistAnnotationTool = useCallback((tool: Tool) => {
    const current = settingsRef.current;
    if (!current) return;
    const updated = { ...current, lastAnnotationTool: tool };
    settingsRef.current = updated;
    invoke("save_settings", { settings: updated }).catch(() => undefined);
  }, []);

  const openAnnotate = (tool: Tool) => {
    annotateFlushedRef.current = false;
    setAnnotateTool(tool);
    persistAnnotationTool(tool);
    setPhase("annotate");
  };

  // Clear transient colour-picker / ruler state when switching away from those
  // sub-modes, so a hidden magnifier or ruler never lingers on the next tool.
  const exitSubTools = useCallback(() => {
    hideMagnifier();
    setPixelInfo(null);
    setMeasureLine(null);
    measuringRef.current = false;
  }, [hideMagnifier]);

  // Dim blocks leave the selection bright (cut-out). Before a selection exists
  // a single full-screen block dims everything, so the overlay already reads as
  // active on entry; once a rectangle exists it splits into four surrounding
  // blocks with no second canvas to repaint.
  const dimBlocks = useMemo(() => {
    if (!meta) return [];
    const W = meta.logicalWidth;
    const H = meta.logicalHeight;
    const active = phase === "selecting" ? rect ?? detectedRect : rect;
    if (!active) {
      return [{ left: 0, top: 0, width: W, height: H }];
    }
    const right = active.x + active.width;
    const bottom = active.y + active.height;
    return [
      { left: 0, top: 0, width: W, height: active.y },
      { left: 0, top: bottom, width: W, height: H - bottom },
      { left: 0, top: active.y, width: active.x, height: active.height },
      { left: right, top: active.y, width: W - right, height: active.height },
    ];
  }, [rect, detectedRect, meta, phase]);

  // Ellipse dimming: a single full-screen path with the oval cut out using the
  // evenodd rule, so the area outside the ellipse is dimmed while the inside
  // stays bright (rectangle mode uses the four blocks above).
  const ellipseDim = useMemo(() => {
    if (!meta || shape !== "ellipse") return null;
    const W = meta.logicalWidth;
    const H = meta.logicalHeight;
    const active = phase === "selecting" ? rect ?? detectedRect : rect;
    if (!active) return { d: `M0 0 H${W} V${H} H0 Z`, W, H };
    const cx = active.x + active.width / 2;
    const cy = active.y + active.height / 2;
    const rx = active.width / 2;
    const ry = active.height / 2;
    const screen = `M0 0 H${W} V${H} H0 Z`;
    const oval = `M${cx},${cy - ry} A${rx},${ry} 0 1,0 ${cx},${
      cy + ry
    } A${rx},${ry} 0 1,0 ${cx},${cy - ry} Z`;
    return { d: screen + oval, W, H };
  }, [rect, detectedRect, meta, phase, shape]);

  const toolbarPlacement = useMemo(() => {
    if (!rect || !meta) return null;
    const bottom = rect.y + rect.height;
    // Snipaste convention: a selection is usually dragged top-left to
    // bottom-right, so the toolbar anchors to the selection's right edge
    // (bottom-right), then clamps inside the screen when it would overflow.
    const idealLeft = rect.x + rect.width - toolbarWidth;
    const left = Math.max(
      8,
      Math.min(idealLeft, meta.logicalWidth - toolbarWidth - 8),
    );

    // Prefer just below the selection; fall back to above it. When the
    // selection fills the whole screen (W), there is room on neither side,
    // so anchor inside the selection's bottom edge instead of off-screen.
    let top: number;
    let placeBelow = false;
    let inside = false;
    if (bottom + TOOLBAR_HEIGHT + 8 <= meta.logicalHeight) {
      placeBelow = true;
      top = bottom + 8;
    } else if (rect.y - TOOLBAR_HEIGHT - 8 >= 0) {
      top = rect.y - TOOLBAR_HEIGHT - 8;
    } else {
      inside = true;
      top = rect.y + rect.height - TOOLBAR_HEIGHT - 8;
    }
    return { top, left, placeBelow, inside };
  }, [rect, meta, toolbarWidth]);

  // Arrow-key nudge: move or resize the selection, then re-encode so the
  // copied/saved output always reflects the adjusted geometry.
  const handleNudge = useCallback(
    async (dx: number, dy: number, resize: boolean) => {
      const current = rectRef.current;
      if (!current || !meta || phase !== "selected") return;
      const next = nudgeRect(current, dx, dy, resize, {
        width: meta.logicalWidth,
        height: meta.logicalHeight,
      });
      if (next.width < MIN_SIZE || next.height < MIN_SIZE) return;
      setRect(next);
      const seq = (encodeSeq.current += 1);
      try {
        const png = await encodeRegion(next);
        if (seq !== encodeSeq.current) return;
        pngBytes.current = png;
        setImageUrl((url) => {
          if (url) URL.revokeObjectURL(url);
          return URL.createObjectURL(new Blob([png], { type: "image/png" }));
        });
        setPngReady(true);
      } catch {
        /* keep the current selection on encode failure */
      }
    },
    [meta, phase, encodeRegion],
  );

  // Flush any in-progress annotations into pngBytes before a final action.
  // Outside the annotate phase the handle is null and this is a no-op.
  // Fire the native shutter sound when the user has enabled it. The preference
  // gate lives here so the backend command stays a dumb "play now" primitive.
  const playShutter = useCallback(() => {
    if (settingsRef.current?.captureShutterSound) {
      invoke("play_shutter_sound").catch(() => undefined);
    }
  }, []);

  const commitAnnotations = useCallback(async () => {
    if (annotateFlushedRef.current) return;
    const png = await annotatorRef.current?.commit();
    if (png) {
      annotateFlushedRef.current = true;
      pngBytes.current = png;
      // Keep the pixel buffer in sync so a straight-to-copy path also crops the
      // annotated pixels, not just the pre-annotation frame.
      await mergePngIntoFrame(png);
    }
  }, [mergePngIntoFrame]);

  const handleCopy = useCallback(async () => {
    if (!guardFinishAction()) return;
    await commitAnnotations();
    const region = rectRef.current;
    if (!region || !meta) return;
    try {
      // Raw RGBA travels as the octet-stream body with dimensions in headers;
      // the backend writes the clipboard with no PNG decode and closes at once.
      const crop = extractRegionRGBA(region);
      await invoke("copy_capture_rgba", crop.data, {
        headers: {
          "x-region-width": String(crop.width),
          "x-region-height": String(crop.height),
        },
      });
      playShutter();
      finish();
    } catch (error) {
      // Keep the overlay open and surface the failure so the user can retry.
      toast.error(`复制失败：${String(error)}`);
    }
  }, [
    commitAnnotations,
    extractRegionRGBA,
    finish,
    playShutter,
    meta,
    guardFinishAction,
  ]);

  // Copy the recognized OCR text. Declared before the keyboard effect so Enter
  // in the OCR result can call it.
  const handleCopyOcr = useCallback(async () => {
    try {
      await invoke("copy_text_to_clipboard", { text: ocrText });
      setOcrCopied(true);
      setTimeout(() => setOcrCopied(false), 1500);
    } catch (error) {
      toast.error(`复制失败：${String(error)}`);
    }
  }, [ocrText]);

  const handleCopyTranslate = useCallback(async () => {
    const text = translatePairs.map((pair) => pair.target).join("\n");
    try {
      await invoke("copy_text_to_clipboard", { text });
      // File the generated translation in the shelf for later review. Kept
      // separate from the clipboard copy so a storage failure can't undo it.
      invoke("record_translation_text", { text }).catch(() => {});
      setTranslateCopied(true);
      setTimeout(() => setTranslateCopied(false), 1500);
    } catch (error) {
      toast.error(`复制失败：${String(error)}`);
    }
  }, [translatePairs]);

  // Pin the current selection to the screen as an always-on-top window.
  // Declared before the keyboard effect so the P shortcut can call it.
  const handlePin = useCallback(async () => {
    if (!guardFinishAction()) return;
    await commitAnnotations();
    if (!rect || !pngBytes.current || !meta) return;
    try {
      await invoke("pin_capture", {
        png: pngBytes.current,
        x: meta.x + rect.x,
        y: meta.y + rect.y,
        width: rect.width,
        height: rect.height,
      });
      playShutter();
      finish();
    } catch (error) {
      // Keep the overlay open and report why pinning failed.
      toast.error(`贴图失败：${String(error)}`);
    }
  }, [commitAnnotations, rect, meta, finish, playShutter, guardFinishAction]);

  // Pin the picked colour as a swatch card (block + hex) instead of only
  // copying the hex string. The card is offset from the hotspot so it does not
  // land under the magnifier.
  const pinPickedColor = useCallback(async () => {
    if (!pixelInfo || !meta) return;
    try {
      const card = await renderColorSwatchToPng(pixelInfo.r, pixelInfo.g, pixelInfo.b);
      const pointer = lastPointerRef.current;
      const baseX = (pointer ? meta.x + pointer.x : meta.x) + 12;
      const baseY = (pointer ? meta.y + pointer.y : meta.y) + 12;
      await invoke("pin_capture", {
        png: card.png,
        x: baseX,
        y: baseY,
        width: card.width,
        height: card.height,
      });
      hideMagnifier();
      setPixelInfo(null);
      setPhase("selected");
    } catch (error) {
      toast.error(`贴图失败：${String(error)}`);
    }
  }, [pixelInfo, meta, hideMagnifier]);

  // Keyboard: Esc cancels, Enter copies, arrows move (Shift resizes) 1 unit.
  // The native overlay forwards keys via the "capture-key" event because a
  // borderless, transparent WKWebView does not deliver DOM keydown on macOS;
  // the DOM listener still covers other platforms/window configurations.
  useEffect(() => {
    type CaptureKey = {
      key: string;
      metaKey: boolean;
      ctrlKey: boolean;
      shiftKey: boolean;
      altKey: boolean;
      preventDefault: () => void;
    };
    const onKeyDown = (event: CaptureKey) => {
      if (event.key === "Escape") {
        event.preventDefault();
        // In annotation, Esc first returns to the selection, not the desktop.
        if (phase === "annotate") {
          void leaveAnnotate("selected");
          return;
        }
        if (phase === "ocr-result" || phase === "ocr") {
          setPhase("selected");
          return;
        }
        if (phase === "picking" || phase === "measuring") {
          hideMagnifier();
          setPixelInfo(null);
          setMeasureLine(null);
          measuringRef.current = false;
          setPhase("selected");
        } else {
          finish();
        }
        return;
      }
      if (event.key === "Enter") {
        if (phase === "annotate") return;
        event.preventDefault();
        // On the OCR result, Enter copies the recognized text, not the image.
        if (phase === "ocr-result") void handleCopyOcr();
        else void handleCopy();
        return;
      }
      // W selects the whole screen (Snipaste). Ignore modified presses so the
      // key binding never collides with a system shortcut.
      if (
        event.key.toLowerCase() === "w" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        if (
          meta &&
          (phase === "selecting" ||
            phase === "selected" ||
            phase === "picking" ||
            phase === "measuring")
        ) {
          event.preventDefault();
          const full: LogicalRect = {
            x: 0,
            y: 0,
            width: meta.logicalWidth,
            height: meta.logicalHeight,
          };
          setRect(full);
          rectRef.current = full;
          commitToHistory(full);
          setDetectedRect(null);
          setMeasureLine(null);
          measuringRef.current = false;
          hideMagnifier();
          setPixelInfo(null);
          setPngReady(false);
          setPhase("selected");
          // Encode the full-screen region so pin/copy/save have a ready PNG.
          // W changes the rect without a pointer-up, which is the other path
          // that normally triggers encoding.
          encodeSeq.current += 1;
          const seq = encodeSeq.current;
          void encodeRegion(full)
            .then((png) => {
              if (seq !== encodeSeq.current) return;
              pngBytes.current = png;
              setImageUrl((url) => {
                if (url) URL.revokeObjectURL(url);
                return URL.createObjectURL(new Blob([png], { type: "image/png" }));
              });
              setPngReady(true);
            })
            .catch((error) => {
              if (seq === encodeSeq.current)
                toast.error(`生成截图失败：${String(error)}`);
            });
        }
        return;
      }
      // While picking a colour, P pins the colour swatch to the screen.
      if (
        event.key.toLowerCase() === "p" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        phase === "picking"
      ) {
        event.preventDefault();
        void pinPickedColor();
        return;
      }
      // P pins the current selection to the screen without dismissing it, a
      // keyboard entry for the pin toolbar action. Unmodified so it cannot
      // collide with a system shortcut.
      if (
        event.key.toLowerCase() === "p" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        (phase === "selected" || phase === "selecting")
      ) {
        event.preventDefault();
        void handlePin();
        return;
      }

      // Annotation owns every other key while it is active.
      if (phase === "annotate") return;
      // Comma/period walk through this session's selection history (Snipaste).
      // Unmodified so the binding cannot collide with a system shortcut.
      if (
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        (phase === "selecting" || phase === "selected")
      ) {
        if (event.key === ",") {
          event.preventDefault();
          void restoreFromHistory(historyIndexRef.current - 1);
          return;
        }
        if (event.key === ".") {
          event.preventDefault();
          void restoreFromHistory(historyIndexRef.current + 1);
          return;
        }
      }
      // E toggles the region outline between rectangle and ellipse (Snipaste).
      if (
        event.key.toLowerCase() === "e" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        (phase === "selecting" || phase === "selected")
      ) {
        event.preventDefault();
        const next: SelectionShape = shape === "ellipse" ? "rect" : "ellipse";
        setShape(next);
        shapeRef.current = next;
        // Re-encode the current region so the PNG reflects the new alpha shape.
        const region = rectRef.current;
        if (region) {
          encodeSeq.current += 1;
          const seq = encodeSeq.current;
          void encodeRegion(region)
            .then((png) => {
              if (seq !== encodeSeq.current) return;
              pngBytes.current = png;
              setImageUrl((url) => {
                if (url) URL.revokeObjectURL(url);
                return URL.createObjectURL(new Blob([png], { type: "image/png" }));
              });
              setPngReady(true);
            })
            .catch(() => undefined);
        }
        return;
      }
      // Tab toggles automatic window detection on/off (Snipaste).
      if (event.key === "Tab") {
        event.preventDefault();
        setAutoDetect((value) => !value);
        setDetectedRect(null);
        return;
      }
      // Shift toggles HEX/RGB while the magnifier is on screen.
      if (event.key === "Shift" && magnifier) {
        setShowHex((value) => !value);
        return;
      }
      const arrows: Record<string, [number, number]> = {
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
        ArrowDown: [0, 1],
      };
      const step = arrows[event.key];
      if (step) {
        event.preventDefault();
        void handleNudge(step[0], step[1], event.shiftKey);
      }
    };
    // Expose the freshly built handler to the once-only listeners below.
    keyHandlerRef.current = onKeyDown;
  }, [
    finish,
    handleCopy,
    handleCopyOcr,
    handleNudge,
    handlePin,
    pinPickedColor,
    encodeRegion,
    restoreFromHistory,
    magnifier,
    pixelInfo,
    showHex,
    phase,
    shape,
    autoDetect,
    meta,
  ]);

  // The actual DOM/IPC listeners are registered exactly once and never rebound,
  // so they never leak or hold a stale closure; they forward through the ref.
  useEffect(() => {
    // On macOS the same physical key can arrive twice: once through the native
    // focus monitor ("capture-key") and again as a DOM keydown when the borderless
    // WKWebView is first responder. The two copies land within a few milliseconds
    // (measured 1–17ms), while two genuine key presses are always farther apart.
    // Collapse them so an Esc never runs twice (double dismiss / double flush).
    let lastKey = "";
    let lastMods = "";
    let lastTime = -1000;
    const dispatchKey = (event: {
      key: string;
      metaKey: boolean;
      ctrlKey: boolean;
      shiftKey: boolean;
      altKey: boolean;
      preventDefault: () => void;
    }) => {
      const now = Date.now();
      const mods = `${event.metaKey}|${event.ctrlKey}|${event.shiftKey}|${event.altKey}`;
      if (
        event.key === lastKey &&
        mods === lastMods &&
        now - lastTime < 50
      ) {
        return;
      }
      lastKey = event.key;
      lastMods = mods;
      lastTime = now;
      keyHandlerRef.current(event);
    };

    const onDomKey = (event: KeyboardEvent) => {
      markActivity();
      // WKWebView plays the system alert through doCommandBySelector for any
      // key the page does not claim. Swallow every key outside a text field so
      // intermediate steps never beep; editable targets keep normal entry.
      const target = event.target as Node | null;
      const editable =
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);
      if (!editable) event.preventDefault();
      dispatchKey(event);
    };
    window.addEventListener("keydown", onDomKey);

    // Bind to this webview's own label instead of the default `Any` target.
    // A default listener is delivered to every webview regardless of the
    // native side's targeted emit, so typing on one screen would still fire
    // shortcuts on the other screen's overlay.
    const ownLabel = getCurrentWebviewWindow().label;
    let unlisten: (() => void) | undefined;
    void listen<{
      key: string;
      meta_key: boolean;
      ctrl_key: boolean;
      shift_key: boolean;
      alt_key: boolean;
    }>(
      "capture-key",
      (event) => {
        const payload = event.payload;
        dispatchKey({
          key: payload.key,
          metaKey: payload.meta_key,
          ctrlKey: payload.ctrl_key,
          shiftKey: payload.shift_key,
          altKey: payload.alt_key,
          preventDefault: () => undefined,
        });
      },
      { target: ownLabel },
    ).then((fn) => {
      unlisten = fn;
    });

    return () => {
      window.removeEventListener("keydown", onDomKey);
      unlisten?.();
    };
  }, []);

  // Suppress the native WKWebView context menu at the capture phase: relying
  // only on React's onContextMenu can still let the native edit menu appear over
  // inputs/editable elements. We only preventDefault here (no stopPropagation),
  // so the React onContextMenu handler still runs its cancel logic.
  useEffect(() => {
    const suppress = (event: MouseEvent) => event.preventDefault();
    window.addEventListener("contextmenu", suppress, true);
    return () => window.removeEventListener("contextmenu", suppress, true);
  }, []);

  const handleSave = useCallback(async () => {
    if (!guardFinishAction()) return;
    await commitAnnotations();
    if (!pngBytes.current) return;
    const png = Array.from(pngBytes.current);
    try {
      const stamp = new Date()
        .toISOString()
        .slice(0, 19)
        .replace(/[:T]/g, "-");
      // Quick save writes straight to the default Pictures/Transnap folder.
      // The backend dismisses the overlays itself, so no modal is involved.
      await invoke("quick_save_capture", {
        png,
        defaultName: `transnap-${stamp}.png`,
      });
      // Record the final image the user actually saved.
      invoke("add_image_item", { png }).catch(() => undefined);
      playShutter();
    } catch (error) {
      // The backend keeps the overlay open on a write failure.
      toast.error(`保存失败：${String(error)}`);
    }
  }, [commitAnnotations, playShutter, guardFinishAction]);

  // Run the configured default action once a fresh region's PNG is ready.
  // The autoActionRef gate means this never fires when returning from OCR,
  // translation or annotation back to the same selection.
  useEffect(() => {
    if (phase !== "selected" || !pngReady || !autoActionRef.current) return;
    autoActionRef.current = false;
    const action = settingsRef.current?.captureDefaultAction ?? "manual";
    switch (action) {
      case "copy":
        handleCopy();
        break;
      case "quickSave":
        handleSave();
        break;
      case "pin":
        handlePin();
        break;
      default:
        break;
    }
  }, [phase, pngReady, handleCopy, handleSave, handlePin]);

  // Keep the native NSCursor in sync: modal result panels show the normal arrow,
  // region selection keeps the crosshair.
  useEffect(() => {
    invoke("set_panel_cursor", { active: PANEL_PHASES.has(phase) }).catch(
      () => undefined,
    );
  }, [phase]);

  // Extract text from the current selection using native on-device OCR.
  const handleExtractText = useCallback(async () => {
    if (!pngBytes.current) return;
    const png = Array.from(pngBytes.current);
    setOcrError("");
    setOcrCopied(false);
    setPhase("ocr");
    try {
      const blocks = await invoke<OcrBlock[]>("recognize_text", { png });
      // Vision mostly returns top-to-bottom order already; sort to be safe so
      // the joined text reads naturally.
      const lines = blocks
        .slice()
        .sort((a, b) => a.y - b.y || a.x - b.x)
        .map((block) => block.text.trim())
        .filter((line) => line.length > 0)
        .join("\n");
      if (!lines) {
        setOcrError("未识别到文字");
        setPhase("selected");
        return;
      }
      setOcrText(lines);
      setPhase("ocr-result");
    } catch {
      setOcrError("文字识别失败");
      setPhase("selected");
    }
  }, []);

  const isQrHttp = (value: string) => /^https?:\/\//i.test(value);

  const handleCopyQrItem = useCallback(async (value: string) => {
    try {
      await invoke("copy_text_to_clipboard", { text: value });
      toast.success("已复制");
    } catch {
      toast.error("复制失败");
    }
  }, []);

  // Auto-detect QR codes once the selection settles. Runs only when entering
  // "selected" with a freshly encoded PNG; returning from a modal panel reuses
  // the same PNG object and therefore skips a redundant decode.
  useEffect(() => {
    if (phase !== "selected") return;
    const png = pngBytes.current;
    if (!png || qrCheckedPng.current === png) return;

    qrCheckedPng.current = png;
    const seq = (qrDetectSeq.current += 1);
    setQrPayloads([]);

    invoke<string[]>("decode_qr", { png: Array.from(png) })
      .then((payloads) => {
        if (seq !== qrDetectSeq.current) return;
        setQrPayloads(payloads);
      })
      .catch(() => {
        if (seq === qrDetectSeq.current) setQrPayloads([]);
      });
  }, [phase]);

  // Run native OCR followed by AI translation over the current selection.
  const handleTranslate = useCallback(async () => {
    if (!pngBytes.current) return;
    const png = Array.from(pngBytes.current);
    setTranslateError("");
    setTranslateCopied(false);
    setTranslatePairs([]);
    setTranslateStage("正在识别文字…");
    setPhase("translate");

    // Mirror the backend pipeline stage in the busy card.
    const unlisten = await listen<{ stage: string }>(
      "translate-progress",
      (event) => {
        switch (event.payload.stage) {
          case "ocr":
            setTranslateStage("正在识别文字…");
            break;
          case "connecting":
            setTranslateStage("正在连接…");
            break;
          case "translating":
            setTranslateStage("正在翻译…");
            break;
          default:
            setTranslateStage("即将完成…");
        }
      },
    );

    try {
      const result = await invoke<{
        blocks: OcrBlock[];
        translations: string[];
      }>("translate_capture", { png });

      const pairs = result.blocks
        .map((block, index) => ({
          source: block.text,
          target: result.translations[index] ?? block.text,
        }))
        .filter((pair) => pair.source.trim().length > 0);

      if (pairs.length === 0) {
        setTranslateError("未识别到文字");
        setPhase("selected");
        return;
      }
      setTranslatePairs(pairs);
      setPhase("translate-result");
    } catch (error) {
      setTranslateError(String(error));
      setPhase("selected");
      toast.error(`翻译失败：${String(error)}`);
    } finally {
      unlisten();
    }
  }, []);

  // Switch the target language from inside the translate panel: persist the
  // choice so it stays in sync with the settings page, then re-run the whole
  // OCR + translation pipeline against the same selection.
  const handleChangeTargetLanguage = useCallback(
    async (language: string) => {
      const current = settingsRef.current;
      if (!current || current.targetLanguage === language) return;
      const updated = { ...current, targetLanguage: language };
      settingsRef.current = updated;
      setTargetLanguage(language);
      invoke("save_settings", { settings: updated }).catch(() => undefined);
      await handleTranslate();
    },
    [handleTranslate],
  );

  // Send one explain request. The first call (no session yet) carries the PNG
  // so the model sees the screenshot; follow-ups pass only the session id and
  // reuse the image/history stored in the backend.
  const submitExplain = useCallback(async (rawQuestion: string) => {
    const question = rawQuestion.trim();
    if (!question || explainBusyRef.current) return;
    const isFirst = explainSessionRef.current === null;
    if (isFirst && !pngBytes.current) return;

    setExplainError("");
    setExplainBusy(true);
    explainBusyRef.current = true;
    setExplainInput("");
    setExplainTurns((prev) => [...prev, { question, answer: "" }]);
    setPhase("explain");

    const unlisten = await listen<{ sessionId: string; token: string }>(
      "explain-token",
      (event) => {
        const { sessionId, token } = event.payload;
        // Until the first invoke resolves there is no id yet, so while busy we
        // accept tokens; afterwards we pin to the returned session.
        if (
          explainSessionRef.current &&
          sessionId !== explainSessionRef.current
        ) {
          return;
        }
        setExplainTurns((prev) => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (!last) return prev;
          next[next.length - 1] = { ...last, answer: last.answer + token };
          return next;
        });
      },
    );

    try {
      const id = await invoke<string>("explain_capture", {
        question,
        png: isFirst ? Array.from(pngBytes.current as Uint8Array) : null,
        sessionId: isFirst ? null : explainSessionRef.current,
      });
      explainSessionRef.current = id;
      setPhase("explain-result");
    } catch (error) {
      setExplainError(String(error));
      // Drop the optimistically-added empty turn so the panel never shows a
      // dangling question; a first failure returns to the toolbar.
      setExplainTurns((prev) => {
        const next = [...prev];
        const last = next[next.length - 1];
        if (last && last.answer === "") next.pop();
        return next;
      });
      setPhase(isFirst ? "selected" : "explain-result");
      toast.error(`解释失败：${String(error)}`);
    } finally {
      setExplainBusy(false);
      explainBusyRef.current = false;
      unlisten();
    }
  }, []);

  const handleExplain = useCallback(() => {
    // Reset to a fresh conversation for the current capture.
    explainSessionRef.current = null;
    setExplainTurns([]);
    setExplainInput("");
    setExplainError("");
    explainStickRef.current = true;
    void submitExplain("请解释这张截图的内容");
  }, [submitExplain]);

  // Follow the streamed answer while the transcript is pinned to the bottom.
  useEffect(() => {
    const el = explainListRef.current;
    if (el && explainStickRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [explainTurns]);

  if (phase === "loading") {
    return (
      <div className="capture-loading">
        {errorMessage && (
          <div className="capture-load-error">
            <p>{errorMessage}</p>
            <button type="button" onClick={finish}>
              关闭
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className="capture-root"
      style={{
        cursor:
          phase === "picking" || phase === "measuring"
            ? "crosshair"
            : PANEL_PHASES.has(phase)
              ? "default"
              : hoverCursor,
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onDoubleClick={(event) => {
        // Double-click inside the selection copies and exits (QQ convention).
        const current = rectRef.current;
        if (current && phase === "selected") {
          const inside =
            event.clientX >= current.x &&
            event.clientX <= current.x + current.width &&
            event.clientY >= current.y &&
            event.clientY <= current.y + current.height;
          if (inside) void handleCopy();
        }
      }}
      onContextMenu={(event) => {
        // Right click cancels without a context menu.
        event.preventDefault();
        if (phase === "picking" || phase === "measuring") {
          hideMagnifier();
          setPixelInfo(null);
          setMeasureLine(null);
          measuringRef.current = false;
          setPhase("selected");
        } else {
          finish();
        }
      }}
    >
      {/* Frozen frame for this screen, painted at physical resolution */}
      <canvas
        ref={bgCanvasRef}
        className="frozen-canvas"
        width={meta?.physicalWidth}
        height={meta?.physicalHeight}
      />

      {/* Four dim blocks leave the selection bright (cut-out). They stay in
          place during colour picking / measuring so the region is preserved;
          the magnifier still shows the true pixel colour, unaffected by dim.
          Ellipse mode instead cuts an oval hole in one full-screen layer. */}
      {shape === "ellipse" && ellipseDim ? (
        <svg
          className="dim-svg"
          width={ellipseDim.W}
          height={ellipseDim.H}
          viewBox={`0 0 ${ellipseDim.W} ${ellipseDim.H}`}
        >
          <path
            d={ellipseDim.d}
            fill="rgba(15, 23, 42, 0.55)"
            fillRule="evenodd"
          />
        </svg>
      ) : (
        dimBlocks.map((block, index) => (
          <div key={index} className="dim-block" style={block} />
        ))
      )}

      {/* Selection border + size bubble. Kept visible in the colour-picker and
          ruler sub-modes so the region stays anchored while the tool changes. */}
      {rect && meta && (
        <div
          className={`selection-border ${shape === "ellipse" ? "is-ellipse" : ""}`}
          style={{
            left: rect.x,
            top: rect.y,
            width: rect.width,
            height: rect.height,
          }}
        >
          <div className="capture-size">
            {Math.round(rect.width * meta.scaleFactor)} ×{" "}
            {Math.round(rect.height * meta.scaleFactor)}
          </div>
        </div>
      )}

      {/* Detected window highlight while hovering (no dragged rectangle yet) */}
      {phase === "selecting" && !rect && detectedRect && (
        <div
          className="detected-border"
          style={{
            left: detectedRect.x,
            top: detectedRect.y,
            width: detectedRect.width,
            height: detectedRect.height,
          }}
        />
      )}

      {/* Resize handles; visual only, the root press handler hit-tests geometry */}
      {phase === "selected" && rect && meta &&
        handlePositions(rect).map((position) => (
          <div
            key={position.id}
            className="resize-handle"
            style={{ left: position.x, top: position.y }}
          />
        ))}

      {/* Pixel magnifier (canvas stays mounted so the ref is always ready) */}
      <div
        className={`magnifier ${magnifier ? "visible" : ""}`}
        style={magnifier ? { left: magnifier.x, top: magnifier.y } : undefined}
      >
        <div className="magnifier-view">
          <canvas ref={magCanvasRef} width={MAG_SIZE} height={MAG_SIZE} />
          <div className="magnifier-cross" />
        </div>
        {pixelInfo && (
          <div className="magnifier-info">
            <div className="mag-coord">
              ({pixelInfo.x}, {pixelInfo.y})
            </div>
            {phase === "picking" && (
              <>
                <div className="mag-color">
                  <span
                    className="mag-swatch"
                    style={{ background: rgbToHex(pixelInfo.r, pixelInfo.g, pixelInfo.b) }}
                  />
                  {showHex
                    ? rgbToHex(pixelInfo.r, pixelInfo.g, pixelInfo.b)
                    : rgbToText(pixelInfo.r, pixelInfo.g, pixelInfo.b)}
                </div>
                <div className="mag-hint">
                  <span>Shift 切换格式 · P 贴图</span>
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {phase === "annotate" && rect && imageUrl && meta && toolbarPlacement && (
        <div
          className="inline-annotator-anchor"
          style={{ left: rect.x, top: rect.y }}
        >
          <ErrorBoundary>
            <InlineAnnotator
            ref={annotatorRef}
            imageUrl={imageUrl}
            logicalWidth={rect.width}
            logicalHeight={rect.height}
            initialTool={annotateTool}
            primaryLeft={toolbarPlacement.left}
            primaryTop={toolbarPlacement.top}
            primaryHeight={TOOLBAR_HEIGHT}
            primaryBelow={toolbarPlacement.placeBelow}
            anchorX={rect.x}
            anchorY={rect.y}
            screenWidth={meta.logicalWidth}
            onFinish={(png) => {
              // Unmount fallback (e.g. an unexpected teardown). The normal
              // leaveAnnotate path has already flushed, making this a no-op.
              void applyCommittedPng(png);
            }}
            />
          </ErrorBoundary>
        </div>
      )}

      {phase === "picking" && (
        <div className="picking-tip">点击复制该点颜色 · Esc 取消</div>
      )}

      {phase === "measuring" && measureLine && (
        <>
          <svg className="measure-layer">
            <line
              x1={measureLine.start.x}
              y1={measureLine.start.y}
              x2={measureLine.end.x}
              y2={measureLine.end.y}
              className="measure-line"
            />
            <circle
              cx={measureLine.start.x}
              cy={measureLine.start.y}
              r={3}
              className="measure-dot"
            />
            <circle
              cx={measureLine.end.x}
              cy={measureLine.end.y}
              r={3}
              className="measure-dot"
            />
          </svg>
          {(() => {
            const mid = midpoint(measureLine);
            return (
              <div className="measure-label" style={{ left: mid.x, top: mid.y }}>
                <div className="measure-length">
                  {formatDistance(measureLine)}
                </div>
                <div className="measure-delta">{formatDelta(measureLine)}</div>
              </div>
            );
          })()}
          <div className="measure-tip">拖动测量距离 · Esc 退出</div>
        </>
      )}

      {(phase === "selected" ||
        phase === "picking" ||
        phase === "measuring" ||
        phase === "annotate") &&
        toolbarPlacement && (
        <div
          ref={setPrimaryToolbarRef}
          className={`capture-toolbar ${toolbarPlacement.inside ? "inside" : ""}`}
          style={{
            top: toolbarPlacement.top,
            left: toolbarPlacement.left,
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onPointerUp={(event) => event.stopPropagation()}
        >
          {ANNOTATE_TOOL_ITEMS.map(({ id, title, Icon, group }, index) => (
            <Fragment key={id}>
              {index > 0 && group !== ANNOTATE_TOOL_ITEMS[index - 1].group && (
                <span className="capture-toolbar-divider" />
              )}
              <Tooltip
                label={title}
                placement={toolbarPlacement.placeBelow ? "up" : "down"}
              >
                <button
                  type="button"
                  className={`tool-btn ${
                    phase === "annotate" && annotateTool === id ? "active" : ""
                  }`}
                  aria-label={title}
                  onClick={() => {
                    exitSubTools();
                    openAnnotate(id);
                  }}
                >
                  <Icon />
                </button>
              </Tooltip>
            </Fragment>
          ))}
          <span className="capture-toolbar-divider" />
          <Tooltip
            label="取色"
            placement={toolbarPlacement.placeBelow ? "up" : "down"}
          >
            <button
              type="button"
              className={`tool-btn ${phase === "picking" ? "active" : ""}`}
              aria-label="取色"
              onClick={() => {
                // Toggle: clicking the active picker returns to the selection.
                if (phase === "picking") {
                  exitSubTools();
                  setPhase("selected");
                  return;
                }
                // From the annotator, flush the annotations first so the mode
                // switch keeps them and does not flicker.
                if (phase === "annotate") {
                  void leaveAnnotate("picking");
                  return;
                }
                setPhase("picking");
                // Show the magnifier at once, without waiting for a mouse move.
                const point = lastPointerRef.current;
                if (point) scheduleMagnifier(point.x, point.y);
              }}
            >
              <IconPicker />
            </button>
          </Tooltip>
          <Tooltip
            label="测距"
            placement={toolbarPlacement.placeBelow ? "up" : "down"}
          >
            <button
              type="button"
              className={`tool-btn ${phase === "measuring" ? "active" : ""}`}
              aria-label="测距"
              onClick={() => {
                // Toggle: clicking the active ruler returns to the selection.
                if (phase === "measuring") {
                  exitSubTools();
                  setPhase("selected");
                  return;
                }
                // From the annotator, flush annotations before switching.
                if (phase === "annotate") {
                  void leaveAnnotate("measuring");
                  return;
                }
                setPhase("measuring");
              }}
            >
              <IconRuler />
            </button>
          </Tooltip>
          <Tooltip
            label="提取文字"
            placement={toolbarPlacement.placeBelow ? "up" : "down"}
          >
            <button
              type="button"
              className="tool-btn"
              aria-label="提取文字"
              disabled={!pngReady}
              onClick={() => {
                exitSubTools();
                void handleExtractText();
              }}
            >
              <IconOcr />
            </button>
          </Tooltip>
          {qrPayloads.length > 0 && (
            <Tooltip
              label="二维码"
              placement={toolbarPlacement.placeBelow ? "up" : "down"}
            >
              <button
                type="button"
                className="tool-btn"
                aria-label="二维码"
                onClick={() => {
                  exitSubTools();
                  setPhase("qr-result");
                }}
              >
                <IconQr />
              </button>
            </Tooltip>
          )}
          <Tooltip
            label="翻译"
            placement={toolbarPlacement.placeBelow ? "up" : "down"}
          >
            <button
              type="button"
              className="tool-btn"
              aria-label="翻译"
              disabled={!pngReady}
              onClick={() => {
                exitSubTools();
                void handleTranslate();
              }}
            >
              <IconTranslate />
            </button>
          </Tooltip>
          <Tooltip
            label="AI 解释"
            placement={toolbarPlacement.placeBelow ? "up" : "down"}
          >
            <button
              type="button"
              className="tool-btn"
              aria-label="AI 解释"
              disabled={!pngReady}
              onClick={() => {
                exitSubTools();
                handleExplain();
              }}
            >
              <IconExplain />
            </button>
          </Tooltip>
          <BoyenoteButton
            icon
            pairedOnly
            className="tool-btn"
            disabled={!pngReady}
            payload={() => {
              const stamp = new Date()
                .toISOString()
                .slice(0, 19)
                .replace(/[:T]/g, "-");
              return {
                title: `Transnap 截图 ${stamp}`,
                markdown: "",
                png: pngBytes.current,
              };
            }}
          />
          <span className="capture-toolbar-divider" />
          {/* Close is placed first in the action group, far from the far-right
              copy button where the cursor rests, so an accidental press never
              quits the capture. */}
          <Tooltip
            label="关闭"
            placement={toolbarPlacement.placeBelow ? "up" : "down"}
          >
            <button
              type="button"
              className="tool-btn tool-btn-close"
              onClick={finish}
              aria-label="关闭"
            >
              <IconClose />
            </button>
          </Tooltip>
          <Tooltip
            label="贴图"
            placement={toolbarPlacement.placeBelow ? "up" : "down"}
          >
            <button
              type="button"
              className="tool-btn"
              aria-label="贴图"
              disabled={!pngReady}
              onClick={() => {
                exitSubTools();
                setPhase("selected");
                void handlePin();
              }}
            >
              <IconPin />
            </button>
          </Tooltip>
          <Tooltip
            label="保存"
            placement={toolbarPlacement.placeBelow ? "up" : "down"}
          >
            <button
              type="button"
              className="tool-btn"
              aria-label="保存"
              disabled={!pngReady}
              onClick={() => {
                exitSubTools();
                void handleSave();
              }}
            >
              <IconSave />
            </button>
          </Tooltip>
          {/* Copy is the most common finish action and the cursor rests at the
              bottom-right, so it stays at the far right. */}
          <Tooltip
            label="复制"
            placement={toolbarPlacement.placeBelow ? "up" : "down"}
          >
            <button
              type="button"
              className="tool-btn"
              aria-label="复制"
              disabled={!pngReady}
              onClick={() => {
                exitSubTools();
                setPhase("selected");
                void handleCopy();
              }}
            >
              <IconCopy />
            </button>
          </Tooltip>
        </div>
      )}

      {/* Recognition in progress: a lightweight centered card over the kept
          selection, instead of a full-screen overlay that hides the region. */}
      {phase === "ocr" && (
        <div className="ocr-busy-mask">
          <div className="ocr-panel ocr-busy">
            <span className="ocr-spinner" />
            <p>正在识别文字…</p>
          </div>
        </div>
      )}

      {phase === "ocr-result" && (
        <div className="ocr-mask">
          <div className="ocr-panel">
            <div className="ocr-head">
              <h2>提取文字</h2>
              <button
                type="button"
                className="ocr-x"
                onClick={() => setPhase("selected")}
                aria-label="关闭"
              >
                <IconClose />
              </button>
            </div>
            <textarea
              className="ocr-text"
              value={ocrText}
              onChange={(event) => setOcrText(event.target.value)}
              spellCheck={false}
              autoFocus
            />
            {ocrError && <p className="ocr-error">{ocrError}</p>}
            <div className="ocr-actions">
              <button
                type="button"
                className="ocr-btn primary"
                onClick={handleCopyOcr}
              >
                {ocrCopied ? "已复制" : "复制文本"}
              </button>
              <BoyenoteButton
                pairedOnly
                className="ocr-btn"
                payload={() => {
                  const text = ocrText.trim();
                  const firstLine = text.split("\n")[0] ?? "";
                  return {
                    title: firstLine
                      ? firstLine.length > 30
                        ? `${firstLine.slice(0, 30)}…`
                        : firstLine
                      : "OCR 文字提取",
                    markdown: ocrText,
                  };
                }}
              />
              <button
                type="button"
                className="ocr-btn"
                onClick={() => setPhase("selected")}
              >
                返回
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Translation in progress: same lightweight centered card as OCR. */}
      {phase === "translate" && (
        <div className="ocr-busy-mask">
          <div className="ocr-panel ocr-busy">
            <span className="ocr-spinner" />
            <p>{translateStage || "正在翻译…"}</p>
          </div>
        </div>
      )}

      {/* Translation result: source/target pairs, scrollable, copy targets. */}
      {phase === "translate-result" && (
        <div className="ocr-mask">
          <div className="ocr-panel translate-panel">
            <div className="ocr-head">
              <h2>翻译</h2>
              <button
                type="button"
                className="ocr-x"
                onClick={() => setPhase("selected")}
                aria-label="关闭"
              >
                <IconClose />
              </button>
            </div>
            <div className="translate-lang-row">
              <label htmlFor="translate-target">目标语言</label>
              <select
                id="translate-target"
                value={targetLanguage}
                onChange={(event) =>
                  void handleChangeTargetLanguage(event.target.value)
                }
              >
                {targetLanguages.map(([code, name]) => (
                  <option key={code} value={code}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
            <div className="translate-list">
              {translatePairs.map((pair, index) => (
                <div key={index} className="translate-pair">
                  <p className="translate-source">{pair.source}</p>
                  <p className="translate-target">{pair.target}</p>
                </div>
              ))}
            </div>
            {translateError && <p className="ocr-error">{translateError}</p>}
            <div className="ocr-actions">
              <button
                type="button"
                className="ocr-btn primary"
                onClick={handleCopyTranslate}
              >
                {translateCopied ? "已复制" : "复制译文"}
              </button>
              <BoyenoteButton
                pairedOnly
                className="ocr-btn"
                payload={() => {
                  const markdown = translatePairs
                    .map(
                      (pair) =>
                        `原文：\n\n${pair.source}\n\n译文：\n\n${pair.target}`,
                    )
                    .join("\n\n");
                  const firstSource = translatePairs[0]?.source ?? "";
                  return {
                    title: firstSource
                      ? firstSource.length > 30
                        ? `${firstSource.slice(0, 30)}…`
                        : firstSource
                      : "翻译结果",
                    markdown,
                  };
                }}
              />
              <button
                type="button"
                className="ocr-btn"
                onClick={() => setPhase("selected")}
              >
                返回
              </button>
            </div>
          </div>
        </div>
      )}

      {/* AI explain: a multi-turn transcript. The same panel renders while
          streaming (phase "explain") and when idle ("explain-result"), so the
          answer grows in place instead of hiding behind a busy mask. */}
      {(phase === "explain" || phase === "explain-result") && (
        <div className="ocr-mask">
          <div className="ocr-panel explain-panel">
            <div className="ocr-head">
              <h2>AI 解释</h2>
              <button
                type="button"
                className="ocr-x"
                onClick={() => setPhase("selected")}
                aria-label="关闭"
              >
                <IconClose />
              </button>
            </div>
            <div
              className="explain-list"
              ref={explainListRef}
              onScroll={() => {
                const el = explainListRef.current;
                if (!el) return;
                explainStickRef.current =
                  el.scrollHeight - el.scrollTop - el.clientHeight < 40;
              }}
            >
              {explainTurns.map((turn, index) => (
                <div key={index} className="explain-turn">
                  <p className="explain-question">{turn.question}</p>
                  <div className="explain-answer">
                    {turn.answer ? (
                      <p>{turn.answer}</p>
                    ) : (
                      <span className="explain-thinking">
                        <span className="ocr-spinner explain-inline-spinner" />
                        正在思考…
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
            {explainError && <p className="ocr-error">{explainError}</p>}
            <form
              className="explain-form"
              onSubmit={(event) => {
                event.preventDefault();
                void submitExplain(explainInput);
              }}
            >
              <input
                type="text"
                className="explain-input"
                value={explainInput}
                placeholder="继续追问，比如：这是什么意思？"
                onChange={(event) => setExplainInput(event.target.value)}
                disabled={explainBusy}
              />
              <button
                type="submit"
                className="ocr-btn primary explain-send"
                disabled={explainBusy || !explainInput.trim()}
              >
                {explainBusy ? "回答中" : "发送"}
              </button>
            </form>
          </div>
        </div>
      )}

      {phase === "qr-result" && (
        <div className="ocr-mask">
          <div className="ocr-panel qr-result-panel">
            <div className="ocr-head">
              <h2>二维码</h2>
              <button
                type="button"
                className="ocr-x"
                onClick={() => setPhase("selected")}
                aria-label="关闭"
              >
                <IconClose />
              </button>
            </div>
            <div className="qr-result-list">
              {qrPayloads.map((item, index) => (
                <div key={index} className="qr-result-item">
                  <p className="qr-result-text">{item}</p>
                  <div className="qr-result-actions">
                    <button
                      type="button"
                      className="ocr-btn"
                      onClick={() => void handleCopyQrItem(item)}
                    >
                      复制
                    </button>
                    {isQrHttp(item) && (
                      <button
                        type="button"
                        className="ocr-btn primary"
                        onClick={() => void openUrl(item)}
                      >
                        打开链接
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <div className="ocr-actions">
              <button
                type="button"
                className="ocr-btn"
                onClick={() => setPhase("selected")}
              >
                返回
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
