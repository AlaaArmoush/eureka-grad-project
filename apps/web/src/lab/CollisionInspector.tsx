import { memo, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { useStore } from "zustand";
import type { Body, ContactObservation, Vector2 } from "@eureka/contracts";
import { labStore } from "./store.js";
import { readCollision, type ContactBodyReading, type MotionReading, type RecordedCollision } from "./collision-readings.js";
import { isSatellite } from "./field-objects.js";
import { componentOf, measureText } from "./length-units.js";
import { RUN_EVENT_LIMIT } from "./controller.js";
import { eventLimitNote, objectName } from "./lab-messages.js";
import { Tooltip } from "./Tooltip.js";
import { swatchColor } from "./materials.js";
import { timeText } from "./timescale.js";

// A body in its lab colour, as in the scene list, for the drawing, the table and the impact list.
function bodyColor(bodyId: string, bodies: readonly Body[]): CSSProperties | undefined {
  const entity = bodies.find((item) => item.id === bodyId);
  return entity === undefined ? undefined : { "--series": swatchColor(entity, bodies, labStore.getState().ballColours) } as CSSProperties;
}

function formatValue(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) {
    return "Unavailable";
  }
  const text = measureText(value, 2, labStore.getState().grid.hasFields);
  return Number(text) === 0 ? "0" : text;
}

// The same decimals for every number of a column, four digits for its largest, so that before and after compare at a glance.
// Undefined where the column needs powers of ten.
function alignedText(value: number, largest: number): string | undefined {
  if (!(largest >= 0.01 && largest < 1e5)) {
    return undefined;
  }

  const text = value.toFixed(Math.max(0, Math.min(4, 3 - Math.floor(Math.log10(largest)))));
  return Number(text) === 0 ? "0" : text.replace("-", "−");
}

// `scale` is the largest such vector in the impact: beside it, rounding reads 0.
function formatVector(vector: Vector2 | undefined, scale: number): string {
  if (vector === undefined) {
    return "Unavailable";
  }

  const text = (part: number) => alignedText(part, scale) ?? formatValue(componentOf(part, scale, labStore.getState().grid.hasFields));
  return `(${text(vector.x)}, ${text(vector.y)})`;
}

function kineticEnergy(motion: MotionReading): number | undefined {
  return motion.quantities === undefined ? undefined : motion.quantities.translationalEnergyJoules + motion.quantities.rotationalEnergyJoules;
}

// A sum over the moving bodies; undefined when any of them has no known mass.
function sumMoving<T>(bodies: readonly ContactBodyReading[], pick: (body: ContactBodyReading) => T | undefined, add: (sum: T, item: T) => T, zero: T): T | undefined {
  let sum = zero;

  for (const body of bodies.filter((item) => !item.isStatic)) {
    const value = pick(body);

    if (value === undefined) {
      return undefined;
    }

    sum = add(sum, value);
  }

  return sum;
}

const addVectors = (first: Vector2, second: Vector2): Vector2 => ({ x: first.x + second.x, y: first.y + second.y });
const addNumbers = (first: number, second: number): number => first + second;

const DIAGRAM_WIDTH = 260;
const DIAGRAM_HEIGHT = 200;
const BODY_PIXELS = 18;
const LONGEST_ARROW = 74;

// The same arrow as the Curriculum previews, in diagram pixels; screen y points down, so the vector's y is flipped.
function Arrow({ from, vector, scale, className }: { readonly from: Vector2; readonly vector: Vector2; readonly scale: number; readonly className: string }) {
  const length = Math.hypot(vector.x, vector.y) * scale;

  if (length < 3) {
    return null;
  }

  const ux = vector.x * scale / length;
  const uy = -vector.y * scale / length;
  const tip = { x: from.x + ux * length, y: from.y + uy * length };
  const head = (side: number) => `${(tip.x - 9 * ux + side * 5 * uy).toFixed(1)},${(tip.y - 9 * uy - side * 5 * ux).toFixed(1)}`;

  return <path className={className} d={`M${from.x.toFixed(1)},${from.y.toFixed(1)}L${tip.x.toFixed(1)},${tip.y.toFixed(1)}M${head(1)}L${tip.x.toFixed(1)},${tip.y.toFixed(1)}L${head(-1)}`} />;
}

