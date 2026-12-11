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

interface Point {
  x: number;
  y: number;
}

type Phase =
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

export default function CaptureOverlay() {
  const [phase, setPhase] = useState<Phase>("selecting");
  const [scale, setScale] = useState(1);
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
  const [windowSize, setWindowSize] = useState({
    width: window.innerWidth,
    height: window.innerHeight,
  });
  // Global (virtual-desktop) position of this overlay window.
  const origin = useRef<Point>({ x: 0, y: 0 });
  const pngBytes = useRef<Uint8Array | null>(null);
  const dragging = useRef(false);
  const startPoint = useRef({ x: 0, y: 0 });

  useEffect(() => {
    invoke<{ bounds: { x: number; y: number } }>("capture_surface")
      .then((surface) => {
        origin.current = { x: surface.bounds.x, y: surface.bounds.y };
      })
      .catch(() => undefined);

    getCurrentWindow()
      .scaleFactor()
      .then(setScale)
      .catch(() => undefined);

    const onResize = () =>
      setWindowSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const closeWindow = useCallback(() => {
    getCurrentWindow()
      .close()
      .catch(() => undefined);
  }, []);

  const toGlobal = useCallback((candidate: LogicalRect) => {
    return {
      x: candidate.x + origin.current.x,
      y: candidate.y + origin.current.y,
      width: candidate.width,
      height: candidate.height,
    };
  }, []);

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

  const handleMouseDown = (event: ReactMouseEvent) => {
    if (event.button !== 0 || phase === "processing") return;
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
    if (!dragging.current) return;
    dragging.current = false;
    const finalRect = normalize(event.clientX, event.clientY);

    if (finalRect.width < MIN_SIZE || finalRect.height < MIN_SIZE) {
      setRect(null);
      return;
    }
    setRect(finalRect);

    try {
      const globalRect = toGlobal(finalRect);
      const bytes = await invoke<number[]>("capture_region", {
        x: globalRect.x,
        y: globalRect.y,
        width: globalRect.width,
        height: globalRect.height,
      });
      const uint8 = new Uint8Array(bytes);
      pngBytes.current = uint8;
      const blob = new Blob([uint8], { type: "image/png" });
      setImageUrl(URL.createObjectURL(blob));

      // File the capture into the unified library (and surface the shelf).
      invoke("add_image_item", { png: Array.from(uint8) }).catch(
        () => undefined,
      );

      // Stop on the toolbar. AI actions only run when explicitly chosen.
      setPhase("selected");
    } catch (error) {
      setErrorMessage(String(error));
      setPhase("error");
    }
  };

  const toolbarPlacement = useMemo(() => {
    if (!rect) return null;
    const placeBelow = rect.y + rect.height + TOOLBAR_HEIGHT <= windowSize.height;
    const top = placeBelow
      ? rect.y + rect.height + 8
      : rect.y - TOOLBAR_HEIGHT - 8;
    const left = Math.max(
      0,
      Math.min(rect.x, windowSize.width - TOOLBAR_WIDTH - 8),
    );
    return { top, left };
  }, [rect, windowSize]);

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

  return (
    <div
      className="capture-root"
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
    >
      {rect && phase !== "result" && (
        <div
          className="capture-selection"
          style={{
            left: rect.x,
            top: rect.y,
            width: rect.width,
            height: rect.height,
          }}
        >
          <div className="capture-size">
            {Math.round(rect.width * scale)} ×{" "}
            {Math.round(rect.height * scale)}
          </div>
        </div>
      )}

      {phase === "selected" && rect && toolbarPlacement && (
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
