import { memo, useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Hand, Minus, MousePointer2, Move, Plus, Scan, Trash2 } from "../icons.js";
import { useStore } from "zustand";
import { FAMILIAR_SIZES, gridStepMeters, lengthText } from "./length-units.js";
import { ObjectMenu } from "./ObjectMenu.js";
import { labStore } from "./store.js";
import { useHoldRepeat } from "./use-hold-repeat.js";
import { LARGEST_SQUARE_METERS, SMALLEST_SQUARE_METERS, squareScale } from "./view-targets.js";

// The ruler's drawing, in the object icons' line weight and pale tint.
function RulerIcon({ size }: { readonly size: number }) {
  return <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden="true" focusable="false"><path d="M3.5 15.5L15.5 3.5L20.5 8.5L8.500 20.5Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" /><path d="M7.3 12L9.500 14.2M10.2 9L12 10.8M13.2 6.2L15.400 8.4" fill="none" stroke="var(--bg-2)" strokeWidth="1.8" strokeLinecap="round" /></svg>;
}

// A pin whose head shows a field arrow: a reading held at one point.
function ProbeIcon({ size }: { readonly size: number }) {
  return <svg viewBox="0 0 24 24" width={size} height={size} fill="currentColor" aria-hidden="true" focusable="false"><path d="M12 22C8.5 17.5 4.5 13.8 4.5 9.5A7.5 7.5 0 0 1 19.5 9.5C19.5 13.8 15.5 17.5 12 22Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /><path d="M9 12.5L14.8 6.7M10.6 6.5H15V10.9" fill="none" stroke="var(--bg-2)" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

const ZOOM_REPEAT_MILLISECONDS = 30;

// Half of one percent, so a scale that glided to the limit counts as there.
const atLimit = (direction: 1 | -1, pixelsPerMeter: number) => direction === 1 ? pixelsPerMeter >= squareScale(SMALLEST_SQUARE_METERS) * 0.995 : pixelsPerMeter <= squareScale(LARGEST_SQUARE_METERS) * 1.005;

// A click is one notch of the wheel; a held button goes on in small shares of a notch that grow to whole ones.
function ZoomButton({ direction }: { readonly direction: 1 | -1 }) {
  const disabled = useStore(labStore, (state) => atLimit(direction, state.pixelsPerMeter));
  const zoom = (notches: number) => labStore.getState().requestCamera({ kind: "zoom", notches: direction * notches });
  const hold = useHoldRepeat((repeat) => {
    zoom(repeat === 0 ? 1 : Math.min(1, 0.15 + repeat / 150));
    return !atLimit(direction, labStore.getState().pixelsPerMeter);
  }, undefined, ZOOM_REPEAT_MILLISECONDS);
  const [label, Icon] = direction === 1 ? ["Zoom in", Plus] as const : ["Zoom out", Minus] as const;
  // The keyboard presses a button without a pointer.
  return <button type="button" className="tool-btn" aria-label={label} data-tip={label} disabled={disabled} {...hold} onClick={(event) => { if (event.detail === 0) zoom(1); }}><Icon size={14} /></button>;
}

// Camera and tool intent live in the editor store; these controls never edit physics.
export const CanvasTools = memo(function CanvasTools() {
  const activeTool = useStore(labStore, (state) => state.activeTool);
  const step = useStore(labStore, (state) => gridStepMeters(state.pixelsPerMeter));
  const sizeRef = useRef<HTMLButtonElement>(null);
  const [menuPlace, setMenuPlace] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const closeMenu = useCallback(() => setMenuPlace(null), []);
  const requestCamera = labStore.getState().requestCamera;
  const tools = [
    { kind: "select", label: "Select objects", Icon: MousePointer2 },
    { kind: "move", label: "Move objects", Icon: Move },
    { kind: "pan", label: "Pan canvas", Icon: Hand },
    { kind: "delete", label: "Delete objects", Icon: Trash2 },
    { kind: "ruler", label: "Ruler", Icon: RulerIcon },
    { kind: "probe", label: "Field probe", Icon: ProbeIcon },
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
          <ZoomButton direction={-1} />
          <button
            ref={sizeRef}
            type="button"
            className="tool-btn grid-size"
            aria-label={`One grid square is ${lengthText(step)}. Choose a size`}
            data-tip="One grid square"
            aria-haspopup="menu"
            aria-expanded={menuPlace !== null}
            onClick={(event) => {
              const { left, bottom } = event.currentTarget.getBoundingClientRect();
              setMenuPlace(menuPlace === null ? { x: left, y: bottom + 6 } : null);
            }}
          >{lengthText(step)}</button>
          <ZoomButton direction={1} />
          <button type="button" className="tool-btn" aria-label="Fit scene" data-tip="Fit scene" onClick={() => requestCamera({ kind: "fit" })}><Scan size={14} /></button>
        </div>
      </div>
      {menuPlace !== null && createPortal(
        <ObjectMenu label="Sizes" x={menuPlace.x} y={menuPlace.y} openerRef={sizeRef} onClose={closeMenu} actions={FAMILIAR_SIZES.map(({ label, stepMeters }) => ({ label, shortcut: lengthText(stepMeters), disabled: false, run: () => requestCamera({ kind: "square", stepMeters }) }))} />,
        // A full-screen lab shows only what is inside it.
        document.fullscreenElement ?? document.body,
      )}
    </div>
  );
});
