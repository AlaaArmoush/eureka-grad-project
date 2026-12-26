import { TEXT_LIMIT, type OpticalElement } from "@eureka/contracts";
import { textObject } from "./text-objects.js";
import { drawnOptics, litScene, OPTIC_NAMES, opticKind, opticObject, sensorLight } from "./optic-objects.js";
import { memo, useLayoutEffect, useRef, type CSSProperties, type ReactNode, useState } from "react";
import { ChevronRight, Pencil } from "../icons.js";
import type { DynamicBody, Joint, SceneDefinition, Snapshot, SnapshotBody, TargetEnteredEvent } from "@eureka/contracts";
import { useStore } from "zustand";
import { momentOfInertia, strikerOf, timeOf, type RunEntry } from "./collision-readings.js";
import { isPulley, ropeLengthMeters } from "./authoring.js";
import { isPlanet, isPoint, isSatellite, particleOf, regionObject, surfaceGravity } from "./field-objects.js";
import { chargeMeasure, componentOf, exactText, measureText, positionText, positionUnit, powerText, sizeUnit, speedMeasure, withoutNoise, type GridFrame, type Measure } from "./length-units.js";
import { freeBodyFor, type FreeBodyForce, type LabSnapshot, springPullNewtons } from "./free-body.js";
import { TONES } from "./art/palette.js";
import { swatchColor } from "./materials.js";
import { cssColor, jointColors } from "./object-style.js";
import type { SwingRecord } from "./oscillation-readings.js";
import { ownScene } from "./sizes.js";
import { labStore } from "./store.js";
import { NameInput } from "./NameInput.js";
import { eventLimitNote, objectName, pointText, pullWorkText } from "./lab-messages.js";
import { RUN_EVENT_LIMIT } from "./controller.js";
import { timeText, timeUnitFor } from "./timescale.js";
import { trackLengthMeters } from "./tracks.js";

// Below this the speed reads 0.0000 m/s, so the body has no direction to show.
export const STILL_SPEED_METERS_PER_SECOND = 0.00005;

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
  // All of them where there can be several, such as the tension on each side of a pulley.
  readonly values?: readonly number[] | undefined;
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
            <dd data-tip={available ? `${(reading.values ?? [reading.value ?? 0]).map(exactText).join(" / ")} ${reading.unit}` : undefined}>
              {text}
              <small>{available ? reading.shown?.unit ?? unit?.symbol ?? reading.unit : ""}</small>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

