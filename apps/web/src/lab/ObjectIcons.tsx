import type { ReactNode } from "react";
import type { BallShape } from "./authoring.js";
import { isRocky } from "./field-art.js";
import type { FieldObjectKind } from "./field-objects.js";
import { cssColor, objectFills } from "./object-style.js";

export type ObjectIconKind = BallShape | "box" | "platform" | "ramp" | "trackSlope" | "trackValley" | "trackHill" | "target" | "pin" | "rope" | "spring" | "rod" | "pulley" | "wheel" | FieldObjectKind | "positron" | "negative-ball";

const DEFAULT_FILL: Record<ObjectIconKind, number> = {
  solidDisk: objectFills.ball, solidSphere: objectFills.ball, hollow: objectFills.ball, box: objectFills.box, platform: objectFills.platform, ramp: objectFills.ramp,
  trackSlope: objectFills.track, trackValley: objectFills.track, trackHill: objectFills.track,
  target: objectFills.target, pin: objectFills.pin, rope: objectFills.rope, spring: objectFills.spring, rod: objectFills.rod, pulley: objectFills.pulley, wheel: objectFills.pulley,
  "charged-ball": objectFills.positive, "negative-ball": objectFills.negative, electron: objectFills.negative, positron: objectFills.positive, proton: objectFills.positive, "alpha-particle": objectFills.alpha, ion: objectFills.ion,
  "electric-region": objectFills.electricRegion, "magnetic-region": objectFills.magneticRegion, planet: objectFills.planet, satellite: objectFills.satellite,
};

