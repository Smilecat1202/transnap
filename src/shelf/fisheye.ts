// Dock-style "fisheye" magnification for the vertical shelf. Every compact
// card is scaled from how close its centre is to the pointer; the curve is
// smooth at both ends so the column grows and shrinks without hard jumps. The
// card that crosses the focus threshold gets a separate detail panel (see
// ShelfWindow.tsx) rather than scaling its own detail region, which avoids
// double-transforming the content.

/** Distance (CSS px) within which a card is magnified. */
export const FISHEYE_RADIUS = 200;

/** Scale applied to the compact card directly under the pointer. Kept gentle so
 * the magnified card never grows over its neighbours in the column. */
export const FISHEYE_MAX_SCALE = 1.18;

/** A card at/above this scale is the focus and drives the detail panel. */
export const FOCUS_SCALE = 1.1;

const clamp01 = (value: number): number => Math.min(1, Math.max(0, value));

/**
 * Magnification for a card at `distance` from the pointer. A cosine falloff
 * mirrors the macOS Dock curve: the derivative is flat at the centre and at the
 * edge, so motion feels connected rather than linear.
 */
export function fisheyeScale(
  distance: number,
  radius: number = FISHEYE_RADIUS,
  maxScale: number = FISHEYE_MAX_SCALE,
): number {
  if (distance >= radius) return 1;
  const t = 1 - distance / radius;
  const eased = Math.cos((1 - t) * (Math.PI / 2));
  return 1 + (maxScale - 1) * eased;
}

/** Whether a card at this scale is the current focus. */
export function isFocused(scale: number): boolean {
  return scale >= FOCUS_SCALE;
}

/**
 * Detail panel opacity for the focus strength, faded in over a short range so
 * it eases in instead of popping.
 */
export function detailOpacity(scale: number): number {
  const start = FOCUS_SCALE;
  const full = FISHEYE_MAX_SCALE;
  if (scale <= start) return 0;
  if (scale >= full) return 1;
  const t = clamp01((scale - start) / (full - start));
  // Smoothstep keeps the fade gentle at both ends.
  return t * t * (3 - 2 * t);
}

/** Integer stacking order derived from scale, keeping the focused card on top. */
export function stackOrder(scale: number): number {
  return Math.round((scale - 1) * 100);
}
