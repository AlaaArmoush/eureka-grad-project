import { useEffect, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { useStore } from "zustand";
import { EnergyBars } from "./EnergyBars.js";
import { EnergyDivider, type EnergyPanelSize } from "./EnergyDivider.js";
import { niceCeiling } from "./graph-axis.js";
import { objectName } from "./lab-messages.js";
import { SWING_HISTORY_TICKS, type SwingRecord } from "./oscillation-readings.js";
import { labStore } from "./store.js";
import { SwingStopwatch } from "./SwingStopwatch.js";
import { timescaleOf, timeText } from "./timescale.js";
import { useElementSize } from "./useElementSize.js";

// Room for the axis names and numbers, in pixels.
const MARGIN = { left: 76, right: 20, top: 14, bottom: 44 };
// A new run starts with this much time on the axis, 10 s of an everyday scene.
const SHORTEST_SPAN_TICKS = 600;
// Angles read best against these, up to the top at 180°.
const ANGLE_LIMITS_DEGREES = [1, 2, 5, 10, 20, 30, 60, 90, 180];
const ENERGY_SIZE_KEY = "eureka-swing-energy";
const DEFAULT_ENERGY_SIZE: EnergyPanelSize = { widthPixels: 260, open: true };

// The energy bars' last width, and whether they were folded away.
function loadEnergySize(): EnergyPanelSize {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(ENERGY_SIZE_KEY) ?? "null");
    const { widthPixels, open } = (typeof saved === "object" && saved !== null ? saved : {}) as Record<string, unknown>;
    return typeof widthPixels === "number" && Number.isFinite(widthPixels) && typeof open === "boolean" ? { widthPixels, open } : DEFAULT_ENERGY_SIZE;
  } catch {
    // Storage can be blocked or hold unreadable data; the default still works.
    return DEFAULT_ENERGY_SIZE;
  }
}

function signed(value: number, decimals: number): string {
  const text = value.toFixed(decimals);
  return Number(text) === 0 ? (0).toFixed(decimals) : text.replace("-", "−");
}

// A faint decaying swing for the empty plot, as a fraction of the half-height, over the plot's width.
const GHOST_SWING = Array.from({ length: 49 }, (_, index) => ({ across: index / 48, up: 0.7 * Math.exp(-2.2 * index / 48) * Math.cos(2 * Math.PI * 2.5 * index / 48) }));

