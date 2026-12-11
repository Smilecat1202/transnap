import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import "./pin.css";

const MIN_ZOOM = 0.15;
const MAX_ZOOM = 4;
const MIN_OPACITY = 0.15;

function pinIdFromHash(): string {
  const query = window.location.hash.split("?")[1] ?? "";
  const params = new URLSearchParams(query);
  return params.get("id") ?? "";
}

export default function PinWindow() {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [opacity, setOpacity] = useState(1);
  const [clickThrough, setClickThrough] = useState(false);
  const [toolbarVisible, setToolbarVisible] = useState(false);
  const baseSize = useRef<{ width: number; height: number } | null>(null);
  const id = useRef(pinIdFromHash());

  const close = useCallback(async () => {
    const currentId = id.current;
    if (currentId) {
      await invoke("close_pin", { id: currentId }).catch(() => undefined);
    } else {
      await getCurrentWindow().close().catch(() => undefined);
    }
  }, []);

  // Load the pinned image once and remember the initial logical size.
  useEffect(() => {
    let createdUrl: string | null = null;
    (async () => {
      const win = getCurrentWindow();
      const factor = await win.scaleFactor();
      const physical = await win.innerSize();
      baseSize.current = {
        width: physical.width / factor,
        height: physical.height / factor,
      };

      const bytes = await invoke<number[]>("get_pin_image", {
        id: id.current,
      });
      const blob = new Blob([new Uint8Array(bytes)], { type: "image/png" });
      createdUrl = URL.createObjectURL(blob);
      setImageUrl(createdUrl);
    })().catch(() => undefined);

    return () => {
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, []);

  const applyZoom = useCallback(
    async (nextZoom: number) => {
      const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextZoom));
      const base = baseSize.current;
      if (!base) return;
      setZoom(clamped);
      await getCurrentWindow()
        .setSize(
          new LogicalSize(
            Math.max(40, base.width * clamped),
            Math.max(40, base.height * clamped),
          ),
        )
        .catch(() => undefined);
    },
    [],
  );

  const applyOpacity = useCallback((next: number) => {
    const clamped = Math.min(1, Math.max(MIN_OPACITY, next));
    setOpacity(clamped);
  }, []);

  const toggleClickThrough = useCallback(async () => {
    const next = !clickThrough;
    setClickThrough(next);
    await getCurrentWindow()
      .setIgnoreCursorEvents(next)
      .catch(() => undefined);
  }, [clickThrough]);

  // Keyboard: Esc closes, Cmd/Ctrl+T toggles click-through.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        close();
      } else if (event.key.toLowerCase() === "t" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        toggleClickThrough();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [close, toggleClickThrough]);

  const onWheel = (event: React.WheelEvent) => {
    const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1;
    applyZoom(zoom * factor);
  };

  return (
    <div
      className="pin-root"
      onMouseEnter={() => setToolbarVisible(true)}
      onMouseLeave={() => setToolbarVisible(false)}
    >
      {imageUrl ? (
        <img
          className="pin-image"
          src={imageUrl}
          alt="pinned capture"
          style={{ opacity }}
          data-tauri-drag-region
          onWheel={onWheel}
          onDoubleClick={close}
          draggable={false}
        />
      ) : (
        <div className="pin-loading">加载中…</div>
      )}

      <div className={`pin-toolbar ${toolbarVisible ? "visible" : ""}`}>
        <button
          type="button"
          title="缩小"
          onClick={() => applyZoom(zoom / 1.2)}
        >
          −
        </button>
        <span className="pin-zoom-label">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          title="放大"
          onClick={() => applyZoom(zoom * 1.2)}
        >
          +
        </button>
        <span className="pin-toolbar-sep" />
        <button
          type="button"
          title="降低不透明度"
          onClick={() => applyOpacity(opacity - 0.15)}
        >
          淡
        </button>
        <button
          type="button"
          title="恢复不透明度"
          onClick={() => applyOpacity(1)}
        >
          实
        </button>
        <span className="pin-toolbar-sep" />
        <button
          type="button"
          title="鼠标穿透（Cmd/Ctrl+T）"
          className={clickThrough ? "active" : ""}
          onClick={toggleClickThrough}
        >
          穿透
        </button>
        <button type="button" title="关闭（Esc / 双击）" onClick={close}>
          关闭
        </button>
      </div>
    </div>
  );
}
