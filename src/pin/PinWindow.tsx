import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize } from "@tauri-apps/api/dpi";
import {
  COLORS,
  normRect,
  renderShapes,
  hitTestShape,
  type Shape,
} from "../capture/annotate";
import { rgbToHex, sampleRgba, type Rgba } from "../capture/color";
import "./pin.css";

const MIN_ZOOM = 0.15;
const MAX_ZOOM = 4;
const MIN_OPACITY = 0.15;
const THUMB_ZOOM = 0.2;
// Height of the toolbar strip living above the image (logical points). Must
// match PIN_TOOLBAR_H in lib.rs; the window reserves this space so the toolbar
// is never clipped by the image width.
const TOOLBAR_H = 44;
// Minimum window width so the full toolbar always fits, even for tiny pins.
const MIN_TOOLBAR_W = 470;
// Annotation stroke width in physical pixels (base image space).
const ANNOT_LINE_WIDTH = 4;
const ANNOT_FONT_SIZE = 28;

// Shared outline styling for the toolbar icons.
function iconSvg(children: React.ReactNode) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

function RotateCcwIcon() {
  return iconSvg(
    <>
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
    </>,
  );
}

function RotateCwIcon() {
  return iconSvg(
    <>
      <path d="M21 12a9 9 0 1 1-9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
    </>,
  );
}

function FlipHorizontalIcon() {
  return iconSvg(
    <>
      <path d="M8 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3" />
      <path d="M16 3h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-3" />
      <path d="M12 20v2M12 14v2M12 8v2M12 2v2" />
    </>,
  );
}

function FlipVerticalIcon() {
  return iconSvg(
    <>
      <path d="M21 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v3" />
      <path d="M21 16v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3" />
      <path d="M2 12h2M8 12h2M14 12h2M20 12h2" />
    </>,
  );
}

// Cursor arrow passing through a rectangle = click-through.
function ClickThroughIcon() {
  return iconSvg(
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M9 7l8 5-3.5 1L12 17z" fill="currentColor" stroke="none" />
    </>,
  );
}

function ThumbnailIcon() {
  return iconSvg(
    <>
      <path d="M3 8V5a2 2 0 0 1 2-2h3" />
      <path d="M16 3h3a2 2 0 0 1 2 2v3" />
      <path d="M21 16v3a2 2 0 0 1-2 2h-3" />
      <path d="M8 21H5a2 2 0 0 1-2-2v-3" />
      <rect x="8.5" y="8.5" width="7" height="7" rx="1.5" />
    </>,
  );
}

function SaveIcon() {
  return iconSvg(
    <>
      <path d="M12 3v12" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 21h14" />
    </>,
  );
}

function CloseIcon() {
  return iconSvg(
    <>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </>,
  );
}

function FadeIcon() {
  return iconSvg(
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8a4 4 0 0 0 0 8" />
    </>,
  );
}

function SolidIcon() {
  return iconSvg(
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none" />
    </>,
  );
}

// Core annotation tools offered on a pinned image.
type AnnotTool =
  | "pencil"
  | "arrow"
  | "rect"
  | "text"
  | "eraser"
  | "picker"
  | "lineStrip";

interface SavedPinState {
  width: number;
  height: number;
  zoom: number;
  rotation: number;
  opacity: number;
  clickThrough: boolean;
  flipH: boolean;
  flipV: boolean;
  thumbnail: boolean;
  preThumbZoom: number;
  annotations: Shape[];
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
  const [annotating, setAnnotating] = useState(false);
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [annotTool, setAnnotTool] = useState<AnnotTool>("pencil");
  const [annotColor, setAnnotColor] = useState(COLORS[5]);
  const [textDraft, setTextDraft] = useState<{
    x: number;
    y: number;
    value: string;
  } | null>(null);
  // Color picker: picking is true while Alt is held (or the picker tool is
  // active); picked holds the color under the cursor and its screen position.
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<{
    rgba: Rgba;
    screenX: number;
    screenY: number;
  } | null>(null);
  const [toolbarVisible, setToolbarVisible] = useState(false);

