import { useCallback, useEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import ProcessingIndicator from "./ProcessingIndicator";
import TranslationView from "./TranslationView";
import ResultPanel from "./ResultPanel";
import AnnotationEditor from "./AnnotationEditor";
import ExplainView from "./ExplainView";
import type {
  ProgressPayload,
  TranslationResponse,
} from "./types";
import "./capture.css";

interface LogicalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type Phase =
  | "selecting"
  | "processing"
  | "result"
  | "annotate"
  | "explain"
  | "error";

const MIN_SIZE = 3;

export default function CaptureOverlay() {
  const [scale, setScale] = useState(1);
  const [phase, setPhase] = useState<Phase>("selecting");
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
  const pngBytes = useRef<Uint8Array | null>(null);
  const dragging = useRef(false);
  const startPoint = useRef({ x: 0, y: 0 });

  useEffect(() => {
    getCurrentWindow()
      .scaleFactor()
      .then(setScale)
      .catch(() => undefined);
  }, []);

  const closeWindow = useCallback(() => {
    getCurrentWindow()
      .close()
      .catch(() => undefined);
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

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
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
    setRect(finalRect);

    if (finalRect.width < MIN_SIZE || finalRect.height < MIN_SIZE) {
      setRect(null);
      return;
    }

    const bytes = await invoke<number[]>("capture_region", {
      x: finalRect.x,
      y: finalRect.y,
      width: finalRect.width,
      height: finalRect.height,
    });
    const uint8 = new Uint8Array(bytes);
    pngBytes.current = uint8;
    const blob = new Blob([uint8], { type: "image/png" });
    setImageUrl(URL.createObjectURL(blob));

    // File the capture into the unified library (and surface the shelf). This
    // runs in parallel with translation and never blocks the main flow.
    invoke("add_image_item", { png: Array.from(uint8) }).catch(() => undefined);

    await runTranslation(uint8);
  };

  const physicalWidth = rect ? Math.round(rect.width * scale) : 0;
  const physicalHeight = rect ? Math.round(rect.height * scale) : 0;

  const pinToScreen = async () => {
    const bytes = pngBytes.current;
    if (!bytes || !rect) return;
    try {
      await invoke("pin_capture", {
        png: Array.from(bytes),
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      });
      closeWindow();
    } catch {
      // Keep the overlay open if pinning fails.
    }
  };

  const enterAnnotation = () => {
    setPhase("annotate");
  };

  const enterExplain = () => {
    setPhase("explain");
  };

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
            {physicalWidth} × {physicalHeight}
          </div>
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
            onPin={pinToScreen}
            onAnnotate={enterAnnotation}
            onExplain={enterExplain}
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
          <span>翻译失败：{errorMessage}</span>
          <div className="capture-error-actions">
            <button
              type="button"
              onClick={() =>
                pngBytes.current && runTranslation(pngBytes.current)
              }
            >
              重试
            </button>
            <button type="button" onClick={closeWindow}>
              关闭
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
