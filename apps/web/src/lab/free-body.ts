// The forces on one moving body for its free-body diagram and Inspector readouts, from the engine's latest tick.
// Contact pushes and rope tensions come from the snapshot; weight is m·g. Before the first tick there is no engine
// data, so the hand-calculated slope sample stands in for the body it describes. No React, Pixi or engine.
import type { DynamicBody, SceneDefinition, Snapshot, Vector2 } from "@eureka/contracts";
import { ropeOverPulley } from "./authoring.js";
import { momentOfInertia } from "./collision-readings.js";
import { freeBodySampleApplies, INCLINE_BLOCK_FREE_BODY, type FreeBodyForce } from "./mocks.js";

export interface FreeBodyReading {
  readonly forces: readonly FreeBodyForce[];
  // Each rope side pulling the body (one for a rope end, two for a pulley); undefined when not known yet.
  readonly tensionsNewtons: readonly number[] | undefined;
  readonly frictionNewtons: number | undefined;
  readonly angularAccelerationRadiansPerSecondSquared: number | undefined;
  readonly source: "engine" | "sample" | "none";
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

// Turning effect about the centre of a force applied at a point: τ = r × F.
function torque(centre: Vector2, point: Vector2, force: Vector2): number {
  return (point.x - centre.x) * force.y - (point.y - centre.y) * force.x;
}

// engineCurrent is false while a paused edit is waiting, because the last tick then describes the old scene.
export function freeBodyFor(scene: SceneDefinition, snapshot: Snapshot, body: DynamicBody, engineCurrent: boolean): FreeBodyReading {
  const gravity = scene.environment.gravityMetersPerSecondSquared;
  const weight: FreeBodyForce = { kind: "gravity", forceNewtons: scale(gravity, body.massKilograms) };

  if (!engineCurrent || snapshot.tick === 0) {
    if (freeBodySampleApplies(body)) {
      return {
        forces: [weight, ...INCLINE_BLOCK_FREE_BODY.forces.filter((force) => force.kind !== "gravity")],
        tensionsNewtons: [INCLINE_BLOCK_FREE_BODY.tensionNewtons],
        frictionNewtons: INCLINE_BLOCK_FREE_BODY.frictionNewtons,
        angularAccelerationRadiansPerSecondSquared: INCLINE_BLOCK_FREE_BODY.angularAccelerationRadiansPerSecondSquared,
        source: "sample",
      };
    }

    return { forces: [weight], tensionsNewtons: undefined, frictionNewtons: undefined, angularAccelerationRadiansPerSecondSquared: undefined, source: "none" };
  }

  const positionOf = (id: string): Vector2 | undefined => snapshot.bodies.find((candidate) => candidate.id === id)?.pose.positionMeters;
  const centre = positionOf(body.id) ?? body.pose.positionMeters;
  const tickSeconds = scene.numericalProfile.fixedTimeStepSeconds;
  let normal = { x: 0, y: 0 };
  let friction = { x: 0, y: 0 };
  let tension = { x: 0, y: 0 };
  let turning = 0;

  // Each record is the push one contact gave B in one substep; A gets the opposite. Summed over the tick and
  // divided by its length, they are the average contact forces during the tick.
  for (const contact of snapshot.contacts ?? []) {
    const sign = contact.bodyBId === body.id ? 1 : contact.bodyAId === body.id ? -1 : 0;

    if (sign === 0) {
      continue;
    }

    const along = { x: -contact.normal.y, y: contact.normal.x };
    const normalPart = scale(contact.normal, (sign * contact.normalImpulseNewtonSeconds) / tickSeconds);
    const frictionPart = scale(along, (sign * contact.tangentImpulseNewtonSeconds) / tickSeconds);
    normal = add(normal, normalPart);
    friction = add(friction, frictionPart);
    turning += torque(centre, contact.pointMeters, add(normalPart, frictionPart));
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
      turning += torque(centre, path.tangentA, pullA) + torque(centre, path.tangentB, pullB);
      tensions.push(observed.tensionANewtons, observed.tensionBNewtons);
    }
  }

  // A pin's holding force is not reported yet, so a pinned body's diagram leaves it out.
  return {
    forces: [weight, { kind: "normal", forceNewtons: normal }, { kind: "friction", forceNewtons: friction }, { kind: "tension", forceNewtons: tension }],
    tensionsNewtons: tensions,
    frictionNewtons: Math.hypot(friction.x, friction.y),
    angularAccelerationRadiansPerSecondSquared: turning / momentOfInertia(body),
    source: "engine",
  };
}