// One box of readings under a heading in the colour the canvas uses for the same idea, in two lines. Every column is as wide as in the other boxes; `share` makes wider ones.
function ReadoutCard({ kind, title, readings, columns = Math.max(1, Math.ceil(readings.length / 2)), share = 1, children }: {
  readonly kind: "position" | "velocity" | "momentum" | "forces" | "size" | "field";
  readonly title: string;
  readonly readings: readonly Reading[];
  readonly columns?: number;
  readonly share?: number;
  readonly children?: ReactNode;
}) {
  // Several values in one place need more room than one.
  const most = Math.max(1, ...readings.map(({ values }) => values?.length ?? 1));

  return (
    <section className={`readout-card is-${kind}`} aria-label={title} style={{ flexGrow: columns * share * (1 + 0.45 * (most - 1)), "--columns": columns } as CSSProperties}>
      <h4>{title}</h4>
      {children}
      <ReadingRows readings={readings} />
    </section>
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

// One value per rope side, rod, spring or push. Undefined while it is not known.
function forceReading(label: string, symbol: ReactNode, given: readonly number[] | undefined, hasFields: boolean): Reading {
  const values = given?.length === 0 ? [0] : given;
  const text = values?.map((value) => measureText(!hasFields && Math.abs(value) < 0.005 ? 0 : value, 2, hasFields).replace("-", "−")).join(" / ") ?? "";
  return { label, symbol, unit: "N", value: values?.[0], values, shown: { text, unit: "N" } };
}

// What acts on a ball, box, particle or satellite in this scene has a row from the start, also while it is zero.
function forceReadings(scene: SceneDefinition, body: DynamicBody | undefined, freeBody: ReturnType<typeof freeBodyFor> | undefined, hasFields: boolean, pulled: boolean): readonly Reading[] {
  // Beside the largest force, rounding across the solver would look like a small one.
  const largest = Math.max(0, ...(freeBody?.forces ?? []).map(({ forceNewtons: { x, y } }) => Math.hypot(x, y)));
  const reading = (label: string, symbol: ReactNode, values: readonly number[] | undefined) => forceReading(label, symbol, values?.map((value) => componentOf(value, largest, hasFields)), hasFields);
  const isCharged = (body?.chargeCoulombs ?? 0) !== 0;
  const regions = scene.regions ?? [];
  const fields = [
    { kind: "electric", label: "Electric", symbol: <>F<sub>e</sub></>, acts: isCharged && (regions.some((region) => region.electricFieldNewtonsPerCoulomb !== undefined) || scene.bodies.some((other) => other.id !== body?.id && (other.chargeCoulombs ?? 0) !== 0)) },
    { kind: "magnetic", label: "Magnetic", symbol: <>F<sub>b</sub></>, acts: isCharged && regions.some((region) => region.magneticFieldTeslas !== undefined) },
    { kind: "planet", label: "Gravity", symbol: <>F<sub>g</sub></>, acts: body !== undefined && scene.bodies.some(isPlanet) },
  ].filter(({ acts }) => acts).map(({ kind, label, symbol }) => {
    const force = freeBody?.forces.find((candidate) => candidate.kind === kind)?.forceNewtons;
    return reading(label, symbol, force === undefined ? undefined : [Math.hypot(force.x, force.y)]);
  });

  const of = (kind: FreeBodyForce["kind"]) => {
    const force = freeBody?.forces.find((candidate) => candidate.kind === kind)?.forceNewtons;
    return force === undefined ? undefined : [Math.hypot(force.x, force.y)];
  };
  const { gravityMetersPerSecondSquared: gravity, linearDragKilogramsPerSecond: drag } = scene.environment;
  const weight = gravity.x === 0 && gravity.y === 0 ? [] : [reading("Weight", "mg", of("gravity"))];
  const others = [
    ...(drag === 0 ? [] : [reading("Air resistance", <>F<sub>d</sub></>, of("drag"))]),
    ...(pulled ? [reading("Your pull", <>F<sub>p</sub></>, of("pull"))] : []),
  ];

  // A point is not tied, rubbed or turned.
  if (body !== undefined && isPoint(body)) {
    return [...weight, ...fields, ...others];
  }

  const known = freeBody?.source === "engine";
  return [
    ...weight,
    reading("Normal", "N", freeBody?.normalNewtons === undefined ? undefined : [freeBody.normalNewtons]),
    reading("Tension", "T", freeBody?.tensionsNewtons),
    reading("Friction", "f", freeBody?.frictionNewtons === undefined ? undefined : [freeBody.frictionNewtons]),
    ...(scene.joints?.some((joint) => joint.kind === "spring" && (joint.bodyAId === body?.id || joint.bodyBId === body?.id)) === true ? [reading("Spring force", <>F<sub>s</sub></>, known ? freeBody.springsNewtons : undefined)] : []),
    ...(scene.sinusoidalForces?.some((force) => force.bodyId === body?.id) === true ? [reading("Push force", "F", known ? freeBody.drivesNewtons : undefined)] : []),
    ...fields,
    ...others,
  ];
}

// Four digits, as a power of ten where the plain number would be written 1.2e-7.
function inertiaText(value: number, hasFields: boolean): string {
  const text = String(Number(value.toPrecision(4)));
  return hasFields ? measureText(value, 4, true) : value >= 0.01 ? value.toFixed(4) : text.includes("e") ? powerText(value, 4) : text;
}

// A rope, rod or spring: how long it is and how hard it pulls. A pin: where it is.
function JointCards({ joint, scene, snapshot, known, bodyOf }: { readonly joint: Joint; readonly scene: SceneDefinition; readonly snapshot: Snapshot; readonly known: boolean; bodyOf(id: string): SnapshotBody | undefined }) {
  const hasFields = useStore(labStore, (state) => state.grid.hasFields);

  if (joint.kind === "pin") {
    return <ReadoutCard kind="position" title="Position" columns={2} readings={[{ label: "X", symbol: "", unit: "m", length: "x", value: joint.anchorMeters.x }, { label: "Y", symbol: "", unit: "m", length: "y", value: joint.anchorMeters.y }]} />;
  }

  const [a, b] = [bodyOf(joint.bodyAId), bodyOf(joint.bodyBId)];
  const placed = scene.bodies.map((body) => ({ ...body, pose: bodyOf(body.id)?.pose ?? body.pose }));
  const length = (label: string, symbol: string, value: number | undefined): Reading => ({ label, symbol, unit: "m", length: "size", value });
  const force = (label: string, symbol: ReactNode, value: number | undefined): Reading => forceReading(label, symbol, value === undefined || !known ? undefined : [value], hasFields);
  const apart = a === undefined || b === undefined ? undefined : Math.hypot(b.pose.positionMeters.x - a.pose.positionMeters.x, b.pose.positionMeters.y - a.pose.positionMeters.y);
  const rope = snapshot.ropes?.find(({ ropeId }) => ropeId === joint.id);
  const used = joint.kind === "rope" ? ropeLengthMeters(placed, joint) : undefined;
  // Within the solver's rounding a rope is taut.
  const slack = joint.kind !== "rope" || used === undefined ? undefined : joint.lengthMeters - used > 1e-3 * joint.lengthMeters ? joint.lengthMeters - used : 0;
  const [lengths, title, forces]: readonly [readonly Reading[], string, readonly Reading[]] = joint.kind === "spring"
    ? [[length("Length", "L", apart), length("Stretch", "ΔL", apart === undefined ? undefined : apart - joint.restLengthMeters)], "Force", [force("Spring force", <>F<sub>s</sub></>, a === undefined || b === undefined ? undefined : springPullNewtons(joint, a, b))]]
    : [[length("Length", "L", joint.lengthMeters), ...(joint.kind === "rope" ? [length("Slack", "", slack)] : [])], "Tension", joint.kind === "rod"
      ? [force("Tension", "T", snapshot.rods?.find(({ rodId }) => rodId === joint.id)?.tensionNewtons)]
      : [force(`Tension at ${objectName(joint.bodyAId)}`, "", rope?.tensionANewtons), force(`Tension at ${objectName(joint.bodyBId)}`, "", rope?.tensionBNewtons)]];

  return (
    <>
      <ReadoutCard kind="size" title="Length" readings={lengths} />
      <ReadoutCard kind="forces" title={title} readings={forces} />
    </>
  );
}

// The Readouts tab: the selected object's values from the displayed snapshot, never from drawn pixels, in four cards:
// where it is, how it moves, its momentum and energy, and the forces on it.
export function ObservationNotebook({ snapshot, selectedEntityId, scene, runEvents, editsQueued, swing, onRename }: {
  // Missing while the scene is locked.
  readonly onRename: ((entityId: string, text: string) => void) | undefined;
  snapshot: LabSnapshot;
  selectedEntityId: string | null;
  readonly scene: SceneDefinition;
  // The run's target entries, which turn lights on.
  readonly runEvents: readonly TargetEnteredEvent[];
  // A queued paused edit makes the last tick describe the old scene, so its forces are not shown then.
  readonly editsQueued: boolean;
  // The swing of the selected body, or of the body the selected joint holds.
  readonly swing: SwingRecord | undefined;
}) {
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const { bodies, triggers: targets, regions = [] } = scene;
  const ballColours = useStore(labStore, (state) => state.ballColours);
  const unit = useStore(labStore, (state) => timeUnitFor(snapshot.simulationTimeSeconds, state.timescaleSeconds));
  const hasFields = useStore(labStore, (state) => state.grid.hasFields);
  const sizeOf = useStore(labStore, (state) => state.sizeOf);
  const periodUnit = useStore(labStore, (state) => timeUnitFor(swing?.periodSeconds ?? 0, state.timescaleSeconds));
  const waits = useStore(labStore, ({ size, sizes, sizeOf }) => selectedEntityId !== null && sizes.length > 1 && sizeOf.has(selectedEntityId) && sizeOf.get(selectedEntityId) !== size);
  const target = targets.find((item) => item.id === selectedEntityId);
  const region = regions.find((item) => item.id === selectedEntityId);
  const definition = bodies.find((item) => item.id === selectedEntityId);
  const joint = scene.joints?.find((item) => item.id === selectedEntityId);
  const element = scene.optics?.find((item) => item.id === selectedEntityId);
  const line = scene.texts?.find((item) => item.id === selectedEntityId);
  const entity = definition ?? target ?? (line !== undefined ? textObject(line) : region !== undefined ? regionObject(region) : element === undefined ? undefined : opticObject(element));
  // A target or region is not in the snapshot, and neither is a body just added during a run: those stand where the scene has them.
  const body = snapshot.bodies.find((item) => item.id === selectedEntityId) ?? (entity === undefined ? undefined : { pose: entity.pose, velocity: entity.kind === "dynamic" ? entity.velocity : { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 } });
  const bodyOf = (id: string): SnapshotBody | undefined => {
    const placed = bodies.find((item) => item.id === id);
    return snapshot.bodies.find((item) => item.id === id) ?? (placed === undefined ? undefined : { id, pose: placed.pose, velocity: placed.kind === "dynamic" ? placed.velocity : { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 } });
  };
  const moving = definition?.kind === "dynamic" ? definition : undefined;
  const point = moving !== undefined && isPoint(moving);
  const forcesScene = moving === undefined ? scene : ownScene(scene, sizeOf, moving.id);
  const freeBody = moving === undefined ? undefined : freeBodyFor(forcesScene, snapshot, moving, !editsQueued);
  const forces = forceReadings(forcesScene, moving, freeBody, hasFields, moving !== undefined && snapshot.handPull?.bodyId === moving.id);
  const turning = freeBody?.angularAccelerationRadiansPerSecondSquared;
  const spinUp = turning === undefined ? undefined : Math.abs(turning) < 0.005 ? 0 : Number(turning.toPrecision(3));
  const inertia = moving === undefined ? undefined : momentOfInertia(moving);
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
  // An everyday body's motion has four decimals in every scene; a power of ten is for particles and satellites.
  const motionReading = (label: string, symbol: ReactNode, unit: string, value: number | undefined): Reading => ({ label, symbol, unit, value, shown: value !== undefined && hasFields && !point && Math.abs(value) < 0.01 ? { text: String(Number(value.toFixed(4)) + 0).replace("-", "−"), unit } : undefined });
  const speedReading = (label: string, symbol: ReactNode, value: number | undefined): Reading => value !== undefined && satellite ? { label, symbol, unit: "m/s", value, shown: speedMeasure(value, true, 4, hasFields) } : motionReading(label, symbol, "m/s", value);
  const angleReading = (label: string, symbol: string, radians: number | undefined): Reading => motionReading(label, symbol, "°", radians === undefined ? undefined : radians * 180 / Math.PI);
  const chargeReadings: readonly Reading[] = definition?.chargeCoulombs === undefined ? [] : [{ label: "Charge", symbol: "q", unit: "C", value: definition.chargeCoulombs, shown: chargeMeasure(definition.chargeCoulombs, particleOf(definition) !== undefined) }];
  const electric = region?.electricFieldNewtonsPerCoulomb;
  const magnetic = region?.magneticFieldTeslas;
  const positionReadings: readonly Reading[] = [
    { label: "X", symbol: "", unit: "m", length: "x", value: body?.pose.positionMeters.x },
    { label: "Y", symbol: "", unit: "m", length: "y", value: body?.pose.positionMeters.y },
    ...(looksUnturned && hasFields || point ? [] : [angleReading("Angle", "φ", body?.pose.angleRadians)]),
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
  // The key numbers of the selected optical element. A sensor reads the light as it falls on it now.
  function opticReadings(shown: OpticalElement): readonly Reading[] {
    const length = (label: string, symbol: string, value: number): Reading => ({ label, symbol, unit: "m", length: "size", value });
    const number = (label: string, symbol: string, value: number, unit = "", decimals = 0): Reading => ({ label, symbol, unit, value, decimals });

    switch (shown.kind) {
      case "light": return [
        ...(opticKind(shown) === "laser" ? [] : [number("Rays", "", shown.rayCount)]),
        ...(shown.beamWidthMeters > 0 ? [length("Beam width", "", shown.beamWidthMeters)] : []),
        ...(shown.spreadRadians > 0 ? [number("Spread", "", shown.spreadRadians * 180 / Math.PI, "°", 1)] : []),
        ...(opticKind(shown) === "laser" && shown.wavelengthMeters !== "white" ? [number("Wavelength", "λ", (shown.wavelengthMeters ?? 589.3e-9) * 1e9, "nm", 1)] : []),
      ];
      case "mirror": return [
        length("Length", "", shown.lengthMeters),
        ...(shown.radiusMeters === undefined ? [] : [length("Radius", "R", shown.radiusMeters), length("Focal length", "f", shown.radiusMeters / 2)]),
        number("Reflectivity", "", (shown.reflectivity ?? 1) * 100, "%"),
      ];
      case "lens": return [length("Focal length", "f", shown.focalLengthMeters), length("Height", "", shown.heightMeters)];
      case "glass": return [
        number("Refractive index", "n", shown.refractiveIndex, "", 2),
        ...(shown.shape.kind === "block" ? [length("Width", "", shown.shape.widthMeters), length("Height", "", shown.shape.heightMeters)] : [length("Side", "", shown.shape.sideMeters), number("Apex", "", shown.shape.apexRadians * 180 / Math.PI, "°", 1)]),
      ];
      case "sensor": {
        const drawn = drawnOptics(scene, (id) => editsQueued ? undefined : snapshot.bodies.find((item) => item.id === id)?.pose);
        return [number("Light", "", 100 * (sensorLight(litScene(drawn.scene, new Set(runEvents.map(({ targetId }) => targetId))), drawn.bodies).get(shown.id) ?? 0), "%"), length("Length", "", shown.lengthMeters)];
      }
    }
  }
  const optic = element === undefined ? [] : opticReadings(element);
  // Older snapshots omit the work total, which means zero.
  const pullWorkJoules = snapshot.userInteractionWorkJoules ?? 0;

  return (
    <div className="readouts">
      <header className="readouts-head">
        <div>
          {/* The object's own colour, as in the scene list. */}
          {(entity !== undefined || joint !== undefined) && <span className="readouts-swatch" style={{ background: entity === undefined ? cssColor(jointColors[joint?.kind ?? "rope"]) : entity.kind === "dynamic" && isPulley(scene, entity) ? cssColor(TONES.slate.rim) : swatchColor(entity, bodies, ballColours) }} aria-hidden="true" />}
          <strong>
            {selectedEntityId === null ? "No object selected"
              : onRename === undefined ? objectName(selectedEntityId)
                : renamingId === selectedEntityId ? <NameInput name={objectName(selectedEntityId)} limit={line === undefined ? undefined : TEXT_LIMIT} onDone={(text) => { setRenamingId(null); if (text !== null) onRename(selectedEntityId, text); }} />
                  : <button type="button" className="name-button" onClick={() => setRenamingId(selectedEntityId)}>{objectName(selectedEntityId)}</button>}
          </strong>
          {selectedEntityId !== null && onRename !== undefined && renamingId !== selectedEntityId && <button type="button" className="rename-button" aria-label="Rename" data-tip="Rename" onClick={() => setRenamingId(selectedEntityId)}><Pencil size={15} /></button>}
          {selectedEntityId !== null && body === undefined && joint === undefined && <span>Measurement unavailable</span>}
          {pullWorkJoules !== 0 && <span>{pullWorkText(pullWorkJoules, hasFields)}</span>}
        </div>
        {/* The clock shown is not that of an object of another size. */}
        {!waits && (
          <div className="readouts-clock">
            {swing !== undefined && (
              <>
                <span>Period T <b>{swing.periodSeconds === undefined ? "—" : (swing.periodSeconds / periodUnit.seconds).toFixed(3)}</b>{swing.periodSeconds !== undefined && ` ${periodUnit.symbol}`}</span>
                <span>Swings <b>{snapshot.tick === 0 ? "—" : swing.fullSwings}</b></span>
              </>
            )}
            <span>Time <b>{formatMeasurement(snapshot.simulationTimeSeconds / unit.seconds, 4, hasFields)}</b> {unit.symbol}</span>
            <span>Tick <b>{snapshot.tick}</b></span>
          </div>
        )}
      </header>
      {/* Many forces, or a charge, leave the velocity no room for its dial on a laptop. */}
      <div className={joint === undefined && element === undefined && line === undefined ? "readout-cards" : "readout-cards is-joint"} data-crowded={forces.length > 4 || (!point && chargeReadings.length > 0) ? "" : undefined}>
        {/* What never moves: its position, its size and what it acts with. */}
        {joint !== undefined ? <JointCards joint={joint} scene={scene} snapshot={snapshot} known={snapshot.tick > 0 && !editsQueued} bodyOf={bodyOf} /> : element !== undefined ? (
          <>
            <ReadoutCard kind="position" title="Position" columns={2} readings={positionReadings} />
            {optic.length > 0 && <ReadoutCard kind="size" title={OPTIC_NAMES[opticKind(element)]} columns={2} readings={optic} />}
          </>
        ) : line !== undefined ? (
          <>
            <ReadoutCard kind="position" title="Position" columns={2} readings={positionReadings} />
            <ReadoutCard kind="size" title="Text" columns={2} readings={[{ label: "Size", symbol: "", unit: "m", length: "size", value: line.heightMeters }]} />
          </>
        ) : target !== undefined || fixed !== undefined || region !== undefined ? (
          <>
            <ReadoutCard kind="position" title="Position" columns={2} readings={positionReadings} />
            <ReadoutCard kind="size" title={sizeTitle} columns={2} readings={[...sizeReadings(), ...planetReadings, ...chargeReadings]} />
            {region !== undefined && (
              <ReadoutCard kind="field" title="Field" columns={2} share={1.45} readings={[
                ...(electric === undefined ? [] : [{ label: "Electric field", symbol: "E", unit: "N/C", value: Math.hypot(electric.x, electric.y) }, angleReading("Direction", "θ", Math.atan2(electric.y, electric.x))]),
                ...(magnetic === undefined ? [] : [{ label: "Magnetic field", symbol: "B", unit: "T", value: Math.abs(magnetic), shown: { text: measureText(Math.abs(magnetic), 4, true), unit: magnetic > 0 ? "T out of page" : "T into page" } }]),
              ]} />
            )}
          </>
        ) : (
          <>
            <ReadoutCard kind="position" title="Position" readings={positionReadings} />
            <ReadoutCard kind="velocity" title="Velocity" readings={[
              speedReading("Speed", "|v|", speed),
              angleReading("Direction", "θ", velocity === undefined || speed === undefined || speed < STILL_SPEED_METERS_PER_SECOND ? undefined : Math.atan2(component(velocity.y) ?? 0, velocity.x)),
              ...(point ? [] : [motionReading("Spin", "ω", "rad/s", spin)]),
              speedReading("Velocity X", <>v<sub>x</sub></>, component(velocity?.x)),
              speedReading("Velocity Y", <>v<sub>y</sub></>, component(velocity?.y)),
              ...(point ? [] : [{ label: "Angular accel.", symbol: "α", unit: "rad/s²", decimals: 2, value: spinUp }]),
            ]}><DirectionDial velocity={velocity} /></ReadoutCard>
            <ReadoutCard kind="momentum" title="Momentum and energy" readings={[
              { label: "Mass", symbol: "m", unit: "kg", value: mass },
              { label: "Momentum", symbol: "p", tip: "p = mv", unit: "kg·m/s", value: mass === undefined || speed === undefined ? undefined : mass * speed },
              ...chargeReadings,
              { label: "Kinetic energy", symbol: "K", tip: "K = ½mv² + ½Iω²", unit: "J", value: moving === undefined || speed === undefined || spin === undefined ? undefined : 0.5 * moving.massKilograms * speed ** 2 + 0.5 * momentOfInertia(moving) * spin ** 2 },
              ...(point ? [] : [{ label: "Inertia", symbol: "I", unit: "kg·m²", value: inertia, shown: { text: inertiaText(inertia ?? 0, hasFields), unit: "kg·m²" } }]),
            ]} />
            {forces.length > 0 && <ReadoutCard kind="forces" title="Forces" readings={forces} />}
          </>
        )}
      </div>
    </div>
  );
}

// A hit row has a button beside its name that opens that impact in the Collisions tab.
const EventRow = memo(function EventRow({ entry, previousSeconds, timescale, grid, onOpenImpact }: {
  entry: RunEntry;
  previousSeconds: number | undefined;
  timescale: number;
  grid: GridFrame;
  onOpenImpact: (contactId: string) => void;
}) {
  // Drawn again when a name changes.
  useStore(labStore, (state) => state.objectNames);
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
// The log keeps the newest event in view while scrolled to the bottom, except under the pointer, where rows must hold still.
export const EventLog = memo(function EventLog({ entries, runEntryCount, selectedEntityId, onOpenImpact }: {
  entries: readonly RunEntry[];
  runEntryCount: number;
  selectedEntityId: string | null;
  onOpenImpact: (contactId: string) => void;
}) {
  // Drawn again when a name changes.
  useStore(labStore, (state) => state.objectNames);
  const timescale = useStore(labStore, (state) => state.timescaleSeconds);
  const logRef = useRef<HTMLDivElement>(null);
  const grid = useStore(labStore, (state) => state.grid);
  const following = useRef(true);

  useLayoutEffect(() => {
    const log = logRef.current;

    if (log !== null && following.current && !log.matches(":hover")) {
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
            <tr><td colSpan={7}>{selectedEntityId === null ? "No target entered yet" : runEntryCount === 0 ? "No events yet" : `No events for ${objectName(selectedEntityId)}`}</td></tr>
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
            return <EventRow key={"contact" in entry ? entry.contact.id : entry.id} entry={entry} previousSeconds={previous === undefined ? undefined : timeOf(previous)} timescale={timescale} grid={grid} onOpenImpact={onOpenImpact} />;
          })}
        </tbody>
      </table>
      {runEntryCount >= RUN_EVENT_LIMIT && <p className="event-limit">{eventLimitNote(RUN_EVENT_LIMIT)}</p>}
    </div>
  );
});

// The Notes tab: the learner's own text, for this visit.
export function NotesPage() {
  const notes = useStore(labStore, (state) => state.notes);
  const setNotes = useStore(labStore, (state) => state.setNotes);

  return (
    <div className="notes-page">
      <textarea aria-label="Notes" placeholder="Write your notes here…" value={notes} onChange={(event) => setNotes(event.currentTarget.value)} />
    </div>
  );
}
