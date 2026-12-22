import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useStore, type StoreApi } from "zustand";
import { labelToolWindow } from "./browser-window.js";
import { objectName } from "./lab-messages.js";
import type { Body } from "@eureka/contracts";
import { bodyPigment } from "./materials.js";
import { labStore, type LabReadouts } from "./store.js";
import { SwingGraph } from "./SwingGraph.js";

// One body's swing graph in its own browser window, kept live by the lab's page.
export function SwingWindow({ view, bodyId, body, readoutStore, theme, onClose }: {
  view: Window;
  bodyId: string;
  body: Body | undefined;
  readoutStore: StoreApi<LabReadouts>;
  theme: string;
  onClose(bodyId: string): void;
}) {
  const record = useStore(readoutStore, (state) => state.swings.get(bodyId));
  // The browser picks the title's text colour, which some themes make unreadable; an emoji keeps its own colour.
  const emoji = useStore(labStore, (state) => body === undefined ? "🟠" : bodyPigment(body, state.ballColours.get(bodyId) ?? 0).emoji);
  useEffect(() => labelToolWindow(view, `${emoji} ${objectName(bodyId)} · swing`, theme), [view, emoji, bodyId, theme]);

  useEffect(() => {
    const closeView = () => view.close();
    // Closed by the learner, or reloaded: a reloaded window has lost its graph, so it closes too.
    const report = () => {
      closeView();
      onClose(bodyId);
    };
    view.addEventListener("pagehide", report);
    // The graph can't update without the lab's page, so it closes with it.
    window.addEventListener("pagehide", closeView);
    return () => {
      view.removeEventListener("pagehide", report);
      window.removeEventListener("pagehide", closeView);
    };
  }, [view, bodyId, onClose]);

  return createPortal(<div className="swing-window"><SwingGraph record={record} /></div>, view.document.body);
}
