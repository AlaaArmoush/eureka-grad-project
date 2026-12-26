// Learner-facing wording for the lab: diagnostics as sentences a learner can act on, and readable object names.
// The engine keeps precise developer messages and IDs; only this module decides what the lab says.
import type { Diagnostic, Joint, OpticalElement, SceneDefinition, Vector2 } from "@eureka/contracts";
import { isFixedBall, isPlanet, isPoint, particleOf, type EditorObject } from "./field-objects.js";
import { chargeMeasure, lengthText, measureText, positionText, positionUnit, type GridFrame } from "./length-units.js";
import { defaultName } from "./names.js";
import { OPTIC_NAMES, opticKind } from "./optic-objects.js";
import { labStore, type LabTool } from "./store.js";
import { trackLengthMeters } from "./tracks.js";

// The object groups of the library and the scene list, in order.
export const GROUP_NAMES = { bodies: "Bodies", surfaces: "Surfaces", connectors: "Joints", fields: "Fields", light: "Light", writing: "Writing" } as const;
export type Group = keyof typeof GROUP_NAMES;
export const GROUPS = Object.keys(GROUP_NAMES) as Group[];

type SceneObject = SceneDefinition["bodies"][number] | SceneDefinition["triggers"][number];

// The name shown for an ID, which itself stays the stable reference everywhere else.
export function objectName(id: string): string {
  return labStore.getState().objectNames.get(id) ?? defaultName(id);
}

// What the next click does while a pin, rope, spring or rod is being placed. With no pointer (the keyboard), Enter picks at the centre of the view.
export function placementStep(tool: LabTool, keyboard: boolean): string | null {
  if (tool.kind !== "place") {
    return null;
  }

  const pick = keyboard ? "Press Enter on" : "Click";

  if (tool.entityKind === "pin") {
    return `${pick} a ball or box`;
  }

  if (!("firstBodyId" in tool)) {
    return null;
  }

  if (tool.firstBodyId === null) {
    return `${pick} the first body`;
  }

  if (tool.entityKind === "rope") {
    return tool.pulleyId === null ? `${pick} the second body or a pulley` : `${pick} the body on the other side`;
  }

  return `${pick} the second body`;
}

// What kind of thing an object is, in the words the lab uses for it.
export function objectKindLabel(entity: SceneObject): string {
  if (entity.kind === "dynamic") {
    return entity.shape.kind === "box" ? "Moving box" : "Moving ball";
  }

  return entity.kind === "target" ? "Target · balls pass through" : "Solid surface";
}

// Reported by the canvas when a running or stepped tick fails; App uses it to mark a challenge attempt unjudgeable.
export const RUN_STOPPED = "The run stopped";

// Shown when the lab is between canvases, for example while a new scene is loading.
export const LAB_NOT_READY = "The lab isn't ready yet. Try again in a moment.";

// Lead-in for a pull the lab couldn't start or update; the sentence after it says what to do.
export const PULL_FAILED = "Couldn't pull the ball";

// The controller's reason when a pull starts without a playing run.
export const PULL_NEEDS_RUN = "Press Run first, then drag a ball to pull it.";

// A hit's point to two decimals, so -0.00 never appears.
export function pointText({ x, y }: Vector2, grid: GridFrame): string {
  const units = [positionUnit(x, "x", grid), positionUnit(y, "y", grid)] as const;
  const unit = units[0].meters > units[1].meters ? units[0] : units[1];
  return `${positionText(x, "x", { ...grid, unit }, 2)}, ${positionText(y, "y", { ...grid, unit }, 2)} ${unit.symbol}`;
}

// The engine's signed work total for the pointer pull since the run started or was reset.
export function pullWorkText(joules: number, hasFields: boolean): string {
  return `Your pull did ${measureText(joules, 2, hasFields)} J of work`;
}

// Shown over an empty canvas.
export const EMPTY_SCENE_HINT = "This scene is empty. Add an object to begin.";

// Two decimals at most, without trailing zeros: 17.32, 30, 0.5.
function shortNumber(value: number): string {
  return String(Number(value.toFixed(2)));
}

const shortMeasure = (value: number): string => measureText(value, 2, true);

