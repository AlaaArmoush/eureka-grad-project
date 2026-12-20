import { useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

const EDGE_PIXELS = 8;
const GAP_PIXELS = 8;
// Sweeping the pointer over a list opens nothing; resting on one control does.
const HOVER_DELAY_MILLISECONDS = 400;

interface TooltipTarget {
  readonly anchor: {
    onPointerEnter(event: PointerEvent<HTMLElement>): void;
    onPointerLeave(): void;
    onFocus(event: FocusEvent<HTMLElement>): void;
    onBlur(): void;
    onKeyDown(event: KeyboardEvent<HTMLElement>): void;
  };
  // For the focusable control inside the anchor, so a screen reader reads the text with it.
  readonly describedBy: string;
}

// A short note shown after resting the pointer on a control, or at once on keyboard focus (not on a click's focus). It is drawn at page
// level so no panel edge cuts it off. The text is always in the page for screen readers; Escape or a scroll closes the bubble.
export function Tooltip({ text, children }: { text: string; children(target: TooltipTarget): ReactNode }) {
  const id = useId();
  const bubbleRef = useRef<HTMLSpanElement>(null);
  const [hovered, setHovered] = useState<HTMLElement | null>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  const hide = () => {
    setHovered(null);
    setAnchor(null);
  };

  // The delay lives in an effect, so leaving or unmounting clears it.
  useEffect(() => {
    if (hovered === null) {
      return;
    }

    const timer = window.setTimeout(() => setAnchor(hovered), HOVER_DELAY_MILLISECONDS);
    return () => window.clearTimeout(timer);
  }, [hovered]);

  useEffect(() => {
    if (anchor === null) {
      return;
    }

    const close = () => { setHovered(null); setAnchor(null); };
    window.addEventListener("scroll", close, true);
    return () => window.removeEventListener("scroll", close, true);
  }, [anchor]);

  // Beside the inspector over the canvas, so the next option stays visible; else below the control, or above it near the window's bottom.
  useLayoutEffect(() => {
    const bubble = bubbleRef.current;

    if (anchor === null || bubble === null) {
      setPosition(null);
      return;
    }

    const { width, height } = bubble.getBoundingClientRect();
    const rect = anchor.getBoundingClientRect();
    const panel = anchor.closest(".scene-inspector")?.getBoundingClientRect();
    const clamp = (value: number, size: number, limit: number) => Math.min(Math.max(value, EDGE_PIXELS), limit - size - EDGE_PIXELS);

    if (panel !== undefined && panel.left - GAP_PIXELS - width >= EDGE_PIXELS) {
      setPosition({ left: panel.left - GAP_PIXELS - width, top: clamp(rect.top + (rect.height - height) / 2, height, window.innerHeight) });
      return;
    }

    const below = rect.bottom + GAP_PIXELS;
    setPosition({ left: clamp(rect.left, width, window.innerWidth), top: below + height + EDGE_PIXELS > window.innerHeight ? rect.top - GAP_PIXELS - height : below });
  }, [anchor]);

  return (
    <>
      {children({
        anchor: {
          onPointerEnter: (event) => setHovered(event.currentTarget),
          onPointerLeave: hide,
          onFocus: (event) => { if (event.target.matches(":focus-visible")) { setAnchor(event.currentTarget); } },
          onBlur: hide,
          onKeyDown: (event) => { if (event.key === "Escape" && anchor !== null) { event.stopPropagation(); hide(); } },
        },
        describedBy: id,
      })}
      <span id={id} className="visually-hidden">{text}</span>
      {anchor !== null && createPortal(
        <span ref={bubbleRef} className="tooltip" aria-hidden="true" style={{ left: position?.left ?? 0, top: position?.top ?? 0, visibility: position === null ? "hidden" : "visible" }}>{text}</span>,
        document.body,
      )}
    </>
  );
}