  // Toolbar visibility is driven by the backend poller so it keeps working even
  // while this window ignores cursor events (click-through), when the page gets
  // no mouse events of its own.
  useEffect(() => {
    // Scope both listeners to this exact window. A default listener registers
    // with target `Any`, which the backend always delivers to regardless of any
    // emit filter, so every pin would receive every pin's events. Targeting this
    // WebviewWindow makes the backend's emit_to delivery actually selective.
    const selfTarget = { kind: "WebviewWindow" as const, label: id.current };
    const unlistenToolbar = listen<boolean>(
      "pin-toolbar-visible",
      (event) => {
        setToolbarVisible(event.payload);
      },
      { target: selfTarget },
    );
    // The tray "release all" command cancels click-through outside this window,
    // so sync both the ref and the toggle's highlighted state when it arrives.
    const unlistenThrough = listen<boolean>(
      "pin-click-through",
      (event) => {
        clickThroughRef.current = event.payload;
        setClickThrough(event.payload);
      },
      { target: selfTarget },
    );
    return () => {
      unlistenToolbar.then((stop) => stop());
      unlistenThrough.then((stop) => stop());
    };
  }, []);
  const [savedName, setSavedName] = useState<string | null>(null);
  const baseSize = useRef<{ width: number; height: number } | null>(null);
  // True while a resize originates from our own setSize, so the onResized
  // handler does not treat it as a manual drag-resize.
  const applyingLayout = useRef(false);
  const zoomRef = useRef(1);
  const rotationRef = useRef(0);
  const opacityRef = useRef(1);
  const clickThroughRef = useRef(false);
  const flipHRef = useRef(false);
  const flipVRef = useRef(false);
  const thumbnailRef = useRef(false);
  const preThumbZoomRef = useRef(1);
  const annotatingRef = useRef(false);
  const shapesRef = useRef<Shape[]>([]);
  const annotToolRef = useRef<AnnotTool>("pencil");
  const annotColorRef = useRef(COLORS[5]);
  const annotationCanvasRef = useRef<HTMLCanvasElement>(null);
  // Offscreen canvas holding the unmodified base frame, for pixel sampling.
  const baseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const baseImageDataRef = useRef<ImageData | null>(null);
  const pickingRef = useRef(false);
  // Natural (physical) size of the base image, the coordinate space of shapes.
  const naturalSize = useRef<{ width: number; height: number } | null>(null);
  const drawState = useRef<{
    active: boolean;
    start: { x: number; y: number };
    pencil: { x: number; y: number }[];
  }>({ active: false, start: { x: 0, y: 0 }, pencil: [] });
  // Latest in-progress arrow/rect, so pointer-up can commit the exact shape.
  const lastArrowRef = useRef<Shape | null>(null);
  const lastRectRef = useRef<Shape | null>(null);
  // In-progress polyline vertices (not yet committed), or null when idle.
  const lineStripDraftRef = useRef<{ x: number; y: number }[] | null>(null);
  const id = useRef(pinIdFromHash());

  const close = useCallback(async () => {
    const currentId = id.current;
    if (currentId) {
      await invoke("close_pin", { id: currentId }).catch(() => undefined);
    } else {
      await getCurrentWindow().close().catch(() => undefined);
    }
  }, []);