// The body whose push is shown: B, unless B is fixed in place, then A (its push is the opposite one).
function pushedBody(contact: ContactObservation, bodies: readonly ContactBodyReading[]): { readonly bodyId: string; readonly sign: number } {
  return bodies[1]?.isStatic === true ? { bodyId: contact.bodyAId, sign: -1 } : { bodyId: contact.bodyBId, sign: 1 };
}

// How far along `direction` (screen pixels per unit) a line from `from` can run before it leaves the drawing's margin.
function roomAlong(from: Vector2, direction: Vector2): number {
  const margin = 8;
  const limit = (start: number, step: number, size: number) => step > 0 ? (size - margin - start) / step : step < 0 ? (margin - start) / step : Infinity;
  return Math.max(0, Math.min(limit(from.x, direction.x, DIAGRAM_WIDTH), limit(from.y, direction.y, DIAGRAM_HEIGHT)));
}

// The hit drawn at its contact point, not to scale in size: a fixed body as a band along the surface, a moving one as its shape,
// A on one side and B on the other. Each moving body's velocity before arrives at its edge (dashed) and its velocity after
// leaves from it (solid). Two moving bodies are drawn touching at the contact point, as at the moment of the hit, each with its
// arrows in a lane just off the centre line. Arrow lengths share one scale, as long as fits inside the drawing.
function CollisionDiagram({ contact, readings, definitions }: { contact: ContactObservation; readings: readonly ContactBodyReading[]; definitions: readonly Body[] }) {
  const pushed = pushedBody(contact, readings);
  const point = { x: DIAGRAM_WIDTH / 2, y: DIAGRAM_HEIGHT / 2 };
  // Screen directions (y down): the normal from A to B, and the surface across it.
  const normal = { x: contact.normal.x, y: -contact.normal.y };
  const across = { x: -normal.y, y: normal.x };
  const moving = readings.filter((body) => !body.isStatic);
  const screen = (vector: Vector2): Vector2 => ({ x: vector.x, y: -vector.y });
  const unit = (vector: Vector2): Vector2 => {
    const length = Math.hypot(vector.x, vector.y) || 1;
    return { x: vector.x / length, y: vector.y / length };
  };

  const layout = readings.map((body, index) => {
    const side = index === 0 ? -1 : 1;
    const centre = { x: point.x + side * normal.x * BODY_PIXELS, y: point.y + side * normal.y * BODY_PIXELS };
    const offset = moving.length > 1 ? side * 9 : 0;
    const lane = { x: centre.x + offset * across.x, y: centre.y + offset * across.y };
    const reach = Math.sqrt(Math.max(BODY_PIXELS ** 2 - offset ** 2, 0)) + 3;
    const before = screen(body.before.velocity.linearMetersPerSecond);
    const after = screen(body.after.velocity.linearMetersPerSecond);
    const into = unit(before);
    const out = unit(after);
    return {
      body, side, centre,
      arrival: { x: lane.x - reach * into.x, y: lane.y - reach * into.y },
      departure: { x: lane.x + reach * out.x, y: lane.y + reach * out.y },
      before, after, into, out,
    };
  });

  // The longest an arrow may be per m/s: each one must end inside the drawing.
  const limits = layout.filter(({ body }) => !body.isStatic).flatMap(({ arrival, departure, before, after, into, out }) => {
    const speedBefore = Math.hypot(before.x, before.y);
    const speedAfter = Math.hypot(after.x, after.y);
    return [
      speedBefore > 0 ? roomAlong(arrival, { x: -into.x, y: -into.y }) / speedBefore : Infinity,
      speedAfter > 0 ? roomAlong(departure, out) / speedAfter : Infinity,
    ];
  });
  const fastest = Math.max(...layout.filter(({ body }) => !body.isStatic).flatMap(({ before, after }) => [Math.hypot(before.x, before.y), Math.hypot(after.x, after.y)]), 1e-9);
  const scale = Math.min(LONGEST_ARROW / fastest, ...limits);
  const impulse = { x: pushed.sign * (contact.normal.x * contact.normalImpulseNewtonSeconds - contact.normal.y * contact.tangentImpulseNewtonSeconds), y: pushed.sign * (contact.normal.y * contact.normalImpulseNewtonSeconds + contact.normal.x * contact.tangentImpulseNewtonSeconds) };
  const impulseSize = Math.hypot(impulse.x, impulse.y);
  const impulseScale = impulseSize > 0 && labStore.getState().grid.hasFields ? 32 / impulseSize : 32 / Math.max(impulseSize, 1e-9);

  return (
    <svg className="collision-diagram" viewBox={`0 0 ${DIAGRAM_WIDTH} ${DIAGRAM_HEIGHT}`} role="img" aria-label={`Velocities before and after the hit, and the push on ${objectName(pushed.bodyId)}`}>
      {layout.map(({ body, side, centre, arrival, departure, before, after }) => {
        if (body.isStatic) {
          // A fixed body is a band along the surface on its own side.
          const angle = Math.atan2(across.y, across.x) * 180 / Math.PI;
          const middle = { x: point.x + side * normal.x * 9, y: point.y + side * normal.y * 9 };
          return <rect key={body.bodyId} className="diagram-fixed" style={bodyColor(body.bodyId, definitions)} x={-90} y={-9} width={180} height={18} transform={`translate(${middle.x.toFixed(1)} ${middle.y.toFixed(1)}) rotate(${angle.toFixed(1)})`} />;
        }

        const shape = definitions.find((item) => item.id === body.bodyId)?.shape;

        return (
          <g key={body.bodyId} style={bodyColor(body.bodyId, definitions)}>
            {shape?.kind === "box"
              ? <rect className="diagram-body" x={centre.x - BODY_PIXELS} y={centre.y - BODY_PIXELS} width={2 * BODY_PIXELS} height={2 * BODY_PIXELS} />
              : <circle className="diagram-body" cx={centre.x} cy={centre.y} r={BODY_PIXELS} />}
            <Arrow from={{ x: arrival.x - before.x * scale, y: arrival.y - before.y * scale }} vector={{ x: before.x, y: -before.y }} scale={scale} className="diagram-arrow is-before" />
            <Arrow from={departure} vector={{ x: after.x, y: -after.y }} scale={scale} className="diagram-arrow" />
          </g>
        );
      })}
      {/* The push ends at the contact point, coming from the side that gives it. */}
      <Arrow from={{ x: point.x - impulse.x * impulseScale, y: point.y + impulse.y * impulseScale }} vector={impulse} scale={impulseScale} className="diagram-push" />
      <circle className="diagram-point" cx={point.x} cy={point.y} r={3} />
    </svg>
  );
}

