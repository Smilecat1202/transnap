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
 * Return the smallest window containing the global point (the most specific
 * match when windows overlap), translated into coordinates local to the screen
 * whose global origin is (screenX, screenY). Returns null when no window
 * contains the point.
 */
export function detectWindow(
  windows: GlobalRect[],
  globalX: number,
  globalY: number,
  screenX: number,
  screenY: number,
): LocalRect | null {
  let best: GlobalRect | null = null;
  let bestArea = Infinity;

  for (const window of windows) {
    if (!pointInRect(window, globalX, globalY)) continue;
    const area = window.width * window.height;
    if (area < bestArea) {
      best = window;
      bestArea = area;
    }
  }

  if (!best) return null;
  return {
    x: best.x - screenX,
    y: best.y - screenY,
    width: best.width,
    height: best.height,
  };
}

/** Whether two rectangles describe the exact same region. */
export function rectsEqual(a: LocalRect, b: LocalRect): boolean {
  return (
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
  );
}
