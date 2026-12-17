import type { SwingSample } from "./oscillation-readings.js";

function joules(value: number): string {
  return `${value.toFixed(Math.abs(value) < 100 ? 3 : 1)} J`;
}

// A swing's kinetic and potential energy at one moment, and both end to end as their total. A full track is the most
// energy the body has had in the run, so energy lost to damping shows as an empty end. A body that never had enough
// to read above 0.000 J is at rest, and its bars stay empty.
export function EnergyBars({ sample, peakJoules, now }: { sample: SwingSample; peakJoules: number; now: boolean }) {
  const share = (value: number): string => `${peakJoules < 0.0005 ? 0 : Math.min(100, Math.max(0, value / peakJoules * 100))}%`;
  const kinetic = <i className="is-kinetic" style={{ width: share(sample.kineticJoules) }} />;
  const potential = <i className="is-potential" style={{ width: share(sample.potentialJoules) }} />;
  const rows = [
    { label: "Kinetic KE", value: sample.kineticJoules, bar: kinetic },
    { label: "Potential PE", value: sample.potentialJoules, bar: potential },
    { label: "Total", value: sample.kineticJoules + sample.potentialJoules, bar: <>{kinetic}{potential}</> },
  ];

  return (
    <section className="energy-bars" aria-label="Energy">
      <h4>Energy {now ? "now" : <>at <span>{sample.timeSeconds.toFixed(2)} s</span></>}</h4>
      <dl>
        {rows.map(({ label, value, bar }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{joules(value)}</dd>
            <dd className="energy-track" aria-hidden="true">{bar}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
