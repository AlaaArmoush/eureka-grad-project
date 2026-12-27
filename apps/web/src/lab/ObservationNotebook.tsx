import { TEXT_LIMIT, type OpticalElement } from "@eureka/contracts";
import { textObject } from "./text-objects.js";
import { drawnOptics, litScene, opticKind, opticObject, sensorLight, wrapAngle } from "./optic-objects.js";
import { memo, useLayoutEffect, useRef, type ReactNode, useState } from "react";
import { ChevronRight, Pencil } from "../icons.js";
import type { DynamicBody, Joint, SceneDefinition, Snapshot, SnapshotBody, TargetEnteredEvent } from "@eureka/contracts";
import { useStore } from "zustand";
import { momentOfInertia, strikerOf, timeOf, type RunEntry } from "./collision-readings.js";
import { isPulley, ropeLengthMeters } from "./authoring.js";
import { isPlanet, isPoint, isSatellite, particleOf, regionObject, surfaceGravity } from "./field-objects.js";
import { chargeMeasure, componentOf, equationText, exactText, measureText, positionText, positionUnit, powerText, sizeUnit, speedMeasure, withoutNoise, type GridFrame, type Measure } from "./length-units.js";
import { freeBodyFor, type FreeBodyForce, type LabSnapshot, springPullNewtons } from "./free-body.js";
import { LIGHT_SIZE_METERS } from "./art/optics.js";
import { TONES } from "./art/palette.js";
import { swatchColor } from "./materials.js";
import { cssColor, jointColors } from "./object-style.js";
import type { SwingRecord } from "./oscillation-readings.js";
import { ownScene } from "./sizes.js";
import { labStore, type SectionId } from "./store.js";
import { equationTexts, forceText, type EquationTexts } from "./equations.js";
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
  return !hasFields && Number(text) === 0 ? (0).toFixed(decimals) : text.replace("-", "−");
}

interface Reading {
  readonly label: string;
  readonly symbol: ReactNode;
  readonly unit: string;
  readonly value: number | undefined;
  // All of them where there can be several, such as the tension on each side of a pulley.
  readonly values?: readonly number[] | undefined;
  readonly decimals?: number;
  // Given in metres and shown as the grid counts.
  readonly isLength?: boolean;
  // The value in a unit of its own, where `unit` is the SI one, or with the digits it has on the canvas.
  readonly shown?: Measure | undefined;
  // The equation the value comes from, on hovering the name.
  readonly tip?: string;
}

function ReadingText({ reading }: { readonly reading: Reading }) {
  const grid = useStore(labStore, (state) => state.grid);
  const available = reading.value !== undefined && Number.isFinite(reading.value);
  const lengthUnit = reading.isLength === true && available ? sizeUnit(reading.value ?? 0, grid) : undefined;
  const text = available && reading.shown !== undefined ? reading.shown.text
    : lengthUnit === undefined ? formatMeasurement(reading.value, reading.decimals, grid.hasFields) : formatMeasurement((reading.value ?? 0) / lengthUnit.meters, 4, grid.hasFields);
  const unit = available ? reading.shown?.unit ?? lengthUnit?.symbol ?? reading.unit : "";
  const values = reading.values ?? [reading.value ?? 0];
  const isExact = values.length === 1 && Number(text.replace("−", "-")) === reading.value;

  // Hovering shows the snapshot's full-precision value; the text stays rounded for reading.
  return (
    <span className={`reading${!available || values.every((value) => value === 0) ? " is-quiet" : ""}`} data-tip={available && !isExact && reading.unit !== "" ? `${values.map(exactText).join(" / ")} ${reading.unit}` : undefined}>
      {text}<small className={unit === "°" ? "is-degree" : undefined}>{unit}</small>
    </span>
  );
}

function SymbolText({ reading }: { readonly reading: Reading }) {
  return reading.symbol === "" ? null : <span className="reading-symbol" aria-hidden="true">{reading.symbol}</span>;
}

