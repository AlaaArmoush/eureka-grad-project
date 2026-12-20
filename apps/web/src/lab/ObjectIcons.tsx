import type { ReactNode } from "react";
import { cssColor, crescentPoints, derivePigment, ellipsePoints, lensPoints, objectFills, shadeHatch } from "./object-style.js";
import type { BallShape } from "./authoring.js";

export type ObjectIconKind = BallShape | "box" | "platform" | "ramp" | "target" | "pin" | "rope" | "spring" | "rod" | "pulley" | "wheel";

const INK = "var(--object-ink, #2f4249)";
const PAPER = "#fff3d7";
const DEFAULT_FILL: Record<ObjectIconKind, number> = {
  solidDisk: objectFills.ball, solidSphere: 0x1fa79a, hollow: 0x8a63d2, box: 0xd9478f, platform: objectFills.platform, ramp: objectFills.ramp,
  target: objectFills.target, pin: objectFills.pin, rope: objectFills.rope, spring: objectFills.spring, rod: objectFills.rod, pulley: objectFills.pulley, wheel: objectFills.pulley,
};

const points = (flat: readonly number[]): string => flat.map((value) => value.toFixed(2)).join(" ");

function segments(flat: readonly number[]): string {
  let path = "";

  for (let index = 0; index < flat.length; index += 4) {
    path += `M${flat[index]?.toFixed(2)} ${flat[index + 1]?.toFixed(2)}L${flat[index + 2]?.toFixed(2)} ${flat[index + 3]?.toFixed(2)}`;
  }
  return path;
}

