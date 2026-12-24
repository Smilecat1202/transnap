/**
 * Inline stroke icons for the capture toolbar. Hand-drawn, dependency-free
 * SVG paths (feather/lucide style) so no icon package is added. Each icon
 * inherits `currentColor` and scales with the button font size.
 */
import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

function base(props: IconProps) {
  return {
    width: 18,
    height: 18,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    ...props,
  };
}

/* ------------------------------------------------------------------ */
/* Annotation tools: each is a first-class button on the primary bar.  */
/* ------------------------------------------------------------------ */

export function IconRect(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="4" y="6" width="16" height="12" rx="1.5" />
    </svg>
  );
}

export function IconEllipse(props: IconProps) {
  return (
    <svg {...base(props)}>
      <ellipse cx="12" cy="12" rx="8" ry="6.5" />
    </svg>
  );
}

export function IconArrow(props: IconProps) {
  return (
    <svg {...base(props)}>
      <line x1="5" y1="19" x2="19" y2="5" />
      <polyline points="10 5 19 5 19 14" />
    </svg>
  );
}

export function IconPencil(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

export function IconHighlight(props: IconProps) {
  return (
    <svg {...base(props)}>
      {/* Angled marker body ... */}
      <path d="M15 4 20 9 10 19H5v-5Z" />
      {/* The stroke it lays down makes the highlight meaning explicit. */}
      <path d="M4 21h16" strokeWidth={2.6} />
    </svg>
  );
}

// Number badge: a circle with an explicit "1" inside, so it reads as a
// sequence marker rather than a generic circle.
export function IconNumber(props: IconProps) {
  return (
    <svg {...base(props)}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 9v7" />
      <path d="M10.5 10.2 12 9" />
      <path d="M10 16h4" />
    </svg>
  );
}

// Text: the standard "T" glyph, instantly recognised as adding text.
export function IconText(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M5 6h14" />
      <path d="M12 6v13" />
    </svg>
  );
}

// Mosaic reads as a block of pixelated cells: a 3x3 grid of solid squares at
// varying brightness instead of an outlined grid, so the "pixelation" meaning
// is obvious at a glance.
export function IconMosaic(props: IconProps) {
  const cells: { x: number; y: number; opacity: number }[] = [
    { x: 3, y: 3, opacity: 0.35 },
    { x: 9, y: 3, opacity: 0.75 },
    { x: 15, y: 3, opacity: 0.5 },
    { x: 3, y: 9, opacity: 0.6 },
    { x: 9, y: 9, opacity: 0.4 },
    { x: 15, y: 9, opacity: 0.85 },
    { x: 3, y: 15, opacity: 0.45 },
    { x: 9, y: 15, opacity: 0.8 },
    { x: 15, y: 15, opacity: 0.3 },
  ];
  return (
    <svg {...base(props)} stroke="none">
      {cells.map((cell) => (
        <rect
          key={`${cell.x}-${cell.y}`}
          x={cell.x}
          y={cell.y}
          width="6"
          height="6"
          fill="currentColor"
          opacity={cell.opacity}
        />
      ))}
    </svg>
  );
}

// Blur: a water droplet, the conventional "soften / out of focus" glyph,
// which stays distinct from the colour-picker eyedropper.
export function IconBlur(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M12 3s6 6.5 6 10.5a6 6 0 0 1-12 0C6 9.5 12 3 12 3Z" />
    </svg>
  );
}

// Eraser: a tilted rubber with a separating seam, the universally recognised
// "remove an element" glyph.
export function IconEraser(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" />
      <path d="M22 21H7" />
      <path d="m5 11 9 9" />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Other capture tools and actions.                                   */
/* ------------------------------------------------------------------ */

// Eyedropper: the unmistakable colour-picker glyph — a tilted pipette with a
// rubber bulb — so it never reads as a pen or pencil.
export function IconPicker(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="m2 22 1-1h3l9-9" />
      <path d="M3 21v-3l9-9" />
      <path d="m15 6 3.4-3.4a2.1 2.1 2.1 1 1 3 3L18 9l.4.4a2.1 2.1 1 1-3 3l-3.8-3.8a2.1 2.1 1 1 3-3l.4.4Z" />
    </svg>
  );
}

export function IconRuler(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.4 2.4 0 0 1 0-3.4l2.6-2.6a2.4 2.4 0 0 1 3.4 0z" />
      <path d="M14 7l3 3" />
      <path d="M11 10l3 3" />
      <path d="M8 13l3 3" />
    </svg>
  );
}

export function IconOcr(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M4 7V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2" />
      <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
      <line x1="8" y1="9" x2="16" y2="9" />
      <line x1="8" y1="13" x2="14" y2="13" />
    </svg>
  );
}

export function IconTranslate(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="m5 8 6 6" />
      <path d="m4 14 6-6 2-3" />
      <path d="M2 5h12" />
      <path d="M7 2h1" />
      <path d="m22 22-5-10-5 10" />
      <path d="M14 18h6" />
    </svg>
  );
}

export function IconQr(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <path d="M14 14h3v3" />
      <path d="M21 14v.01" />
      <path d="M14 21v-4" />
      <path d="M17 17h4v4" />
    </svg>
  );
}

// AI explain: a chat bubble carrying a question mark, signalling a Q&A about
// the screenshot rather than a one-shot transform such as OCR or translation.
export function IconExplain(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
      <path d="M9.1 9a2.6 2.6 0 0 1 5 .9c0 1.7-1.6 2.1-2.1 2.6" />
      <circle cx="12" cy="16.7" r="0.7" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function IconCopy(props: IconProps) {
  return (
    <svg {...base(props)}>
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}
export function IconPin(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 0 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </svg>
  );
}

export function IconSave(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );
}

export function IconClose(props: IconProps) {
  return (
    <svg {...base(props)}>
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

export function IconUndo(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M3 7v6h6" />
      <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" />
    </svg>
  );
}

export function IconRedo(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M21 7v6h-6" />
      <path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3L21 13" />
    </svg>
  );
}

// Boyenote brand mark: a single leaf distilled from the Boyenote logo.
export function IconBoyenote(props: IconProps) {
  return (
    <svg {...base(props)}>
      <path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z" />
      <path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12" />
    </svg>
  );
}
