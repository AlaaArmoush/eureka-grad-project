import { useEffect, useLayoutEffect, useRef, useState } from "react";

const DELAY_MILLISECONDS = 400;
const EDGE_PIXELS = 8;

// Shows the `data-tip` text of the control under the pointer or with keyboard focus, in the app's own tooltip. It replaces the
// `title` attribute, which the browser draws in its own font. Mounted once; Tooltip.tsx is for longer notes.
export function HoverTips() {
  const bubbleRef = useRef<HTMLSpanElement>(null);
  const [tip, setTip] = useState<{ readonly target: HTMLElement; readonly text: string } | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    let timer = 0;
    let resting: HTMLElement | null = null;
    const find = (event: Event) => event.target instanceof Element ? event.target.closest<HTMLElement>("[data-tip]") : null;
    // A tip that only repeats the label on screen is not shown.
    const show = (target: HTMLElement) => { if (target.isConnected && target.dataset.tip && target.innerText.trim() !== target.dataset.tip) setTip({ target, text: target.dataset.tip }); };
    const hide = () => {
      window.clearTimeout(timer);
      setTip(null);
    };
    const over = (event: PointerEvent) => {
      const target = find(event);

      if (target === resting) {
        return;
      }

      hide();
      resting = target;

      if (target !== null && event.pointerType !== "touch") {
        timer = window.setTimeout(() => show(target), DELAY_MILLISECONDS);
      }
    };
    const focus = (event: FocusEvent) => {
      const target = find(event);

      if (target !== null && event.target instanceof Element && event.target.matches(":focus-visible")) {
        show(target);
      }
    };
    const key = (event: KeyboardEvent) => { if (event.key !== "Tab") hide(); };

    document.addEventListener("pointerover", over);
    document.addEventListener("pointerdown", hide);
    document.addEventListener("focusin", focus);
    document.addEventListener("focusout", hide);
    document.addEventListener("keydown", key, true);
    window.addEventListener("scroll", hide, true);
    return () => {
      hide();
      document.removeEventListener("pointerover", over);
      document.removeEventListener("pointerdown", hide);
      document.removeEventListener("focusin", focus);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("keydown", key, true);
      window.removeEventListener("scroll", hide, true);
    };
  }, []);

  useLayoutEffect(() => {
    const bubble = bubbleRef.current?.getBoundingClientRect();

    if (tip === null || bubble === undefined) {
      setPlace(null);
      return;
    }

    const target = tip.target.getBoundingClientRect();
    const left = Math.max(EDGE_PIXELS, Math.min(target.left + (target.width - bubble.width) / 2, window.innerWidth - bubble.width - EDGE_PIXELS));
    const below = target.bottom + 8;
    // A reading's name has its value right under it, so its tip goes above.
    setPlace({ left, top: tip.target.matches("dt, th") || below + bubble.height + EDGE_PIXELS > window.innerHeight ? target.top - 8 - bubble.height : below });
  }, [tip]);

  return tip === null ? null : <span ref={bubbleRef} className="tooltip" aria-hidden="true" style={{ left: place?.left ?? 0, top: place?.top ?? 0, visibility: place === null ? "hidden" : "visible" }}>{tip.text}</span>;
}
