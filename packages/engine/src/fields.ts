// The force and field laws of charges, planets and field regions. A force acts along the line between two centres and
// falls with the square of their distance; the pair's strength says how hard and which way, and which bodies act on
// each other at all. Stepping and the energy ledger use these laws, and sampleField adds them up at one point for
// drawing, without changing a run.
import type { Body, FieldRegion, FieldSample, SceneDefinition, SnapshotBody, Vector2 } from "@eureka/contracts";

const COULOMB_CONSTANT = 8.9875517862e9;
const GRAVITATIONAL_CONSTANT = 6.6743e-11;

// What the laws read of a body; scene bodies and the engine's own records both fit.
export interface FieldBody {
  readonly kind: Body["kind"];
  readonly massKilograms?: number | undefined;
  readonly chargeCoulombs?: number | undefined;
  readonly attractingMassKilograms?: number | undefined;
}

// ke·qa·qb, positive when the two repel. Fixed bodies do not push each other.
export function electricStrength(a: FieldBody, b: FieldBody): number {
  return a.kind === "static" && b.kind === "static" ? 0 : COULOMB_CONSTANT * (a.chargeCoulombs ?? 0) * (b.chargeCoulombs ?? 0);
}

// −G·M·m between a planet and a moving body, zero for any other pair.
export function gravityStrength(a: FieldBody, b: FieldBody): number {
  if (a.kind === b.kind) {
    return 0;
  }
  const [planet, moving] = a.kind === "static" ? [a, b] : [b, a];
  return -GRAVITATIONAL_CONSTANT * (planet.attractingMassKilograms ?? 0) * (moving.massKilograms ?? 0);
}

// strength·r/|r|³: the force on the body that offset r points to from the other centre; the other gets the opposite.
export function centralForce(strength: number, offsetMeters: Vector2): Vector2 {
  const distance = Math.hypot(offsetMeters.x, offsetMeters.y);
  // Two centres in one place have no line between them.
  const factor = distance === 0 ? 0 : strength / distance ** 3;
  return { x: factor * offsetMeters.x, y: factor * offsetMeters.y };
}

// strength/|r|: the potential energy of the pair, zero when infinitely far apart.
export function centralEnergy(strength: number, offsetMeters: Vector2): number {
  const distance = Math.hypot(offsetMeters.x, offsetMeters.y);
  return distance === 0 ? 0 : strength / distance;
}

// The summed fields of the regions that hold a point, edges included.
export function regionFieldsAt(regions: readonly FieldRegion[], pointMeters: Vector2): { readonly electric: Vector2; readonly magnetic: number } {
  let electricX = 0;
  let electricY = 0;
  let magnetic = 0;
  for (const region of regions) {
    if (Math.abs(pointMeters.x - region.centerMeters.x) <= region.widthMeters / 2 && Math.abs(pointMeters.y - region.centerMeters.y) <= region.heightMeters / 2) {
      electricX += region.electricFieldNewtonsPerCoulomb?.x ?? 0;
      electricY += region.electricFieldNewtonsPerCoulomb?.y ?? 0;
      magnetic += region.magneticFieldTeslas ?? 0;
    }
  }
  return { electric: { x: electricX, y: electricY }, magnetic };
}

// Whether a point, given from the body's centre, lies inside its circle or box. A track is a line and has no inside.
function isInside(shape: Body["shape"], angleRadians: number, offsetMeters: Vector2): boolean {
  if (shape.kind === "circle") {
    return Math.hypot(offsetMeters.x, offsetMeters.y) < shape.radiusMeters;
  }
  if (shape.kind === "track") {
    return false;
  }
  const cosine = Math.cos(angleRadians);
  const sine = Math.sin(angleRadians);
  return Math.abs(cosine * offsetMeters.x + sine * offsetMeters.y) < shape.widthMeters / 2 && Math.abs(cosine * offsetMeters.y - sine * offsetMeters.x) < shape.heightMeters / 2;
}

// Charges, masses and shapes come from the scene, current positions from the bodies.
export function sampleField(scene: SceneDefinition, bodies: readonly SnapshotBody[], pointMeters: Vector2): FieldSample {
  const regionFields = regionFieldsAt(scene.regions ?? [], pointMeters);
  const electric = { ...regionFields.electric };
  const gravity = { ...scene.environment.gravityMetersPerSecondSquared };
  let electricPotentialVolts = 0;

  for (const body of scene.bodies) {
    const pose = bodies.find((candidate) => candidate.id === body.id)?.pose;
    if (pose === undefined) {
      continue;
    }
    const offset = { x: pointMeters.x - pose.positionMeters.x, y: pointMeters.y - pose.positionMeters.y };
    if (isInside(body.shape, pose.angleRadians, offset)) {
      return { kind: "inside", bodyId: body.id };
    }

    if (body.chargeCoulombs !== undefined && body.chargeCoulombs !== 0) {
      const strength = COULOMB_CONSTANT * body.chargeCoulombs;
      const field = centralForce(strength, offset);
      electric.x += field.x;
      electric.y += field.y;
      electricPotentialVolts += centralEnergy(strength, offset);
    }
    if ("attractingMassKilograms" in body && body.attractingMassKilograms !== undefined) {
      const pull = centralForce(-GRAVITATIONAL_CONSTANT * body.attractingMassKilograms, offset);
      gravity.x += pull.x;
      gravity.y += pull.y;
    }
  }

  return { kind: "field", electricFieldNewtonsPerCoulomb: electric, electricPotentialVolts, gravityMetersPerSecondSquared: gravity, magneticFieldTeslas: regionFields.magnetic };
}
