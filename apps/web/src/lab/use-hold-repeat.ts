import { useEffect, useRef, type PointerEvent } from "react";

const HOLD_DELAY_MILLISECONDS = 350;
const HOLD_REPEAT_MILLISECONDS = 60;

// A press acts once and, held, repeats until it is let go or `act` returns false; `act` hears how many repeats have gone before.
export function useHoldRepeat(act: (repeat: number) => unknown, onStop?: () => void, everyMilliseconds = HOLD_REPEAT_MILLISECONDS) {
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

      let repeat = 0;
      latest.current.act(repeat);
      window.clearTimeout(timer.current);
      window.clearInterval(timer.current);
      timer.current = window.setTimeout(() => {
        timer.current = window.setInterval(() => {
          if (latest.current.act(++repeat) === false) {
            stop();
          }
        }, everyMilliseconds);
      }, HOLD_DELAY_MILLISECONDS);
    },
    onPointerUp: stop,
    onPointerLeave: stop,
    onPointerCancel: stop,
  };
}
