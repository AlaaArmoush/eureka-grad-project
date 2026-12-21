import { ChevronDown } from "lucide-react";
import { useState, type PointerEvent } from "react";

const SWATCHES = [
  { name: "Orange", color: "#f36b3f" },
  { name: "Amber", color: "#e0a21a" },
  { name: "Green", color: "#66bd7d" },
  { name: "Teal", color: "#1fa79a" },
  { name: "Blue", color: "#4777b8" },
  { name: "Violet", color: "#8a63d2" },
  { name: "Pink", color: "#d9478f" },
  { name: "Slate", color: "#4b5563" },
];

type Hsv = readonly [hue: number, saturation: number, value: number];

function hexToHsv(text: string): Hsv {
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((start) => parseInt(text.slice(start, start + 2), 16) / 255);
  const high = Math.max(red, green, blue);
  const spread = high - Math.min(red, green, blue);
  const hue = spread === 0 ? 0 : (high === red ? (green - blue) / spread + (green < blue ? 6 : 0) : high === green ? (blue - red) / spread + 2 : (red - green) / spread + 4) * 60;
  return [hue, high === 0 ? 0 : spread / high, high];
}

function hsvToHex([hue, saturation, value]: Hsv): string {
  const part = (step: number) => {
    const k = (step + hue / 60) % 6;
    return Math.round((value - value * saturation * Math.max(0, Math.min(k, 4 - k, 1))) * 255).toString(16).padStart(2, "0");
  };
  return `#${part(5)}${part(3)}${part(1)}`;
}

// Swatches for common colours, "original" for the lab's own, and a saturation/brightness square with a hue bar for any other.
export function ColorField({ color, original, onChange }: { color: string | undefined; original: string; onChange(color: string | undefined): void }) {
  const [open, setOpen] = useState(false);
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(color ?? original));
  const [hexText, setHexText] = useState(color ?? original);
  const shown = hsvToHex(hsv);

  function pick(next: Hsv, commit: boolean): void {
    setHsv(next);
    setHexText(hsvToHex(next));

    if (commit) {
      onChange(hsvToHex(next));
    }
  }

  function dragSquare(event: PointerEvent<HTMLDivElement>, commit: boolean): void {
    const box = event.currentTarget.getBoundingClientRect();
    pick([hsv[0], Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)), Math.min(1, Math.max(0, 1 - (event.clientY - box.top) / box.height))], commit);
  }

  return (
    <fieldset className="property-group color-field">
      <legend>Colour</legend>
      <div className="color-swatches">
        <button type="button" className="color-swatch" style={{ background: original }} aria-label="Original colour" aria-pressed={color === undefined} data-tip="Original colour" onClick={() => { onChange(undefined); setHexText(original); setHsv(hexToHsv(original)); }} />
        {SWATCHES.filter((swatch) => swatch.color !== original).map((swatch) => (
          <button key={swatch.color} type="button" className="color-swatch" style={{ background: swatch.color }} aria-label={swatch.name} aria-pressed={color === swatch.color} data-tip={swatch.name} onClick={() => { onChange(swatch.color); setHexText(swatch.color); setHsv(hexToHsv(swatch.color)); }} />
        ))}
      </div>
      <button type="button" className="color-more" aria-expanded={open} onClick={() => setOpen(!open)}>
        <i className="color-swatch is-custom" aria-hidden="true" />
        Any colour
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open && (
        <div className="color-picker">
          <div
            className="color-square"
            style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, hsl(${hsv[0]} 100% 50%))` }}
            onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); dragSquare(event, false); }}
            onPointerMove={(event) => { if (event.buttons === 1) dragSquare(event, false); }}
            onPointerUp={(event) => dragSquare(event, true)}
          >
            <span className="color-square-dot" style={{ left: `${hsv[1] * 100}%`, top: `${(1 - hsv[2]) * 100}%`, background: shown }} />
          </div>
          <input className="color-hue" type="range" min={0} max={359} value={Math.round(hsv[0])} aria-label="Hue" onChange={(event) => pick([Number(event.target.value), hsv[1], hsv[2]], false)} onPointerUp={() => onChange(shown)} onKeyUp={() => onChange(shown)} />
          <input
            className="color-hex"
            type="text"
            value={hexText}
            maxLength={7}
            spellCheck={false}
            aria-label="Colour code"
            onChange={(event) => {
              setHexText(event.target.value);

              if (/^#[0-9a-f]{6}$/i.test(event.target.value)) {
                setHsv(hexToHsv(event.target.value));
                onChange(event.target.value.toLowerCase());
              }
            }}
          />
        </div>
      )}
    </fieldset>
  );
}
