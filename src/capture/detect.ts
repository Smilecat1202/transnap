/**
 * Pure helpers for Snipaste-style automatic window detection. The backend
 * supplies every window rectangle in global logical coordinates; these
 * functions pick the window under the cursor and convert it to coordinates
 * local to a given screen, all without a round-trip per mouse move.
 */

export interface GlobalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LocalRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Whether a point (in the same coordinate space) lies inside a rectangle. */
export function pointInRect(
  rect: GlobalRect,
  x: number,
  y: number,
): boolean {
  return (
    x >= rect.x &&
    x <= rect.x + rect.width &&
    y >= rect.y &&
    y <= rect.y + rect.height
  );
}

/**
 * Return the topmost window containing the global point. The backend already
 * lists windows in z-order (frontmost first — see xcap's macOS window order),
 * so the first rectangle that contains the point is the window actually under
 * the cursor. Picking the smallest containing rectangle instead would wrongly
 * select a covered window that happens to overlap the point. The result is
 * translated into coordinates local to the screen whose global origin is
 * (screenX, screenY). Returns null when no window contains the point.
 */
export function detectWindow(
  windows: GlobalRect[],
  globalX: number,
  globalY: number,
  screenX: number,
  screenY: number,
): LocalRect | null {
  for (const window of windows) {
    if (!pointInRect(window, globalX, globalY)) continue;
    return {
      x: window.x - screenX,
      y: window.y - screenY,
      width: window.width,
      height: window.height,
    };
  }
  return null;
}

/** Whether two rectangles describe the exact same region. */
export function rectsEqual(a: LocalRect, b: LocalRect): boolean {
  return (
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
  );
}
