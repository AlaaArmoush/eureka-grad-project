import type { KeyboardEvent, PointerEvent } from "react";

export interface EnergyPanelSize {
  // Kept while folded, so opening restores it.
  readonly widthPixels: number;
  readonly open: boolean;
}

const NARROWEST_PIXELS = 180;
const WIDEST_PIXELS = 640;
// Dragged narrower than this, the panel folds away.
const FOLD_PIXELS = 100;

// The divider between the swing graph and its energy bars: drag it to size the bars, all the way right to fold them
// away, and back to bring them back. Double-click or Enter folds and unfolds; the arrow keys size.
export function EnergyDivider({ size, onChange }: { size: EnergyPanelSize; onChange(size: EnergyPanelSize): void }) {
  function setWidth(widthPixels: number): void {
    onChange(widthPixels < FOLD_PIXELS ? { ...size, open: false } : { widthPixels: Math.min(WIDEST_PIXELS, Math.max(NARROWEST_PIXELS, widthPixels)), open: true });
  }

  function drag(event: PointerEvent<HTMLDivElement>): void {
    const panel = event.currentTarget.parentElement;

    if (panel === null || !event.currentTarget.hasPointerCapture(event.pointerId)) {
      return;
    }

    const bounds = panel.getBoundingClientRect();
    // The graph keeps at least two fifths of the space.
    setWidth(Math.min(bounds.right - event.clientX, bounds.width * 0.6));
  }

  function handleKey(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === "Enter") {
      onChange({ ...size, open: !size.open });
    } else if (event.key === "ArrowLeft") {
      setWidth(size.open ? size.widthPixels + 20 : size.widthPixels);
    } else if (event.key === "ArrowRight" && size.open) {
      setWidth(size.widthPixels <= NARROWEST_PIXELS ? 0 : size.widthPixels - 20);
    } else {
      return;
    }

    event.preventDefault();
  }

  return (
    <div
      className="energy-divider"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="Resize the energy bars"
      aria-valuemin={0}
      aria-valuemax={WIDEST_PIXELS}
      aria-valuenow={size.open ? Math.round(size.widthPixels) : 0}
      data-tip="Drag to resize. Double-click to hide or show the energy bars."
      onPointerDown={(event) => {
        if (event.button === 0) {
          event.currentTarget.setPointerCapture(event.pointerId);
        }
      }}
      onPointerMove={drag}
      onDoubleClick={() => onChange({ ...size, open: !size.open })}
      onKeyDown={handleKey}
    />
  );
}
