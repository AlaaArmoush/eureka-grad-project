import { Timer } from "../icons.js";
import { useStore } from "zustand";
import { labStore } from "./store.js";
import { timeText } from "./timescale.js";
import { TIMED_SWINGS, type SwingRecord } from "./oscillation-readings.js";

// Times a swing as in a hands-on experiment, in simulation time: it starts at the body's first pass through equilibrium
// in the positive direction, and counts a full swing at each later one. Without a record it shows dashes in the same places.
export function SwingStopwatch({ record }: { record: SwingRecord | undefined }) {
  const timescale = useStore(labStore, (state) => state.timescaleSeconds);
  const passes = record?.passTimesSeconds ?? [];
  const latest = passes.at(-1);
  const previous = passes.at(-2);
  const first = passes.length > TIMED_SWINGS ? passes[0] : undefined;
  // The formula the measured period is compared with.
  const spring = record?.oscillator.kind === "spring";
  const tenSeconds = first === undefined || latest === undefined ? undefined : latest - first;

  return (
    <dl className="swing-stopwatch" aria-label="Stopwatch">
      <div><dt><Timer size={14} aria-hidden="true" />Full swings</dt><dd>{record?.fullSwings ?? "—"}</dd></div>
      <div>
        <dt>Last period</dt>
        <dd>{latest === undefined || previous === undefined ? "—" : timeText(latest - previous, timescale)}</dd>
        {record !== undefined && (
          <dd className="swing-equation" tabIndex={0} data-tip={spring ? "Along the spring, with no damping, friction or push" : "For small swings with no drag or push; a wider swing takes longer"}>
            {spring ? "T = 2π√(m/k)" : "T ≈ 2π√(L/g)"}
          </dd>
        )}
      </div>
      {tenSeconds !== undefined && (
        <div>
          <dt>{TIMED_SWINGS} swings took</dt>
          <dd>{timeText(tenSeconds, timescale)}<span>, so one takes</span> {timeText(tenSeconds / TIMED_SWINGS, timescale, 4)}</dd>
        </div>
      )}
    </dl>
  );
}