function chargeText(coulombs: number, isParticle: boolean): string {
  const { text, unit } = chargeMeasure(coulombs, isParticle);
  return `${text} ${unit}`;
}

// Metres, or a length's own unit when metres would hide or flood it.
function shortLength(meters: number): string {
  return (meters > 0 && meters < 0.01) || meters >= 1e5 ? lengthText(Number(meters.toPrecision(3))) : `${shortNumber(meters)} m`;
}

// A measured or calculated value can have many digits; a form shows six.
export function shortened(value: number): number {
  return Number(value.toPrecision(6));
}

function opticSummary(element: OpticalElement): string {
  const name = OPTIC_NAMES[opticKind(element)];

  switch (element.kind) {
    case "light": {
      const rays = element.rayCount === 1 ? "" : ` · ${element.rayCount} rays`;
      return `${name}${rays}${element.off === true ? " · off" : ""}`;
    }
    case "mirror": return element.radiusMeters === undefined ? `${name} · ${shortLength(element.lengthMeters)}` : `${name} · R ${shortLength(element.radiusMeters)}`;
    case "lens": return `${name} · f ${shortLength(element.focalLengthMeters)}`;
    case "glass": return `${name} · n ${shortNumber(element.refractiveIndex)}`;
    case "sensor": return `${name} · ${shortLength(element.lengthMeters)}`;
  }
}

// One line for the scene list: what an object is and the numbers that matter most for it. A speed is that of the start, so a run has none.
export function objectSummary(entity: EditorObject | Joint, hasBegun: boolean): string {
  if (entity.kind === "spring") {
    return `Spring · ${shortNumber(entity.stiffnessNewtonsPerMeter)} N/m`;
  }

  if (entity.kind === "rod" || entity.kind === "rope") {
    return `${entity.kind === "rod" ? "Rod" : "Rope"} · ${shortLength(entity.lengthMeters)}`;
  }

  if (entity.kind === "pin") {
    return `Pin · ${objectName(entity.bodyId)}`;
  }

  if (entity.kind === "optic") {
    return opticSummary(entity.element);
  }

  if (entity.kind === "text") {
    return `Text · ${shortLength(entity.line.heightMeters)}`;
  }

  if (entity.kind === "region") {
    const { electricFieldNewtonsPerCoulomb: electric, magneticFieldTeslas: magnetic } = entity.region;
    return [...(electric === undefined ? [] : [`E ${shortMeasure(Math.hypot(electric.x, electric.y))} N/C`]), ...(magnetic === undefined ? [] : [`B ${shortMeasure(Math.abs(magnetic))} T ${magnetic > 0 ? "out" : "into"}`])].join(" · ");
  }

  if (isPlanet(entity)) {
    return `Planet · ${shortMeasure(entity.attractingMassKilograms ?? 0)} kg`;
  }

  if (isPoint(entity)) {
    const { x, y } = entity.velocity.linearMetersPerSecond;
    const speed = Math.hypot(x, y);

    if (particleOf(entity) === undefined) {
      return hasBegun ? "Satellite" : `Satellite · ${speed === 0 ? "at rest" : `${shortNumber(speed / 1000)} km/s`}`;
    }

    const charge = chargeText(entity.chargeCoulombs ?? 0, true);
    return hasBegun ? charge : `${charge} · ${speed === 0 ? "at rest" : `${shortMeasure(speed)} m/s`}`;
  }

  if (isFixedBall(entity)) {
    return `Held · ${chargeText(entity.chargeCoulombs ?? 0, particleOf(entity) !== undefined)}`;
  }

  if (entity.kind === "dynamic") {
    const { x, y } = entity.velocity.linearMetersPerSecond;
    const speed = Math.hypot(x, y);
    const noun = (entity.chargeCoulombs ?? 0) !== 0 ? chargeText(entity.chargeCoulombs ?? 0, false) : entity.shape.kind === "box" ? "Box" : "Ball";
    return hasBegun ? noun : shortNumber(speed) === "0" ? `${noun} · at rest` : `${noun} · ${shortNumber(speed)} m/s at ${shortNumber(Math.atan2(y, x) * 180 / Math.PI)}°`;
  }

  if (entity.kind === "target") {
    return `Target · ${shortLength(entity.shape.radiusMeters)} radius`;
  }

  if (entity.shape.kind === "track") {
    const angle = entity.pose.angleRadians * 180 / Math.PI;
    return angle === 0 ? `Track · ${shortNumber(trackLengthMeters(entity.shape))} m long` : `Track · ${shortNumber(trackLengthMeters(entity.shape))} m long at ${shortNumber(angle)}°`;
  }

  const size = `${shortNumber(entity.shape.widthMeters)} × ${shortNumber(entity.shape.heightMeters)} m`;
  const angle = entity.pose.angleRadians * 180 / Math.PI;
  return angle === 0 ? `Surface · ${size}` : `Surface · ${size} at ${shortNumber(angle)}°`;
}

