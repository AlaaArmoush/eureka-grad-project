import type { ReactNode } from "react";
import type { BallShape } from "./authoring.js";
import type { FieldObjectKind } from "./field-objects.js";
import { cssColor, objectFills } from "./object-style.js";

export type ObjectIconKind = BallShape | "box" | "platform" | "ramp" | "trackSlope" | "trackValley" | "trackHill" | "target" | "pin" | "rope" | "spring" | "rod" | "pulley" | "wheel" | FieldObjectKind | "negative-ball";

const DEFAULT_FILL: Record<ObjectIconKind, number> = {
  solidDisk: objectFills.ball, solidSphere: objectFills.ball, hollow: objectFills.ball, box: objectFills.box, platform: objectFills.platform, ramp: objectFills.ramp,
  trackSlope: objectFills.track, trackValley: objectFills.track, trackHill: objectFills.track,
  target: objectFills.target, pin: objectFills.pin, rope: objectFills.rope, spring: objectFills.spring, rod: objectFills.rod, pulley: objectFills.pulley, wheel: objectFills.pulley,
  "charged-ball": objectFills.positive, "negative-ball": objectFills.negative, electron: objectFills.negative, proton: objectFills.positive, "alpha-particle": objectFills.alpha, ion: objectFills.ion,
  "electric-region": objectFills.electricRegion, "magnetic-region": objectFills.magneticRegion, planet: objectFills.ground, satellite: objectFills.satellite,
};

// The drawing of one kind of object, for the library, the outline and anywhere else a small picture is needed: one line
// weight and a flat tint in the object's own colour, whatever `color` is.
export function ObjectIcon({ kind, size = 22, color }: { readonly kind: ObjectIconKind; readonly size?: number; readonly color?: number | undefined }) {
  const tint = { fill: "currentColor", fillOpacity: .3 } as const;
  const solid = { fill: "currentColor", stroke: "none" } as const;
  const ends = (x1: number, y1: number, x2: number, y2: number): ReactNode => <><circle cx={x1} cy={y1} r="2.2" {...solid} /><circle cx={x2} cy={y2} r="2.2" {...solid} /></>;
  // A particle's ringed dot with its sign.
  const particle = (sign: ReactNode): ReactNode => <><circle cx="12" cy="12" r="9.5" /><circle cx="12" cy="12" r="6" {...tint} />{sign}</>;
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
    case "charged-ball": drawing = <><circle cx="12" cy="12" r="9" {...tint} /><path d="M12 8V16M8 12H16" /></>; break;
    case "negative-ball": drawing = <><circle cx="12" cy="12" r="9" {...tint} /><path d="M8 12H16" /></>; break;
    case "electron": drawing = particle(<path d="M9.5 12H14.5" />); break;
    case "proton": drawing = particle(<path d="M12 9.5V14.5M9.5 12H14.5" />); break;
    // Two protons and two neutrons.
    case "alpha-particle": drawing = <><circle cx="8.6" cy="8.6" r="4.4" {...tint} /><circle cx="15.4" cy="15.4" r="4.4" {...tint} /><circle cx="15.4" cy="8.6" r="4.4" /><circle cx="8.6" cy="15.4" r="4.4" /></>; break;
    case "ion": drawing = <><circle cx="10.5" cy="13.5" r="7.5" {...tint} /><path d="M19.5 2.5V8.5M16.5 5.5H22.5" /></>; break;
    case "electric-region": drawing = <><rect x="3" y="3" width="18" height="18" rx="1" {...tint} /><path d="M8.5 17V7.5M6 10L8.5 7.2L11 10M15.5 17V7.5M13 10L15.5 7.2L18 10" /></>; break;
    case "magnetic-region": drawing = <><rect x="3" y="3" width="18" height="18" rx="1" {...tint} />{[8, 16].flatMap((x) => [8, 16].map((y) => <circle key={`${x}${y}`} cx={x} cy={y} r="1.5" {...solid} />))}</>; break;
    case "planet": drawing = <><circle cx="12" cy="12" r="9" {...tint} /><path d="M4 8.300Q12 11.3 20 8.300M4 15.700Q12 18.7 20 15.7" /></>; break;
    case "satellite": drawing = <><rect x="9" y="9" width="6" height="6" rx="1" {...tint} /><path d="M9 12H7.500M15 12H16.5" /><rect x="1.8" y="9" width="5.7" height="6" /><rect x="16.5" y="9" width="5.7" height="6" /></>; break;
    case "wheel": drawing = <><circle cx="12" cy="12" r="9" {...tint} /><path d="M12 3V21M4.2 7.5L19.8 16.5M4.2 16.5L19.8 7.5" /></>; break;
  }

  return <svg className="object-icon" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ color: cssColor(color ?? DEFAULT_FILL[kind]) }} aria-hidden="true" focusable="false">{drawing}</svg>;
}