// The table's header: one row of quantities, with a blank column for the before/after marks.
function CollisionTableHead({ speedUnit = "m/s", focus }: { speedUnit?: string; focus?: number }) {
  return (
    <thead>
      <tr>
        <th scope="col">Object</th>
        <th scope="col">Mass <small>kg</small></th>
        <th scope="col"><span className="visually-hidden">Moment</span></th>
        <th scope="col">Velocity <small>{speedUnit}</small></th>
        <th scope="col" tabIndex={focus} data-tip="p = mv, as (x, y)">Momentum <small>kg·m/s</small></th>
        <th scope="col" tabIndex={focus} data-tip="K = ½mv² + ½Iω²">Kinetic energy <small>J</small></th>
      </tr>
    </thead>
  );
}

// One object's two rows, before the hit (dashed mark, as in the drawing) and after it (solid).
function PhaseRows({ name, mass, before, after, total }: { name: ReactNode; mass: ReactNode; before: ReactNode; after: ReactNode; total?: boolean }) {
  return (
    <tbody className={total === true ? "is-total" : undefined}>
      <tr>
        <th scope="row" rowSpan={2}>{name}</th>
        <td rowSpan={2}>{mass}</td>
        <td className="is-group-start"><span className="key-line is-before" aria-hidden="true" />Before</td>
        {before}
      </tr>
      <tr>
        <td className="is-group-start"><span className="key-line" aria-hidden="true" />After</td>
        {after}
      </tr>
    </tbody>
  );
}

