// The forces on one moving body for its free-body diagram and Readouts, from the engine's latest tick.
// Contact pushes and rope and rod tensions come from the snapshot; weight, drag, fields, springs, drives and the hand's pull follow from their
// formulas at the snapshot's positions, velocities and time. Before the first tick there is no engine
// data, so only the weight, the drag and the field forces are known. No React, Pixi or engine.
import type { CommandPayload, DynamicBody, SceneDefinition, Snapshot, SnapshotBody, SpringJoint, Vector2 } from "@eureka/contracts";
import { sampleField } from "@eureka/engine";
import { ropeOverPulley } from "./authoring.js";
import { sceneHasFields } from "./length-units.js";

// One labelled force arrow on a body, in world axes (x right, y up).
export interface FreeBodyForce {
  readonly kind: "gravity" | "normal" | "friction" | "tension" | "spring" | "drive" | "electric" | "magnetic" | "planet" | "drag" | "pull";
  readonly forceNewtons: Vector2;
}

export type HandPull = Extract<CommandPayload, { readonly kind: "setForceInteraction" }>;

// The engine's snapshot with what the lab knows of the same tick.
export interface LabSnapshot extends Snapshot {
  // How much each body's spin changed over the tick, per second; missing where the tick before is not known.
  readonly spinRates?: ReadonlyMap<string, number> | undefined;
  readonly handPull?: HandPull | undefined;
}

export interface FreeBodyReading {
  readonly forces: readonly FreeBodyForce[];
  // Each rope side pulling the body (one for a rope end, two for a pulley) and each rod, negative when it pushes;
  // undefined when not known yet.
  readonly tensionsNewtons: readonly number[] | undefined;
  // Each spring on the body, negative when it pushes; empty when there is none or it is not known yet.
  readonly springsNewtons: readonly number[];
  // Each scheduled push along its own direction; empty when there is none or it is not known yet.
  readonly drivesNewtons: readonly number[];
  readonly frictionNewtons: number | undefined;
  readonly normalNewtons: number | undefined;
  readonly angularAccelerationRadiansPerSecondSquared: number | undefined;
  readonly source: "engine" | "none";
}

function add(a: Vector2, b: Vector2): Vector2 {
  return { x: a.x + b.x, y: a.y + b.y };
}

function scale(v: Vector2, factor: number): Vector2 {
  return { x: v.x * factor, y: v.y * factor };
}

