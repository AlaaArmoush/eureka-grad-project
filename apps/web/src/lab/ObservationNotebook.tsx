import { memo, useLayoutEffect, useRef, type ReactNode } from "react";
import { ChevronRight } from "../icons.js";
import type { Body, Diagnostic, FieldRegion, Snapshot, TargetTrigger } from "@eureka/contracts";
import { useStore } from "zustand";
import { momentOfInertia, strikerOf, timeOf, type RunEntry } from "./collision-readings.js";
import { isPlanet, isPoint, isSatellite, particleOf, regionObject, surfaceGravity } from "./field-objects.js";
import { chargeMeasure, componentOf, exactText, measureText, positionText, positionUnit, sizeUnit, speedMeasure, withoutNoise, type GridFrame, type Measure } from "./length-units.js";
import { swatchColor } from "./materials.js";
import { labStore } from "./store.js";
import { describeDiagnostic, eventLimitNote, objectName, pointText, pullWorkText } from "./lab-messages.js";
import { RUN_EVENT_LIMIT } from "./controller.js";
import { timeText, timeUnitFor } from "./timescale.js";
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

  const text = measureText(value, decimals, hasFields);
  return !hasFields && Number(text) === 0 ? (0).toFixed(decimals) : text;
}

interface Reading {
  readonly label: string;
  readonly symbol: ReactNode;
  readonly unit: string;
  readonly value: number | undefined;
  readonly decimals?: number;
  // A place or a size, given in metres and shown as the grid counts.
  readonly length?: "x" | "y" | "size";
  // The value in a unit of its own, where `unit` is the SI one.
  readonly shown?: Measure | undefined;
  // The equation the value comes from, on hovering the name.
  readonly tip?: string;
}

