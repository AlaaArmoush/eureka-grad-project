import { useEffect, useRef, useState } from "react";

// The size of the element the returned ref is attached to, kept up to date. The element can sit in its own browser window, which has its own observer.
export function useElementSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const frame = ref.current;

    if (frame === null) {
      return;
    }

    const view = frame.ownerDocument.defaultView ?? window;
    const observer = new view.ResizeObserver(([entry]) => {
      if (entry !== undefined) {
        setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
      }
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  return { ref, size };
}