  // Resize the window to match the current zoom and rotation. The window always
  // reserves TOOLBAR_H at the top for the toolbar and never narrows below
  // MIN_TOOLBAR_W, so the toolbar is never clipped by the image. At 90°/270 the
  // image axes swap, so the image bounds swap too.
  const applyLayout = useCallback(
    async (nextZoom: number, nextRotation: number) => {
      const base = baseSize.current;
      if (!base) return;
      const swapped = nextRotation === 90 || nextRotation === 270;
      const imgW = (swapped ? base.height : base.width) * nextZoom;
      const imgH = (swapped ? base.width : base.height) * nextZoom;
      const winW = Math.max(MIN_TOOLBAR_W, imgW);
      const winH = imgH + TOOLBAR_H;
      applyingLayout.current = true;
      await getCurrentWindow()
        .setSize(new LogicalSize(winW, Math.max(TOOLBAR_H + 40, winH)))
        .catch(() => undefined);
      // Release the guard on the next turn so the resize event from this
      // programmatic setSize is not mistaken for a manual resize.
      window.setTimeout(() => {
        applyingLayout.current = false;
      }, 0);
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
      annotations: shapesRef.current,
    }).catch(() => undefined);
  }, []);

  // Load the pinned image once, establish the base (unzoomed) logical size, and
  // —when the window was rebuilt from disk—restore its zoom/rotation/opacity.
  useEffect(() => {
    let createdUrl: string | null = null;
    (async () => {
      const win = getCurrentWindow();
      const factor = await win.scaleFactor();
      const physical = await win.innerSize();
      const windowSize = {
        width: physical.width / factor,
        height: physical.height / factor,
      };

      const saved = await invoke<SavedPinState | null>("get_pin_state", {
        id: id.current,
      }).catch(() => null);

      if (saved) {
        // The persisted width/height is the authoritative base image size.
        baseSize.current = { width: saved.width, height: saved.height };
        zoomRef.current = saved.zoom;
        rotationRef.current = saved.rotation;
        opacityRef.current = saved.opacity;
        clickThroughRef.current = saved.clickThrough;
        flipHRef.current = saved.flipH;
        flipVRef.current = saved.flipV;
        thumbnailRef.current = saved.thumbnail;
        preThumbZoomRef.current = saved.preThumbZoom;
        shapesRef.current = Array.isArray(saved.annotations) ? saved.annotations : [];
        setZoom(saved.zoom);
        setRotation(saved.rotation);
        setOpacity(saved.opacity);
        setClickThrough(saved.clickThrough);
        setFlipH(saved.flipH);
        setFlipV(saved.flipV);
        setThumbnail(saved.thumbnail);
        setShapes(shapesRef.current);
        if (saved.clickThrough) {
          // Restore partial click-through (toolbar stays interactive).
          await invoke("set_pin_click_through", {
            id: id.current,
            enabled: true,
          }).catch(() => undefined);
        }
        // Resize the rebuilt window to match the restored zoom and rotation.
        await applyLayout(saved.zoom, saved.rotation);
      } else {
        // Brand-new pin: the window was created at the capture selection size.
        baseSize.current = windowSize;
        // Add the reserved toolbar strip and enforce the minimum toolbar width.
        await applyLayout(1, 0);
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

  // When the user drag-resizes the window (rather than our own setSize), derive
  // the new zoom from the image-area height and update the percentage label.
  // Height is used because the width can be pinned at MIN_TOOLBAR_W.
  useEffect(() => {
    const win = getCurrentWindow();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unlisten: (() => void) | undefined;
    win.onResized(({ payload }) => {
      if (applyingLayout.current) return;
      const base = baseSize.current;
      if (!base) return;
      void (async () => {
        const factor = await win.scaleFactor();
        const winH = payload.height / factor;
        const imgH = Math.max(40, winH - TOOLBAR_H);
        const swapped = rotationRef.current === 90 || rotationRef.current === 270;
        const baseH = swapped ? base.width : base.height;
        const next = Math.min(
          MAX_ZOOM,
          Math.max(MIN_ZOOM, imgH / baseH),
        );
        zoomRef.current = next;
        setZoom(next);
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          void persistCurrent();
        }, 400);
      })();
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

  // Toggle partial click-through. The backend keeps the top toolbar strip
  // interactive while the image area lets clicks pass through, so the user can
  // always hover the toolbar and click here to turn it back off.
  const toggleClickThrough = useCallback(async () => {
    const next = !clickThroughRef.current;
    clickThroughRef.current = next;
    setClickThrough(next);
    await invoke("set_pin_click_through", {
      id: id.current,
      enabled: next,
    }).catch(() => undefined);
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

  // Repaint the annotation overlay from the committed shapes. The canvas is in
  // base physical pixels; renderShapes only draws the shapes (the base image is
  // the <img> underneath, so it is not drawn here).
  const repaintAnnotations = useCallback(() => {
    const canvas = annotationCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    renderShapes(ctx, shapesRef.current);
  }, []);

  // Once the base image is available, capture its natural size and size the
  // annotation canvas to match, then restore any persisted shapes.
  useEffect(() => {
    if (!imageUrl) return;
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      if (cancelled) return;
      naturalSize.current = {
        width: image.naturalWidth,
        height: image.naturalHeight,
      };
      const canvas = annotationCanvasRef.current;
      if (canvas) {
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
      }
      // Build an offscreen copy of the base frame for color sampling.
      const base = document.createElement("canvas");
      base.width = image.naturalWidth;
      base.height = image.naturalHeight;
      const baseCtx = base.getContext("2d");
      baseCtx?.drawImage(image, 0, 0);
      baseCanvasRef.current = base;
      baseImageDataRef.current = baseCtx?.getImageData(
        0,
        0,
        base.width,
        base.height,
      ) ?? null;
      repaintAnnotations();
    };
    image.src = imageUrl;
    return () => {
      cancelled = true;
    };
  }, [imageUrl, repaintAnnotations]);

  const chooseAnnotTool = useCallback((tool: AnnotTool) => {
    // Switching away abandons an unfinished polyline.
    if (tool !== "lineStrip" && lineStripDraftRef.current) {
      lineStripDraftRef.current = null;
      repaintAnnotations();
    }
    annotToolRef.current = tool;
    setAnnotTool(tool);
  }, [repaintAnnotations]);

  const chooseAnnotColor = useCallback((color: string) => {
    annotColorRef.current = color;
    setAnnotColor(color);
  }, []);

  const setPickingMode = useCallback((active: boolean) => {
    pickingRef.current = active;
    setPicking(active);
    if (!active) setPicked(null);
  }, []);

  // Read the base-frame pixel under the pointer and show it in the bubble.
  const sampleAt = useCallback((event: ReactPointerEvent) => {
    const base = baseCanvasRef.current;
    const data = baseImageDataRef.current;
    const canvas = annotationCanvasRef.current;
    if (!base || !data || !canvas) return;
    const box = canvas.getBoundingClientRect();
    const px = ((event.clientX - box.left) / box.width) * base.width;
    const py = ((event.clientY - box.top) / box.height) * base.height;
    const rgba = sampleRgba(data, px, py);
    setPicked({ rgba, screenX: event.clientX, screenY: event.clientY });
  }, []);

  // Map a client position to base physical pixel coordinates.
  const physicalPointFromClient = useCallback(
    (clientX: number, clientY: number) => {
      const base = baseCanvasRef.current;
      const canvas = annotationCanvasRef.current;
      if (!base || !canvas) return null;
      const box = canvas.getBoundingClientRect();
      return {
        x: ((clientX - box.left) / box.width) * base.width,
        y: ((clientY - box.top) / box.height) * base.height,
      };
    },
    [],
);

  // Pick the color at the event, select it and copy its hex value.
  const applyPickAt = useCallback(
    async (event: ReactPointerEvent) => {
      const data = baseImageDataRef.current;
      const pp = physicalPointFromClient(event.clientX, event.clientY);
      if (!data || !pp) return;
      const rgba = sampleRgba(data, pp.x, pp.y);
      const hex = rgbToHex(rgba.r, rgba.g, rgba.b);
      chooseAnnotColor(hex);
      try {
        await navigator.clipboard.writeText(hex);
      } catch {
        // ignore clipboard failure; color is still selected
      }
      setPickingMode(false);
    },
    [physicalPointFromClient, chooseAnnotColor, setPickingMode],
  );

  // Enter/leave annotation mode. Leaving keeps the shapes; they are already
  // persisted on every change.
  const toggleAnnotating = useCallback(() => {
    const next = !annotatingRef.current;
    annotatingRef.current = next;
    setAnnotating(next);
  }, []);

  // Convert a pointer event to base physical pixel coordinates.
  const toAnnotationPoint = (event: ReactPointerEvent) => {
    const canvas = annotationCanvasRef.current!;
    const box = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) / box.width) * canvas.width,
      y: ((event.clientY - box.top) / box.height) * canvas.height,
    };
  };

  // Repaint committed shapes then the in-progress polyline, with a preview
  // segment to the cursor when supplied.
  const paintLineStrip = (cursor?: { x: number; y: number }) => {
    const canvas = annotationCanvasRef.current;
    const ctx = canvas?.getContext("2d");
    const draft = lineStripDraftRef.current;
    if (!canvas || !ctx || !draft) return;
    repaintAnnotations();
    ctx.strokeStyle = annotColorRef.current;
    ctx.lineWidth = ANNOT_LINE_WIDTH;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(draft[0].x, draft[0].y);
    for (const p of draft.slice(1)) ctx.lineTo(p.x, p.y);
    if (cursor) ctx.lineTo(cursor.x, cursor.y);
    ctx.stroke();
  };

  // Commit the polyline. A single click point can be passed as the final vertex.
  const finishLineStrip = (cursor?: { x: number; y: number }) => {
    const draft = lineStripDraftRef.current;
    if (!draft) return;
    const points = cursor ? [...draft, cursor] : [...draft];
    if (points.length >= 2) {
      const shape: Shape = {
        type: "lineStrip",
        points,
        color: annotColorRef.current,
        lineWidth: ANNOT_LINE_WIDTH,
      };
      shapesRef.current.push(shape);
      setShapes([...shapesRef.current]);
      void persistCurrent();
    }
    lineStripDraftRef.current = null;
    repaintAnnotations();
  };

  const cancelLineStrip = () => {
    lineStripDraftRef.current = null;
    repaintAnnotations();
  };

  const onAnnotPointerDown = (event: ReactPointerEvent) => {
    if (event.button !== 0) return;
    const point = toAnnotationPoint(event);

    if (annotToolRef.current === "eraser") {
      for (let i = shapesRef.current.length - 1; i >= 0; i--) {
        if (!hitTestShape(shapesRef.current[i], point.x, point.y)) continue;
        shapesRef.current.splice(i, 1);
        setShapes([...shapesRef.current]);
        repaintAnnotations();
        void persistCurrent();
        break;
      }
      return;
    }

    if (annotToolRef.current === "text") {
      setTextDraft({ x: point.x, y: point.y, value: "" });
      return;
    }

    if (annotToolRef.current === "picker" || pickingRef.current) {
      void applyPickAt(event);
      return;
    }

    if (annotToolRef.current === "lineStrip") {
      if (event.detail === 2) {
        // Double click ends the polyline; the repeat click is not a vertex.
        finishLineStrip();
        return;
      }
      if (!lineStripDraftRef.current) lineStripDraftRef.current = [point];
      else lineStripDraftRef.current.push(point);
      paintLineStrip();
      return;
    }

    event.currentTarget.setPointerCapture?.(event.pointerId);
    drawState.current.active = true;
    drawState.current.start = point;
    drawState.current.pencil = annotToolRef.current === "pencil" ? [point] : [];
  };

  const onAnnotPointerMove = (event: ReactPointerEvent) => {
    // While picking, update the color bubble instead of drawing.
    if (pickingRef.current || annotToolRef.current === "picker") {
      sampleAt(event);
      return;
    }
    // Polyline: show a preview segment from the last vertex to the cursor.
    if (annotToolRef.current === "lineStrip" && lineStripDraftRef.current) {
      paintLineStrip(toAnnotationPoint(event));
      return;
    }
    const draw = drawState.current;
    if (!draw.active) return;
    const point = toAnnotationPoint(event);
    const color = annotColorRef.current;

    if (annotToolRef.current === "pencil") {
      draw.pencil.push(point);
      const pencilShape: Shape = {
        type: "pencil",
        points: draw.pencil,
        color,
        lineWidth: ANNOT_LINE_WIDTH,
      };
      paintDraft(pencilShape);
      return;
    }

    if (annotToolRef.current === "arrow") {
      const arrowDraft: Shape = {
        type: "arrow",
        x1: draw.start.x,
        y1: draw.start.y,
        x2: point.x,
        y2: point.y,
        color,
        lineWidth: ANNOT_LINE_WIDTH,
      };
      lastArrowRef.current = arrowDraft;
      paintDraft(arrowDraft);
      return;
    }

    if (annotToolRef.current === "rect") {
      const r = normRect(
        draw.start.x,
        draw.start.y,
        point.x - draw.start.x,
        point.y - draw.start.y,
      );
      const rectDraft: Shape = {
        type: "rect",
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
        color,
        lineWidth: ANNOT_LINE_WIDTH,
      };
      lastRectRef.current = rectDraft;
      paintDraft(rectDraft);
    }
  };

  // Draw the in-progress shape on top of the committed shapes without
  // committing it, so dragging previews live.
  const paintDraft = (draft: Shape) => {
    const canvas = annotationCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    renderShapes(ctx, shapesRef.current);
    renderShapes(ctx, [draft]);
  };

  const onAnnotPointerUp = () => {
    const draw = drawState.current;
    if (!draw.active) return;
    draw.active = false;
    // The last painted draft becomes a committed shape. Re-read it from the
    // canvas is lossy, so reconstruct from the stored draw data instead.
    const color = annotColorRef.current;
    let committed: Shape | null = null;

    if (annotToolRef.current === "pencil" && draw.pencil.length > 0) {
      committed = {
        type: "pencil",
        points: draw.pencil,
        color,
        lineWidth: ANNOT_LINE_WIDTH,
      };
    } else if (annotToolRef.current === "arrow") {
      committed = lastArrowRef.current;
    } else if (annotToolRef.current === "rect") {
      committed = lastRectRef.current;
    }

    if (committed) {
      shapesRef.current.push(committed);
      setShapes([...shapesRef.current]);
      void persistCurrent();
    }
    repaintAnnotations();
  };

  const confirmText = useCallback(() => {
    setTextDraft((draft) => {
      if (draft && draft.value.trim() !== "") {
        const shape: Shape = {
          type: "text",
          x: draft.x,
          y: draft.y,
          text: draft.value,
          color: annotColorRef.current,
          fontSize: ANNOT_FONT_SIZE,
          bold: false,
          italic: false,
        };
        shapesRef.current.push(shape);
        setShapes([...shapesRef.current]);
        repaintAnnotations();
        void persistCurrent();
      }
      return null;
    });
  }, [persistCurrent, repaintAnnotations]);

  const undoAnnotation = useCallback(() => {
    if (shapesRef.current.length === 0) return;
    shapesRef.current.pop();
    setShapes([...shapesRef.current]);
    repaintAnnotations();
    void persistCurrent();
  }, [persistCurrent, repaintAnnotations]);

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

    // First composite the base image and its annotation shapes at natural
    // resolution, so annotations are part of the image before transforming.
    const composited = document.createElement("canvas");
    composited.width = nw;
    composited.height = nh;
    const baseCtx = composited.getContext("2d");
    if (!baseCtx) throw new Error("canvas unavailable");
    baseCtx.drawImage(img, 0, 0);
    renderShapes(baseCtx, shapesRef.current);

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
    ctx.drawImage(composited, -drawW / 2, -drawH / 2, drawW, drawH);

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

  // Keyboard: Space toggles annotation; Esc leaves annotation first, then
  // closes; 1/2 rotate; 3/4 flip; Cmd/Ctrl+T toggles click-through. While
  // annotating, the transform shortcuts are suspended to avoid conflicts.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // While an annotation label is focused, let text input work normally.
      if (textDraft) return;
      // Outside text input, swallow every key so the system never plays an
      // "unhandled key" beep; then dispatch the shortcuts we recognise.
      event.preventDefault();

      if (event.key === "Alt") {
        if (!pickingRef.current) setPickingMode(true);
        return;
      }
      if (event.key === " ") {
        toggleAnnotating();
        return;
      }
      if (event.key === "Enter" && lineStripDraftRef.current) {
        finishLineStrip();
        return;
      }
      if (event.key === "Escape") {
        // An in-progress polyline is discarded first, without leaving annotation.
        if (lineStripDraftRef.current) {
          cancelLineStrip();
          return;
        }
        if (annotatingRef.current) {
          toggleAnnotating();
        } else {
          close();
        }
        return;
      }
      // While annotating, transform shortcuts are suspended (key already swallowed).
      if (annotatingRef.current) return;
      const noMod = !event.metaKey && !event.ctrlKey && !event.altKey;
      if (event.key === "1" && noMod) {
        void rotateBy(-90);
      } else if (event.key === "2" && noMod) {
        void rotateBy(90);
      } else if (event.key === "3" && noMod) {
        void toggleFlip("h");
      } else if (event.key === "4" && noMod) {
        void toggleFlip("v");
      } else if (
        event.key.toLowerCase() === "t" &&
        (event.metaKey || event.ctrlKey)
      ) {
        toggleClickThrough();
      }
    };
    // Releasing Alt leaves temporary picking; the picker tool stays active.
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Alt" && annotToolRef.current !== "picker") {
        setPickingMode(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [close, rotateBy, toggleClickThrough, toggleFlip, toggleAnnotating, textDraft, setPickingMode]);

  const onWheel = (event: React.WheelEvent) => {
    const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1;
    applyZoom(zoom * factor);
  };

  return (
    <div
      className="pin-root"
      onPointerMove={(event) => {
        if (pickingRef.current) sampleAt(event);
      }}
      onPointerDown={(event) => {
        if (pickingRef.current && annotToolRef.current !== "picker") {
          void applyPickAt(event);
        }
      }}
    >
      {/* Image stage below the toolbar: frame, image and annotation canvas live
          here so the toolbar never overlaps or clips the image. */}
      <div className="pin-stage">
        {/* Fixed frame hugging the stage edge (does not rotate with the image)
            so a pinned image is always recognizable, even at low opacity. */}
        <div className="pin-frame" />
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

        {/* Annotation overlay in base physical pixels. It shares the image's
            transform so shapes follow rotation/flip; it only intercepts events
            while annotation mode is active. */}
        <canvas
          ref={annotationCanvasRef}
          data-shape-count={shapes.length}
          className={`pin-annotation ${
            rotation === 90 || rotation === 270 ? "swapped" : ""
          } ${annotating ? "is-active" : ""}`}
          style={{
            transform: `translate(-50%, -50%) rotate(${rotation}deg) scaleX(${flipH ? -1 : 1}) scaleY(${flipV ? -1 : 1})`,
          }}
          onPointerDown={annotating ? onAnnotPointerDown : undefined}
          onPointerMove={annotating ? onAnnotPointerMove : undefined}
          onPointerUp={annotating ? onAnnotPointerUp : undefined}
        />
      </div>

      {textDraft && naturalSize.current && (
        <input
          className="pin-text-input"
          autoFocus
          value={textDraft.value}
          style={{
            left: `${(textDraft.x / naturalSize.current.width) * 100}%`,
            top: `${(textDraft.y / naturalSize.current.height) * 100}%`,
            color: annotColor,
            fontSize:
              ANNOT_FONT_SIZE *
              (window.innerWidth / naturalSize.current.width),
          }}
          onPointerDown={(event) => event.stopPropagation()}
          onChange={(event) =>
            setTextDraft({ ...textDraft, value: event.target.value })
          }
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") confirmText();
            if (event.key === "Escape") setTextDraft(null);
          }}
        />
      )}

      {picking && picked && (
        <div
          className="pin-picker-bubble"
          style={{
            left: picked.screenX + 14,
            top: picked.screenY + 14,
          }}
        >
          <span
            className="pin-picker-swatch"
            style={{
              background: rgbToHex(
                picked.rgba.r,
                picked.rgba.g,
                picked.rgba.b,
              ),
            }}
          />
          <span className="pin-picker-hex">
            {rgbToHex(picked.rgba.r, picked.rgba.g, picked.rgba.b)}
          </span>
          <span className="pin-picker-rgb">
            {picked.rgba.r}, {picked.rgba.g}, {picked.rgba.b}
          </span>
        </div>
      )}

      {annotating && (
        <div className="pin-annot-toolbar">
          <button
            type="button"
            className={annotTool === "pencil" ? "active" : ""}
            onClick={() => chooseAnnotTool("pencil")}
          >
            画笔
          </button>
          <button
            type="button"
            className={annotTool === "arrow" ? "active" : ""}
            onClick={() => chooseAnnotTool("arrow")}
          >
            箭头
          </button>
          <button
            type="button"
            className={annotTool === "rect" ? "active" : ""}
            onClick={() => chooseAnnotTool("rect")}
          >
            矩形
          </button>
          <button
            type="button"
            className={annotTool === "text" ? "active" : ""}
            onClick={() => chooseAnnotTool("text")}
          >
            文字
          </button>
          <button
            type="button"
            className={annotTool === "eraser" ? "active" : ""}
            onClick={() => chooseAnnotTool("eraser")}
          >
            橡皮
          </button>
          <button
            type="button"
            className={annotTool === "picker" ? "active" : ""}
            onClick={() => chooseAnnotTool("picker")}
          >
            取色
          </button>
          <button
            type="button"
            className={annotTool === "lineStrip" ? "active" : ""}
            onClick={() => chooseAnnotTool("lineStrip")}
          >
            折线
          </button>
          <span className="pin-toolbar-sep" />
          {COLORS.map((color) => (
            <button
              key={color}
              type="button"
              aria-label={color}
              className={`pin-color-dot ${annotColor === color ? "active" : ""}`}
              style={{ background: color }}
              onClick={() => chooseAnnotColor(color)}
            />
          ))}
          <span className="pin-toolbar-sep" />
          <button type="button" onClick={undoAnnotation}>
            撤销
          </button>
          <button type="button" className="active" onClick={toggleAnnotating}>
            完成
          </button>
        </div>
      )}

      <div className={`pin-toolbar ${toolbarVisible ? "visible" : ""}`}>
        <button
          type="button"
          title="缩小"
          onClick={() => applyZoom(zoom / 1.2)}
        >
          <span className="pin-toolbar-glyph">−</span>
        </button>
        <span className="pin-zoom-label">{Math.round(zoom * 100)}%</span>
        <button
          type="button"
          title="放大"
          onClick={() => applyZoom(zoom * 1.2)}
        >
          <span className="pin-toolbar-glyph">+</span>
        </button>
        <span className="pin-toolbar-sep" />
        <button
          type="button"
          title="逆时针旋转 90°（1）"
          onClick={() => rotateBy(-90)}
        >
          <RotateCcwIcon />
        </button>
        <button
          type="button"
          title="顺时针旋转 90°（2）"
          onClick={() => rotateBy(90)}
        >
          <RotateCwIcon />
        </button>
        <button
          type="button"
          title="水平翻转（3）"
          className={flipH ? "active" : ""}
          onClick={() => toggleFlip("h")}
        >
          <FlipHorizontalIcon />
        </button>
        <button
          type="button"
          title="垂直翻转（4）"
          className={flipV ? "active" : ""}
          onClick={() => toggleFlip("v")}
        >
          <FlipVerticalIcon />
        </button>
        <span className="pin-toolbar-sep" />
        <button
          type="button"
          title="降低不透明度"
          onClick={() => applyOpacity(opacity - 0.15)}
        >
          <FadeIcon />
        </button>
        <button
          type="button"
          title="恢复不透明度"
          onClick={() => applyOpacity(1)}
        >
          <SolidIcon />
        </button>
        <span className="pin-toolbar-sep" />
        <button
          type="button"
          title="鼠标穿透（Cmd/Ctrl+T）"
          className={clickThrough ? "active" : ""}
          onClick={toggleClickThrough}
        >
          <ClickThroughIcon />
        </button>
        <button
          type="button"
          title="缩略图（Shift+双击）"
          className={thumbnail ? "active" : ""}
          onClick={toggleThumbnail}
        >
          <ThumbnailIcon />
        </button>
        <button
          type="button"
          title="保存到图片文件夹"
          className={savedName ? "active" : ""}
          onClick={savePin}
        >
          <SaveIcon />
        </button>
        <span className="pin-toolbar-sep" />
        <button
          type="button"
          className="pin-toolbar-close"
          title="关闭（Esc / 双击）"
          onClick={close}
        >
          <CloseIcon />
        </button>
      </div>
    </div>
  );
}