function CollisionFacts({ facts }: { facts: readonly (readonly [ReactNode, ReactNode, boolean?, string?])[] }) {
  return (
    <dl className="collision-facts">
      {facts.map(([label, value, loss, tip], index) => <div key={index}><dt data-tip={tip} tabIndex={tip === undefined ? undefined : 0}>{label}</dt><dd className={loss === true ? "is-loss" : undefined}>{value}</dd></div>)}
    </dl>
  );
}

// One impact: the drawing, every body's motion before and after with the pair's totals, then the push.
export function CollisionInspector({ collision }: { collision: RecordedCollision }) {
  const timescale = useStore(labStore, (state) => state.timescaleSeconds);
  const { contact } = collision;
  const reading = readCollision(contact, collision.bodies);
  const bodies = [reading.bodyA, reading.bodyB];
  const staticBody = bodies.find((body) => body.isStatic);
  const momentum = (motion: MotionReading) => motion.quantities?.momentum;
  const total = (pick: (body: ContactBodyReading) => MotionReading) => ({
    momentum: sumMoving(bodies, (body) => momentum(pick(body)), addVectors, { x: 0, y: 0 }),
    energy: sumMoving(bodies, (body) => kineticEnergy(pick(body)), addNumbers, 0),
  });
  const before = total((body) => body.before);
  const after = total((body) => body.after);
  const force = contact.normalImpulseNewtonSeconds / collision.stepSeconds;
  // Red only when the hit really lost energy; a loss that displays as 0 is not one.
  const difference = before.energy === undefined || after.energy === undefined ? undefined : before.energy - after.energy;
  // Rounding in a perfect bounce of particles is not a loss, though a power of ten would show it.
  const lost = difference !== undefined && Math.abs(difference) < 1e-9 * (before.energy ?? 0) ? 0 : difference;
  const inKilometers = bodies.some(({ bodyId }) => isSatellite(collision.bodies.find((body) => body.id === bodyId)));
  const motions = bodies.filter((body) => !body.isStatic).flatMap((body) => [body.before, body.after]);
  const largest = (vectors: readonly (Vector2 | undefined)[]) => Math.max(0, ...vectors.map((vector) => vector === undefined ? 0 : Math.hypot(vector.x, vector.y)));
  const topSpeed = largest(motions.map((motion) => motion.velocity.linearMetersPerSecond));
  const topMomentum = largest(motions.map(momentum));
  // Energy goes with the square of the speed, so its rounding is far smaller.
  const topEnergy = Math.max(0, ...motions.map((motion) => kineticEnergy(motion) ?? 0));
  const energyText = (energy: number | undefined) => (energy === undefined ? undefined : alignedText(energy, topEnergy)) ?? formatValue(energy === undefined ? undefined : componentOf(energy, 1e-9 * topEnergy, labStore.getState().grid.hasFields));
  const speedUnit = inKilometers ? 1000 : 1;
  const velocityText = ({ x, y }: Vector2) => formatVector({ x: x / speedUnit, y: y / speedUnit }, topSpeed / speedUnit);
  const spinText = (motion: MotionReading) => formatValue(componentOf(motion.velocity.angularRadiansPerSecond, topSpeed, labStore.getState().grid.hasFields));
  const cells = (motion: MotionReading) => (
    <>
      <td>{velocityText(motion.velocity.linearMetersPerSecond)}{spinText(motion) !== "0" && <small> spin {spinText(motion)} rad/s</small>}</td>
      <td>{formatVector(momentum(motion), topMomentum)}</td>
      <td>{energyText(kineticEnergy(motion))}</td>
    </>
  );

  return (
    <section className="collision-inspector" aria-labelledby="collision-title">
      <header className="collision-heading">
        <h3 id="collision-title">{objectName(contact.bodyAId)} and {objectName(contact.bodyBId)}</h3>
        <span>{timeText(contact.timeSeconds, timescale)}</span>
        <span>Tick {contact.tick}</span>
      </header>
      <div className="collision-detail">
        <figure className="collision-figure">
          <CollisionDiagram contact={contact} readings={bodies} definitions={collision.bodies} />
        </figure>
        <div className="collision-numbers">
          <div className="collision-scroll">
            <table className="collision-table">
              <CollisionTableHead speedUnit={inKilometers ? "km/s" : "m/s"} focus={0} />
              {bodies.map((body) => {
                const name = <><span className={`collision-swatch${body.isStatic ? " is-static" : ""}`} style={bodyColor(body.bodyId, collision.bodies)} aria-hidden="true" />{objectName(body.bodyId)}</>;

                return body.isStatic ? (
                  <tbody key={body.bodyId}>
                    <tr>
                      <th scope="row">{name}</th>
                      <td>—</td>
                      <td colSpan={4} className="is-group-start is-static"><Tooltip text={`${objectName(body.bodyId)} is fixed in place, so it takes momentum and the moving body's momentum is not kept.`}>{(tip) => <span tabIndex={0} aria-describedby={tip.describedBy} {...tip.anchor}>Fixed in place</span>}</Tooltip></td>
                    </tr>
                  </tbody>
                ) : <PhaseRows key={body.bodyId} name={name} mass={formatValue(body.massKilograms)} before={cells(body.before)} after={cells(body.after)} />;
              })}
              {staticBody === undefined && (
                <PhaseRows
                  total
                  name="Both"
                  mass={formatValue((reading.bodyA.massKilograms ?? NaN) + (reading.bodyB.massKilograms ?? NaN))}
                  before={<><td /><td>{formatVector(before.momentum, topMomentum)}</td><td>{energyText(before.energy)}</td></>}
                  after={<><td /><td>{formatVector(after.momentum, topMomentum)}</td><td>{energyText(after.energy)}</td></>}
                />
              )}
            </table>
          </div>
          <CollisionFacts facts={[
            [<><span className="key-line is-push" aria-hidden="true" />Push</>, `${formatValue(contact.normalImpulseNewtonSeconds)} N·s`],
            ["Contact time", timeText(collision.stepSeconds, timescale)],
            ["Average force", `${formatValue(force)} N`, false, "F = J / Δt: the push J over the contact time Δt"],
            ["Energy lost", lost === undefined ? "Unavailable" : `${formatValue(lost)} J`, lost !== undefined && formatValue(lost) !== "0" && lost > 0, "K before − K after, of the moving bodies"],
          ]} />
        </div>
      </div>
    </section>
  );
}