// Displacement from equilibrium against simulation time, for the selected oscillating body, beside its energy at the
// moment being read. Without a record it draws the same axes empty, with `hint` as its one line.
export function SwingGraph({ record, hint = record === undefined ? "No swing recorded" : "Waiting for the run" }: { record: SwingRecord | undefined; hint?: string }) {
  const { ref: frameRef, size } = useElementSize<HTMLDivElement>();
  // The time under the pointer, or moved to with the arrow keys; null shows no reading.
  const [probeSeconds, setProbeSeconds] = useState<number | null>(null);
  const [energySize, setEnergySize] = useState(loadEnergySize);

  useEffect(() => {
    try {
      localStorage.setItem(ENERGY_SIZE_KEY, JSON.stringify(energySize));
    } catch {
      // The size still applies for this visit.
    }
  }, [energySize]);

  const timescale = useStore(labStore, (state) => state.timescaleSeconds);
  const timeUnit = timescaleOf(timescale).unit;
  const last = record?.samples.at(-1);
  const waiting = last === undefined;
  const spring = record?.oscillator.kind === "spring";
  const unit = record === undefined ? "" : spring ? "m" : "°";
  const decimals = spring ? 3 : 1;
  const toShown = (displacement: number): number => spring ? displacement : displacement * 180 / Math.PI;
  const samples = (record?.samples ?? []).map((sample) => ({ seconds: sample.timeSeconds, value: toShown(sample.displacement), source: sample }));

  const tickSeconds = record?.tickSeconds ?? timescale / 60;
  const longest = SWING_HISTORY_TICKS * tickSeconds;
  const shortest = SHORTEST_SPAN_TICKS * tickSeconds;
  const from = last === undefined ? 0 : Math.max(0, last.timeSeconds - longest);
  const span = last === undefined ? shortest : Math.min(longest, Math.max(shortest, last.timeSeconds));
  const largest = samples.reduce((most, sample) => Math.max(most, Math.abs(sample.value)), spring ? 0.01 : 1);
  const limit = spring ? niceCeiling(largest) : ANGLE_LIMITS_DEGREES.find((degrees) => degrees >= largest * (1 - 1e-4)) ?? 180;
  const plotWidth = Math.max(0, size.width - MARGIN.left - MARGIN.right);
  const plotHeight = Math.max(0, size.height - MARGIN.top - MARGIN.bottom);
  const toX = (seconds: number): number => MARGIN.left + (seconds - from) / span * plotWidth;
  const toY = (value: number): number => MARGIN.top + (limit - value) / (2 * limit) * plotHeight;

  // A pendulum going over the top jumps from 180° to −180°; lift the pen there.
  const path = samples.map((sample, index) => {
    const before = samples[index - 1];
    const lifted = before === undefined || (!spring && Math.abs(sample.value - before.value) > 180);
    return `${lifted ? "M" : "L"}${toX(sample.seconds).toFixed(1)},${toY(sample.value).toFixed(1)}`;
  }).join("");
  const ghostPath = GHOST_SWING.map(({ across, up }, index) => `${index === 0 ? "M" : "L"}${(MARGIN.left + across * plotWidth).toFixed(1)},${(MARGIN.top + (1 - up) / 2 * plotHeight).toFixed(1)}`).join("");

  // Labels at round values of the chosen unit.
  const shownFrom = from / timeUnit.seconds;
  const shownSpan = span / timeUnit.seconds;
  const timeStep = niceCeiling(shownSpan / (span <= 1.2 * shortest ? 12 : 6.1));
  const firstLabel = Math.ceil(shownFrom / timeStep);
  const timeTicks = Array.from({ length: Math.floor((shownFrom + shownSpan) / timeStep + 1e-9) - firstLabel + 1 }, (_, index) => Number(((firstLabel + index) * timeStep).toPrecision(12)));
  const valueTicks = [limit, limit / 2, 0, -limit / 2, -limit];
  const tickDecimals = spring ? Math.max(0, 1 - Math.floor(Math.log10(limit))) : Number.isInteger(limit / 2) ? 0 : 1;
  const probe = probeSeconds === null ? undefined : samples.reduce<(typeof samples)[number] | undefined>((nearest, sample) => nearest === undefined || Math.abs(sample.seconds - probeSeconds) < Math.abs(nearest.seconds - probeSeconds) ? sample : nearest, undefined);
  const current = samples.at(-1)?.value;
  const name = spring ? "Displacement from equilibrium" : "Angle from vertical θ";
  const upright = record?.oscillator.kind === "spring" && record.oscillator.upright;
  const valueAxis = record === undefined ? "Displacement" : spring ? `Displacement ${upright ? "y" : "x"} (m)` : "Angle θ (°)";

  function followPointer(event: PointerEvent<SVGSVGElement>): void {
    const bounds = event.currentTarget.getBoundingClientRect();
    setProbeSeconds(from + (event.clientX - bounds.left - MARGIN.left) / plotWidth * span);
  }

  function moveProbe(event: KeyboardEvent<SVGSVGElement>): void {
    const step = (event.key === "ArrowLeft" ? -6 : event.key === "ArrowRight" ? 6 : 0) * tickSeconds;

    if (step !== 0) {
      event.preventDefault();
      setProbeSeconds((probe?.seconds ?? last?.timeSeconds ?? 0) + step);
    }
  }

  return (
    <div className="swing-graph" style={{ "--energy-width": energySize.open ? `${energySize.widthPixels}px` : "0px" } as CSSProperties}>
      <header className="readouts-head swing-head">
        <div>
          {record === undefined ? <span className="ghost-line" aria-hidden="true" /> : <strong>{objectName(record.oscillator.bodyId)}</strong>}
        </div>
        <SwingStopwatch record={record} />
        <div className="readouts-clock">
          <span>Now <b>{current === undefined ? "—" : signed(current, decimals)}</b> {unit}</span>
          <span>Time <b>{last === undefined ? "—" : (last.timeSeconds / timeUnit.seconds).toFixed(2)}</b> {timeUnit.symbol}</span>
        </div>
      </header>
      <div ref={frameRef} className="swing-plot">
        <svg
          width={size.width}
          height={size.height}
          role="img"
          tabIndex={waiting ? undefined : 0}
          aria-label={waiting ? `${name} against time. ${hint}.` : `${name} against time. Now ${signed(current ?? 0, decimals)} ${unit} at ${timeText(last.timeSeconds, timescale, 2)}. Left and right arrow keys read earlier values.`}
          onPointerMove={waiting ? undefined : followPointer}
          onPointerLeave={() => setProbeSeconds(null)}
          onKeyDown={moveProbe}
          onBlur={() => setProbeSeconds(null)}
        >
          {valueTicks.map((value) => (
            <g key={value}>
              <line className={value === 0 ? "swing-equilibrium" : "swing-grid"} x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={toY(value)} y2={toY(value)} />
              {(!waiting || value === 0) && <text className="swing-tick" x={MARGIN.left - 8} y={toY(value)} textAnchor="end" dominantBaseline="central">{signed(value, waiting ? 0 : tickDecimals)}</text>}
            </g>
          ))}
          {timeTicks.map((time) => (
            <text key={time} className="swing-tick" x={toX(time * timeUnit.seconds)} y={size.height - 28} textAnchor="middle">{time}</text>
          ))}
          <text className="swing-axis" x={MARGIN.left + plotWidth / 2} y={size.height - 8} textAnchor="middle">Time t ({timeUnit.symbol})</text>
          <text className="swing-axis" transform={`translate(16 ${MARGIN.top + plotHeight / 2}) rotate(-90)`} textAnchor="middle">{valueAxis}</text>
          {waiting && (
            <>
              <path className="swing-ghost" d={ghostPath} />
              <text className="swing-hint" x={MARGIN.left + plotWidth / 2} y={MARGIN.top + plotHeight / 2 + 22} textAnchor="middle">{hint}</text>
            </>
          )}
          <path className="swing-line" d={path} />
          {/* The passes the stopwatch counted. */}
          {record?.passTimesSeconds.filter((seconds) => seconds >= from).map((seconds) => (
            <circle key={seconds} className="swing-pass" cx={toX(seconds)} cy={toY(0)} r={4} />
          ))}
          {last !== undefined && current !== undefined && <circle className="swing-now" cx={toX(last.timeSeconds)} cy={toY(current)} r={4} />}
          {probe !== undefined && (
            <g>
              <line className="swing-probe" x1={toX(probe.seconds)} x2={toX(probe.seconds)} y1={MARGIN.top} y2={MARGIN.top + plotHeight} />
              <circle className="swing-now" cx={toX(probe.seconds)} cy={toY(probe.value)} r={4} />
              <text className="swing-value" x={toX(probe.seconds) + (toX(probe.seconds) > size.width - 150 ? -8 : 8)} y={MARGIN.top + 10} textAnchor={toX(probe.seconds) > size.width - 150 ? "end" : "start"}>
                {signed(probe.value, decimals)} {unit} at {timeText(probe.seconds, timescale, 2)}
              </text>
            </g>
          )}
        </svg>
      </div>
      <EnergyDivider size={energySize} onChange={setEnergySize} />
      {energySize.open && <EnergyBars sample={probe?.source ?? last} peakJoules={record?.peakJoules} now={probe === undefined} />}
    </div>
  );
}
