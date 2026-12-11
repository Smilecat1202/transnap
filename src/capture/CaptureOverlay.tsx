import { useCallback, useEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import "./capture.css";

interface LogicalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type Phase = "selecting" | "processing" | "result" | "error";

const MIN_SIZE = 3;

export default function CaptureOverlay() {
  const [scale, setScale] = useState(1);
  const [phase, setPhase] = useState<Phase>("selecting");
  const [rect, setRect] = useState<LogicalRect | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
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
    setPreviewUrl((url) => {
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

    setPhase("processing");
    try {
      const bytes = await invoke<number[]>("capture_region", {
        x: finalRect.x,
        y: finalRect.y,
        width: finalRect.width,
        height: finalRect.height,
      });
      const blob = new Blob([new Uint8Array(bytes)], { type: "image/png" });
      setPreviewUrl(URL.createObjectURL(blob));
      setPhase("result");
    } catch (error) {
      setErrorMessage(String(error));
      setPhase("error");
    }
  };

  const physicalWidth = rect ? Math.round(rect.width * scale) : 0;
  const physicalHeight = rect ? Math.round(rect.height * scale) : 0;

  return (
    <div
      className="capture-root"
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
    >
      {rect && (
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
        <div
          className="capture-banner"
          style={
            rect
              ? { left: rect.x, top: rect.y + rect.height + 8 }
              : undefined
          }
        >
          正在截取…
        </div>
      )}

      {phase === "result" && previewUrl && rect && (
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
          <img src={previewUrl} alt="capture result" />
          <div className="capture-actions">
            <button type="button" onClick={closeWindow}>
              完成
            </button>
            <button
              type="button"
              onClick={() => {
                setPhase("selecting");
                setRect(null);
              }}
            >
              重选
            </button>
          </div>
        </div>
      )}

      {phase === "error" && (
        <div
          className="capture-error"
          onMouseDown={(event) => event.stopPropagation()}
        >
          <span>截图失败：{errorMessage}</span>
          <button type="button" onClick={closeWindow}>
            关闭
          </button>
        </div>
      )}
    </div>
  );
}
