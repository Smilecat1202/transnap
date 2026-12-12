// Pure geometry helpers for adjusting a selection after the first drag.
// No DOM or Tauri calls live here so the logic is easy to reason about and test.

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type HandleId = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export interface Point {
  x: number;
  y: number;
}

/** Hit tolerance (logical px) around a resize handle centre. */
export const HANDLE_HIT = 8;
/** Visual half-size of a resize handle (logical px). */
export const HANDLE_HALF = 5;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

/** Centre points of all eight resize handles for a rectangle. */
export function handlePositions(rect: Rect): { id: HandleId; x: number; y: number }[] {
  const left = rect.x;
  const top = rect.y;
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  const centreX = left + rect.width / 2;
  const centreY = top + rect.height / 2;

  return [
    { id: "nw", x: left, y: top },
    { id: "n", x: centreX, y: top },
    { id: "ne", x: right, y: top },
    { id: "e", x: right, y: centreY },
    { id: "se", x: right, y: bottom },
    { id: "s", x: centreX, y: bottom },
    { id: "sw", x: left, y: bottom },
    { id: "w", x: left, y: centreY },
  ];
}

/** Classify where a pointer press lands relative to the current selection. */
export function hitTest(
  point: Point,
  rect: Rect,
): { kind: "handle"; handle: HandleId } | { kind: "inside" } | { kind: "outside" } {
  for (const position of handlePositions(rect)) {
    if (
      Math.abs(point.x - position.x) <= HANDLE_HIT &&
      Math.abs(point.y - position.y) <= HANDLE_HIT
    ) {
      return { kind: "handle", handle: position.id };
    }
  }

  const inside =
    point.x >= rect.x &&
    point.x <= rect.x + rect.width &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.height;

  return inside ? { kind: "inside" } : { kind: "outside" };
}

/** Move the whole rectangle, keeping it fully inside the screen bounds. */
export function moveRect(
  rect: Rect,
  delta: Point,
  bounds: { width: number; height: number },
): Rect {
  const maxX = Math.max(0, bounds.width - rect.width);
  const maxY = Math.max(0, bounds.height - rect.height);
  return {
    ...rect,
    x: clamp(rect.x + delta.x, 0, maxX),
    y: clamp(rect.y + delta.y, 0, maxY),
  };
}

/**
 * Position the pixel magnifier relative to the cursor. It defaults to the
 * upper-right and flips to the left / below when it would leave the screen.
 */
export function magnifierPosition(
  cursor: Point,
  size: number,
  bounds: { width: number; height: number },
  offset = 16,
): Point {
  let x = cursor.x + offset;
  let y = cursor.y - size - offset;
  if (x + size > bounds.width) x = cursor.x - size - offset;
  if (y < 0) y = cursor.y + offset;
  return { x: Math.max(0, x), y: Math.max(0, y) };
}

function movesLeft(handle: HandleId): boolean {
  return handle === "nw" || handle === "w" || handle === "sw";
}
function movesRight(handle: HandleId): boolean {
  return handle === "ne" || handle === "e" || handle === "se";
}
function movesTop(handle: HandleId): boolean {
  return handle === "nw" || handle === "n" || handle === "ne";
}
function movesBottom(handle: HandleId): boolean {
  return handle === "sw" || handle === "s" || handle === "se";
}

/**
 * Resize from one handle. The opposite edge stays anchored; dragging past it is
 * allowed (the returned rectangle is always normalized to positive size).
 */
export function resizeRect(
  rect: Rect,
  handle: HandleId,
  point: Point,
  bounds: { width: number; height: number },
): Rect {
  let left = rect.x;
  let right = rect.x + rect.width;
  let top = rect.y;
  let bottom = rect.y + rect.height;

  if (movesLeft(handle)) left = point.x;
  if (movesRight(handle)) right = point.x;
  if (movesTop(handle)) top = point.y;
  if (movesBottom(handle)) bottom = point.y;

  left = clamp(left, 0, bounds.width);
  right = clamp(right, 0, bounds.width);
  top = clamp(top, 0, bounds.height);
  bottom = clamp(bottom, 0, bounds.height);

  return {
    x: Math.min(left, right),
    y: Math.min(top, bottom),
    width: Math.abs(right - left),
    height: Math.abs(bottom - top),
  };
}

/**
 * Nudge a selection by one logical unit. Without `resize` the whole rectangle
 * moves; with it, the edge facing the pressed arrow moves (right/down grow,
 * left/up shrink). Geometry is clamped and always normalized to positive size.
 */
export function nudgeRect(
  rect: Rect,
  dx: number,
  dy: number,
  resize: boolean,
  bounds: { width: number; height: number },
): Rect {
  if (!resize) {
    return moveRect(rect, { x: dx, y: dy }, bounds);
  }

  let left = rect.x;
  let right = rect.x + rect.width;
  let top = rect.y;
  let bottom = rect.y + rect.height;
  if (dx > 0) right += dx;
  if (dx < 0) left += dx;
  if (dy > 0) bottom += dy;
  if (dy < 0) top += dy;

  left = clamp(left, 0, bounds.width);
  right = clamp(right, 0, bounds.width);
  top = clamp(top, 0, bounds.height);
  bottom = clamp(bottom, 0, bounds.height);

  return {
    x: Math.min(left, right),
    y: Math.min(top, bottom),
    width: Math.abs(right - left),
    height: Math.abs(bottom - top),
  };
}