// The Collisions tab laid out empty: the list, the drawing outlined, the table's heads and the facts without values.
function EmptyCollisions({ hint }: { hint: string }) {
  const none = <><td>—</td><td>—</td><td>—</td></>;

  return (
    <div className="collisions-panel is-empty">
      <ul className="impact-list" aria-label="Impacts in this run">
        <li><span className="ghost-hint">{hint}</span></li>
        {[0, 1].map((row) => <li key={row} className="ghost-item" aria-hidden="true"><span className="ghost-line" /><span className="ghost-line" /></li>)}
      </ul>
      <section className="collision-inspector" aria-hidden="true">
        <div className="collision-detail">
          <figure className="collision-figure">
            <svg className="collision-diagram is-ghost" viewBox={`0 0 ${DIAGRAM_WIDTH} ${DIAGRAM_HEIGHT}`}>
              <rect className="diagram-fixed" x={-90} y={-9} width={180} height={18} transform="translate(140 118) rotate(-32)" />
              <circle className="diagram-body" cx={126} cy={95} r={BODY_PIXELS} />
              <path className="diagram-arrow is-before" d="M56,46L100,78M91,79L100,78L96,70" />
              <path className="diagram-arrow" d="M134,72L126,28M120,38L126,28L131,38" />
              <path className="diagram-push" d="M152,130L137,112M137,121L137,112L146,113" />
              <circle className="diagram-point" cx={135} cy={110} r={3} />
            </svg>
          </figure>
          <div className="collision-numbers">
            <div className="collision-scroll">
              <table className="collision-table">
                <CollisionTableHead />
                <PhaseRows name={<span className="ghost-line" />} mass="—" before={none} after={none} />
                <PhaseRows name={<span className="ghost-line" />} mass="—" before={none} after={none} />
                <PhaseRows total name="Both" mass="—" before={none} after={none} />
              </table>
            </div>
            <CollisionFacts facts={[[<><span className="key-line is-push" />Push</>, "—"], ["Contact time", "—"], ["Average force", "—"], ["Energy lost", "—"]]} />
          </div>
        </div>
      </section>
    </div>
  );
}