// The ink-and-wash drawing of one kind of object, for the library, the outline and anywhere else a small picture is needed.
// It is drawn from the same shapes and colours as the canvas; `color` is the object's own colour, whatever it is.
export function ObjectIcon({ kind, size = 24, color }: { readonly kind: ObjectIconKind; readonly size?: number; readonly color?: number | undefined }) {
  const fill = color ?? DEFAULT_FILL[kind];
  const pigment = derivePigment(fill);
  const base = cssColor(fill);
  const weight = size < 20 ? 3.2 : 2;
  const line = { fill: "none", stroke: INK, strokeWidth: weight, strokeLinecap: "round", strokeLinejoin: "round" } as const;
  const wash = (shape: (opacity: number, offset: number) => ReactNode, offset = 1.5): ReactNode => <>{shape(.55, 0)}{shape(.95, offset)}</>;
  let drawing: ReactNode;

  if (kind === "solidDisk" || kind === "solidSphere" || kind === "hollow") {
    const r = 16.5;
    const ball = (
      <>
        {kind === "hollow" ? (
          <>
            <circle r={r * .78} fill="none" stroke={base} strokeWidth={r * .44} opacity=".95" />
            <circle r={r * .56} {...line} strokeWidth={weight} />
            <circle r={r} {...line} />
            <path d={`M${r * .56} 0H${r}`} {...line} strokeWidth={weight * 1.8} strokeLinecap="butt" transform="rotate(-35)" />
          </>
        ) : (
          <>
            {wash((opacity, offset) => offset === 0 ? <circle r={r} fill={base} opacity={opacity} /> : <polygon points={points(lensPoints(r, 1.4, 1.4))} fill={base} opacity={opacity} />)}
            {kind === "solidSphere" ? (
              <>
                <polygon points={points(crescentPoints(r, -5, -5))} fill={cssColor(pigment.shade)} opacity=".5" />
                <polygon points={points(ellipsePoints(-5, -5.5, 6.6, 4.1, -.7))} fill={cssColor(pigment.light)} opacity=".7" />
                <circle r={r} {...line} />
                <g transform="rotate(-35)">
                  <polyline points={points(ellipsePoints(0, 0, r * .97, r * .36, 0, 0, Math.PI))} {...line} />
                  <circle cx={r * .48} cy={r * .31} r={weight * .8} fill={INK} />
                </g>
              </>
            ) : (
              <>
                <path d={segments(shadeHatch(r, 6, .4))} fill="none" stroke={cssColor(pigment.shade)} strokeWidth="1.4" opacity=".5" strokeLinecap="round" />
                <circle r={r} {...line} />
                <path d={`M0 0L${r * .8} 0`} {...line} transform="rotate(-35)" />
                <circle r={weight * .8} fill={INK} />
              </>
            )}
          </>
        )}
      </>
    );
    drawing = <g transform="translate(24 24)">{ball}</g>;
  } else if (kind === "box") {
    drawing = (
      <g transform="translate(24 24)">
        {wash((opacity, offset) => <rect x={-14 + offset} y={-14 + offset} width={28 - offset} height={28 - offset} fill={base} opacity={opacity} />)}
        <rect x="-14" y="-14" width="28" height="8" fill={cssColor(pigment.light)} opacity=".4" />
        <rect x="-14" y="-14" width="28" height="28" rx="1.5" {...line} />
      </g>
    );
  } else if (kind === "platform") {
    drawing = (
      <g transform="translate(24 24)">
        {wash((opacity, offset) => <rect x={-20.5 + offset} y={-6.5 + offset} width={41 - offset} height={13 - offset} fill={base} opacity={opacity} />)}
        <rect x="-20.5" y="-6.5" width="41" height="13" rx="1.5" {...line} />
      </g>
    );
  } else if (kind === "ramp") {
    drawing = (
      <>
        <path d="M6 39L39.4 20.2V39Z" fill={base} opacity=".22" />
        <path d="M3 39H45" {...line} />
        <g transform="translate(20.9 25.6) rotate(-27)">
          {wash((opacity, offset) => <rect x={-18.5 + offset} y={-4 + offset} width={37 - offset} height={8 - offset} fill={base} opacity={opacity} />, 1.2)}
          <rect x="-18.5" y="-4" width="37" height="8" rx="1.5" {...line} />
        </g>
        <path d="M19 39A13 13 0 0 0 17.4 33.1" {...line} strokeWidth={weight * .7} opacity=".75" />
      </>
    );
  } else if (kind === "target") {
    drawing = (
      <g transform="translate(24 24)">
        <circle r="15.5" fill={base} opacity=".4" />
        <circle r="9.6" fill={base} opacity=".5" />
        <circle r="15.5" {...line} />
        <circle r="9.6" {...line} strokeWidth={weight * .8} />
        <path d="M0-15.5V-21M0 15.5V21M-15.5 0H-21M15.5 0H21" {...line} />
        <circle r={weight * .8} fill={INK} />
      </g>
    );
  } else if (kind === "pin") {
    drawing = (
      <>
        <path d="M9 8H39M13 8l-3-4M21 8l-3-4M29 8l-3-4M37 8l-3-4" {...line} strokeWidth={weight * .8} />
        <path d="M24 16L33 38" {...line} />
        <circle cx="24" cy="16" r="7" fill={base} opacity=".9" stroke={INK} strokeWidth={weight} />
        <circle cx="24" cy="16" r="3.2" fill={PAPER} stroke={INK} strokeWidth={weight * .6} />
      </>
    );
  } else if (kind === "rope") {
    drawing = (
      <>
        <path d="M8 13Q24 46 40 13" fill="none" stroke={INK} strokeWidth={weight * 2.9} strokeLinecap="round" />
        <path d="M8 13Q24 46 40 13" fill="none" stroke={base} strokeWidth="3.6" strokeLinecap="round" />
      </>
    );
  } else if (kind === "spring") {
    const zigzag = [[4, 24], [10, 24], [14, 14], [19, 34], [24, 14], [29, 34], [34, 14], [38, 24], [44, 24]];
    const polyline = (offset: number) => zigzag.map(([x, y]) => `${(x ?? 0) - offset},${(y ?? 0) + offset}`).join(" ");
    drawing = (
      <>
        <polyline points={polyline(1.3)} fill="none" stroke={base} strokeWidth={weight * 2.6} opacity=".6" strokeLinecap="round" strokeLinejoin="round" />
        <polyline points={polyline(0)} {...line} />
      </>
    );
  } else if (kind === "rod") {
    drawing = (
      <>
        <path d="M10 36L38 12" fill="none" stroke={INK} strokeWidth={weight * 5} strokeLinecap="round" />
        <path d="M9.3 36.7L37.3 12.7" fill="none" stroke={base} strokeWidth={weight * 3.4} strokeLinecap="round" />
        <circle cx="10" cy="36" r="2.4" fill={PAPER} stroke={INK} strokeWidth={weight * .6} />
        <circle cx="38" cy="12" r="2.4" fill={PAPER} stroke={INK} strokeWidth={weight * .6} />
      </>
    );
  } else {
    // A pulley has its rope over it; a wheel pinned at its centre with no rope is only the wheel.
    const roped = kind === "pulley";
    const r = roped ? 11.5 : 16;
    const spoke = r * .74;
    drawing = (
      <>
        <g transform={`translate(24 ${roped ? 19 : 24})`}>
          {wash((opacity, offset) => offset === 0 ? <circle r={r} fill={base} opacity={opacity} /> : <polygon points={points(lensPoints(r, 1.2, 1.2))} fill={base} opacity={opacity} />)}
          <circle r={r} {...line} />
          <path d={`M${-spoke} 0H${spoke}M${-spoke / 2}${-spoke * .87}L${spoke / 2} ${spoke * .87}M${-spoke / 2} ${spoke * .87}L${spoke / 2}${-spoke * .87}`} {...line} strokeWidth={weight * .7} />
          <circle r={r * .26} fill={PAPER} stroke={INK} strokeWidth={weight * .7} />
        </g>
        {roped && (
          <>
            <path d="M12.5 45V19A11.5 11.5 0 0 1 35.5 19V45" fill="none" stroke={INK} strokeWidth={weight * 2.2} strokeLinecap="round" />
            <path d="M12.5 45V19A11.5 11.5 0 0 1 35.5 19V45" fill="none" stroke={cssColor(objectFills.rope)} strokeWidth="2.4" strokeLinecap="round" />
          </>
        )}
      </>
    );
  }

  return <svg className="object-icon" viewBox="0 0 48 48" width={size} height={size} aria-hidden="true" focusable="false">{drawing}</svg>;
}