// The bubble shown once above the setting a Curriculum question is about, when that question opens in the lab.
export const FIELD_GUIDE = "Try changing this, then press Run.";

// Shown when the run has more events than the lab keeps.
export function eventLimitNote(limit: number): string {
  return `Only the first ${limit} events of this run are listed.`;
}

// Plain names for the scene fields a diagnostic path can point at.
const FIELD_NAMES: readonly (readonly [string, string])[] = [
  ["attractingMassKilograms", "Mass"],
  ["chargeCoulombs", "Charge"],
  ["massKilograms", "Mass"],
  ["radiusMeters", "Radius"],
  ["widthMeters", "Width"],
  ["heightMeters", "Height"],
  ["restitution", "Bounciness"],
  ["FrictionCoefficient", "Friction"],
  ["angleRadians", "Angle"],
  ["positionMeters", "Position"],
  ["linearMetersPerSecond", "Launch velocity"],
  ["gravityMetersPerSecondSquared", "Gravity"],
  ["linearDragKilogramsPerSecond", "Linear drag"],
];

function fieldName(path: string): string | undefined {
  return FIELD_NAMES.find(([key]) => path.includes(key))?.[1];
}

// One sentence for one diagnostic. Unknown or internal codes get a safe general sentence, never a code or path.
export function describeDiagnostic(diagnostic: Diagnostic): string {
  const field = fieldName(diagnostic.path);

  switch (diagnostic.code) {
    case "INVALID_INITIAL_OVERLAP":
      return "A ball or box can't be inside a solid object. Move it to an empty spot.";
    case "NONFINITE_NUMBER":
      return `${field ?? "Each value"} must be a number.`;
    case "OUT_OF_RANGE":
      // Controller messages are already written for learners; engine range messages are rephrased per field.
      if (field === undefined) {
        return diagnostic.message;
      }
      if (diagnostic.message.includes("between zero and one")) {
        return `${field} must be between 0 and 1.`;
      }
      if (diagnostic.message.includes("nonnegative")) {
        return `${field} can't be negative.`;
      }
      return `${field} must be more than 0.`;
    case "UNKNOWN_ENTITY_ID":
      return "That object is no longer in the scene. Select another one.";
    case "INVALID_BODY_KIND":
      return "That change doesn't apply to this object.";
    case "UNSUPPORTED_SCENE_FEATURE":
      // The engine names the exact limit, such as a joined group touching another body.
      return `The engine can't simulate that yet: ${diagnostic.message}`;
    case "DUPLICATE_ENTITY_ID":
      return "Two objects ended up with the same name. Undo the last change and try again.";
    case "RUN_IN_PROGRESS":
      // Written by the controller for learners.
      return diagnostic.message;
    case "SOURCE_CHANGED":
      return "That setup belongs to a different scene. Open it from Curriculum or Challenges instead.";
    case "DISPOSED_ENGINE":
      return "The lab was closed. Open it again to continue.";
    case "NONFINITE_STATE":
      return "The numbers grew too large to calculate. Reset and try smaller values.";
    case "UNRESOLVED_EVENT_LIMIT":
      return "Too many collisions happened at once. Reset and move the objects further apart.";
    default:
      return "Something went wrong in the lab. Reset and try again.";
  }
}

// The first problem is the one to fix; listing several at once overwhelms a learner.
export function describeProblem(diagnostics: readonly Diagnostic[], fallback: string): string {
  const first = diagnostics[0];
  return first === undefined ? fallback : describeDiagnostic(first);
}
