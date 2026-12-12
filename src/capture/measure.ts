/**
 * Pure geometry helpers for the on-screen measurement ruler. Kept separate so
 * the distance/label math is unit-testable without a webview.
 */

export interface Point {
  x: number;
  y: number;
}

export interface MeasureLine {
  start: Point;
  end: Point;
}

/** Horizontal and vertical signed difference in CSS pixels. */
export function delta(line: MeasureLine): { dx: number; dy: number } {
  return {
    dx: Math.round(line.end.x - line.start.x),
    dy: Math.round(line.end.y - line.start.y),
  };
}

/** Straight-line Euclidean distance in CSS pixels. */
export function distance(line: MeasureLine): number {
  const { dx, dy } = delta(line);
  return Math.sqrt(dx * dx + dy * dy);
}

/** Distance rounded to a whole pixel, the primary ruler readout. */
export function formatDistance(line: MeasureLine): string {
  return `${Math.round(distance(line))} px`;
}

/** Secondary readout showing the horizontal/vertical components. */
export function formatDelta(line: MeasureLine): string {
  const { dx, dy } = delta(line);
  return `X ${dx}  Y ${dy}`;
}

/** Midpoint used to anchor the label, kept inside the screen. */
export function midpoint(line: MeasureLine): Point {
  return {
    x: (line.start.x + line.end.x) / 2,
    y: (line.start.y + line.end.y) / 2,
  };
}
