import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import ProcessingIndicator from "./ProcessingIndicator";
import TranslationView from "./TranslationView";
import ResultPanel from "./ResultPanel";
import AnnotationEditor from "./AnnotationEditor";
import ExplainView from "./ExplainView";
import type { ProgressPayload, TranslationResponse } from "./types";
import "./capture.css";

interface LogicalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface FrozenMonitor {
  x: number;
  y: number;
  width: number;
  height: number;
  scaleFactor: number;
  isPrimary: boolean;
  png: number[];
}

interface FrozenScreen {
  bounds: LogicalRect;
  monitors: FrozenMonitor[];
}

type Phase =
  | "loading"
  | "selecting"
  | "selected"
  | "processing"
  | "result"
  | "annotate"
  | "explain"
  | "error";

const MIN_SIZE = 3;
const TOOLBAR_WIDTH = 380;
const TOOLBAR_HEIGHT = 44;

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = url;
  });
}

export default function CaptureOverlay() {
  const [frozen, setFrozen] = useState<FrozenScreen | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [rect, setRect] = useState<LogicalRect | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProgressPayload>({
    stage: "ocr",
    progress: 0,
  });
  const [translation, setTranslation] = useState<TranslationResponse | null>(
    null,
  );
  const [errorMessage, setErrorMessage] = useState("");
  const [copied, setCopied] = useState(false);
  const pngBytes = useRef<Uint8Array<ArrayBuffer> | null>(null);
  const dragging = useRef(false);
  const startPoint = useRef({ x: 0, y: 0 });
  const monitorUrls = useRef<Map<number, string>>(new Map());

  // Consume the frozen desktop once on mount.
  useEffect(() => {
    let cancelled = false;
    invoke<FrozenScreen>("take_frozen_capture")
      .then((screen) => {
        if (cancelled) return;
        screen.monitors.forEach((monitor, index) => {
          const blob = new Blob([new Uint8Array(monitor.png)], {
            type: "image/png",
          });
          monitorUrls.current.set(index, URL.createObjectURL(blob));
        });
        setFrozen(screen);
        setPhase("selecting");
      })
      .catch((error) => {
        if (!cancelled) {
          setErrorMessage(String(error));
          setPhase("error");
        }
      });

    return () => {
      cancelled = true;
      monitorUrls.current.forEach((url) => URL.revokeObjectURL(url));
      monitorUrls.current.clear();
    };
  }, []);

  const closeWindow = useCallback(() => {
    getCurrentWindow()
      .close()
      .catch(() => undefined);
  }, []);

  const bounds = frozen?.bounds;

  // Convert client (window-relative) coords to global virtual-desktop coords.
  const toGlobal = useCallback(
    (candidate: LogicalRect): LogicalRect => {
      const offsetX = bounds?.x ?? 0;
      const offsetY = bounds?.y ?? 0;
      return {
        x: candidate.x + offsetX,
        y: candidate.y + offsetY,
        width: candidate.width,
        height: candidate.height,
      };
    },
    [bounds],
  );

  const findMonitorIndex = useCallback(
    (globalX: number, globalY: number): number => {
      if (!frozen) return -1;
      const index = frozen.monitors.findIndex(
        (monitor) =>
          globalX >= monitor.x
          && globalX < monitor.x + monitor.width
          && globalY >= monitor.y
          && globalY < monitor.y + monitor.height,
      );
      return index >= 0 ? index : 0;
    },
    [frozen],
  );

  const runTranslation = useCallback(async (bytes: Uint8Array) => {
    setPhase("processing");
    setProgress({ stage: "ocr", progress: 0 });
    setErrorMessage("");

    const unlisten = await listen<ProgressPayload>(
      "translate-progress",
      (event) => setProgress(event.payload),
    );

    try {
      const response = await invoke<TranslationResponse>("translate_capture", {
        png: Array.from(bytes),
      });
      setTranslation(response);
      setPhase("result");
    } catch (error) {
      setErrorMessage(String(error));
      setPhase("error");
    } finally {
      unlisten();
    }
  }, []);

  // Esc must cancel from every phase, with no async work in between.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeWindow();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeWindow]);

  const normalize = (x: number, y: number): LogicalRect => {
    const startX = startPoint.current.x;
    const startY = startPoint.current.y;
    return {
      x: Math.min(startX, x),
      y: Math.min(startY, y),
      width: Math.abs(x - startX),
      height: Math.abs(y - startY),
    };
  };

  // Crop the selected region out of the frozen monitor image, entirely local.
  const cropRegion = useCallback(
    async (
      monitor: FrozenMonitor,
      monitorIndex: number,
      globalRect: LogicalRect,
    ): Promise<Uint8Array<ArrayBuffer>> => {
      const url = monitorUrls.current.get(monitorIndex);
      if (!url) throw new Error("frozen monitor image unavailable");
      const image = await loadImage(url);
      const scale = monitor.scaleFactor;
      const sourceX = (globalRect.x - monitor.x) * scale;
      const sourceY = (globalRect.y - monitor.y) * scale;
      const sourceWidth = globalRect.width * scale;
      const sourceHeight = globalRect.height * scale;

      const canvas = document.createElement("canvas");
      canvas.width = Math.round(sourceWidth);
      canvas.height = Math.round(sourceHeight);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("canvas context unavailable");
      context.drawImage(
        image,
        sourceX,
        sourceY,
        sourceWidth,
        sourceHeight,
        0,
        0,
        sourceWidth,
        sourceHeight,
      );

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/png"),
      );
      if (!blob) throw new Error("failed to encode cropped PNG");
      return new Uint8Array(await blob.arrayBuffer());
    },
    [],
  );

  const handleMouseDown = (event: ReactMouseEvent) => {
    if (event.button !== 0 || phase === "processing" || !frozen) return;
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

  const handleMouseMove = (event: ReactMouseEvent) => {
    if (!dragging.current) return;
    setRect(normalize(event.clientX, event.clientY));
  };

  const handleMouseUp = async (event: ReactMouseEvent) => {
    if (!dragging.current || !frozen) return;
    dragging.current = false;
    const clientRect = normalize(event.clientX, event.clientY);

    if (clientRect.width < MIN_SIZE || clientRect.height < MIN_SIZE) {
      setRect(null);
      return;
    }
    setRect(clientRect);

    try {
      const globalRect = toGlobal(clientRect);
      const monitorIndex = findMonitorIndex(globalRect.x, globalRect.y);
      const monitor = frozen.monitors[monitorIndex];
      const png = await cropRegion(monitor, monitorIndex, globalRect);

      pngBytes.current = png;
      const blob = new Blob([png], { type: "image/png" });
      setImageUrl(URL.createObjectURL(blob));

      invoke("add_image_item", { png: Array.from(png) }).catch(
        () => undefined,
      );

      // Stop on the toolbar; AI actions run only on explicit click.
      setPhase("selected");
    } catch (error) {
      setErrorMessage(String(error));
      setPhase("error");
    }
  };

  // The monitor that owns the current selection (for the clear cut-out).
  const selectionMonitorIndex = useMemo(() => {
    if (!rect || !frozen) return -1;
    const globalRect = toGlobal(rect);
    return findMonitorIndex(globalRect.x, globalRect.y);
  }, [rect, frozen, toGlobal, findMonitorIndex]);

  const toolbarPlacement = useMemo(() => {
    if (!rect || !frozen) return null;
    const windowHeight = frozen.bounds.height;
    const windowWidth = frozen.bounds.width;
    const placeBelow = rect.y + rect.height + TOOLBAR_HEIGHT <= windowHeight;
    const top = placeBelow
      ? rect.y + rect.height + 8
      : rect.y - TOOLBAR_HEIGHT - 8;
    const left = Math.max(
      0,
      Math.min(rect.x, windowWidth - TOOLBAR_WIDTH - 8),
    );
    return { top, left };
  }, [rect, frozen]);

  const handleCopy = useCallback(async () => {
    if (!pngBytes.current) return;
    try {
      await invoke("copy_png_to_clipboard", {
        png: Array.from(pngBytes.current),
      });
      setCopied(true);
      setTimeout(closeWindow, 500);
    } catch {
      // Keep the overlay open if the copy failed.
    }
  }, [closeWindow]);

  const handlePin = useCallback(async () => {
    if (!rect || !pngBytes.current) return;
    try {
      const globalRect = toGlobal(rect);
      await invoke("pin_capture", {
        png: Array.from(pngBytes.current),
        x: globalRect.x,
        y: globalRect.y,
        width: globalRect.width,
        height: globalRect.height,
      });
      closeWindow();
    } catch {
      // Keep the overlay open if pinning fails.
    }
  }, [rect, toGlobal, closeWindow]);

  const handleSave = useCallback(async () => {
    if (!pngBytes.current) return;
    try {
      const stamp = new Date()
        .toISOString()
        .slice(0, 19)
        .replace(/[:T]/g, "-");
      await invoke("save_capture_png", {
        png: Array.from(pngBytes.current),
        defaultName: `transnap-${stamp}.png`,
      });
      closeWindow();
    } catch {
      // Keep the overlay open if saving failed.
    }
  }, [closeWindow]);

  const handleTranslate = useCallback(() => {
    if (pngBytes.current) {
      void runTranslation(pngBytes.current);
    }
  }, [runTranslation]);

  if (phase === "loading") {
    return <div className="capture-loading" />;
  }

  return (
    <div
      className="capture-root"
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
    >
      {/* Frozen, clear background across every monitor */}
      {frozen?.monitors.map((monitor, index) => (
        <img
          key={index}
          className="frozen-image"
          src={monitorUrls.current.get(index)}
          alt=""
          draggable={false}
          style={{
            left: monitor.x - frozen.bounds.x,
            top: monitor.y - frozen.bounds.y,
            width: monitor.width,
            height: monitor.height,
          }}
        />
      ))}

      {/* Whole-screen dim mask */}
      <div className="dim-mask" />

      {/* Clear cut-out over the selection */}
      {rect &&
        (phase === "selecting" || phase === "selected") &&
        selectionMonitorIndex >= 0 &&
        frozen && (
          <div
            className="selection-clear"
            style={{
              left: rect.x,
              top: rect.y,
              width: rect.width,
              height: rect.height,
            }}
          >
            <img
              className="selection-clear-image"
              src={monitorUrls.current.get(selectionMonitorIndex)}
              alt=""
              draggable={false}
              style={{
                left:
                  frozen.monitors[selectionMonitorIndex].x -
                  (rect.x + frozen.bounds.x),
                top:
                  frozen.monitors[selectionMonitorIndex].y -
                  (rect.y + frozen.bounds.y),
                width: frozen.monitors[selectionMonitorIndex].width,
                height: frozen.monitors[selectionMonitorIndex].height,
              }}
            />
            <div className="capture-size">
              {Math.round(
                rect.width *
                  frozen.monitors[selectionMonitorIndex].scaleFactor,
              )}{" "}
              ×{" "}
              {Math.round(
                rect.height *
                  frozen.monitors[selectionMonitorIndex].scaleFactor,
              )}
            </div>
          </div>
        )}

      {phase === "selected" && toolbarPlacement && (
        <div
          className="capture-toolbar"
          style={{ top: toolbarPlacement.top, left: toolbarPlacement.left }}
          onMouseDown={(event) => event.stopPropagation()}
          onMouseUp={(event) => event.stopPropagation()}
        >
          <button type="button" onClick={() => setPhase("annotate")}>
            标注
          </button>
          <button type="button" onClick={handleCopy}>
            {copied ? "已复制" : "复制"}
          </button>
          <button type="button" onClick={handlePin}>
            贴图
          </button>
          <button type="button" onClick={handleSave}>
            保存
          </button>
          <span className="capture-toolbar-divider" />
          <button
            type="button"
            className="capture-toolbar-primary"
            onClick={handleTranslate}
          >
            翻译
          </button>
          <button type="button" onClick={() => setPhase("explain")}>
            AI 解释
          </button>
          <button
            type="button"
            className="capture-toolbar-close"
            onClick={closeWindow}
            aria-label="关闭"
          >
            ×
          </button>
        </div>
      )}

      {phase === "processing" && (
        <ProcessingIndicator progress={progress} onCancel={closeWindow} />
      )}

      {phase === "result" && imageUrl && rect && translation && (
        <div
          className="capture-result"
          style={{
            left: rect.x,
            top: rect.y,
            width: rect.width,
            height: rect.height,
          }}
          onMouseDown={(event) => event.stopPropagation()}
        >
          <TranslationView
            imageUrl={imageUrl}
            blocks={translation.blocks}
            translations={translation.translations}
          />
          <ResultPanel
            blocks={translation.blocks}
            translations={translation.translations}
            onRetry={() => pngBytes.current && runTranslation(pngBytes.current)}
            onPin={handlePin}
            onAnnotate={() => setPhase("annotate")}
            onExplain={() => setPhase("explain")}
            onClose={closeWindow}
          />
        </div>
      )}

      {phase === "explain" && pngBytes.current && (
        <div
          className="capture-explain"
          onMouseDown={(event) => event.stopPropagation()}
          onMouseMove={(event) => event.stopPropagation()}
          onMouseUp={(event) => event.stopPropagation()}
        >
          <ExplainView png={pngBytes.current} onClose={closeWindow} />
        </div>
      )}

      {phase === "annotate" && imageUrl && rect && (
        <div
          className="capture-annotation"
          onMouseDown={(event) => event.stopPropagation()}
          onMouseMove={(event) => event.stopPropagation()}
          onMouseUp={(event) => event.stopPropagation()}
        >
          <AnnotationEditor
            imageUrl={imageUrl}
            logicalWidth={rect.width}
            logicalHeight={rect.height}
            onClose={closeWindow}
          />
        </div>
      )}

      {phase === "error" && (
        <div
          className="capture-error"
          onMouseDown={(event) => event.stopPropagation()}
        >
          <span>截图失败：{errorMessage}</span>
          <div className="capture-error-actions">
            <button type="button" onClick={closeWindow}>
              关闭
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
