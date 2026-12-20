import type { ReactNode } from "react";
import type { Body, Diagnostic, Snapshot, SnapshotEvent, TargetTrigger } from "@eureka/contracts";
import { useStore } from "zustand";
import { momentOfInertia } from "./collision-readings.js";
import { swatchColor } from "./materials.js";
import { labStore } from "./store.js";
import { describeDiagnostic, describeEvent, eventLimitNote, objectName, pullWorkText } from "./lab-messages.js";
import { RUN_EVENT_LIMIT } from "./controller.js";

// Below this the speed reads 0.0000 m/s, so the body has no direction to show.
const STILL_SPEED_METERS_PER_SECOND = 0.00005;

function formatMeasurement(value: number | undefined, decimals = 4): string {
  // A body without readouts (a target, or nothing selected) shows a short dash, so every cell keeps its height.
  if (value === undefined) {
    return "—";
  }

  if (!Number.isFinite(value)) {
    return "Unavailable";
  }

  const text = value.toFixed(decimals);
  return Number(text) === 0 ? (0).toFixed(decimals) : text;
}

interface Reading {
  readonly label: string;
  readonly symbol: ReactNode;
  readonly unit: string;
  readonly value: number | undefined;
  readonly decimals?: number;
}

function ReadingRows({ readings }: { readonly readings: readonly Reading[] }) {
  return (
    <dl className="readout-rows">
      {readings.map((reading) => {
        const available = reading.value !== undefined && Number.isFinite(reading.value);

        return (
          <div key={reading.label}>
            <dt>{reading.label}{reading.symbol !== "" && <span aria-hidden="true">{reading.symbol}</span>}</dt>
            {/* Hovering shows the snapshot's full-precision value; the text stays rounded for reading. */}
            <dd data-tip={available ? `${reading.value} ${reading.unit}` : undefined}>
              {formatMeasurement(reading.value, reading.decimals)}
              <small>{available ? reading.unit : ""}</small>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

// Which way the body moves, as an arrow on a small dial; flat when it is at rest or nothing is selected.
function DirectionDial({ velocity }: { readonly velocity: { readonly x: number; readonly y: number } | undefined }) {
  const speed = velocity === undefined ? 0 : Math.hypot(velocity.x, velocity.y);
  const moving = velocity !== undefined && Number.isFinite(speed) && speed >= STILL_SPEED_METERS_PER_SECOND;
  const tip = moving ? { x: 40 + 30 * velocity.x / speed, y: 40 - 30 * velocity.y / speed } : undefined;
  const head = (side: number) => tip === undefined || velocity === undefined ? "" : `${(tip.x - 8 * velocity.x / speed + side * 4.5 * velocity.y / speed).toFixed(1)},${(tip.y + 8 * velocity.y / speed + side * 4.5 * velocity.x / speed).toFixed(1)}`;

  return (
    <svg className="direction-dial" viewBox="0 0 80 80" aria-hidden="true">
      <circle cx={40} cy={40} r={34} />
      <path className="dial-cross" d="M6,40H74M40,6V74" />
      {tip !== undefined && <path className="dial-arrow" d={`M40,40L${tip.x.toFixed(1)},${tip.y.toFixed(1)}M${head(1)}L${tip.x.toFixed(1)},${tip.y.toFixed(1)}L${head(-1)}`} />}
      <circle className="dial-centre" cx={40} cy={40} r={2.5} />
    </svg>
  );
}

// The Readouts tab: the selected object's values from the displayed snapshot, never from drawn pixels, in three cards:
// where it is, how it moves, and (with the scene's bodies for its mass) its momentum and energy.
export function ObservationNotebook({ snapshot, selectedEntityId, bodies = [], targets = [] }: {
  snapshot: Snapshot;
  selectedEntityId: string | null;
  readonly bodies?: readonly Body[] | undefined;
  readonly targets?: readonly TargetTrigger[] | undefined;
}) {
  const ballColours = useStore(labStore, (state) => state.ballColours);
  const target = targets.find((item) => item.id === selectedEntityId);
  // A target is not in the snapshot; it never moves, so its scene pose is its position.
  const body = snapshot.bodies.find((item) => item.id === selectedEntityId) ?? (target === undefined ? undefined : { id: target.id, pose: target.pose, velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 } });
  const definition = bodies.find((item) => item.id === selectedEntityId);
  const moving = definition?.kind === "dynamic" ? definition : undefined;
  const fixed = definition?.kind === "static" ? definition : undefined;
  const entity = definition ?? target;
  const velocity = body?.velocity.linearMetersPerSecond;
  const spin = body?.velocity.angularRadiansPerSecond;
  const speed = velocity === undefined ? undefined : Math.hypot(velocity.x, velocity.y);
  const mass = moving?.massKilograms;
  // Older snapshots omit the work total, which means zero.
  const pullWorkJoules = snapshot.userInteractionWorkJoules ?? 0;

  return (
    <div className="readouts">
      <header className="readouts-head">
        <div>
          {/* The object's own colour, as in the scene list. */}
          {entity !== undefined && <span className="readouts-swatch" style={{ background: swatchColor(entity, bodies, ballColours) }} aria-hidden="true" />}
          <strong>{selectedEntityId === null ? "No object selected" : objectName(selectedEntityId)}</strong>
          {selectedEntityId !== null && body === undefined && <span>Measurement unavailable</span>}
          {pullWorkJoules !== 0 && <span>{pullWorkText(pullWorkJoules)}</span>}
        </div>
        <div className="readouts-clock">
          <span>Time <b>{formatMeasurement(snapshot.simulationTimeSeconds)}</b> s</span>
          <span>Tick <b>{snapshot.tick}</b></span>
        </div>
      </header>
      <div className="readout-cards">
        {/* A fixed object or a target never moves: its position and size. */}
        {target !== undefined || fixed !== undefined ? (
          <>
            <section className="readout-card is-position" aria-label="Position">
              <h4>Position</h4>
              <ReadingRows readings={[
                { label: "X", symbol: "", unit: "m", value: body?.pose.positionMeters.x },
                { label: "Y", symbol: "", unit: "m", value: body?.pose.positionMeters.y },
                { label: "Angle", symbol: "φ", unit: "°", value: body === undefined ? undefined : body.pose.angleRadians * 180 / Math.PI },
              ]} />
            </section>
            <section className="readout-card is-size" aria-label="Size">
              <h4>Size</h4>
              <ReadingRows readings={target !== undefined
                ? [{ label: "Radius", symbol: "r", unit: "m", value: target.shape.radiusMeters }]
                : fixed !== undefined ? [{ label: "Width", symbol: "", unit: "m", value: fixed.shape.widthMeters }, { label: "Height", symbol: "", unit: "m", value: fixed.shape.heightMeters }] : []} />
            </section>
          </>
        ) : (
          <>
        <section className="readout-card is-position" aria-label="Position">
          <h4>Position</h4>
          <ReadingRows readings={[
            { label: "X", symbol: "", unit: "m", value: body?.pose.positionMeters.x },
            { label: "Y", symbol: "", unit: "m", value: body?.pose.positionMeters.y },
            { label: "Angle", symbol: "φ", unit: "°", value: body === undefined ? undefined : body.pose.angleRadians * 180 / Math.PI },
          ]} />
        </section>
        <section className="readout-card is-velocity" aria-label="Velocity">
          <h4>Velocity</h4>
          <DirectionDial velocity={velocity} />
          <ReadingRows readings={[
            { label: "Velocity X", symbol: <>v<sub>x</sub></>, unit: "m/s", value: velocity?.x },
            { label: "Velocity Y", symbol: <>v<sub>y</sub></>, unit: "m/s", value: velocity?.y },
            { label: "Speed", symbol: "|v|", unit: "m/s", value: speed },
            { label: "Direction", symbol: "θ", unit: "°", value: velocity === undefined || speed === undefined || speed < STILL_SPEED_METERS_PER_SECOND ? undefined : Math.atan2(velocity.y, velocity.x) * 180 / Math.PI },
            { label: "Spin", symbol: "ω", unit: "rad/s", value: spin },
          ]} />
        </section>
        <section className="readout-card is-momentum" aria-label="Momentum and energy">
          <h4>Momentum and energy</h4>
          <ReadingRows readings={[
            { label: "Mass", symbol: "m", unit: "kg", value: mass },
            { label: "Momentum", symbol: "", unit: "kg·m/s", value: mass === undefined || speed === undefined ? undefined : mass * speed },
            { label: "Kinetic energy", symbol: "", unit: "J", value: moving === undefined || speed === undefined || spin === undefined ? undefined : 0.5 * moving.massKilograms * speed ** 2 + 0.5 * momentOfInertia(moving) * spin ** 2 },
          ]} />
        </section>
          </>
        )}
      </div>
    </div>
  );
}

// The Events tab: the run's events for the selection. The run keeps at most RUN_EVENT_LIMIT, so a full log says so.
// Empty, the timeline is drawn without events, its first row carrying the one line.
export function EventLog({ events, runEventCount, selectedEntityId }: {
  events: readonly SnapshotEvent[];
  runEventCount: number;
  selectedEntityId: string | null;
}) {
  return (
    <div className="event-log">
      {events.length === 0 ? (
        <ul className="event-list is-empty">
          <li>
            <time aria-hidden="true"><span className="ghost-line" /></time>
            <div><strong>{selectedEntityId === null || runEventCount === 0 ? "No events yet" : `No events for ${objectName(selectedEntityId)}`}</strong><span className="ghost-line" /></div>
          </li>
          {[0, 1].map((row) => <li key={row} aria-hidden="true"><time><span className="ghost-line" /></time><div><span className="ghost-line" /><span className="ghost-line" /></div></li>)}
        </ul>
      ) : (
        <ul className="event-list">
          {events.map((event) => {
            const description = describeEvent(event);

            return (
              <li key={event.id} className={event.kind === "targetEntered" ? "is-enter" : "is-hit"}>
                <time title={`${event.timeSeconds} s, tick ${event.tick}`}>{event.timeSeconds.toFixed(3)} s</time>
                <div><strong>{description.title}</strong><span>{description.detail}</span></div>
              </li>
            );
          })}
        </ul>
      )}
      {runEventCount >= RUN_EVENT_LIMIT && <p className="event-limit">{eventLimitNote(RUN_EVENT_LIMIT)}</p>}
    </div>
  );
}

// The Notes tab: the engine's notes about the displayed tick, in learner wording. With none, a quiet sheet and one line.
export function SimulationNotes({ diagnostics }: { diagnostics: readonly Diagnostic[] }) {
  if (diagnostics.length === 0) {
    return (
      <div className="notes-empty">
        <svg viewBox="0 0 64 64" width={64} height={64} aria-hidden="true">
          <rect className="notes-sheet" x={14} y={8} width={36} height={48} rx={4} />
          <path className="notes-rule" d="M22,22H42M22,30H42M22,38H32" />
          <circle className="notes-seal" cx={44} cy={44} r={10} />
          <path className="notes-check" d="M39.5,44.5L43,48L49,40.5" />
        </svg>
        <p>No notes</p>
      </div>
    );
  }

  return (
    <ul className="lab-diagnostics">
      {diagnostics.map((item, index) => <li key={index}>{describeDiagnostic(item)}</li>)}
    </ul>
  );
}