function ReadingRows({ readings }: { readonly readings: readonly Reading[] }) {
  const grid = useStore(labStore, (state) => state.grid);

  return (
    <dl className="readout-rows">
      {readings.map((reading) => {
        const available = reading.value !== undefined && Number.isFinite(reading.value);
        const unit = reading.length === undefined || !available ? undefined : reading.length === "size" ? sizeUnit(reading.value ?? 0, grid) : positionUnit(reading.value ?? 0, reading.length, grid);
        const text = available && reading.shown !== undefined ? reading.shown.text : unit === undefined ? formatMeasurement(reading.value, reading.decimals, grid.hasFields)
          : reading.length === "x" || reading.length === "y" ? positionText(reading.value ?? 0, reading.length, grid, 4) : formatMeasurement((reading.value ?? 0) / unit.meters, 4, grid.hasFields);

        return (
          <div key={reading.label}>
            <dt data-tip={reading.tip} tabIndex={reading.tip === undefined ? undefined : 0}>{reading.label}{reading.symbol !== "" && <span aria-hidden="true">{reading.symbol}</span>}</dt>
            {/* Hovering shows the snapshot's full-precision value; the text stays rounded for reading. */}
            <dd data-tip={available ? `${exactText(reading.value ?? 0)} ${reading.unit}` : undefined}>
              {text}
              <small>{available ? reading.shown?.unit ?? unit?.symbol ?? reading.unit : ""}</small>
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
export function ObservationNotebook({ snapshot, selectedEntityId, bodies = [], targets = [], regions = [] }: {
  snapshot: Snapshot;
  selectedEntityId: string | null;
  readonly bodies?: readonly Body[] | undefined;
  readonly targets?: readonly TargetTrigger[] | undefined;
  readonly regions?: readonly FieldRegion[] | undefined;
}) {
  const ballColours = useStore(labStore, (state) => state.ballColours);
  const unit = useStore(labStore, (state) => timeUnitFor(snapshot.simulationTimeSeconds, state.timescaleSeconds));
  const hasFields = useStore(labStore, (state) => state.grid.hasFields);
  const waits = useStore(labStore, ({ size, sizes, sizeOf }) => selectedEntityId !== null && sizes.length > 1 && sizeOf.has(selectedEntityId) && sizeOf.get(selectedEntityId) !== size);
  const target = targets.find((item) => item.id === selectedEntityId);
  const region = regions.find((item) => item.id === selectedEntityId);
  const definition = bodies.find((item) => item.id === selectedEntityId);
  const entity = definition ?? target ?? (region === undefined ? undefined : regionObject(region));
  // A target or region is not in the snapshot, and neither is a body just added during a run: those stand where the scene has them.
  const body = snapshot.bodies.find((item) => item.id === selectedEntityId) ?? (entity === undefined ? undefined : { pose: entity.pose, velocity: entity.kind === "dynamic" ? entity.velocity : { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 } });
  const moving = definition?.kind === "dynamic" ? definition : undefined;
  const fixed = definition?.kind === "static" ? definition : undefined;
  const sizeTitle = definition !== undefined && isPlanet(definition) ? "Size and mass" : definition?.chargeCoulombs === undefined ? "Size" : "Size and charge";
  const velocity = body?.velocity.linearMetersPerSecond;
  const spin = body?.velocity.angularRadiansPerSecond;
  const exactSpeed = velocity === undefined ? undefined : Math.hypot(velocity.x, velocity.y);
  const speed = hasFields && exactSpeed !== undefined ? withoutNoise(exactSpeed) : exactSpeed;
  const mass = moving?.massKilograms;
  // Nothing shows which way these, or a point, are turned.
  const looksUnturned = region !== undefined || target !== undefined || fixed?.shape.kind === "circle";
  const satellite = isSatellite(definition);
  const component = (value: number | undefined) => value === undefined ? undefined : componentOf(value, speed ?? 0, hasFields);
  const speedReading = (label: string, symbol: ReactNode, value: number | undefined): Reading => ({ label, symbol, unit: "m/s", value, shown: value !== undefined && satellite ? speedMeasure(value, true, 4, hasFields) : undefined });
  const angleReading = (label: string, symbol: string, radians: number | undefined): Reading => ({ label, symbol, unit: "°", value: radians === undefined ? undefined : radians * 180 / Math.PI });
  const chargeReadings: readonly Reading[] = definition?.chargeCoulombs === undefined ? [] : [{ label: "Charge", symbol: "q", unit: "C", value: definition.chargeCoulombs, shown: chargeMeasure(definition.chargeCoulombs, particleOf(definition) !== undefined) }];
  const electric = region?.electricFieldNewtonsPerCoulomb;
  const magnetic = region?.magneticFieldTeslas;
  const positionReadings: readonly Reading[] = [
    { label: "X", symbol: "", unit: "m", length: "x", value: body?.pose.positionMeters.x },
    { label: "Y", symbol: "", unit: "m", length: "y", value: body?.pose.positionMeters.y },
    ...(looksUnturned && hasFields || (moving !== undefined && isPoint(moving)) ? [] : [angleReading("Angle", "φ", body?.pose.angleRadians)]),
  ];

  function sizeReadings(): readonly Reading[] {
    const size = (label: string, symbol: string, value: number): Reading => ({ label, symbol, unit: "m", length: "size", value });
    const shape = target?.shape ?? fixed?.shape;

    if (region !== undefined) {
      return [size("Width", "", region.widthMeters), size("Height", "", region.heightMeters)];
    }

    if (shape === undefined) {
      return [];
    }

    return shape.kind === "circle" ? [size("Radius", "r", shape.radiusMeters)]
      : shape.kind === "box" ? [size("Width", "", shape.widthMeters), size("Height", "", shape.heightMeters)]
        : [size("Length", "", trackLengthMeters(shape))];
  }

  const planetReadings: readonly Reading[] = fixed === undefined || !isPlanet(fixed) ? [] : [
    { label: "Mass", symbol: "M", unit: "kg", value: fixed.attractingMassKilograms },
    { label: "Surface gravity", symbol: "g", tip: "g = GM/R²", unit: "m/s²", value: surfaceGravity(fixed), shown: { text: measureText(Number(surfaceGravity(fixed).toPrecision(3)), 2, true), unit: "m/s²" } },
  ];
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
        {/* The clock shown is not that of an object of another size. */}
        {!waits && (
          <div className="readouts-clock">
            <span>Time <b>{formatMeasurement(snapshot.simulationTimeSeconds / unit.seconds, 4, hasFields)}</b> {unit.symbol}</span>
            <span>Tick <b>{snapshot.tick}</b></span>
          </div>
        )}
      </header>
      <div className="readout-cards">
        {/* What never moves: its position, its size and what it acts with. */}
        {target !== undefined || fixed !== undefined || region !== undefined ? (
          <>
            <section className="readout-card is-position" aria-label="Position">
              <h4>Position</h4>
              <ReadingRows readings={positionReadings} />
            </section>
            <section className="readout-card is-size" aria-label={sizeTitle}>
              <h4>{sizeTitle}</h4>
              <ReadingRows readings={[...sizeReadings(), ...planetReadings, ...chargeReadings]} />
            </section>
            {region !== undefined && (
              <section className="readout-card is-field" aria-label="Field">
                <h4>Field</h4>
                <ReadingRows readings={[
                  ...(electric === undefined ? [] : [{ label: "Electric field", symbol: "E", unit: "N/C", value: Math.hypot(electric.x, electric.y) }, angleReading("Direction", "θ", Math.atan2(electric.y, electric.x))]),
                  ...(magnetic === undefined ? [] : [{ label: "Magnetic field", symbol: "B", unit: "T", value: Math.abs(magnetic), shown: { text: measureText(Math.abs(magnetic), 4, true), unit: magnetic > 0 ? "T out of page" : "T into page" } }]),
                ]} />
              </section>
            )}
          </>
        ) : (
          <>
        <section className="readout-card is-position" aria-label="Position">
          <h4>Position</h4>
          <ReadingRows readings={positionReadings} />
        </section>
        <section className="readout-card is-velocity" aria-label="Velocity">
          <h4>Velocity</h4>
          <DirectionDial velocity={velocity} />
          <ReadingRows readings={[
            speedReading("Velocity X", <>v<sub>x</sub></>, component(velocity?.x)),
            speedReading("Velocity Y", <>v<sub>y</sub></>, component(velocity?.y)),
            speedReading("Speed", "|v|", speed),
            angleReading("Direction", "θ", velocity === undefined || speed === undefined || speed < STILL_SPEED_METERS_PER_SECOND ? undefined : Math.atan2(component(velocity.y) ?? 0, velocity.x)),
            ...(moving !== undefined && isPoint(moving) ? [] : [{ label: "Spin", symbol: "ω", unit: "rad/s", value: spin }]),
          ]} />
        </section>
        <section className="readout-card is-momentum" aria-label="Momentum and energy">
          <h4>Momentum and energy</h4>
          <ReadingRows readings={[
            { label: "Mass", symbol: "m", unit: "kg", value: mass },
            ...chargeReadings,
            { label: "Momentum", symbol: "p", tip: "p = mv", unit: "kg·m/s", value: mass === undefined || speed === undefined ? undefined : mass * speed },
            { label: "Kinetic energy", symbol: "K", tip: "K = ½mv² + ½Iω²", unit: "J", value: moving === undefined || speed === undefined || spin === undefined ? undefined : 0.5 * moving.massKilograms * speed ** 2 + 0.5 * momentOfInertia(moving) * spin ** 2 },
          ]} />
        </section>
          </>
        )}
      </div>
    </div>
  );
}

// A hit row has a button beside its name that opens that impact in the Collisions tab.
const EventRow = memo(function EventRow({ entry, previousSeconds, timescale, grid, onOpenImpact, onChoose }: {
  entry: RunEntry;
  previousSeconds: number | undefined;
  timescale: number;
  grid: GridFrame;
  onOpenImpact: (contactId: string) => void;
  onChoose?: (() => void) | undefined;
}) {
  const hit = "contact" in entry ? entry : undefined;
  const { timeSeconds, tick } = "contact" in entry ? entry.contact : entry;
  const striker = hit === undefined ? undefined : strikerOf(hit);
  const satellite = isSatellite(hit?.bodies.find((item) => item.id === striker?.id));
  const speedText = (value: number | undefined): string => {
    const shown = value === undefined ? undefined : speedMeasure(value, satellite, 2, grid.hasFields);
    return shown === undefined ? "–" : `${shown.text} ${shown.unit}`;
  };
  const open = hit === undefined || striker === undefined ? undefined : () => {
    labStore.getState().selectEntity(striker.id);
    onChoose?.();
    onOpenImpact(hit.contact.id);
  };

  return (
    <tr className={hit === undefined ? "is-enter" : "is-hit"}>
      <td data-tip={`${exactText(timeSeconds)} s, tick ${tick}`}>{timeText(timeSeconds, timescale)}</td>
      <td>{previousSeconds === undefined ? "–" : `+${timeText(timeSeconds - previousSeconds, timescale)}`}</td>
      <td>
        <span className="event-name">{"contact" in entry ? `${objectName(striker?.id ?? "")} hit ${objectName(striker?.otherId ?? "")}` : `${objectName(entry.bodyId)} entered ${objectName(entry.targetId)}`}</span>
        {open !== undefined && <button type="button" className="event-open" onClick={open}>Inspect in Collisions<ChevronRight size={12} aria-hidden="true" /></button>}
      </td>
      <td>{hit === undefined ? "–" : pointText(hit.contact.pointMeters, grid)}</td>
      <td>{speedText(striker?.before)}</td>
      <td>{speedText(striker && componentOf(striker.after, striker.before, grid.hasFields))}</td>
      <td>{hit === undefined ? "–" : hit.bounce.toFixed(2)}</td>
    </tr>
  );
});

// The Events tab: the run's hits and target entries for the selection, one row each with the hit's measured speeds and bounce.
// The log keeps the newest event in view while scrolled to the bottom.
export const EventLog = memo(function EventLog({ entries, runEntryCount, selectedEntityId, onOpenImpact, onChoose }: {
  entries: readonly RunEntry[];
  runEntryCount: number;
  selectedEntityId: string | null;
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
  }, [entries.length]);

  const head = (
    <thead>
      <tr><th>Time</th><th>Since last</th><th>Event</th><th>Where</th><th>Speed before</th><th>Speed after</th><th>Bounce</th></tr>
    </thead>
  );

  if (entries.length === 0) {
    return (
      <div className="event-log">
        <table className="event-table is-empty">
          {head}
          <tbody>
            <tr><td colSpan={7}>{selectedEntityId === null || runEntryCount === 0 ? "No events yet" : `No events for ${objectName(selectedEntityId)}`}</td></tr>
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
          {entries.map((entry, index) => {
            const previous = entries[index - 1];
            return <EventRow key={"contact" in entry ? entry.contact.id : entry.id} entry={entry} previousSeconds={previous === undefined ? undefined : timeOf(previous)} timescale={timescale} grid={grid} onOpenImpact={onOpenImpact} onChoose={onChoose} />;
          })}
        </tbody>
      </table>
      {runEntryCount >= RUN_EVENT_LIMIT && <p className="event-limit">{eventLimitNote(RUN_EVENT_LIMIT)}</p>}
    </div>
  );
});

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