// The drawing of one kind of object, for the library, the outline and anywhere else a small picture is needed: one line
// weight and a flat tint in the object's own colour, whatever `color` is.
export function ObjectIcon({ kind, size = 22, color }: { readonly kind: ObjectIconKind; readonly size?: number; readonly color?: number | undefined }) {
  const tint = { fill: "currentColor", fillOpacity: .3 } as const;
  const solid = { fill: "currentColor", stroke: "none" } as const;
  const ends = (x1: number, y1: number, x2: number, y2: number): ReactNode => <><circle cx={x1} cy={y1} r="2.2" {...solid} /><circle cx={x2} cy={y2} r="2.2" {...solid} /></>;
  // A second colour beside the object's own.
  const of = (other: number) => ({ stroke: cssColor(other), color: cssColor(other) });
  // Charge around a ball, as on the canvas.
  const charged = (mark: (x: number, y: number) => string): ReactNode => <><circle cx="12" cy="12" r="6.6" {...tint} /><path d={[[3.6, 3.6], [20.4, 3.6], [3.6, 20.4], [20.4, 20.4]].map(([x = 0, y = 0]) => mark(x, y)).join("")} strokeWidth="1.4" /></>;
  let drawing: ReactNode;

  switch (kind) {
    case "solidDisk": drawing = <><circle cx="12" cy="12" r="9" {...tint} /><path d="M12 12L18.4 5.6" /></>; break;
    case "solidSphere": drawing = <><circle cx="12" cy="12" r="9" {...tint} /><path d="M18.4 5.6A9 9 0 1 1 5.6 18.4A13 13 0 0 0 18.4 5.6Z" fill="currentColor" fillOpacity=".35" stroke="none" /></>; break;
    case "hollow": drawing = <><path d="M12 3A9 9 0 1 0 12 21A9 9 0 1 0 12 3ZM12 7.5A4.5 4.5 0 1 1 12 16.5A4.5 4.5 0 1 1 12 7.5Z" {...tint} fillRule="evenodd" /></>; break;
    case "box": drawing = <rect x="4" y="4" width="16" height="16" rx="1" {...tint} />; break;
    case "platform": drawing = <rect x="2" y="9" width="20" height="6" rx="1" {...tint} />; break;
    case "ramp": drawing = <path d="M2.5 19L21.5 7V19Z" {...tint} />; break;
    case "trackSlope": drawing = <path d="M3 5L10.5 15Q12.3 17.5 15.5 17.5H21.5" strokeWidth="2.6" />; break;
    case "trackValley": drawing = <path d="M3 5L8 13.5Q12 20 16 13.5L21 5" strokeWidth="2.6" />; break;
    case "trackHill": drawing = <path d="M3 19L8 10.5Q12 4 16 10.5L21 19" strokeWidth="2.6" />; break;
    case "target": drawing = <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" {...tint} /><circle cx="12" cy="12" r="1.5" {...solid} /></>; break;
    case "pin": drawing = <><path d="M8.5 3H15.5L14.7 9.5C16.6 10.3 17.5 11.8 17.5 14H6.5C6.5 11.8 7.4 10.3 9.3 9.5Z" {...tint} /><path d="M12 14V21.5" /></>; break;
    case "rope": drawing = <><path d="M3.5 6C6 21 18 21 20.5 6" />{ends(3.5, 5.5, 20.5, 5.5)}</>; break;
    case "spring": drawing = <><path d="M3 12H5L7 6.5L10 17.5L13 6.5L16 17.5L18 12H21" />{ends(2.8, 12, 21.2, 12)}</>; break;
    case "rod": drawing = <><path d="M4.5 19.5L19.5 4.5" strokeWidth="2.6" />{ends(4.2, 19.8, 19.8, 4.2)}</>; break;
    // A pulley has its rope over it; a wheel pinned at its centre with no rope is only the wheel.
    case "pulley": drawing = <><circle cx="12" cy="10" r="5.5" {...tint} /><circle cx="12" cy="10" r="1.4" {...solid} /><path d="M4 21.5V10A8 8 0 0 1 20 10V21.5" /></>; break;
    case "charged-ball": drawing = <>{charged((x, y) => `M${x - 2.2},${y}h4.4M${x},${y - 2.2}v4.4`)}<path d="M12 9V15M9 12H15" /></>; break;
    case "negative-ball": drawing = <>{charged((x, y) => `M${x - 2.2},${y}h4.4`)}<path d="M9 12H15" /></>; break;
    case "electron":
    case "positron": drawing = <><path d="M16.3 3.5A9.5 9.5 0 0 1 14.9 21M7.7 20.5A9.5 9.5 0 0 1 9.1 3" /><circle cx="12" cy="12" r="5" {...tint} /><path d={kind === "electron" ? "M9.8 12H14.2" : "M9.8 12H14.2M12 9.8V14.2"} /></>; break;
    case "proton": drawing = <><circle cx="12" cy="12" r="10" /><circle cx="12" cy="12" r="6.6" {...tint} /><path d="M12 9V15M9 12H15" /></>; break;
    // Two neutrons behind two protons.
    case "alpha-particle": drawing = <><g {...of(objectFills.neutron)}><circle cx="15.1" cy="6.8" r="4.7" {...tint} /><circle cx="8.9" cy="17.2" r="4.7" {...tint} /></g>{[[6.9, 8.9], [17.1, 15.1]].map(([x = 0, y = 0]) => <g key={x}><circle cx={x} cy={y} r="5.1" {...tint} /><path d={`M${x - 2.2},${y}h4.4M${x},${y - 2.2}v4.4`} /></g>)}</>; break;
    case "ion": drawing = <><path d="M14.6 5.4A8.7 8.7 0 1 0 19 10.2" /><circle cx="11" cy="13.5" r="3.6" {...tint} /><g {...of(objectFills.negative)}><circle cx="2.8" cy="10.6" r="2" {...solid} /><circle cx="14.6" cy="21.4" r="2" {...solid} /></g><path d="M20 2V8M17 5H23" /></>; break;
    case "electric-region": drawing = <><rect x="3" y="3" width="18" height="18" rx="1" {...tint} /><path d="M8.5 17V7.5M6 10L8.5 7.2L11 10M15.5 17V7.5M13 10L15.5 7.2L18 10" /></>; break;
    case "magnetic-region": drawing = <><rect x="3" y="3" width="18" height="18" rx="1" {...tint} />{[8, 16].flatMap((x) => [8, 16].map((y) => <circle key={`${x}${y}`} cx={x} cy={y} r="1.5" {...solid} />))}</>; break;
    case "planet": drawing = <><circle cx="12" cy="12" r="9.5" {...tint} />{color === undefined || color === objectFills.planet
      ? <g {...of(objectFills.ground)}><path d="M8.2 9.2C9 7.6 11 7.5 12.5 8L15.5 8.3L18 11.6L16.2 13.5L14.7 17.5L12.6 18.6L11.3 14.3L8.5 12.8Z" fill="currentColor" fillOpacity=".55" strokeWidth="1.2" /><path d="M10.5 5.6L13 3.8L17.5 5.2L19.3 8" strokeWidth="1.2" /></g>
      : isRocky(color) ? <><circle cx="8.6" cy="8.4" r="2.6" strokeWidth="1.2" /><circle cx="15.6" cy="13" r="3.2" strokeWidth="1.2" /><circle cx="8.8" cy="16.4" r="1.6" strokeWidth="1.2" /></>
      : <path d="M3.6 7.8Q12 10.8 20.4 7.8M2.6 12.8Q12 16 21.4 12.8M5 18.2Q12 20.2 19 18.2" strokeWidth="1.2" />}</>; break;
    case "satellite": drawing = <g transform="rotate(-24 12 12.5)" strokeWidth="1.3"><g {...of(objectFills.wing)}><path d="M.5 10H7V15.5H.5ZM17 10H23.5V15.5H17Z" {...tint} /><path d="M3.75 10V15.5M20.25 10V15.5M7 12.75H8.8M15.2 12.75H17" strokeWidth="1" /></g><rect x="8.8" y="9" width="6.4" height="7.5" rx=".6" fill="currentColor" fillOpacity=".45" /><path d="M12 9V7M8.7 4.5Q12 9 15.3 4.5Z" /></g>; break;
    case "wheel": drawing = <><circle cx="12" cy="12" r="9" {...tint} /><path d="M12 3V21M4.2 7.5L19.8 16.5M4.2 16.5L19.8 7.5" /></>; break;
  }

  return <svg className="object-icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ color: cssColor(color ?? DEFAULT_FILL[kind]) }} aria-hidden="true" focusable="false">{drawing}</svg>;
}
