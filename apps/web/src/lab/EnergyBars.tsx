import { useStore } from "zustand";
import { measureText } from "./length-units.js";
import { labStore } from "./store.js";
import { timeText } from "./timescale.js";
import type { SwingSample } from "./oscillation-readings.js";

function joules(value: number, hasFields: boolean): string {
  return `${measureText(value, Math.abs(value) < 100 ? 3 : 1, hasFields)} J`;
}

// A swing's kinetic and potential energy at one moment, and both end to end as their total. A full track is the most
// energy the body has had in the run, so energy lost to damping shows as an empty end. A body that never had enough
// to read above 0.000 J is at rest, and its bars stay empty. Without a sample the same rows show dashes and empty bars.
export function EnergyBars({ sample, peakJoules = 0, now }: { sample: SwingSample | undefined; peakJoules?: number | undefined; now: boolean }) {
  const timescale = useStore(labStore, (state) => state.timescaleSeconds);
  const hasFields = useStore(labStore, (state) => state.grid.hasFields);
  const share = (value: number): string => `${(hasFields ? peakJoules <= 0 : peakJoules < 0.0005) ? 0 : Math.min(100, Math.max(0, value / peakJoules * 100))}%`;
  const kinetic = <i className="is-kinetic" style={{ width: share(sample?.kineticJoules ?? 0) }} />;
  const potential = <i className="is-potential" style={{ width: share(sample?.potentialJoules ?? 0) }} />;
  const rows = [
    { label: "Kinetic KE", value: sample?.kineticJoules, bar: kinetic },
    { label: "Potential PE", value: sample?.potentialJoules, bar: potential },
    { label: "Total", value: sample === undefined ? undefined : sample.kineticJoules + sample.potentialJoules, bar: <>{kinetic}{potential}</> },
  ];

  return (
    <section className="energy-bars" aria-label="Energy">
      <h4>Energy {sample === undefined ? null : now ? "now" : <>at <span>{timeText(sample.timeSeconds, timescale, 2)}</span></>}</h4>
      <dl>
        {rows.map(({ label, value, bar }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value === undefined ? "—" : joules(value, hasFields)}</dd>
            <dd className="energy-track" aria-hidden="true">{bar}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
