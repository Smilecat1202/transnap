import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import AnnotationEditor from "./AnnotationEditor";
import {
  hitTest,
  moveRect,
  resizeRect,
  handlePositions,
  magnifierPosition,
  nudgeRect,
} from "./selection";
import type { HandleId, Point } from "./selection";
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

type AdjustState =
  | { mode: "move"; origin: Point; startRect: LogicalRect }
  | { mode: "resize"; handle: HandleId; startRect: LogicalRect };

const MIN_SIZE = 3;
const TOOLBAR_WIDTH = 348;
const TOOLBAR_HEIGHT = 44;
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

  // An in-progress move/resize of an existing selection. Mutually exclusive
  // with `dragging` (which draws a brand-new rectangle).
  const adjustRef = useRef<AdjustState | null>(null);
  // Always mirrors the latest rect so event handlers avoid stale state closures.
  const rectRef = useRef<LogicalRect | null>(null);
  const [hoverCursor, setHoverCursor] = useState("crosshair");
  const [magnifier, setMagnifier] = useState<{ x: number; y: number } | null>(
    null,
  );
  const magCanvasRef = useRef<HTMLCanvasElement | null>(null);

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
        setMagnifier(null);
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
      setMagnifier(null);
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

  // Keep the ref in lockstep so pointer handlers always read the current rect.
  useEffect(() => {
    rectRef.current = rect;
  }, [rect]);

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

  // Read the physical pixels around the cursor and paint an enlarged, blocky
  // preview so the selection edge can be aligned to an exact pixel.
  const updateMagnifier = useCallback(
    (clientX: number, clientY: number) => {
      const current = meta;
      const data = frameData.current;
      const canvas = magCanvasRef.current;
      if (!current || !data || !canvas) return;
      const context = canvas.getContext("2d");
      if (!context) return;

      const scale = current.scaleFactor;
      const focusX = Math.round(clientX * scale);
      const focusY = Math.round(clientY * scale);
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

      setMagnifier(
        magnifierPosition(
          { x: clientX, y: clientY },
          MAG_SIZE,
          { width: current.logicalWidth, height: current.logicalHeight },
        ),
      );
    },
    [meta],
  );

  const handlePointerDown = (event: ReactPointerEvent) => {
    if (event.button !== 0 || !meta) return;
    // Route every subsequent pointer event, including a release outside the
    // window, back to this element so the drag can never get stuck.
    event.currentTarget.setPointerCapture?.(event.pointerId);
    encodeSeq.current += 1;

    const pointer = { x: event.clientX, y: event.clientY };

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

    // Press outside (or no selection yet): draw a new rectangle.
    adjustRef.current = null;
    dragging.current = true;
    startPoint.current = pointer;
    setRect({ x: pointer.x, y: pointer.y, width: 0, height: 0 });
    setPhase("selecting");
    setCopied(false);
    setImageUrl((url) => {
      if (url) URL.revokeObjectURL(url);
      return null;
    });
  };

  const handlePointerMove = (event: ReactPointerEvent) => {
    if (!meta) return;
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
      return;
    }

    // Hover with no button pressed: signal what a press at this spot will do.
    if (event.buttons === 0 && rectRef.current && phase === "selected") {
      const hit = hitTest({ x: event.clientX, y: event.clientY }, rectRef.current);
      setHoverCursor(cursorForHit(hit));
      return;
    }

    if (dragging.current) {
      const point = clampPoint(event.clientX, event.clientY);
      setRect(normalize(point.x, point.y));
      updateMagnifier(event.clientX, event.clientY);
    }
  };

  const handlePointerUp = async (event: ReactPointerEvent) => {
    if (!meta) return;
    setMagnifier(null);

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
      } catch (error) {
        if (seq === encodeSeq.current) setErrorMessage(String(error));
      }
      return;
    }

    if (!dragging.current) return;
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
      // No automatic persistence: the item is recorded only when the user
      // actually copies or saves the final selection.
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
      } catch {
        /* keep the current selection on encode failure */
      }
    },
    [meta, phase, encodeRegion],
  );

  const handleCopy = useCallback(async () => {
    if (!pngBytes.current) return;
    const png = Array.from(pngBytes.current);
    try {
      await invoke("copy_png_to_clipboard", { png });
      // Record the final image the user actually copied.
      invoke("add_image_item", { png }).catch(() => undefined);
      setCopied(true);
      setTimeout(finish, 450);
    } catch {
      // Keep the overlay open if copy failed.
    }
  }, [finish]);

  // Keyboard: Esc cancels, Enter copies, arrows move (Shift resizes) 1 unit.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        finish();
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        void handleCopy();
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
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [finish, handleCopy, handleNudge]);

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
      style={{ cursor: hoverCursor }}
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
        finish();
      }}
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
        <canvas ref={magCanvasRef} width={MAG_SIZE} height={MAG_SIZE} />
        <div className="magnifier-cross" />
      </div>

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
