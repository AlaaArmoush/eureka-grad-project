import { useEffect } from "react";
import { createPortal } from "react-dom";
import { labelToolWindow } from "./browser-window.js";
import { objectName } from "./lab-messages.js";
import type { SwingRecord } from "./oscillation-readings.js";
import { SwingGraph } from "./SwingGraph.js";

// One body's swing graph in its own browser window, kept live by the lab's page.
export function SwingWindow({ view, bodyId, record, theme, onClose }: {
  view: Window;
  bodyId: string;
  record: SwingRecord | undefined;
  theme: string;
  onClose(): void;
}) {
  useEffect(() => labelToolWindow(view, `${objectName(bodyId)} · swing`, theme), [view, bodyId, theme]);

  useEffect(() => {
    const closeView = () => view.close();
    view.addEventListener("pagehide", onClose);
    // The graph can't update without the lab's page, so it closes with it.
    window.addEventListener("pagehide", closeView);
    return () => {
      view.removeEventListener("pagehide", onClose);
      window.removeEventListener("pagehide", closeView);
    };
  }, [view, onClose]);

  return createPortal(<div className="swing-window"><SwingGraph record={record} /></div>, view.document.body);
}
