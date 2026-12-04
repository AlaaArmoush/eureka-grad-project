import { Fragment, useEffect, useState } from "react";
import type { ContactObservation } from "@eureka/contracts";
import { labStore } from "./store.js";
import { readCollision, type ContactBodyReading, type MotionQuantities, type MotionReading, type PairTotals, type RecordedCollision } from "./collision-readings.js";
import { objectName } from "./lab-messages.js";

function formatValue(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) {
    return "Unavailable";
  }
  const text = value.toFixed(4);
  return Number(text) === 0 ? "0" : text;
}

interface Row {
  readonly label: string;
  readonly unit: string;
  readonly cell: (body: ContactBodyReading, motion: MotionReading) => string;
  readonly pair?: (totals: PairTotals) => readonly [number, number];
}

// A static body has no momentum or energy of its own; a missing mass reads "Unavailable".
function quantityText(body: ContactBodyReading, motion: MotionReading, pick: (quantities: MotionQuantities) => number): string {
  if (body.isStatic) {
    return "—";
  }
  return formatValue(motion.quantities === undefined ? undefined : pick(motion.quantities));
}

const ROWS: readonly Row[] = [
  { label: "Mass", unit: "kg", cell: (body) => body.isStatic ? "Static" : formatValue(body.massKilograms) },
  { label: "Velocity x", unit: "m/s", cell: (_body, motion) => formatValue(motion.velocity.linearMetersPerSecond.x) },
  { label: "Velocity y", unit: "m/s", cell: (_body, motion) => formatValue(motion.velocity.linearMetersPerSecond.y) },
  { label: "Spin", unit: "rad/s", cell: (_body, motion) => formatValue(motion.velocity.angularRadiansPerSecond) },
  { label: "Momentum x", unit: "kg·m/s", cell: (body, motion) => quantityText(body, motion, (q) => q.momentum.x), pair: (t) => [t.momentumBefore.x, t.momentumAfter.x] },
  { label: "Momentum y", unit: "kg·m/s", cell: (body, motion) => quantityText(body, motion, (q) => q.momentum.y), pair: (t) => [t.momentumBefore.y, t.momentumAfter.y] },
  { label: "Translational KE", unit: "J", cell: (body, motion) => quantityText(body, motion, (q) => q.translationalEnergyJoules) },
  { label: "Rotational KE", unit: "J", cell: (body, motion) => quantityText(body, motion, (q) => q.rotationalEnergyJoules) },
  { label: "Total KE", unit: "J", cell: (body, motion) => quantityText(body, motion, (q) => q.translationalEnergyJoules + q.rotationalEnergyJoules), pair: (t) => [t.kineticEnergyBeforeJoules, t.kineticEnergyAfterJoules] },
];

// Normal force averaged over the tick that delivered the impulse, so the bar's area is the impulse. Never an instantaneous peak.
function ImpulseGraph({ contact, stepSeconds, nameB }: { contact: ContactObservation; stepSeconds: number; nameB: string }) {
  const impulse = contact.normalImpulseNewtonSeconds;
  const force = impulse / stepSeconds;
  const start = (contact.tick - 1) * stepSeconds;

  return (
    <figure className="impulse-graph">
      <svg viewBox="0 0 300 92" role="img" aria-label={`Average normal force on ${nameB}: ${formatValue(force)} N for ${formatValue(stepSeconds)} s`}>
        <line className="impulse-axis" x1={20} x2={290} y1={70} y2={70} />
        {Number.isFinite(force) && force > 0 && <rect className="impulse-bar" x={110} y={14} width={90} height={56} />}
        <text x={155} y={46} textAnchor="middle">{formatValue(impulse)} N·s</text>
        <text x={20} y={12}>{formatValue(force)} N</text>
        <text x={110} y={86} textAnchor="middle">{formatValue(start)} s</text>
        <text x={200} y={86} textAnchor="middle">{formatValue(start + stepSeconds)} s</text>
      </svg>
      <figcaption>
        Average force on {nameB} over one tick: normal {formatValue(force)} N × {formatValue(stepSeconds)} s = {formatValue(impulse)} N·s (the bar&apos;s area) · along the surface {formatValue(contact.tangentImpulseNewtonSeconds / stepSeconds)} N
      </figcaption>
    </figure>
  );
}