// Unit vector from one point toward another (zero when they meet).
function toward(from: Vector2, to: Vector2): Vector2 {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  return length === 0 ? { x: 0, y: 0 } : { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
}

// The pushes of charges, planets and field regions, from the fields of everything but the body itself at its centre.
export function fieldForces(scene: SceneDefinition, bodies: readonly SnapshotBody[], body: DynamicBody): FreeBodyForce[] {
  const self = bodies.find((candidate) => candidate.id === body.id);

  if (self === undefined || !sceneHasFields(scene)) {
    return [];
  }

  const field = sampleField(scene, bodies.filter((candidate) => candidate !== self), self.pose.positionMeters);

  if (field.kind === "inside") {
    return [];
  }

  const charge = body.chargeCoulombs ?? 0;
  const { x, y } = self.velocity.linearMetersPerSecond;
  const uniform = scene.environment.gravityMetersPerSecondSquared;
  const { electricFieldNewtonsPerCoulomb: electric, gravityMetersPerSecondSquared: gravity, magneticFieldTeslas: magnetic } = field;
  return [
    { kind: "electric", forceNewtons: scale(electric, charge) },
    // F = qv × B, with B out of the page.
    { kind: "magnetic", forceNewtons: scale({ x: y, y: -x }, charge * magnetic) },
    { kind: "planet", forceNewtons: scale({ x: gravity.x - uniform.x, y: gravity.y - uniform.y }, body.massKilograms) },
  ];
}

// How hard a spring pulls its two ends together, F = k(d − L0) + c·(how fast it is getting longer); negative when it pushes.
export function springPullNewtons(spring: SpringJoint, a: SnapshotBody, b: SnapshotBody): number {
  const [from, to] = [a.pose.positionMeters, b.pose.positionMeters];
  const [velocityA, velocityB] = [a.velocity.linearMetersPerSecond, b.velocity.linearMetersPerSecond];
  const along = toward(from, to);
  const stretchSpeed = (velocityB.x - velocityA.x) * along.x + (velocityB.y - velocityA.y) * along.y;
  return spring.stiffnessNewtonsPerMeter * (Math.hypot(to.x - from.x, to.y - from.y) - spring.restLengthMeters) + spring.dampingNewtonSecondsPerMeter * stretchSpeed;
}

// The hand's spring and damper at the point it holds, F = k(target − p) − c·v, up to its largest force.
function handPullForce(pull: HandPull, { pose, velocity }: SnapshotBody): Vector2 {
  const [cosine, sine] = [Math.cos(pose.angleRadians), Math.sin(pose.angleRadians)];
  const { x, y } = pull.localAnchorMeters;
  const arm = { x: cosine * x - sine * y, y: sine * x + cosine * y };
  const { linearMetersPerSecond: linear, angularRadiansPerSecond: spin } = velocity;
  const force = {
    x: pull.stiffnessNewtonsPerMeter * (pull.targetPositionMeters.x - pose.positionMeters.x - arm.x) - pull.dampingKilogramsPerSecond * (linear.x - spin * arm.y),
    y: pull.stiffnessNewtonsPerMeter * (pull.targetPositionMeters.y - pose.positionMeters.y - arm.y) - pull.dampingKilogramsPerSecond * (linear.y + spin * arm.x),
  };
  const size = Math.hypot(force.x, force.y);
  const most = pull.maximumForceNewtons ?? Infinity;
  return size > most ? scale(force, most / size) : force;
}

// engineCurrent is false while a paused edit is waiting, because the last tick then describes the old scene.
export function freeBodyFor(scene: SceneDefinition, snapshot: LabSnapshot, body: DynamicBody, engineCurrent: boolean): FreeBodyReading {
  const gravity = scene.environment.gravityMetersPerSecondSquared;
  const weight: FreeBodyForce = { kind: "gravity", forceNewtons: scale(gravity, body.massKilograms) };

  // A waiting edit has moved, added or changed bodies the last tick does not know.
  const placed = engineCurrent ? snapshot.bodies : scene.bodies.map(({ id, pose, ...rest }) => ({ id, pose, velocity: "velocity" in rest ? rest.velocity : { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 } }));
  const self = placed.find((candidate) => candidate.id === body.id) ?? body;
  const drag: FreeBodyForce = { kind: "drag", forceNewtons: scale(self.velocity.linearMetersPerSecond, -scene.environment.linearDragKilogramsPerSecond) };
  const known = [weight, drag, ...fieldForces(scene, placed, body)];

  if (!engineCurrent || snapshot.tick === 0) {
    return { forces: known, tensionsNewtons: undefined, springsNewtons: [], drivesNewtons: [], frictionNewtons: undefined, normalNewtons: undefined, angularAccelerationRadiansPerSecondSquared: undefined, source: "none" };
  }

  const positionOf = (id: string): Vector2 | undefined => snapshot.bodies.find((candidate) => candidate.id === id)?.pose.positionMeters;
  const centre = self.pose.positionMeters;
  const tickSeconds = scene.numericalProfile.fixedTimeStepSeconds;
  let normal = { x: 0, y: 0 };
  let friction = { x: 0, y: 0 };
  let tension = { x: 0, y: 0 };

  // Each record is the push one contact gave B in one substep; A gets the opposite. Summed over the tick and
  // divided by its length, they are the average contact forces during the tick.
  for (const contact of snapshot.contacts ?? []) {
    const sign = contact.bodyBId === body.id ? 1 : contact.bodyAId === body.id ? -1 : 0;

    if (sign === 0) {
      continue;
    }

    const along = { x: -contact.normal.y, y: contact.normal.x };
    normal = add(normal, scale(contact.normal, (sign * contact.normalImpulseNewtonSeconds) / tickSeconds));
    friction = add(friction, scale(along, (sign * contact.tangentImpulseNewtonSeconds) / tickSeconds));
  }

  // A rope pulls each end toward the rope's next point, and pulls a pulley's rim toward each end.
  const tensions: number[] = [];

  for (const joint of scene.joints ?? []) {
    const observed = snapshot.ropes?.find((rope) => rope.ropeId === joint.id);
    const a = positionOf(joint.kind === "rope" ? joint.bodyAId : "");
    const b = positionOf(joint.kind === "rope" ? joint.bodyBId : "");

    if (joint.kind !== "rope" || observed === undefined || a === undefined || b === undefined) {
      continue;
    }

    const pulleyBody = joint.pulley === undefined ? undefined : scene.bodies.find((candidate) => candidate.id === joint.pulley?.bodyId);
    const pulleyCentre = joint.pulley === undefined ? undefined : positionOf(joint.pulley.bodyId);
    const path = joint.pulley !== undefined && pulleyCentre !== undefined && pulleyBody?.shape.kind === "circle"
      ? ropeOverPulley(pulleyCentre, pulleyBody.shape.radiusMeters, joint.pulley.wrap, a, b)
      : undefined;

    if (joint.bodyAId === body.id) {
      tension = add(tension, scale(toward(a, path?.tangentA ?? b), observed.tensionANewtons));
      tensions.push(observed.tensionANewtons);
    }

    if (joint.bodyBId === body.id) {
      tension = add(tension, scale(toward(b, path?.tangentB ?? a), observed.tensionBNewtons));
      tensions.push(observed.tensionBNewtons);
    }

    if (joint.pulley?.bodyId === body.id && path !== undefined) {
      const pullA = scale(toward(path.tangentA, a), observed.tensionANewtons);
      const pullB = scale(toward(path.tangentB, b), observed.tensionBNewtons);
      tension = add(tension, add(pullA, pullB));
      tensions.push(observed.tensionANewtons, observed.tensionBNewtons);
    }
  }

  // Rods and springs act along the line between the two centres.
  let spring = { x: 0, y: 0 };
  const springs: number[] = [];

  for (const joint of scene.joints ?? []) {
    if ((joint.kind !== "rod" && joint.kind !== "spring") || (joint.bodyAId !== body.id && joint.bodyBId !== body.id)) {
      continue;
    }

    const otherId = joint.bodyAId === body.id ? joint.bodyBId : joint.bodyAId;
    const other = snapshot.bodies.find((candidate) => candidate.id === otherId);

    if (other === undefined) {
      continue;
    }

    const inward = toward(centre, other.pose.positionMeters);

    if (joint.kind === "rod") {
      const pull = snapshot.rods?.find((rod) => rod.rodId === joint.id)?.tensionNewtons;

      if (pull !== undefined) {
        tension = add(tension, scale(inward, pull));
        tensions.push(pull);
      }
      continue;
    }

    const pull = springPullNewtons(joint, self, other);
    spring = add(spring, scale(inward, pull));
    springs.push(pull);
  }

  let drive = { x: 0, y: 0 };
  const drives: number[] = [];

  for (const force of scene.sinusoidalForces ?? []) {
    if (force.bodyId !== body.id) {
      continue;
    }

    const time = snapshot.simulationTimeSeconds;
    const active = time >= force.startTimeSeconds && time <= force.endTimeSeconds;
    const share = active ? Math.cos(force.angularFrequencyRadiansPerSecond * (time - force.startTimeSeconds)) : 0;
    const push = scale(force.amplitudeNewtons, share);
    drive = add(drive, push);
    drives.push(share * Math.hypot(force.amplitudeNewtons.x, force.amplitudeNewtons.y));
  }

  const pull = snapshot.handPull?.bodyId === body.id ? handPullForce(snapshot.handPull, self) : { x: 0, y: 0 };

  // The engine does not report what a pin or glue holds with, so the diagram leaves those out.
  return {
    forces: [...known, { kind: "normal", forceNewtons: normal }, { kind: "friction", forceNewtons: friction }, { kind: "tension", forceNewtons: tension }, { kind: "spring", forceNewtons: spring }, { kind: "drive", forceNewtons: drive }, { kind: "pull", forceNewtons: pull }],
    tensionsNewtons: tensions,
    springsNewtons: springs,
    drivesNewtons: drives,
    frictionNewtons: Math.hypot(friction.x, friction.y),
    normalNewtons: Math.hypot(normal.x, normal.y),
    // From the motion itself, so it holds whatever turns the body, a pin or glue too.
    angularAccelerationRadiansPerSecondSquared: snapshot.spinRates?.get(body.id),
    source: "engine",
  };
}