// Readings under one title, down two rows and then on in the next column. A section with a drawing is a button as a whole: pressed, it
// stands on the canvas in place of the last one, and pressed again it goes.
function ReadoutSection({ title, readings, id, isEmpty = false, leads = 0 }: {
  readonly title: string;
  readonly readings: readonly Reading[];
  readonly id?: SectionId;
  // While nothing is selected it keeps its size and cannot be pressed.
  readonly isEmpty?: boolean;
  // How many of the top row are what the section is about, written larger.
  readonly leads?: number;
}) {
  const opens = isEmpty ? undefined : id;
  const isOpen = useStore(labStore, (state) => state.openSection === opens);
  // Dragging over a number selects it and presses nothing.
  const press = () => {
    if (opens !== undefined && window.getSelection()?.isCollapsed !== false) {
      labStore.getState().showSection(isOpen ? null : opens);
    }
  };

  return (
    <section className={`readout-section ${id === undefined ? "is-plain" : `is-${id}`}`} aria-label={title} onClick={press}>
      {opens !== undefined && <button type="button" aria-label={`${title} on the canvas`} aria-pressed={isOpen} />}
      <h4>{title}</h4>
      <dl>
        {readings.map((reading, index) => (
          <div key={reading.label} className={index % 2 === 0 && index / 2 < leads ? "is-lead" : undefined}>
            <dt data-tip={reading.tip} tabIndex={reading.tip === undefined ? undefined : 0}>{reading.label}<SymbolText reading={reading} /></dt>
            <dd><ReadingText reading={reading} /></dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

// One value per rope side, rod, spring or push. Undefined while it is not known.
function forceReading(label: string, symbol: ReactNode, given: readonly number[] | undefined, hasFields: boolean, largest = Math.max(0, ...(given ?? []).map(Math.abs))): Reading {
  const values = given?.length === 0 ? [0] : given;
  const text = values?.map((value) => forceText(value, largest, hasFields)).join(" / ") ?? "";
  return { label, symbol, unit: "N", value: values?.[0], values, shown: { text, unit: "N" } };
}

// What acts on a ball, box, particle or satellite in this scene has a row from the start, also while it is zero.
function forceReadings(scene: SceneDefinition, body: DynamicBody | undefined, freeBody: ReturnType<typeof freeBodyFor> | undefined, hasFields: boolean, pulled: boolean, weightText: string | undefined): readonly Reading[] {
  // Beside the largest force, rounding across the solver would look like a small one.
  const largest = Math.max(0, ...(freeBody?.forces ?? []).map(({ forceNewtons: { x, y } }) => Math.hypot(x, y)));
  const reading = (label: string, symbol: ReactNode, values: readonly number[] | undefined) => forceReading(label, symbol, values, hasFields, largest);
  const isCharged = (body?.chargeCoulombs ?? 0) !== 0;
  const regions = scene.regions ?? [];
  const of = (kind: FreeBodyForce["kind"]) => {
    const force = freeBody?.forces.find((candidate) => candidate.kind === kind)?.forceNewtons;
    return force === undefined ? undefined : [Math.hypot(force.x, force.y)];
  };
  const fields = [
    ...(isCharged && (regions.some((region) => region.electricFieldNewtonsPerCoulomb !== undefined) || scene.bodies.some((other) => other.id !== body?.id && (other.chargeCoulombs ?? 0) !== 0)) ? [reading("Electric", <>F<sub>e</sub></>, of("electric"))] : []),
    ...(isCharged && regions.some((region) => region.magneticFieldTeslas !== undefined) ? [reading("Magnetic", <>F<sub>b</sub></>, of("magnetic"))] : []),
    ...(body !== undefined && scene.bodies.some(isPlanet) ? [reading("Gravity", <>F<sub>g</sub></>, of("planet"))] : []),
  ];
  const { gravityMetersPerSecondSquared: gravity, linearDragKilogramsPerSecond: drag } = scene.environment;
  // The weight has the digits of its equation on the canvas.
  const weight = gravity.x === 0 && gravity.y === 0 ? [] : [{ ...reading("Weight", "W", of("gravity")), ...(weightText && { shown: { text: weightText, unit: "N" } }) }];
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

// A rope, rod or spring: how long it is and how hard it pulls.
function JointSections({ joint, scene, snapshot, known, bodyOf }: { readonly joint: Exclude<Joint, { kind: "pin" }>; readonly scene: SceneDefinition; readonly snapshot: Snapshot; readonly known: boolean; bodyOf(id: string): SnapshotBody | undefined }) {
  const hasFields = useStore(labStore, (state) => state.grid.hasFields);
  const [a, b] = [bodyOf(joint.bodyAId), bodyOf(joint.bodyBId)];
  const placed = scene.bodies.map((body) => ({ ...body, pose: bodyOf(body.id)?.pose ?? body.pose }));
  const length = (label: string, symbol: string, value: number | undefined): Reading => ({ label, symbol, unit: "m", isLength: true, value });
  const force = (label: string, symbol: ReactNode, value: number | undefined): Reading => forceReading(label, symbol, value === undefined ? undefined : [value], hasFields);
  const apart = a === undefined || b === undefined ? undefined : Math.hypot(b.pose.positionMeters.x - a.pose.positionMeters.x, b.pose.positionMeters.y - a.pose.positionMeters.y);
  const rope = snapshot.ropes?.find(({ ropeId }) => ropeId === joint.id);
  const used = joint.kind === "rope" ? ropeLengthMeters(placed, joint) : undefined;
  // Within the solver's rounding a rope is taut.
  const slack = joint.kind !== "rope" || used === undefined ? undefined : joint.lengthMeters - used > 1e-3 * joint.lengthMeters ? joint.lengthMeters - used : 0;
  const [title, lengths, forces]: readonly [string, readonly Reading[], readonly Reading[]] = joint.kind === "spring"
    ? ["Force", [length("Length", "L", apart), length("Stretch", "ΔL", apart === undefined ? undefined : apart - joint.restLengthMeters)], [force("Spring force", <>F<sub>s</sub></>, a === undefined || b === undefined ? undefined : springPullNewtons(joint, a, b))]]
    : [joint.kind === "rope" ? "Tension" : "Force", [length("Length", "L", joint.lengthMeters), ...(joint.kind === "rope" ? [length("Slack", "", slack)] : [])], joint.kind === "rod"
      ? [force("Tension", "T", known ? snapshot.rods?.find(({ rodId }) => rodId === joint.id)?.tensionNewtons : undefined)]
      : [force(`At ${objectName(joint.bodyAId)}`, "T", known ? rope?.tensionANewtons : undefined), force(`At ${objectName(joint.bodyBId)}`, "T", known ? rope?.tensionBNewtons : undefined)]];

  return (
    <>
      <ReadoutSection title="Size" readings={lengths} />
      <ReadoutSection title={title} readings={forces} />
    </>
  );
}

// The Readouts tab: the selected object's values from the displayed snapshot, never from drawn pixels: where it is beside its name,
// then a section each for how it moves, its momentum, its energy and the forces on it.
export function ObservationNotebook({ snapshot: live, selectedEntityId, scene, runEvents, editsQueued, swing, onRename }: {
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
  // In a run the numbers keep one moment long enough to be read, the same as on the canvas.
  const snapshot: LabSnapshot = useStore(labStore, (state) => state.heldSnapshot) ?? live;
  const { bodies, triggers: targets, regions = [] } = scene;
  const ballColours = useStore(labStore, (state) => state.ballColours);
  const grid = useStore(labStore, (state) => state.grid);
  const { hasFields } = grid;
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
  // A paused edit shows at once.
  const body = (editsQueued ? undefined : snapshot.bodies.find((item) => item.id === selectedEntityId)) ?? (entity === undefined ? undefined : { pose: entity.pose, velocity: entity.kind === "dynamic" ? entity.velocity : { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 } });
  const bodyOf = (id: string): SnapshotBody | undefined => {
    const placed = bodies.find((item) => item.id === id);
    return snapshot.bodies.find((item) => item.id === id) ?? (placed === undefined ? undefined : { id, pose: placed.pose, velocity: placed.kind === "dynamic" ? placed.velocity : { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 } });
  };
  const moving = definition?.kind === "dynamic" ? definition : undefined;
  const point = moving !== undefined && isPoint(moving);
  const forcesScene = moving === undefined ? scene : ownScene(scene, sizeOf, moving.id);
  const freeBody = moving === undefined ? undefined : freeBodyFor(forcesScene, snapshot, moving, !editsQueued);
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
  const place = body?.pose.positionMeters;
  // A ball rolls over and over, and nothing shows which way a point, region or target is turned.
  const angle = body === undefined || region !== undefined || target !== undefined || definition?.shape.kind === "circle" ? undefined : wrapAngle(body.pose.angleRadians) * 180 / Math.PI;
  const satellite = isSatellite(definition);
  const component = (value: number | undefined) => value === undefined ? undefined : componentOf(value, speed ?? 0, hasFields);
  const texts = moving === undefined || body === undefined ? undefined : equationTexts(moving, { ...body.velocity, linearMetersPerSecond: { x: component(velocity?.x) ?? 0, y: component(velocity?.y) ?? 0 } }, forcesScene.environment.gravityMetersPerSecondSquared);
  const forces = forceReadings(forcesScene, moving, freeBody, hasFields, moving !== undefined && snapshot.handPull?.bodyId === moving.id, texts?.W);
  // Written with the digits these have on the canvas, except a satellite's km/s.
  const motionReading = (label: string, symbol: ReactNode, unit: string, id: keyof Omit<EquationTexts, "turns">, value: number | undefined): Reading => ({ label, symbol, unit, value, shown: texts && { text: texts[id], unit } });
  const speedReading = (label: string, symbol: ReactNode, id: "v" | "vx" | "vy", value: number | undefined): Reading => ({ ...motionReading(label, symbol, "m/s", id, value), ...(satellite && value !== undefined && { shown: speedMeasure(value, true, 4, hasFields) }) });
  const angleReading = (label: string, symbol: string, radians: number | undefined): Reading => ({ label, symbol, unit: "°", value: radians === undefined ? undefined : radians * 180 / Math.PI, ...(radians !== undefined && { shown: { text: (Number((radians * 180 / Math.PI).toFixed(1)) + 0).toFixed(1).replace("-", "−"), unit: "°" } }) });
  const chargeReadings: readonly Reading[] = definition?.chargeCoulombs === undefined ? [] : [{ label: "Charge", symbol: "q", unit: "C", value: definition.chargeCoulombs, shown: particleOf(definition) === undefined ? { text: `${definition.chargeCoulombs > 0 ? "+" : ""}${equationText(definition.chargeCoulombs * 1e6, 4)}`, unit: "µC" } : chargeMeasure(definition.chargeCoulombs, true) }];
  const charge = definition?.chargeCoulombs;
  // In metres always with three decimals, so that it keeps its width in a run.
  const placeText = (meters: number, axis: "x" | "y"): string => (positionUnit(meters, axis, grid).symbol === "m" ? positionText(meters, axis, { ...grid, hasFields: false }) : positionText(meters, axis, grid)).replace("-", "−");
  const electric = region?.electricFieldNewtonsPerCoulomb;
  const magnetic = region?.magneticFieldTeslas;
  function sizeReadings(): readonly Reading[] {
    const size = (label: string, symbol: string, value: number): Reading => ({ label, symbol, unit: "m", isLength: true, value });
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
  // The key numbers of the selected optical element, in groups. A sensor reads the light as it falls on it now.
  function opticReadings(shown: OpticalElement): readonly (readonly [string, readonly Reading[]])[] {
    const length = (label: string, symbol: string, value: number): Reading => ({ label, symbol, unit: "m", isLength: true, value });
    const number = (label: string, symbol: string, value: number, unit = "", decimals = 0): Reading => ({ label, symbol, unit, value, decimals });

    switch (shown.kind) {
      case "light": return [["Light", [
        ...(opticKind(shown) === "laser" ? [] : [number("Rays", "", shown.rayCount)]),
        ...(shown.beamWidthMeters > 0 ? [length("Beam width", "", shown.beamWidthMeters)] : []),
        ...(shown.spreadRadians > 0 ? [number("Spread", "", shown.spreadRadians * 180 / Math.PI, "°", 1)] : []),
        ...(opticKind(shown) !== "laser" ? [] : shown.wavelengthMeters === "white" ? [{ label: "Wavelength", symbol: "λ", unit: "", value: 1, shown: { text: "White", unit: "" } }] : [number("Wavelength", "λ", (shown.wavelengthMeters ?? 589.3e-9) * 1e9, "nm", 1)]),
      ]], ["Size", [length("Length", "", shown.sizeMeters ?? LIGHT_SIZE_METERS)]]];
      case "mirror": return [
        ["Reflection", [...(shown.radiusMeters === undefined ? [] : [length("Focal length", "f", shown.radiusMeters / 2)]), number("Reflectivity", "", (shown.reflectivity ?? 1) * 100, "%")]],
        ["Size", [length("Length", "", shown.lengthMeters), ...(shown.radiusMeters === undefined ? [] : [length("Radius", "R", shown.radiusMeters)])]],
      ];
      case "lens": return [["Focus", [length("Focal length", "f", shown.focalLengthMeters)]], ["Size", [length("Height", "", shown.heightMeters)]]];
      case "glass": return [
        ["Glass", [number("Refractive index", "n", shown.refractiveIndex, "", 2)]],
        ["Size", shown.shape.kind === "block" ? [length("Width", "", shown.shape.widthMeters), length("Height", "", shown.shape.heightMeters)] : [length("Side", "", shown.shape.sideMeters), number("Apex", "", shown.shape.apexRadians * 180 / Math.PI, "°", 1)]],
      ];
      case "sensor": {
        const drawn = drawnOptics(scene, (id) => editsQueued ? undefined : snapshot.bodies.find((item) => item.id === id)?.pose);
        return [["Light", [number("Light", "", 100 * (sensorLight(litScene(drawn.scene, new Set(runEvents.map(({ targetId }) => targetId))), drawn.bodies).get(shown.id) ?? 0), "%")]], ["Size", [length("Length", "", shown.lengthMeters)]]];
      }
    }
  }
  const fieldReadings: readonly Reading[] = [
    ...(electric === undefined ? [] : [{ label: "Electric field", symbol: "E", unit: "N/C", value: Math.hypot(electric.x, electric.y) }, angleReading("Direction", "θ", Math.atan2(electric.y, electric.x))]),
    ...(magnetic === undefined ? [] : [{ label: "Magnetic field", symbol: "B", unit: "T", value: Math.abs(magnetic), shown: { text: measureText(Math.abs(magnetic), 4, true), unit: magnetic > 0 ? "T out of page" : "T into page" } }]),
  ];
  const kinetic = moving === undefined || speed === undefined || spin === undefined ? undefined : { moving: 0.5 * moving.massKilograms * speed ** 2, turning: 0.5 * momentOfInertia(moving) * spin ** 2 };
  const energyPart = (label: string, symbol: string, id: "Kv" | "Kω", joules: number | undefined): Reading => ({ label, symbol, unit: "J", value: joules, shown: texts && { text: texts[id], unit: "J" } });
  const direction: Reading = { label: "Direction", symbol: "θ", unit: "°", value: velocity === undefined || texts === undefined || texts.θ === "" ? undefined : Math.atan2(velocity.y, velocity.x) * 180 / Math.PI, shown: texts && { text: texts.θ, unit: "°" } };
  // Older snapshots omit the work total, which means zero.
  const pullWorkJoules = snapshot.userInteractionWorkJoules ?? 0;

  return (
    <div className="readouts">
      <header className="readouts-head">
        <div>
          <div className="readouts-name">
            {/* The object's own colour, as in the scene list. */}
            {(entity !== undefined || joint !== undefined) && <span className="readouts-swatch" style={{ background: entity === undefined ? cssColor(jointColors[joint?.kind ?? "rope"]) : entity.kind === "dynamic" && isPulley(scene, entity) ? cssColor(TONES.slate.rim) : swatchColor(entity, bodies, ballColours) }} aria-hidden="true" />}
            <strong>
              {selectedEntityId === null ? "No object selected"
                : onRename === undefined ? objectName(selectedEntityId)
                  : renamingId === selectedEntityId ? <NameInput name={objectName(selectedEntityId)} limit={line === undefined ? undefined : TEXT_LIMIT} onDone={(text) => { setRenamingId(null); if (text !== null) onRename(selectedEntityId, text); }} />
                    : <button type="button" className="name-button" onClick={() => setRenamingId(selectedEntityId)}>{objectName(selectedEntityId)}</button>}
            </strong>
            {selectedEntityId !== null && onRename !== undefined && renamingId !== selectedEntityId && <button type="button" className="rename-button" aria-label="Rename" data-tip="Rename" onClick={() => setRenamingId(selectedEntityId)}><Pencil size={15} /></button>}
          </div>
          {place !== undefined && (["x", "y"] as const).map((axis) => (
            <span key={axis} className="readouts-place" data-tip={`${exactText(place[axis])} m`}><span>{axis}</span> <b>{placeText(place[axis], axis)}</b> {positionUnit(place[axis], axis, grid).symbol}</span>
          ))}
          {angle !== undefined && <span className="readouts-place" data-tip={`${exactText(angle)} °`}>Angle <b>{(Number(angle.toFixed(1)) + 0).toFixed(1).replace("-", "−")}°</b></span>}
          {moving !== undefined && charge !== undefined && <span className="readouts-place" data-tip={`${exactText(charge)} C`}><span>q</span> <b>{chargeReadings[0]?.shown?.text}</b> {chargeReadings[0]?.shown?.unit}</span>}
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
            <span>Tick <b>{snapshot.tick}</b></span>
          </div>
        )}
      </header>
      <div className="readout-sections">
        {/* What never moves: its size and what it acts with. */}
        {joint?.kind === "pin" ? <ReadoutSection title="Position" readings={(["x", "y"] as const).map((axis) => ({ label: axis.toUpperCase(), symbol: "", unit: "m", value: joint.anchorMeters[axis], shown: { text: positionText(joint.anchorMeters[axis], axis, grid).replace("-", "−"), unit: positionUnit(joint.anchorMeters[axis], axis, grid).symbol } }))} />
          : joint !== undefined ? <JointSections joint={joint} scene={scene} snapshot={snapshot} known={snapshot.tick > 0 && !editsQueued} bodyOf={bodyOf} />
          : element !== undefined ? opticReadings(element).map(([title, readings]) => readings.length > 0 && <ReadoutSection key={title} title={title} readings={readings} />)
            : line !== undefined ? <ReadoutSection title="Text" readings={[{ label: "Size", symbol: "", unit: "m", isLength: true, value: line.heightMeters }]} />
              : target !== undefined || fixed !== undefined || region !== undefined ? (
                <>
                  <ReadoutSection title={sizeTitle} readings={[...sizeReadings(), ...planetReadings, ...chargeReadings]} />
                  {region !== undefined && <ReadoutSection title="Field" readings={fieldReadings} />}
                </>
              ) : (
                <>
                  <ReadoutSection title="Velocity" id="velocity" isEmpty={moving === undefined} leads={2} readings={[speedReading("Speed", "v", "v", speed), speedReading("Velocity X", <>v<sub>x</sub></>, "vx", component(velocity?.x)), direction, speedReading("Velocity Y", <>v<sub>y</sub></>, "vy", component(velocity?.y))]} />
                  {!point && <ReadoutSection title="Rotation" id="rotation" isEmpty={moving === undefined} leads={1} readings={[motionReading("Spin", "ω", "rad/s", "ω", spin), { label: "Angular accel.", symbol: "α", unit: "rad/s²", decimals: 2, value: spinUp }]} />}
                  <ReadoutSection title="Momentum" id="momentum" isEmpty={moving === undefined} leads={1} readings={[
                    motionReading("Magnitude", "p", "kg·m/s", "p", mass === undefined || speed === undefined ? undefined : mass * speed),
                    { label: "Mass", symbol: "m", unit: "kg", value: mass },
                  ]} />
                  <ReadoutSection title="Kinetic energy" id="energy" isEmpty={moving === undefined} leads={1} readings={[
                    motionReading("Total", "K", "J", "K", kinetic === undefined ? undefined : kinetic.moving + kinetic.turning),
                    ...(point ? [] : [energyPart("Moving", "½mv²", "Kv", kinetic?.moving), energyPart("Turning", "½Iω²", "Kω", kinetic?.turning), { label: "Inertia", symbol: "I", unit: "kg·m²", value: inertia, shown: { text: inertiaText(inertia ?? 0, hasFields), unit: "kg·m²" } }]),
                  ]} />
                  {forces.length > 0 && <ReadoutSection title="Forces" id="forces" isEmpty={moving === undefined} readings={forces} />}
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