export function CollisionInspector({ collision }: { collision: RecordedCollision }) {
  const { contact, losses } = collision;
  const reading = readCollision(contact, collision.bodies);
  const bodies = [reading.bodyA, reading.bodyB];
  const staticBody = bodies.find((body) => body.isStatic);
  const totals = reading.totals;
  const nameA = objectName(contact.bodyAId);
  const nameB = objectName(contact.bodyBId);

  return (
    <section className="collision-inspector" aria-labelledby="collision-title">
      <h3 id="collision-title">Collision · {nameA} and {nameB} · tick {contact.tick} · {contact.timeSeconds.toFixed(3)} s</h3>
      <p>
        Point ({formatValue(contact.pointMeters.x)}, {formatValue(contact.pointMeters.y)}) m · Normal from {nameA} toward {nameB} ({formatValue(contact.normal.x)}, {formatValue(contact.normal.y)}) · Impulse on {nameB}: {formatValue(contact.normalImpulseNewtonSeconds)} N·s along the normal, {formatValue(contact.tangentImpulseNewtonSeconds)} N·s along the surface
      </p>
      <ImpulseGraph contact={contact} stepSeconds={collision.stepSeconds} nameB={nameB} />
      {staticBody !== undefined && <p>{objectName(staticBody.bodyId)} is fixed in place: it takes the momentum, so there is no pair total to compare.</p>}
      <div className="collision-scroll">
        <table className="collision-table">
          <thead>
            <tr>
              <th scope="col" rowSpan={2}>Quantity</th>
              {bodies.map((body) => <th key={body.bodyId} scope="colgroup" colSpan={2}>{objectName(body.bodyId)}</th>)}
              {totals !== undefined && <th scope="colgroup" colSpan={2}>Both together</th>}
            </tr>
            <tr>
              {bodies.map((body) => <Fragment key={body.bodyId}><th scope="col">Before</th><th scope="col">After</th></Fragment>)}
              {totals !== undefined && <><th scope="col">Before</th><th scope="col">After</th></>}
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row) => {
              const pair = totals === undefined || row.pair === undefined ? undefined : row.pair(totals);

              return (
                <tr key={row.label}>
                  <th scope="row">{row.label} <small>{row.unit}</small></th>
                  {bodies.map((body) => <Fragment key={body.bodyId}><td>{row.cell(body, body.before)}</td><td>{row.cell(body, body.after)}</td></Fragment>)}
                  {totals !== undefined && <><td>{pair === undefined ? "" : formatValue(pair[0])}</td><td>{pair === undefined ? "" : formatValue(pair[1])}</td></>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p>
        {losses === undefined ? "Energy lost so far this run: unavailable" : `Energy lost so far this run (up to tick ${contact.tick}): bounce ${formatValue(losses.restitutionLossJoules)} J · friction ${formatValue(losses.frictionLossJoules)} J · joining ${formatValue(losses.weldLossJoules)} J`}
      </p>
    </section>
  );
}

// The Collisions tab: the selection's impacts (every impact when nothing is selected) beside the chosen one's table.
export function CollisionsPanel({ impacts, selectedEntityId, onChoose }: {
  impacts: readonly RecordedCollision[];
  selectedEntityId: string | null;
  onChoose?: (() => void) | undefined;
}) {
  const [chosenId, setChosenId] = useState<string | null>(null);
  // A choice that is no longer listed (another selection, or a cleared run) falls back to the first impact.
  const chosen = impacts.find(({ contact }) => contact.id === chosenId) ?? impacts[0];

  useEffect(() => {
    labStore.setState({ inspectedContact: chosen?.contact ?? null });
    return () => labStore.setState({ inspectedContact: null });
  }, [chosen]);

  if (chosen === undefined) {
    return <p className="instrument-empty">{selectedEntityId === null ? "No impacts in this run yet." : `${objectName(selectedEntityId)} has no impacts in this run yet.`}</p>;
  }

  return (
    <div className="collisions-panel">
      <ul className="impact-list" aria-label="Impacts in this run">
        {impacts.map(({ contact }) => (
          <li key={contact.id}>
            <button type="button" aria-pressed={contact.id === chosen.contact.id} onClick={() => { setChosenId(contact.id); onChoose?.(); }}>
              <strong>{objectName(contact.bodyAId)} ↔ {objectName(contact.bodyBId)}</strong>
              <span>{contact.timeSeconds.toFixed(3)} s · tick {contact.tick}</span>
            </button>
          </li>
        ))}
      </ul>
      <CollisionInspector collision={chosen} />
    </div>
  );
}

