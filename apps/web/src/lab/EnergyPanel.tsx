import { useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { useStore } from "zustand";
import type { Snapshot } from "@eureka/contracts";
import { formatJoules, fromZero, lossReadings, totalJoules, workReadings, type EnergyChannelId, type EnergyChannels, type EnergyReading, type EnergySample, type EnergyZeros } from "./energy-readings.js";
import { measureText, positionText, positionUnit, powerText, type GridFrame } from "./length-units.js";
import { objectName } from "./lab-messages.js";
import { niceCeiling } from "./graph-axis.js";
import { labStore } from "./store.js";
import { timeText, timeUnitFor } from "./timescale.js";
import { useTimeline } from "./Timeline.js";
import { useElementSize } from "./useElementSize.js";

// Room for the axis names and numbers, in pixels.
const MARGIN = { left: 64, right: 20, top: 14, bottom: 44 };
// 10 s of an everyday scene.
const SHORTEST_SPAN_TICKS = 600;
// The empty graph's value axis.
const EMPTY_AXIS = { min: 0, max: 4, step: 1 };

interface Channel {
  readonly id: EnergyChannelId;
  readonly name: string;
  readonly label: ReactNode;
  readonly read: (channels: EnergyChannels) => number | undefined;
}

const CHANNELS: readonly Channel[] = [
  { id: "kinetic", name: "Kinetic", label: "K", read: ({ kinetic }) => kinetic },
  { id: "gravitational", name: "Gravity", label: <>U<sub>g</sub></>, read: ({ gravitational }) => gravitational },
  { id: "spring", name: "Spring", label: <>U<sub>s</sub></>, read: ({ spring }) => spring },
  { id: "electric", name: "Electric", label: <>U<sub>e</sub></>, read: ({ electric }) => electric },
  { id: "thermal", name: "Thermal", label: "Thermal", read: ({ thermal }) => thermal },
  { id: "work", name: "Work in", label: "Work in", read: ({ work }) => work },
  { id: "total", name: "Total", label: "Total", read: totalJoules },
];

const GRAVITY_TIP = "Gravitational energy, Ug = mgh, with h from y = 0, or from the lowest point if the body went lower";
const PLANET_TIP = "Gravitational energy, Ug = −GMm/r for a planet, counted from infinitely far away, so below zero. Uniform gravity adds mgh.";

function breakdown(readings: readonly EnergyReading[], none: string, hasFields: boolean): string {
  const parts = readings.filter(({ joules }) => joules !== 0).map(({ label, joules }) => `${label} ${formatJoules(joules, hasFields)} J`);
  return parts.length === 0 ? none : parts.join(", ");
}

function tipOf(id: EnergyChannelId, snapshot: Snapshot, body: boolean, planet: boolean, electric: boolean, spring: boolean, restLevel: number, grid: GridFrame): string {
  const { hasFields } = grid;

  switch (id) {
    case "kinetic": return body ? "Kinetic energy, K = ½mv² + ½Iω²" : "Kinetic energy, K = ½mv² + ½Iω² of every moving body";
    case "gravitational": return planet ? PLANET_TIP : !body ? GRAVITY_TIP : `Gravitational energy, Ug = mgh, with h from ${restLevel === 0 ? "the origin" : `y = ${positionText(restLevel, "y", grid)} ${positionUnit(restLevel, "y", grid).symbol}, the lowest it can hang or lie here`}`;
    case "spring": return `Spring energy, Us = ½kx² ${body ? "for each spring attached to it" : "over every spring"}, with x the stretch from its natural length`;
    case "electric": return body ? "Electric energy, Ue = kq₁q₂/r with each other charge; two moving charges share it equally" : "Electric energy, Ue = kq₁q₂/r over pairs of charges, below zero when they attract";
    case "thermal": return `Energy turned into heat: ${breakdown(lossReadings(snapshot), "none yet", hasFields)}`;
    case "work": return `Energy put in from outside: ${breakdown(workReadings(snapshot), "none", hasFields)}`;
    case "total": return `Total energy, K + Ug${spring ? " + Us" : ""}${electric ? " + Ue" : ""}${body ? "" : " + Thermal"}`;
  }
}

// Whole units that cover every value, from zero or from the lowest negative, with about four steps.
function axisOf(values: readonly number[], hasFields: boolean): { min: number; max: number; step: number } {
  const high = Math.max(0, ...values);
  const low = Math.min(0, ...values);

  if (hasFields ? high === low : high - low < 1e-9) {
    return EMPTY_AXIS;
  }

  const step = niceCeiling((high - low) / 4);
  return { min: -Math.ceil(-low / step - 1e-9) * step, max: Math.ceil(high / step - 1e-9) * step, step };
}

// A faint exchange between two kinds of energy for the empty graph, as fractions of the plot's width and height.
const GHOST_CURVES = [1, -1].map((sign) => Array.from({ length: 49 }, (_, index) => ({ across: index / 48, up: 0.5 + sign * 0.3 * Math.cos(2 * Math.PI * 1.5 * index / 48) })));

interface PastEnergy {
  readonly sample: EnergySample;
  readonly channels: EnergyChannels;
}

// Writes each energy's line, adding only the new points while the axes stay as they are: a long run has thousands.
function createLineWriter() {
  const written = new Map<EnergyChannelId, { readonly axes: string; readonly count: number; readonly last: EnergySample | undefined; readonly line: string }>();

  return (id: EnergyChannelId, axes: string, past: readonly PastEnergy[], pointOf: (at: PastEnergy) => string): string => {
    const before = written.get(id);
    const goesOn = before !== undefined && before.axes === axes && past[before.count - 1]?.sample === before.last;
    let line = goesOn ? before.line : "";

    for (let index = goesOn ? before.count : 0; index < past.length; index += 1) {
      line += `${index === 0 ? "M" : "L"}${pointOf(past[index] as PastEnergy)}`;
    }

    written.set(id, { axes, count: past.length, last: past.at(-1)?.sample, line });
    return line;
  };
}

// The timeline laid over the graph: a press or a drag takes the run to that moment, as on the ruler. The run after the moment shown
// stays, fainter. It has its own updates, so moving along the run does not draw the lines again.
function GraphTimeline({ left, top, width, height, secondsPerPixel }: { readonly left: number; readonly top: number; readonly width: number; readonly height: number; readonly secondsPerPixel: number }) {
  const { shown, position, lastTick, tickSeconds, off, slide, trackShift, keys, settle } = useTimeline();
  const timescale = useStore(labStore, (state) => state.timescaleSeconds);
  const [hoverTick, setHoverTick] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const toX = (tick: number): number => Math.min(width, tick * tickSeconds / secondsPerPixel);
  const tickAt = (event: PointerEvent<HTMLElement>): number => Math.round((event.clientX - event.currentTarget.getBoundingClientRect().left) * secondsPerPixel / tickSeconds);
  const drop = () => {
    setDragging(false);
    settle();
  };

  return (
    <div className="graph-timeline" style={{ left, top, width, height }} role="slider" aria-label="Moment on the graph" aria-valuemin={0} aria-valuemax={lastTick} aria-valuenow={shown} aria-valuetext={timeText(shown * tickSeconds, timescale)} aria-disabled={off}
      tabIndex={off ? -1 : 0}
      onKeyDown={off ? undefined : keys}
      onKeyUp={off ? undefined : settle}
      onBlur={settle}
      onPointerDown={(event) => {
        if (off || event.button !== 0) {
          return;
        }

        event.currentTarget.setPointerCapture(event.pointerId);
        trackShift(event.shiftKey);
        setDragging(true);
        slide(tickAt(event));
      }}
      onPointerMove={off ? undefined : (event) => {
        trackShift(event.shiftKey);
        setHoverTick(Math.max(0, Math.min(lastTick, tickAt(event))));

        if (dragging) {
          slide(tickAt(event));
        }
      }}
      onPointerUp={drop}
      onPointerCancel={drop}
      onPointerLeave={() => setHoverTick(null)}
    >
      <i className="graph-later" style={{ left: toX(position), width: Math.max(0, toX(lastTick) - toX(position)) }} />
      {hoverTick !== null && !off && <i className="graph-guide" style={{ left: toX(hoverTick) }}><span className="ruler-bubble">{timeText(hoverTick * tickSeconds, timescale, 2)}</span></i>}
      <i className="graph-playhead" style={{ left: toX(position) }} />
    </div>
  );
}

// Energy against time for the run, beside the energy now as vertical bars, for the selected body or, with none, the whole scene. The
// same layout shows before the run, with empty axes and bars.
export function EnergyPanel({ snapshot, now: reading, history: samples, zeros, tickSeconds: runTickSeconds, hasSprings, bodyId, swatch }: {
  snapshot: Snapshot;
  now: EnergySample;
  history: readonly EnergySample[];
  readonly zeros: EnergyZeros;
  readonly tickSeconds: number;
  readonly hasSprings: boolean;
  // The selected body; undefined means the whole scene.
  bodyId: string | undefined;
  readonly swatch: string | undefined;
}) {
  const { ref: frameRef, size } = useElementSize<HTMLDivElement>();
  const timescale = useStore(labStore, (state) => state.timescaleSeconds);
  const grid = useStore(labStore, (state) => state.grid);
  const { hasFields } = grid;
  // Back at the start of a run its graph stays.
  const lastSeconds = Math.max(reading.timeSeconds, samples.at(-1)?.timeSeconds ?? 0);
  const waiting = lastSeconds === 0;
  const timeUnit = timeUnitFor(lastSeconds, timescale);
  const [lineOf] = useState(createLineWriter);
  const past = waiting ? [] : samples.flatMap((sample): PastEnergy[] => { const channels = fromZero(sample, zeros, bodyId); return channels === undefined ? [] : [{ sample, channels }]; });
  const current = waiting ? undefined : fromZero(reading, zeros, bodyId);
  const worked = past.some(({ channels }) => (channels.work ?? 0) !== 0) || (current?.work ?? 0) !== 0;
  const electric = [...reading.bodies.values()].some((channels) => channels.electric !== undefined);
  const planet = [...reading.bodies.values()].some((channels) => channels.planet !== undefined);
  // A scene with fields leaves out the springs it does not have.
  const spring = hasSprings || !hasFields;
  const shown = CHANNELS.filter(({ id }) => id === "electric" ? electric : id === "spring" ? spring : bodyId === undefined ? id !== "work" || worked || hasFields : id !== "thermal" && id !== "work");

  const hidden = useStore(labStore, (state) => state.hiddenEnergies);
  const toggleEnergy = useStore(labStore, (state) => state.toggleEnergy);
  // With everything here switched off, as after selecting another body, all of them show again.
  const visible = shown.some(({ id }) => !hidden.includes(id)) ? shown.filter(({ id }) => !hidden.includes(id)) : shown;
  const axis = axisOf([...past.map(({ channels }) => channels), ...(current === undefined ? [] : [current])].flatMap((channels) => visible.map(({ read }) => read(channels) ?? 0)), hasFields);
  const range = axis.max - axis.min;
  const tickSeconds = waiting ? timescale / 60 : runTickSeconds;
  // The time axis, in the chosen unit.
  const span = niceCeiling(Math.max(SHORTEST_SPAN_TICKS * tickSeconds, lastSeconds) / timeUnit.seconds);
  const plotWidth = Math.max(0, size.width - MARGIN.left - MARGIN.right);
  const plotHeight = Math.max(0, size.height - MARGIN.top - MARGIN.bottom);
  const toX = (seconds: number): number => MARGIN.left + seconds / timeUnit.seconds / span * plotWidth;
  const toY = (joules: number): number => MARGIN.top + (axis.max - joules) / range * plotHeight;
  const valueTicks = Array.from({ length: Math.round(range / axis.step) + 1 }, (_, index) => axis.min + index * axis.step);
  // In a scene with fields the axis title carries the power of ten of tiny and huge values.
  const largest = Math.max(-axis.min, axis.max);
  const power = hasFields && (largest < 1e-3 || largest >= 1e5) ? 10 ** Math.floor(Math.log10(largest)) : 1;
  const valueDecimals = Math.max(0, -Math.floor(Math.log10(axis.step / power) + 1e-9));
  const timeStep = niceCeiling(span / 10);
  const timeTicks = Array.from({ length: Math.floor(span / timeStep + 1e-9) + 1 }, (_, index) => Number((index * timeStep).toPrecision(12)));
  // Everything a point's place depends on besides its sample.
  const axes = [bodyId, size.width, size.height, timeUnit.symbol, span, axis.min, axis.max, ...(bodyId === undefined ? [...zeros.lowest].filter(([, joules]) => joules < 0).flat() : [zeros.restLevels.get(bodyId)])].join(" ");
  // Where lines lie on each other, the first in the row of bars is seen, and Total over all.
  const lines = [...visible.filter(({ id }) => id !== "total").reverse(), ...visible.filter(({ id }) => id === "total")];

  return (
    <div className="energy-tab">
      <header className="readouts-head">
        <div>
          {swatch !== undefined && <span className="readouts-swatch" style={{ background: swatch }} aria-hidden="true" />}
          <strong>{bodyId === undefined ? "Scene" : objectName(bodyId)}</strong>
        </div>
        <div className="readouts-clock">
          <span>Time <b>{waiting ? "—" : measureText(reading.timeSeconds / timeUnit.seconds, 2, hasFields)}</b> {timeUnit.symbol}</span>
        </div>
      </header>
      <div ref={frameRef} className="energy-plot">
        <svg width={size.width} height={size.height} role="img" aria-label={waiting ? "Energy against time. Waiting for the run." : "Energy against time"}>
          {valueTicks.map((joules) => (
            <g key={joules}>
              <line className={Math.abs(joules) < axis.step / 2 ? "swing-equilibrium" : "swing-grid"} x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={toY(joules)} y2={toY(joules)} />
              {(!waiting || joules === 0) && <text className="swing-tick" x={MARGIN.left - 8} y={toY(joules)} textAnchor="end" dominantBaseline="central">{formatJoules(joules / power, false, valueDecimals).replace(/^−?0(\.0+)?$/, "0")}</text>}
            </g>
          ))}
          {timeTicks.map((time) => (
            <text key={time} className="swing-tick" x={toX(time * timeUnit.seconds)} y={size.height - 28} textAnchor="middle">{time}</text>
          ))}
          <text className="swing-axis" x={MARGIN.left + plotWidth / 2} y={size.height - 8} textAnchor="middle">Time t ({timeUnit.symbol})</text>
          <text className="swing-axis" transform={`translate(16 ${MARGIN.top + plotHeight / 2}) rotate(-90)`} textAnchor="middle">Energy ({power === 1 ? "" : `${powerText(power, 1).slice(4)} `}J)</text>
          {waiting && (
            <>
              {GHOST_CURVES.map((curve, index) => (
                <path key={index} className="swing-ghost" d={curve.map(({ across, up }, point) => `${point === 0 ? "M" : "L"}${(MARGIN.left + across * plotWidth).toFixed(1)},${(MARGIN.top + (1 - up) * plotHeight).toFixed(1)}`).join("")} />
              ))}
              <text className="swing-hint" x={MARGIN.left + plotWidth / 2} y={MARGIN.top + plotHeight / 2} textAnchor="middle">Waiting for the run</text>
            </>
          )}
          {lines.map(({ id, read }) => (
            <path key={id} className={`energy-line is-${id}`} d={lineOf(id, axes, past, ({ sample, channels }) => `${toX(sample.timeSeconds).toFixed(1)},${toY(read(channels) ?? 0).toFixed(1)}`)} />
          ))}
        </svg>
        {!waiting && plotWidth > 0 && <GraphTimeline left={MARGIN.left} top={MARGIN.top} width={plotWidth} height={plotHeight} secondsPerPixel={span * timeUnit.seconds / plotWidth} />}
      </div>
      <div className="energy-columns" style={{ "--zero": `${(-axis.min / range) * 100}%` } as CSSProperties}>
        {shown.map(({ id, name, label, read }) => {
          const exact = current === undefined ? undefined : read(current);
          // Too small to matter beside the others: 0 rather than its own power of ten.
          const joules = hasFields && exact !== undefined && Math.abs(exact) < 1e-6 * range ? 0 : exact;
          const from = Math.min(0, joules ?? 0);
          const text = formatJoules(joules, hasFields);
          const [mantissa, tenPower] = text.split(" × ");
          const on = visible.some((channel) => channel.id === id);
          return (
            <button key={id} type="button" className={`energy-column is-${id}`} aria-pressed={on} aria-label={`${name} ${text} J`} data-tip={tipOf(id, snapshot, bodyId !== undefined, planet, electric, spring, zeros.restLevels.get(bodyId ?? "") ?? 0, grid)}
              // The last one shown stays.
              onClick={() => { if (!on || visible.length > 1) toggleEnergy(id); }}>
              <b>{mantissa}{tenPower !== undefined && <small>× {tenPower}</small>}</b>
              <span className="energy-well" aria-hidden="true">
                {on && <i style={{ bottom: `${(from - axis.min) / range * 100}%`, height: `${Math.abs(joules ?? 0) / range * 100}%` }} />}
              </span>
              <span className="energy-name">{label !== name && <span>{name} </span>}{label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
