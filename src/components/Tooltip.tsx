import { useCallback, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./tooltip.css";

type Placement = "up" | "down";

interface TooltipProps {
  label: string;
  /** Bubble direction relative to the trigger. */
  placement?: Placement;
  children: ReactNode;
  /** Extra class on the inline trigger wrapper. */
  className?: string;
}

// Match the old CSS label's short dwell so quick sweeps across the bar do not
// flash a bubble on every button.
const SHOW_DELAY = 200;

/**
 * Hover label rendered through a portal to <body>. The capture overlay stacks
 * several layers (frozen frame, annotation canvas, toolbars) in separate
 * stacking contexts; a plain CSS ::after label is trapped inside its trigger's
 * context and gets covered by an opaque annotation. Portalling the bubble to
 * the body lifts it above every layer regardless of z-index.
 */
export default function Tooltip({
  label,
  placement = "up",
  children,
  className,
}: TooltipProps) {
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const showTimer = useRef<number | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number } | null>(
    null,
  );

  const clearTimer = useCallback(() => {
    if (showTimer.current !== null) {
      window.clearTimeout(showTimer.current);
      showTimer.current = null;
    }
  }, []);

  const handleEnter = useCallback(() => {
    clearTimer();
    showTimer.current = window.setTimeout(() => {
      const el = triggerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      setCoords({
        left: rect.left + rect.width / 2,
        top: placement === "up" ? rect.top - 8 : rect.bottom + 8,
      });
    }, SHOW_DELAY);
  }, [clearTimer, placement]);

  const handleLeave = useCallback(() => {
    clearTimer();
    setCoords(null);
  }, [clearTimer]);

  return (
    <span
      ref={triggerRef}
      className={`tooltip-trigger ${className ?? ""}`}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
    >
      {children}
      {coords &&
        createPortal(
          <span
            className={`portal-tooltip portal-tooltip-${placement}`}
            style={{ left: coords.left, top: coords.top }}
            role="tooltip"
          >
            {label}
          </span>,
          document.body,
        )}
    </span>
  );
}
