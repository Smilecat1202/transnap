import type { ReactNode } from "react";

// Shared outline styling for the pin toolbar icons.
export function iconSvg(children: ReactNode) {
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

export function RotateCcwIcon() {
  return iconSvg(
    <>
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
    </>,
  );
}

export function RotateCwIcon() {
  return iconSvg(
    <>
      <path d="M21 12a9 9 0 1 1-9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
      <path d="M21 3v5h-5" />
    </>,
  );
}

export function FlipHorizontalIcon() {
  return iconSvg(
    <>
      <path d="M8 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3" />
      <path d="M16 3h3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h3" />
      <path d="M12 20v2M12 14v2M12 8v2M12 2v2" />
    </>,
  );
}

export function FlipVerticalIcon() {
  return iconSvg(
    <>
      <path d="M21 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v3" />
      <path d="M21 16v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2 2v-3" />
      <path d="M2 12h2M8 12h2M14 12h2M20 12h2" />
    </>,
  );
}

// Cursor arrow passing through a rectangle = click-through.
export function ClickThroughIcon() {
  return iconSvg(
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M9 7l8 5-3.5 1L12 17z" fill="currentColor" stroke="none" />
    </>,
  );
}

export function ThumbnailIcon() {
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

export function SaveIcon() {
  return iconSvg(
    <>
      <path d="M12 3v12" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 21h14" />
    </>,
  );
}

export function CloseIcon() {
  return iconSvg(
    <>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </>,
  );
}

export function FadeIcon() {
  return iconSvg(
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 8a4 4 0 0 0 0 8" />
    </>,
  );
}

export function SolidIcon() {
  return iconSvg(
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none" />
    </>,
  );
}
