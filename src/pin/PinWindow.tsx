import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  COLORS,
  normRect,
  renderShapes,
  hitTestShape,
  type Shape,
} from "../capture/annotate";
import { rgbToHex, sampleRgba, type Rgba } from "../capture/color";
import "./pin.css";

const MIN_OPACITY = 0.15;
const THUMB_ZOOM = 0.2;
// Height of the top strip used to move the whole window (logical points). Must
// match PIN_TOOLBAR_H in lib.rs; the image viewport sits below it.
const TOOLBAR_H = 44;
// Annotation stroke width in physical pixels (base image space).
const ANNOT_LINE_WIDTH = 4;
const ANNOT_FONT_SIZE = 28;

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
  panX: number;
  panY: number;
  annotations: Shape[];
}

// Result of the pin_resize command: real window geometry plus the full content
// size, used to derive the in-view pan offset.
interface PinResizeResult {
  zoom: number;
  winLeft: number;
  winTop: number;
  winW: number;
  winH: number;
  contentW: number;
  contentH: number;
}

// Clamp a number into [lo, hi].
const clampNum = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, v));

function pinIdFromHash(): string {
  const query = window.location.hash.split("?")[1] ?? "";
  const params = new URLSearchParams(query);
  return params.get("id") ?? "";
}

export default function PinWindow() {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [rotation, setRotation] = useState(0);
  const [opacity, setOpacity] = useState(1);
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);
  const [annotating, setAnnotating] = useState(false);
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [annotTool, setAnnotTool] = useState<AnnotTool>("pencil");
  const [annotColor, setAnnotColor] = useState(COLORS[5]);
  // Viewport (pin-stage) size, kept in sync with the window.
  const [stageSize, setStageSize] = useState({
    width: window.innerWidth,
    height: window.innerHeight - TOOLBAR_H,
  });
  // In-view pan offset (top-left, logical). Only used while the zoomed content
  // is larger than the viewport; mirrored into panRef for use inside callbacks.
  const [pan, setPan] = useState({ x: 0, y: 0 });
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

  useEffect(() => {
    // Scope the listener to this exact window. A default listener registers with
    // target `Any`, which the backend always delivers to regardless of any
    // filter, so every pin would receive every pin's events. Targeting this
    // WebviewWindow makes the backend's emit_to delivery actually selective.
    const selfTarget = { kind: "WebviewWindow" as const, label: id.current };
    // The tray "release all" command cancels click-through outside this window,
    // so sync the ref when it arrives.
    const unlistenThrough = listen<boolean>(
      "pin-click-through",
      (event) => {
        clickThroughRef.current = event.payload;
      },
      { target: selfTarget },
    );
    return () => {
      unlistenThrough.then((stop) => stop());
    };
  }, []);

  const baseSize = useRef<{ width: number; height: number } | null>(null);
  const zoomRef = useRef(1);
  const rotationRef = useRef(0);
  const opacityRef = useRef(1);
  const clickThroughRef = useRef(false);
  const flipHRef = useRef(false);
  const flipVRef = useRef(false);
  const thumbnailRef = useRef(false);
  const preThumbZoomRef = useRef(1);
  const panRef = useRef({ x: 0, y: 0 });
  // Active in-view content drag (pointer captured on the content box).
  const panGestureRef = useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    originPanX: number;
    originPanY: number;
  }>({ active: false, pointerId: -1, startX: 0, startY: 0, originPanX: 0, originPanY: 0 });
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

  // Unrotated size of the content box (the image plus its annotation canvas),
  // in logical points. The backend resizes the whole window to this size (plus
  // the toolbar strip), so the image is never cropped or stretched.
  const getContentSize = () => {
    const base = baseSize.current;
    if (!base) return { w: 0, h: 0 };
    const z = zoomRef.current;
    return { w: base.width * z, h: base.height * z };
  };

  const close = useCallback(async () => {
    const currentId = id.current;
    if (currentId) {
      await invoke("close_pin", { id: currentId }).catch(() => undefined);
    } else {
      await getCurrentWindow().close().catch(() => undefined);
    }
  }, []);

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
      panX: panRef.current.x,
      panY: panRef.current.y,
      annotations: shapesRef.current,
    }).catch(() => undefined);
  }, []);

  // Track the window/viewport size, including after a backend resize or a manual
  // edge resize, so the content stays aligned with the real window.
  useEffect(() => {
    const update = () => {
      setStageSize({
        width: window.innerWidth,
        height: window.innerHeight - TOOLBAR_H,
      });
    };
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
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
        panRef.current = { x: saved.panX ?? 0, y: saved.panY ?? 0 };
        setPan(panRef.current);
        shapesRef.current = Array.isArray(saved.annotations)
          ? saved.annotations
          : [];
        setRotation(saved.rotation);
        setOpacity(saved.opacity);
        setFlipH(saved.flipH);
        setFlipV(saved.flipV);
        setShapes(shapesRef.current);
        if (saved.clickThrough) {
          // Restore partial click-through (toolbar stays interactive).
          await invoke("set_pin_click_through", {
            id: id.current,
            enabled: true,
          }).catch(() => undefined);
        }
      } else {
        // Brand-new pin: the window was created at the capture selection size,
        // which is the base image size, so it starts at zoom 1.
        baseSize.current = {
          width: windowSize.width,
          height: Math.max(40, windowSize.height - TOOLBAR_H),
        };
        zoomRef.current = 1;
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Save after moving the whole window; onMoved fires continuously, so debounce
  // the write until the user pauses.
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

  // Resize around an anchor. `factor` scales the current zoom; `client` is the
  // pointer position in window coordinates (wheel), or null to anchor at the
  // window center (toolbar +/-). The backend clamps the window inside the
  // monitor and returns its real geometry plus the full content size; the pan
  // offset is derived here so the anchor point stays under the pointer.
  const applyZoom = useCallback(
    async (factor: number, client: { x: number; y: number } | null) => {
      const win = getCurrentWindow();
      const dpr = await win.scaleFactor();
      const pos = await win.outerPosition();
      const winLeft = pos.x / dpr;
      const winTop = pos.y / dpr;

      let anchorX = 0.5;
      let anchorY = 0.5;
      let pointerX = winLeft + stageSize.width / 2;
      let pointerY = winTop + TOOLBAR_H + stageSize.height / 2;
      if (client) {
        anchorX = client.x / stageSize.width;
        anchorY = (client.y - TOOLBAR_H) / stageSize.height;
        pointerX = winLeft + client.x;
        pointerY = winTop + client.y;
      }

      const result = await invoke<PinResizeResult>("pin_resize", {
        id: id.current,
        factor,
        anchorX,
        anchorY,
        pointerX,
        pointerY,
      });
      zoomRef.current = result.zoom;

      // New viewport (stage) size from the real clamped window.
      const stageW = result.winW;
      const stageH = result.winH - TOOLBAR_H;

      // Pointer position relative to the stage.
      let relX = stageW / 2;
      let relY = stageH / 2;
      if (client) {
        relX = pointerX - result.winLeft;
        relY = pointerY - result.winTop - TOOLBAR_H;
      }

      // Place the content so its anchor point lands under the pointer.
      let nextPanX = relX - anchorX * result.contentW;
      let nextPanY = relY - anchorY * result.contentH;

      // When the content fits, the layout centers it (pan ignored). Otherwise
      // clamp the pan so the image can reach both edges.
      if (result.contentW > stageW) {
        nextPanX = clampNum(nextPanX, stageW - result.contentW, 0);
      } else {
        nextPanX = 0;
      }
      if (result.contentH > stageH) {
        nextPanY = clampNum(nextPanY, stageH - result.contentH, 0);
      } else {
        nextPanY = 0;
      }
      panRef.current = { x: nextPanX, y: nextPanY };
      setPan(panRef.current);

      await persistCurrent();
    },
    [persistCurrent, stageSize],
  );

  const rotateBy = useCallback(
    async (delta: number) => {
      const newRotation = await invoke<number>("pin_rotate", {
        id: id.current,
        delta,
      });
      rotationRef.current = newRotation;
      setRotation(newRotation);
      // Rotation re-centers the window, so any in-view pan is no longer valid.
      panRef.current = { x: 0, y: 0 };
      setPan(panRef.current);
      await persistCurrent();
    },
    [persistCurrent],
  );

  // Mirror the pin. Flipping never changes the window bounds, only the image's
  // transform, so no layout work is needed.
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

  // Toggle partial click-through. The backend keeps the top strip interactive
  // while the image viewport lets clicks pass through, so the user can always
  // hover the top strip and click here to turn it back off.
  const toggleClickThrough = useCallback(async () => {
    const next = !clickThroughRef.current;
    clickThroughRef.current = next;
    await invoke("set_pin_click_through", {
      id: id.current,
      enabled: next,
    }).catch(() => undefined);
    await persistCurrent();
  }, [persistCurrent]);

  // Collapse to a thumbnail (Shift + double-click) or restore the prior zoom.
  // The window itself shrinks/grows around its center.
  const toggleThumbnail = useCallback(async () => {
    if (thumbnailRef.current) {
      thumbnailRef.current = false;
      await applyZoom(preThumbZoomRef.current / THUMB_ZOOM, null);
    } else {
      preThumbZoomRef.current = zoomRef.current;
      thumbnailRef.current = true;
      await applyZoom(THUMB_ZOOM / zoomRef.current, null);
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
      const canvas = annotationCanvasRef;
      if (canvas.current) {
        canvas.current.width = image.naturalWidth;
        canvas.current.height = image.naturalHeight;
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

  const chooseAnnotTool = useCallback(
    (tool: AnnotTool) => {
      // Switching away abandons an unfinished polyline.
      if (tool !== "lineStrip" && lineStripDraftRef.current) {
        lineStripDraftRef.current = null;
        repaintAnnotations();
      }
      annotToolRef.current = tool;
      setAnnotTool(tool);
    },
    [repaintAnnotations],
  );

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

  // Press and drag on the image. When the zoomed content is larger than the
  // viewport, the drag pans the content inside the fixed window (viewer mode);
  // when the content fits, the drag moves the whole window. The switch is
  // automatic so long images always let you reach both the top and bottom.
  const beginPan = useCallback(
    (event: ReactPointerEvent) => {
      if (event.button !== 0 || annotatingRef.current) return;
      const cs = getContentSize();
      const pannable = cs.w > stageSize.width || cs.h > stageSize.height;
      if (pannable) {
        panGestureRef.current = {
          active: true,
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          originPanX: panRef.current.x,
          originPanY: panRef.current.y,
        };
        try {
          event.currentTarget.setPointerCapture?.(event.pointerId);
        } catch {
          /* pointer capture unavailable; move/up still fire on the element */
        }
      } else {
        void invoke("pin_native_drag").catch(() => undefined);
      }
    },
    [stageSize],
  );

  // While captured, move the content within the viewport and clamp each axis so
  // the image cannot be dragged past its own edges.
  const onContentPointerMove = (event: ReactPointerEvent) => {
    const g = panGestureRef.current;
    if (!g.active || event.pointerId !== g.pointerId) return;
    const cs = getContentSize();
    let nextPanX = g.originPanX + (event.clientX - g.startX);
    let nextPanY = g.originPanY + (event.clientY - g.startY);
    if (cs.w > stageSize.width) {
      nextPanX = clampNum(nextPanX, stageSize.width - cs.w, 0);
    } else {
      nextPanX = 0;
    }
    if (cs.h > stageSize.height) {
      nextPanY = clampNum(nextPanY, stageSize.height - cs.h, 0);
    } else {
      nextPanY = 0;
    }
    panRef.current = { x: nextPanX, y: nextPanY };
    setPan(panRef.current);
  };

  // Release the capture and persist the final pan offset.
  const onContentPointerUp = (event: ReactPointerEvent) => {
    const g = panGestureRef.current;
    if (!g.active || event.pointerId !== g.pointerId) return;
    g.active = false;
    try {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    } catch {
      /* ignore */
    }
    void persistCurrent();
  };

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
  // the path/unique-name logic stays in one place; the result is forwarded to
  // the toolbar window for its transient button feedback.
  const savePin = useCallback(async () => {
    try {
      const png = await renderTransformedPng();
      await invoke<string>("save_image_to_pictures", {
        png,
        defaultName: "transnap-pin.png",
      });
      await invoke("pin_bar_notify", {
        id: id.current,
        event: "saved",
      }).catch(() => undefined);
    } catch {
      await invoke("pin_bar_notify", {
        id: id.current,
        event: "save-failed",
      }).catch(() => undefined);
    }
  }, [renderTransformedPng]);

  // Execute toolbar button presses forwarded from the independent toolbar
  // window. The toolbar holds no state; each action maps to the same transform
  // functions the in-window controls and keyboard shortcuts use.
  useEffect(() => {
    const selfTarget = { kind: "WebviewWindow" as const, label: id.current };
    const unlisten = listen<string>(
      "pin-action",
      (event) => {
        switch (event.payload) {
          case "zoom-out":
            void applyZoom(1 / 1.2, null);
            break;
          case "zoom-in":
            void applyZoom(1.2, null);
            break;
          case "rotate-ccw":
            void rotateBy(-90);
            break;
          case "rotate-cw":
            void rotateBy(90);
            break;
          case "flip-h":
            void toggleFlip("h");
            break;
          case "flip-v":
            void toggleFlip("v");
            break;
          case "fade":
            applyOpacity(opacityRef.current - 0.15);
            break;
          case "solid":
            applyOpacity(1);
            break;
          case "through":
            void toggleClickThrough();
            break;
          case "thumbnail":
            void toggleThumbnail();
            break;
          case "save":
            void savePin();
            break;
          case "close":
            void close();
            break;
          default:
            break;
        }
      },
      { target: selfTarget },
    );
    return () => {
      unlisten.then((stop) => stop());
    };
  }, [
    applyZoom,
    rotateBy,
    toggleFlip,
    applyOpacity,
    toggleClickThrough,
    toggleThumbnail,
    savePin,
    close,
  ]);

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
      // While annotating, transform shortcuts are suspended (key swallowed).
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
    void applyZoom(factor, { x: event.clientX, y: event.clientY });
  };

  const contentSize = getContentSize();

  // Content position inside the stage: centered when it fits, otherwise the
  // clamped pan offset. Both edges are reachable when the content overflows.
  const contentLayout = {
    left:
      contentSize.w <= stageSize.width
        ? (stageSize.width - contentSize.w) / 2
        : clampNum(pan.x, stageSize.width - contentSize.w, 0),
    top:
      contentSize.h <= stageSize.height
        ? (stageSize.height - contentSize.h) / 2
        : clampNum(pan.y, stageSize.height - contentSize.h, 0),
  };

  return (
    <div className="pin-root">
      {/* Top strip: drag here to move the whole window (stays on-screen). */}
      <div className="pin-drag-strip" data-tauri-drag-region />

      {/* Image viewport. The frame, image and annotation canvas live here;
          the independent toolbar is a separate window. */}
      <div className="pin-stage">
        {/* Fixed frame hugging the viewport edge (does not rotate with the
            image) so a pinned image is always recognizable. */}
        <div className="pin-frame" />

        {imageUrl ? (
          <div
            className="pin-content"
            style={{
              width: contentSize.w,
              height: contentSize.h,
              left: contentLayout.left,
              top: contentLayout.top,
              transform: `rotate(${rotation}deg) scaleX(${flipH ? -1 : 1}) scaleY(${flipV ? -1 : 1})`,
              opacity,
              touchAction: "none",
            }}
            onPointerDown={beginPan}
            onPointerMove={onContentPointerMove}
            onPointerUp={onContentPointerUp}
            onPointerCancel={onContentPointerUp}
            onWheel={onWheel}
            onDoubleClick={(event) => {
              if (event.shiftKey) void toggleThumbnail();
              else void close();
            }}
          >
            <img
              className="pin-image"
              src={imageUrl}
              alt="pinned capture"
              draggable={false}
            />

            {/* Annotation overlay in base physical pixels. It shares the
                content transform; it only intercepts events while active. */}
            <canvas
              ref={annotationCanvasRef}
              data-shape-count={shapes.length}
              className={`pin-annotation ${annotating ? "is-active" : ""}`}
              onPointerDown={annotating ? onAnnotPointerDown : undefined}
              onPointerMove={annotating ? onAnnotPointerMove : undefined}
              onPointerUp={annotating ? onAnnotPointerUp : undefined}
            />
          </div>
        ) : (
          <div className="pin-loading">加载中…</div>
        )}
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
    </div>
  );
}
