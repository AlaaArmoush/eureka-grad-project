import { useLayoutEffect, useRef, type ReactNode } from "react";
import { ChevronRight } from "../icons.js";
import type { Body, Diagnostic, Snapshot, SnapshotEvent, TargetTrigger } from "@eureka/contracts";
import { useStore } from "zustand";
import { impactForHit, impactSpeeds, momentOfInertia, type RecordedCollision } from "./collision-readings.js";
import { positionText, readoutText, sizeUnit } from "./length-units.js";
import { swatchColor } from "./materials.js";
import { labStore } from "./store.js";
import { describeDiagnostic, eventLimitNote, objectName, pointText, pullWorkText } from "./lab-messages.js";
import { RUN_EVENT_LIMIT } from "./controller.js";
import { timescaleOf, timeText } from "./timescale.js";
import { trackLengthMeters } from "./tracks.js";

// Below this the speed reads 0.0000 m/s, so the body has no direction to show.
const STILL_SPEED_METERS_PER_SECOND = 0.00005;

function formatMeasurement(value: number | undefined, decimals = 4, hasFields = false): string {
  // A body without readouts (a target, or nothing selected) shows a short dash, so every cell keeps its height.
  if (value === undefined) {
    return "—";
  }

  if (!Number.isFinite(value)) {
    return "Unavailable";
  }

  const text = readoutText(value, decimals, hasFields);
  return Number(text) === 0 ? (0).toFixed(decimals) : text;
}

interface Reading {
  readonly label: string;
  readonly symbol: ReactNode;
  readonly unit: string;
  readonly value: number | undefined;
  readonly decimals?: number;
  // A place or a size, given in metres and shown as the grid counts.
  readonly length?: "x" | "y" | "size";
}

