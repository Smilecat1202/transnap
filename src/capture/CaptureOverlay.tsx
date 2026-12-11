import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import AnnotationEditor from "./AnnotationEditor";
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
}

type Phase = "loading" | "selecting" | "selected" | "annotate";

interface LogicalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

const MIN_SIZE = 3;
const TOOLBAR_WIDTH = 348;
const TOOLBAR_HEIGHT = 44;

export default function CaptureOverlay() {
  const [meta, setMeta] = useState<ScreenMeta | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [rect, setRect] = useState<LogicalRect | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [copied, setCopied] = useState(false);

  const bgCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameData = useRef<ImageData | null>(null);
  const pngBytes = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const dragging = useRef(false);
  const startPoint = useRef({ x: 0, y: 0 });
  const annotateTool = useRef<"rect" | "mosaic">("rect");
  // Bumped on every new drag so a stale async encode from a previous selection
  // can never overwrite the current one.
  const encodeSeq = useRef(0);

  // Overlay windows are created once and kept hidden; frames only exist after a
  // hotkey. Load on mount and reload whenever a fresh session opens, instead of
  // erroring on the first frame-less attempt.
  useEffect(() => {
    let cancelled = false;

    async function loadFrame() {
      try {
        const screen = await invoke<ScreenMeta>("get_capture_meta");
        if (cancelled) return;

        const response = await fetch(screen.frameUrl);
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
        setRect(null);
        setImageUrl(null);
        setCopied(false);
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

    const readyPromise = listen("capture-ready", () => void loadFrame());
    const dismissPromise = listen("capture-dismiss", () => {
      if (cancelled) return;
      frameData.current = null;
      setMeta(null);
      setRect(null);
      setImageUrl(null);
      setErrorMessage("");
      setPhase("loading");
    });

    return () => {
      cancelled = true;
      void readyPromise.then((unlisten) => unlisten());
      void dismissPromise.then((unlisten) => unlisten());
    };
  }, []);

  // Paint the cached frame once the canvas is mounted and sized. It does not
  // exist during the loading phase, so drawing happens after React commits.
  useEffect(() => {
    if (phase !== "selecting" && phase !== "selected") return;
    const data = frameData.current;
    if (!data) return;
    bgCanvasRef.current?.getContext("2d")?.putImageData(data, 0, 0);
  }, [phase, meta]);

  const finish = useCallback(() => {
    invoke("cancel_capture").catch(() => undefined);
  }, []);

  // Esc cancels from every phase with no async work in between.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [finish]);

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

  const handlePointerDown = (event: ReactPointerEvent) => {
    if (event.button !== 0 || !meta) return;
    // Route every subsequent pointer event, including a release outside the
    // window, back to this element so the drag can never get stuck.
    event.currentTarget.setPointerCapture?.(event.pointerId);
    // Invalidate any async encode still running from a previous selection.
    encodeSeq.current += 1;
    dragging.current = true;
    startPoint.current = { x: event.clientX, y: event.clientY };
    setRect({ x: event.clientX, y: event.clientY, width: 0, height: 0 });
    setPhase("selecting");
    setCopied(false);
    setImageUrl((url) => {
      if (url) URL.revokeObjectURL(url);
      return null;
    });
  };

  const handlePointerMove = (event: ReactPointerEvent) => {
    if (!dragging.current) return;
    const point = clampPoint(event.clientX, event.clientY);
    setRect(normalize(point.x, point.y));
  };

  const handlePointerUp = async (event: ReactPointerEvent) => {
    if (!dragging.current || !meta) return;
    dragging.current = false;
    const point = clampPoint(event.clientX, event.clientY);
    const region = normalize(point.x, point.y);

    if (region.width < MIN_SIZE || region.height < MIN_SIZE) {
      setRect(null);
      return;
    }
    setRect(region);

    const seq = encodeSeq.current;
    try {
      const png = await encodeRegion(region);
      // A newer drag may have started while the encode was in flight.
      if (seq !== encodeSeq.current) return;
      pngBytes.current = png;
      setImageUrl(
        URL.createObjectURL(new Blob([png], { type: "image/png" })),
      );
      invoke("add_image_item", { png: Array.from(png) }).catch(
        () => undefined,
      );
      // Stop on the toolbar; no automatic action.
      setPhase("selected");
    } catch (error) {
      if (seq === encodeSeq.current) setErrorMessage(String(error));
    }
  };

  const openAnnotate = (tool: "rect" | "mosaic") => {
    annotateTool.current = tool;
    setPhase("annotate");
  };

  // Four dim blocks around the selection so the inside stays bright (cut-out),
  // with no second canvas that has to be re-painted at the right moment.
  const dimBlocks = useMemo(() => {
    if (!rect || !meta) return [];
    const W = meta.logicalWidth;
    const H = meta.logicalHeight;
    const right = rect.x + rect.width;
    const bottom = rect.y + rect.height;
    return [
      { left: 0, top: 0, width: W, height: rect.y },
      { left: 0, top: bottom, width: W, height: H - bottom },
      { left: 0, top: rect.y, width: rect.x, height: rect.height },
      { left: right, top: rect.y, width: W - right, height: rect.height },
    ];
  }, [rect, meta]);

  const toolbarPlacement = useMemo(() => {
    if (!rect || !meta) return null;
    const placeBelow =
      rect.y + rect.height + TOOLBAR_HEIGHT <= meta.logicalHeight;
    const top = placeBelow
      ? rect.y + rect.height + 8
      : rect.y - TOOLBAR_HEIGHT - 8;
    const left = Math.max(
      0,
      Math.min(rect.x, meta.logicalWidth - TOOLBAR_WIDTH - 8),
    );
    return { top, left };
  }, [rect, meta]);

  const handleCopy = useCallback(async () => {
    if (!pngBytes.current) return;
    try {
      await invoke("copy_png_to_clipboard", {
        png: Array.from(pngBytes.current),
      });
      setCopied(true);
      setTimeout(finish, 450);
    } catch {
      // Keep the overlay open if copy failed.
    }
  }, [finish]);

  const handlePin = useCallback(async () => {
    if (!rect || !pngBytes.current || !meta) return;
    try {
      await invoke("pin_capture", {
        png: Array.from(pngBytes.current),
        x: meta.x + rect.x,
        y: meta.y + rect.y,
        width: rect.width,
        height: rect.height,
      });
      finish();
    } catch {
      // Keep the overlay if pinning failed.
    }
  }, [rect, meta, finish]);

  const handleSave = useCallback(async () => {
    if (!pngBytes.current) return;
    try {
      const stamp = new Date()
        .toISOString()
        .slice(0, 19)
        .replace(/[:T]/g, "-");
      // Quick save writes straight to the default Pictures/Transnap folder.
      // The backend dismisses the overlays itself, so no modal is involved.
      await invoke("quick_save_capture", {
        png: Array.from(pngBytes.current),
        defaultName: `transnap-${stamp}.png`,
      });
    } catch {
      // Keep the overlay if saving failed.
    }
  }, []);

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

  if (phase === "annotate" && imageUrl && rect) {
    return (
      <div className="capture-annotation">
        <AnnotationEditor
          imageUrl={imageUrl}
          logicalWidth={rect.width}
          logicalHeight={rect.height}
          initialTool={annotateTool.current}
          onClose={finish}
        />
      </div>
    );
  }

  return (
    <div
      className="capture-root"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
    >
      {/* Frozen frame for this screen, painted at physical resolution */}
      <canvas
        ref={bgCanvasRef}
        className="frozen-canvas"
        width={meta?.physicalWidth}
        height={meta?.physicalHeight}
      />

      {/* Four dim blocks leave the selection bright (cut-out) */}
      {dimBlocks.map((block, index) => (
        <div key={index} className="dim-block" style={block} />
      ))}

      {/* Selection border + size bubble */}
      {rect && meta && (
        <div
          className="selection-border"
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

      {phase === "selected" && toolbarPlacement && (
        <div
          className="capture-toolbar"
          style={{
            top: toolbarPlacement.top,
            left: toolbarPlacement.left,
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onPointerUp={(event) => event.stopPropagation()}
        >
          <button type="button" onClick={() => openAnnotate("rect")}>
            标注
          </button>
          <button type="button" onClick={() => openAnnotate("mosaic")}>
            马赛克
          </button>
          <span className="capture-toolbar-divider" />
          <button type="button" onClick={handleCopy}>
            {copied ? "已复制" : "复制"}
          </button>
          <button type="button" onClick={handlePin}>
            贴图
          </button>
          <button type="button" onClick={handleSave}>
            保存
          </button>
          <button
            type="button"
            className="capture-toolbar-close"
            onClick={finish}
            aria-label="关闭"
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}
