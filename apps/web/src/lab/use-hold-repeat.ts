import { useEffect, useRef, type PointerEvent } from "react";

const HOLD_DELAY_MILLISECONDS = 350;
const HOLD_REPEAT_MILLISECONDS = 60;

// A press acts once and, held, repeats until it is let go.
export function useHoldRepeat(act: () => void, onStop?: () => void) {
  const timer = useRef(0);
  const latest = useRef({ act, onStop });
  const stop = () => {
    window.clearTimeout(timer.current);
    window.clearInterval(timer.current);
    latest.current.onStop?.();
  };

  useEffect(() => {
    latest.current = { act, onStop };
  });
  useEffect(() => () => {
    window.clearTimeout(timer.current);
    window.clearInterval(timer.current);
  }, []);

  return {
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (event.button !== 0) {
        return;
      }

      latest.current.act();
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        timer.current = window.setInterval(() => latest.current.act(), HOLD_REPEAT_MILLISECONDS);
      }, HOLD_DELAY_MILLISECONDS);
    },
    onPointerUp: stop,
    onPointerLeave: stop,
    onPointerCancel: stop,
  };
}
