import { memo, useState } from "react";
import { Hand, Minus, MousePointer2, Move, Plus, Scan, Trash2 } from "../icons.js";
import { useStore } from "zustand";
import { CAMERA_ZOOM, labStore } from "./store.js";

// The ruler's drawing, in the object icons' line weight and pale tint.
function RulerIcon({ size }: { readonly size: number }) {
  return <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden="true" focusable="false"><path d="M3.5 15.5L15.5 3.5L20.5 8.5L8.500 20.5Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" /><path d="M7.3 12L9.500 14.2M10.2 9L12 10.8M13.2 6.2L15.400 8.4" fill="none" stroke="var(--bg-2)" strokeWidth="1.8" strokeLinecap="round" /></svg>;
}

// Camera and tool intent live in the editor store; these controls never edit physics.
export const CanvasTools = memo(function CanvasTools() {
  const activeTool = useStore(labStore, (state) => state.activeTool);
  const scale = useStore(labStore, (state) => state.pixelsPerMeter);
  const [zoomDraft, setZoomDraft] = useState<string | null>(null);
  const [zoomError, setZoomError] = useState<string | null>(null);
  const percent = scale / CAMERA_ZOOM.basePixelsPerMeter * 100;
  const smallerZoom = CAMERA_ZOOM.stops.filter((stop) => stop < percent - .000001).at(-1) ?? CAMERA_ZOOM.minimumPercent;
  const largerZoom = CAMERA_ZOOM.stops.find((stop) => stop > percent + .000001) ?? CAMERA_ZOOM.maximumPercent;
  const zoomTo = (value: number) => {
    const state = labStore.getState();
    state.setCamera(state.cameraCenterWorldMeters, value / 100 * CAMERA_ZOOM.basePixelsPerMeter);
    setZoomError(null);
    setZoomDraft(null);
  };
  const tools = [
    { kind: "select", label: "Select objects", Icon: MousePointer2 },
    { kind: "move", label: "Move objects", Icon: Move },
    { kind: "pan", label: "Pan canvas", Icon: Hand },
    { kind: "delete", label: "Delete objects", Icon: Trash2 },
    { kind: "ruler", label: "Ruler", Icon: RulerIcon },
  ] as const;

  return (
    <div className="canvas-tools">
      <div className="canvas-toolbar" aria-label="Canvas tools">
        <div className="canvas-tool-group">
          {tools.map(({ kind, label, Icon }) => (
            <button key={kind} type="button" className="tool-btn" aria-label={label} data-tip={label} aria-pressed={activeTool.kind === kind} onClick={() => labStore.getState().setActiveTool({ kind: activeTool.kind === kind ? "select" : kind })}><Icon size={14} /></button>
          ))}
        </div>
        <span className="toolbar-divider" />
        <div className="canvas-tool-group">
          <button type="button" className="tool-btn" aria-label="Zoom out" data-tip="Zoom out" disabled={percent <= CAMERA_ZOOM.minimumPercent} onClick={() => zoomTo(smallerZoom)}><Minus size={14} /></button>
          <form className="zoom-form" onSubmit={(event) => {
            event.preventDefault();
            const text = (zoomDraft ?? String(percent)).trim().replace(/%$/, "");
            const value = Number(text);
            if (text === "" || !Number.isFinite(value) || value < CAMERA_ZOOM.minimumPercent || value > CAMERA_ZOOM.maximumPercent) {
              setZoomError(`Enter a zoom from ${CAMERA_ZOOM.minimumPercent}% to ${CAMERA_ZOOM.maximumPercent}%.`);
              setZoomDraft(null);
              event.currentTarget.querySelector<HTMLInputElement>("input")?.focus();
              return;
            }
            zoomTo(value);
          }}>
            <input aria-label="Zoom percentage" aria-invalid={zoomError !== null} aria-describedby={zoomError === null ? undefined : "zoom-error"} inputMode="decimal" value={zoomDraft ?? String(Math.round(percent))} onChange={(event) => setZoomDraft(event.currentTarget.value)} onBlur={() => { setZoomDraft(null); setZoomError(null); }} onKeyDown={(event) => {
              if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                event.preventDefault();
                zoomTo(event.key === "ArrowUp" ? largerZoom : smallerZoom);
              }

              if (event.key === "Escape") {
                event.stopPropagation();
                setZoomDraft(null);
                setZoomError(null);
              }
            }} /><span>%</span>
          </form>
          <button type="button" className="tool-btn" aria-label="Zoom in" data-tip="Zoom in" disabled={percent >= CAMERA_ZOOM.maximumPercent} onClick={() => zoomTo(largerZoom)}><Plus size={14} /></button>
          <button type="button" className="tool-btn" aria-label="Fit scene" data-tip="Fit scene" onClick={() => { labStore.getState().fitCamera(); setZoomDraft(null); setZoomError(null); }}><Scan size={14} /></button>
        </div>
      </div>
      {zoomError !== null && <p id="zoom-error" role="alert" className="zoom-error">{zoomError}</p>}
    </div>
  );
});
