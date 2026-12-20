import { useId, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";

const EDGE_PIXELS = 8;
const GAP_PIXELS = 6;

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

// A short note shown on hover and on keyboard focus, drawn at page level so no panel edge cuts it off. The text is always in the page
// for screen readers; Escape closes the bubble.
export function Tooltip({ text, children }: { text: string; children(target: TooltipTarget): ReactNode }) {
  const id = useId();
  const bubbleRef = useRef<HTMLSpanElement>(null);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  // Below the anchor, or above it when the window ends there; kept inside the window sideways.
  useLayoutEffect(() => {
    const bubble = bubbleRef.current;

    if (anchorRect === null || bubble === null) {
      setPosition(null);
      return;
    }

    const { width, height } = bubble.getBoundingClientRect();
    const below = anchorRect.bottom + GAP_PIXELS;
    const top = below + height + EDGE_PIXELS > window.innerHeight ? anchorRect.top - GAP_PIXELS - height : below;
    const left = Math.min(Math.max(anchorRect.left, EDGE_PIXELS), window.innerWidth - width - EDGE_PIXELS);
    setPosition({ left, top });
  }, [anchorRect]);

  const show = (event: PointerEvent<HTMLElement> | FocusEvent<HTMLElement>) => setAnchorRect(event.currentTarget.getBoundingClientRect());
  const hide = () => setAnchorRect(null);

  return (
    <>
      {children({
        anchor: {
          onPointerEnter: show,
          onPointerLeave: hide,
          onFocus: show,
          onBlur: hide,
          onKeyDown: (event) => { if (event.key === "Escape" && anchorRect !== null) { event.stopPropagation(); hide(); } },
        },
        describedBy: id,
      })}
      <span id={id} className="visually-hidden">{text}</span>
      {anchorRect !== null && createPortal(
        <span ref={bubbleRef} className="tooltip" role="presentation" aria-hidden="true" style={{ left: position?.left ?? 0, top: position?.top ?? 0, visibility: position === null ? "hidden" : "visible" }}>{text}</span>,
        document.body,
      )}
    </>
  );
}
