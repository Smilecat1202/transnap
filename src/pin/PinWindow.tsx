import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import "./pin.css";

const MIN_ZOOM = 0.15;
const MAX_ZOOM = 4;
const MIN_OPACITY = 0.15;
const THUMB_ZOOM = 0.2;

interface SavedPinState {
  zoom: number;
  rotation: number;
  opacity: number;
  clickThrough: boolean;
  flipH: boolean;
  flipV: boolean;
  thumbnail: boolean;
  preThumbZoom: number;
}

function pinIdFromHash(): string {
  const query = window.location.hash.split("?")[1] ?? "";
  const params = new URLSearchParams(query);
  return params.get("id") ?? "";
}

export default function PinWindow() {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [opacity, setOpacity] = useState(1);
  const [clickThrough, setClickThrough] = useState(false);
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);
  const [thumbnail, setThumbnail] = useState(false);
  const [toolbarVisible, setToolbarVisible] = useState(false);
  const [savedName, setSavedName] = useState<string | null>(null);
  const baseSize = useRef<{ width: number; height: number } | null>(null);
  const zoomRef = useRef(1);
  const rotationRef = useRef(0);
  const opacityRef = useRef(1);
  const clickThroughRef = useRef(false);
  const flipHRef = useRef(false);
  const flipVRef = useRef(false);
  const thumbnailRef = useRef(false);
  const preThumbZoomRef = useRef(1);
  const id = useRef(pinIdFromHash());

  const close = useCallback(async () => {
    const currentId = id.current;
    if (currentId) {
      await invoke("close_pin", { id: currentId }).catch(() => undefined);
    } else {
      await getCurrentWindow().close().catch(() => undefined);
    }
  }, []);

  // Resize the window to match the current zoom and rotation. At 90°/270° the
  // visual width/height swap, so the window bounds swap too.
  const applyLayout = useCallback(
    async (nextZoom: number, nextRotation: number) => {
      const base = baseSize.current;
      if (!base) return;
      const swapped = nextRotation === 90 || nextRotation === 270;
      const width = (swapped ? base.height : base.width) * nextZoom;
      const height = (swapped ? base.width : base.height) * nextZoom;
      await getCurrentWindow()
        .setSize(
          new LogicalSize(Math.max(40, width), Math.max(40, height)),
        )
        .catch(() => undefined);
    },
    [],
  );

  // Persist the current appearance; the backend reads the window position, so we
  // only send the values tracked in refs. Failures are non-fatal: a missed save
  // never blocks interaction.
  const persistCurrent = useCallback(async () => {
    await invoke("update_pin_state", {
      id: id.current,
      zoom: zoomRef.current,
      rotation: rotationRef.current,
      opacity: opacityRef.current,
      clickThrough: clickThroughRef.current,
      flipH: flipHRef.current,
      flipV: flipVRef.current,
      thumbnail: thumbnailRef.current,
      preThumbZoom: preThumbZoomRef.current,
    }).catch(() => undefined);
  }, []);

  // Load the pinned image once, remember the initial logical size, and—when the
  // window was rebuilt from disk—restore its zoom/rotation/opacity.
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

      const saved = await invoke<SavedPinState | null>("get_pin_state", {
        id: id.current,
      }).catch(() => null);

      if (saved) {
        zoomRef.current = saved.zoom;
        rotationRef.current = saved.rotation;
        opacityRef.current = saved.opacity;
        clickThroughRef.current = saved.clickThrough;
        flipHRef.current = saved.flipH;
        flipVRef.current = saved.flipV;
        thumbnailRef.current = saved.thumbnail;
        preThumbZoomRef.current = saved.preThumbZoom;
        setZoom(saved.zoom);
        setRotation(saved.rotation);
        setOpacity(saved.opacity);
        setClickThrough(saved.clickThrough);
        setFlipH(saved.flipH);
        setFlipV(saved.flipV);
        setThumbnail(saved.thumbnail);
        if (saved.clickThrough) {
          await win.setIgnoreCursorEvents(true).catch(() => undefined);
        }
        // Resize the rebuilt window to match the restored zoom and rotation.
        await applyLayout(saved.zoom, saved.rotation);
      }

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
  }, [applyLayout]);

  // Save after dragging; onMoved fires continuously, so debounce the write until
  // the user pauses or releases.
  useEffect(() => {
    const win = getCurrentWindow();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unlisten: (() => void) | undefined;
    win.onMoved(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void persistCurrent();
      }, 400);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
      if (timer) clearTimeout(timer);
    };
  }, [persistCurrent]);

  const applyZoom = useCallback(
    async (nextZoom: number) => {
      const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextZoom));
      zoomRef.current = clamped;
      setZoom(clamped);
      await applyLayout(clamped, rotationRef.current);
      await persistCurrent();
    },
    [applyLayout, persistCurrent],
  );

  const rotateBy = useCallback(
    async (delta: number) => {
      const next = (rotationRef.current + delta + 360) % 360;
      rotationRef.current = next;
      setRotation(next);
      await applyLayout(zoomRef.current, next);
      await persistCurrent();
    },
    [applyLayout, persistCurrent],
  );

  // Mirror the pin. Flipping never changes the window bounds, only the image's
  // transform, so no layout resize is needed.
  const toggleFlip = useCallback(
    async (axis: "h" | "v") => {
      if (axis === "h") {
        const next = !flipHRef.current;
        flipHRef.current = next;
        setFlipH(next);
      } else {
        const next = !flipVRef.current;
        flipVRef.current = next;
        setFlipV(next);
      }
      await persistCurrent();
    },
    [persistCurrent],
  );

  const applyOpacity = useCallback(
    (next: number) => {
      const clamped = Math.min(1, Math.max(MIN_OPACITY, next));
      opacityRef.current = clamped;
      setOpacity(clamped);
      void persistCurrent();
    },
    [persistCurrent],
  );

  const toggleClickThrough = useCallback(async () => {
    const next = !clickThroughRef.current;
    clickThroughRef.current = next;
    setClickThrough(next);
    await getCurrentWindow()
      .setIgnoreCursorEvents(next)
      .catch(() => undefined);
    await persistCurrent();
  }, [persistCurrent]);

  // Collapse to a thumbnail (Shift + double-click) or restore the prior zoom.
  // applyZoom resizes the window and persists, so no extra save is needed.
  const toggleThumbnail = useCallback(async () => {
    if (thumbnailRef.current) {
      thumbnailRef.current = false;
      setThumbnail(false);
      await applyZoom(preThumbZoomRef.current);
    } else {
      preThumbZoomRef.current = zoomRef.current;
      thumbnailRef.current = true;
      setThumbnail(true);
      await applyZoom(THUMB_ZOOM);
    }
  }, [applyZoom]);

  // Render the pin exactly as it appears—zoom, rotation, flip and opacity—onto
  // an offscreen canvas and return PNG bytes. The output bounds swap axes at
  // 90°/270°, and opacity is baked into the alpha channel.
  const renderTransformedPng = useCallback(async (): Promise<number[]> => {
    const url = imageUrl;
    if (!url) throw new Error("image not loaded");
    const img = new Image();
    img.src = url;
    await img.decode();

    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    const z = zoomRef.current;
    const rot = rotationRef.current;
    const swapped = rot === 90 || rot === 270;
    const canvasW = Math.max(1, Math.round((swapped ? nh : nw) * z));
    const canvasH = Math.max(1, Math.round((swapped ? nw : nh) * z));

    const canvas = document.createElement("canvas");
    canvas.width = canvasW;
    canvas.height = canvasH;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas unavailable");

    ctx.clearRect(0, 0, canvasW, canvasH);
    ctx.globalAlpha = opacityRef.current;
    ctx.translate(canvasW / 2, canvasH / 2);
    ctx.rotate((rot * Math.PI) / 180);
    ctx.scale(flipHRef.current ? -1 : 1, flipVRef.current ? -1 : 1);
    const drawW = nw * z;
    const drawH = nh * z;
    ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/png"),
    );
    if (!blob) throw new Error("encode failed");
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }, [imageUrl]);

  // Save the pinned image to Pictures/Transnap. Reuses the shared command so
  // the path/unique-name logic stays in one place; the button briefly confirms.
  const savePin = useCallback(async () => {
    try {
      const png = await renderTransformedPng();
      const name = await invoke<string>("save_image_to_pictures", {
        png,
        defaultName: "transnap-pin.png",
      });
      setSavedName(name);
      setTimeout(() => setSavedName(null), 1600);
    } catch {
      setSavedName("保存失败");
      setTimeout(() => setSavedName(null), 1600);
    }
  }, [renderTransformedPng]);

  // Keyboard: Esc closes; 1/2 rotate 90° (counter-clockwise/clockwise);
  // 3/4 flip horizontally/vertically; Cmd/Ctrl+T toggles click-through.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        close();
      } else if (event.key === "1" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        void rotateBy(-90);
      } else if (event.key === "2" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        void rotateBy(90);
      } else if (event.key === "3" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        void toggleFlip("h");
      } else if (event.key === "4" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        void toggleFlip("v");
      } else if (event.key.toLowerCase() === "t" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        toggleClickThrough();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [close, rotateBy, toggleClickThrough, toggleFlip]);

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
          className={`pin-image ${rotation === 90 || rotation === 270 ? "swapped" : ""}`}
          src={imageUrl}
          alt="pinned capture"
          style={{
            opacity,
            transform: `translate(-50%, -50%) rotate(${rotation}deg) scaleX(${flipH ? -1 : 1}) scaleY(${flipV ? -1 : 1})`,
          }}
          data-tauri-drag-region
          onWheel={onWheel}
          onDoubleClick={(event) => {
            if (event.shiftKey) void toggleThumbnail();
            else void close();
          }}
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
          title="逆时针旋转 90°（1）"
          onClick={() => rotateBy(-90)}
        >
          ⟲
        </button>
        <button
          type="button"
          title="顺时针旋转 90°（2）"
          onClick={() => rotateBy(90)}
        >
          ⟳
        </button>
        <button
          type="button"
          title="水平翻转（3）"
          className={flipH ? "active" : ""}
          onClick={() => toggleFlip("h")}
        >
          ↔
        </button>
        <button
          type="button"
          title="垂直翻转（4）"
          className={flipV ? "active" : ""}
          onClick={() => toggleFlip("v")}
        >
          ↕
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
        <button
          type="button"
          title="缩略图（Shift+双击）"
          className={thumbnail ? "active" : ""}
          onClick={toggleThumbnail}
        >
          缩略
        </button>
        <button
          type="button"
          title="保存到图片文件夹"
          className={savedName ? "active" : ""}
          onClick={savePin}
        >
          {savedName ? "已存" : "保存"}
        </button>
        <button type="button" title="关闭（Esc / 双击）" onClick={close}>
          关闭
        </button>
      </div>
    </div>
  );
}