const ImpactItem = memo(function ImpactItem({ impact: { contact, bodies }, timescale, isChosen, choose, onChoose }: {
  impact: RecordedCollision;
  timescale: number;
  isChosen: boolean;
  choose: (contactId: string) => void;
  onChoose?: (() => void) | undefined;
}) {
  // Drawn again when a name changes.
  useStore(labStore, (state) => state.objectNames);
  return (
    <li>
      <button type="button" aria-pressed={isChosen} onClick={() => { choose(contact.id); onChoose?.(); }}>
        <strong>
          <span><i style={bodyColor(contact.bodyAId, bodies)} aria-hidden="true" />{objectName(contact.bodyAId)}</span>
          <span><i style={bodyColor(contact.bodyBId, bodies)} aria-hidden="true" />{objectName(contact.bodyBId)}</span>
        </strong>
        <span>{timeText(contact.timeSeconds, timescale)}</span>
      </button>
    </li>
  );
});

// The Collisions tab: the selection's impacts (every impact when nothing is selected) beside the chosen one's table.
export const CollisionsPanel = memo(function CollisionsPanel({ initialChosenId = null, impacts, runImpactCount, runEntryCount, selectedEntityId, onChoose }: {
  initialChosenId?: string | null;
  impacts: readonly RecordedCollision[];
  // Every impact of the run, to tell an empty run from an empty selection.
  runImpactCount: number;
  runEntryCount: number;
  selectedEntityId: string | null;
  onChoose?: (() => void) | undefined;
}) {
  // Drawn again when a name changes.
  useStore(labStore, (state) => state.objectNames);
  const timescale = useStore(labStore, (state) => state.timescaleSeconds);
  const [chosenId, setChosenId] = useState<string | null>(initialChosenId);
  // A choice that is no longer listed (another selection, or a cleared run) falls back to the first impact.
  const chosen = impacts.find(({ contact }) => contact.id === chosenId) ?? impacts[0];

  useEffect(() => {
    labStore.setState({ inspectedContact: chosen?.contact ?? null });
    return () => labStore.setState({ inspectedContact: null });
  }, [chosen]);

  if (chosen === undefined) {
    return <EmptyCollisions hint={selectedEntityId === null || runImpactCount === 0 ? "No impacts yet" : `No impacts for ${objectName(selectedEntityId)}`} />;
  }

  return (
    <div className="collisions-panel">
      <ul className="impact-list" aria-label="Impacts in this run">
        {impacts.map((impact) => <ImpactItem key={impact.contact.id} impact={impact} timescale={timescale} isChosen={impact === chosen} choose={setChosenId} onChoose={onChoose} />)}
        {runEntryCount >= RUN_EVENT_LIMIT && <li className="event-limit">{eventLimitNote(RUN_EVENT_LIMIT)}</li>}
      </ul>
      <CollisionInspector collision={chosen} />
    </div>
  );
});