function ReadingRows({ readings }: { readonly readings: readonly Reading[] }) {
  const grid = useStore(labStore, (state) => state.grid);

  return (
    <dl className="readout-rows">
      {readings.map((reading) => {
        const available = reading.value !== undefined && Number.isFinite(reading.value);
        const unit = reading.length === undefined || !available ? undefined : reading.length === "size" ? sizeUnit(reading.value ?? 0, grid) : grid.unit;
        const text = unit === undefined ? formatMeasurement(reading.value, reading.decimals, grid.hasFields)
          : reading.length === "x" || reading.length === "y" ? positionText(reading.value ?? 0, reading.length, grid, 4) : formatMeasurement((reading.value ?? 0) / unit.meters);

        return (
          <div key={reading.label}>
            <dt>{reading.label}{reading.symbol !== "" && <span aria-hidden="true">{reading.symbol}</span>}</dt>
            {/* Hovering shows the snapshot's full-precision value; the text stays rounded for reading. */}
            <dd data-tip={available ? `${reading.value} ${reading.unit}` : undefined}>
              {text}
              <small>{available ? unit?.symbol ?? reading.unit : ""}</small>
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
  const unit = useStore(labStore, (state) => timescaleOf(state.timescaleSeconds).unit);
  const hasFields = useStore(labStore, (state) => state.grid.hasFields);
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
          {pullWorkJoules !== 0 && <span>{pullWorkText(pullWorkJoules, hasFields)}</span>}
        </div>
        <div className="readouts-clock">
          <span>Time <b>{formatMeasurement(snapshot.simulationTimeSeconds / unit.seconds)}</b> {unit.symbol}</span>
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
                { label: "X", symbol: "", unit: "m", length: "x", value: body?.pose.positionMeters.x },
                { label: "Y", symbol: "", unit: "m", length: "y", value: body?.pose.positionMeters.y },
                { label: "Angle", symbol: "φ", unit: "°", value: body === undefined ? undefined : body.pose.angleRadians * 180 / Math.PI },
              ]} />
            </section>
            <section className="readout-card is-size" aria-label="Size">
              <h4>Size</h4>
              <ReadingRows readings={target !== undefined
                ? [{ label: "Radius", symbol: "r", unit: "m", length: "size", value: target.shape.radiusMeters }]
                : fixed?.shape.kind === "box" ? [{ label: "Width", symbol: "", unit: "m", length: "size", value: fixed.shape.widthMeters }, { label: "Height", symbol: "", unit: "m", length: "size", value: fixed.shape.heightMeters }]
                  : fixed?.shape.kind === "track" ? [{ label: "Length", symbol: "", unit: "m", length: "size", value: trackLengthMeters(fixed.shape) }] : []} />
            </section>
          </>
        ) : (
          <>
        <section className="readout-card is-position" aria-label="Position">
          <h4>Position</h4>
          <ReadingRows readings={[
            { label: "X", symbol: "", unit: "m", length: "x", value: body?.pose.positionMeters.x },
            { label: "Y", symbol: "", unit: "m", length: "y", value: body?.pose.positionMeters.y },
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

// The Events tab: the run's events for the selection, one row each with the hit's measured speeds and bounce.
// A hit row has a button beside its name that opens that impact in the Collisions tab. The log keeps the newest event in view while scrolled to the bottom.
export function EventLog({ events, runEventCount, selectedEntityId, collisions, onOpenImpact, onChoose }: {
  events: readonly SnapshotEvent[];
  runEventCount: number;
  selectedEntityId: string | null;
  collisions: readonly RecordedCollision[];
  onOpenImpact: (contactId: string) => void;
  onChoose?: (() => void) | undefined;
}) {
  const timescale = useStore(labStore, (state) => state.timescaleSeconds);
  const logRef = useRef<HTMLDivElement>(null);
  const grid = useStore(labStore, (state) => state.grid);
  const following = useRef(true);

  useLayoutEffect(() => {
    const log = logRef.current;

    if (log !== null && following.current) {
      log.scrollTop = log.scrollHeight;
    }
  }, [events.length]);

  const head = (
    <thead>
      <tr><th>Time</th><th>Since last</th><th>Event</th><th>Where</th><th>Speed before</th><th>Speed after</th><th>Bounce</th></tr>
    </thead>
  );

  if (events.length === 0) {
    return (
      <div className="event-log">
        <table className="event-table is-empty">
          {head}
          <tbody>
            <tr><td colSpan={7}>{selectedEntityId === null || runEventCount === 0 ? "No events yet" : `No events for ${objectName(selectedEntityId)}`}</td></tr>
            {[0, 1].map((row) => <tr key={row} aria-hidden="true"><td colSpan={7}><span className="ghost-line" /></td></tr>)}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <div className="event-log" ref={logRef} onScroll={({ currentTarget: log }) => { following.current = log.scrollHeight - log.scrollTop - log.clientHeight < 8; }}>
      <table className="event-table">
        {head}
        <tbody>
          {events.map((event, index) => {
            const previous = events[index - 1];
            const impact = event.kind === "groundContact" ? impactForHit(collisions, event) : undefined;
            const speeds = impact === undefined ? undefined : impactSpeeds(impact.contact, event.bodyId);
            const open = impact === undefined ? undefined : () => {
              labStore.getState().selectEntity(event.bodyId);
              onChoose?.();
              onOpenImpact(impact.contact.id);
            };

            return (
              <tr key={event.id} className={event.kind === "targetEntered" ? "is-enter" : "is-hit"}>
                <td data-tip={`${event.timeSeconds} s, tick ${event.tick}`}>{timeText(event.timeSeconds, timescale)}</td>
                <td>{previous === undefined ? "–" : `+${timeText(event.timeSeconds - previous.timeSeconds, timescale)}`}</td>
                <td>
                  <span className="event-name">{event.kind === "targetEntered" ? `${objectName(event.bodyId)} entered ${objectName(event.targetId)}` : `${objectName(event.bodyId)} hit ${objectName(event.surfaceBodyId)}`}</span>
                  {open !== undefined && <button type="button" className="event-open" onClick={open}>Inspect in Collisions<ChevronRight size={12} aria-hidden="true" /></button>}
                </td>
                <td>{event.kind === "groundContact" ? pointText(event.pointMeters, grid) : "–"}</td>
                <td>{speeds === undefined ? "–" : `${readoutText(speeds.before, 2, grid.hasFields)} m/s`}</td>
                <td>{speeds === undefined ? "–" : `${readoutText(speeds.after, 2, grid.hasFields)} m/s`}</td>
                <td>{speeds?.bounce === undefined ? "–" : speeds.bounce.toFixed(2)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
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
