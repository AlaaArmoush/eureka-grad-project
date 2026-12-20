import { Timer } from "lucide-react";
import { TIMED_SWINGS, type SwingRecord } from "./oscillation-readings.js";

// Times a swing as in a hands-on experiment, in simulation time: it starts at the body's first pass through equilibrium
// in the positive direction, and counts a full swing at each later one. Without a record it shows dashes in the same places.
export function SwingStopwatch({ record }: { record: SwingRecord | undefined }) {
  const passes = record?.passTimesSeconds ?? [];
  const latest = passes.at(-1);
  const previous = passes.at(-2);
  const first = passes.length > TIMED_SWINGS ? passes[0] : undefined;
  const tenSeconds = first === undefined || latest === undefined ? undefined : latest - first;

  return (
    <dl className="swing-stopwatch" aria-label="Stopwatch">
      <div><dt><Timer size={14} aria-hidden="true" />Full swings</dt><dd>{record?.fullSwings ?? "—"}</dd></div>
      <div><dt>Last period</dt><dd>{latest === undefined || previous === undefined ? "—" : `${(latest - previous).toFixed(3)} s`}</dd></div>
      {tenSeconds !== undefined && (
        <div>
          <dt>{TIMED_SWINGS} swings took</dt>
          <dd>{tenSeconds.toFixed(3)} s<span>, so one takes</span> {(tenSeconds / TIMED_SWINGS).toFixed(4)} s</dd>
        </div>
      )}
    </dl>
  );
}
