// Works out what electric and magnetic regions do to charged bodies. A region is read where a body will be halfway
// through its step, and what it gives acts there, between the two halves of the drift (see crossRegions in
// mechanics.ts). Welded groups are read at each charged member. The work of electric regions is counted here for
// ordinary bodies, as force times the way each one really went.
import type { Vector2 } from "@eureka/contracts";
import { cannotMove, type MutableDynamicBody } from "./body-state.js";
import { memberPosition, type WeldCluster } from "./constraints.js";
import { regionFieldsAt } from "./fields.js";
import { momentOfInertia, type RegionPush } from "./mechanics.js";
import { applyImpulseToBody, cross } from "./solver.js";
import { gravityOn, type TickContext } from "./tick-context.js";

// The most a magnetic field may turn a body in one step, in radians, before it takes shorter ones.
export const MAXIMUM_TURN_PER_STEP = 0.24;

interface ChargedPart {
  readonly id: string;
  readonly chargeCoulombs: number;
  readonly armMeters: Vector2; // from the centre of what moves
}

// What the regions do to a mover with these charges, its centre at the place given; nothing when no region reaches one.
// `spinLengthMeters` is √(I/m), or 0 for a mover the regions cannot spin.
export function readRegions(context: TickContext, parts: readonly ChargedPart[], centreMeters: Vector2, massKilograms: number, spinLengthMeters: number): RegionPush | undefined {
  const electricForces: { id: string; force: Vector2 }[] = [];
  let [forceX, forceY, torque] = [0, 0, 0];
  let [turnX, turnY, turnZ] = [0, 0, 0];
  for (const { id, chargeCoulombs, armMeters } of parts) {
    const { electric, magnetic } = regionFieldsAt(context.settings.regions, { x: centreMeters.x + armMeters.x, y: centreMeters.y + armMeters.y });
    const force = { x: chargeCoulombs * electric.x, y: chargeCoulombs * electric.y };
    electricForces.push({ id, force });
    forceX += force.x;
    forceY += force.y;
    torque += cross(armMeters, force);
    turnX += chargeCoulombs * magnetic * armMeters.y;
    turnY -= chargeCoulombs * magnetic * armMeters.x;
    turnZ += chargeCoulombs * magnetic;
  }
  if (forceX === 0 && forceY === 0 && torque === 0 && turnX === 0 && turnY === 0 && turnZ === 0) {
    return undefined;
  }
  const spins = spinLengthMeters > 0;
  return {
    acceleration: { x: forceX / massKilograms, y: forceY / massKilograms },
    angularAcceleration: spins ? torque / (massKilograms * spinLengthMeters ** 2) : 0,
    turn: { x: spins ? turnX / (massKilograms * spinLengthMeters) : 0, y: spins ? turnY / (massKilograms * spinLengthMeters) : 0, z: turnZ / massKilograms },
    spinLengthMeters,
    electricForces,
  };
}

// The same for one ordinary body over the coming step.
export function regionPushOn(body: MutableDynamicBody, seconds: number, context: TickContext): RegionPush | undefined {
  const chargeCoulombs = body.chargeCoulombs ?? 0;
  if (chargeCoulombs === 0 || context.settings.regions.length === 0 || cannotMove(body)) {
    return undefined;
  }
  const { x, y } = body.velocity.linearMetersPerSecond;
  const gravity = context.supportedBoxIds.has(body.id) ? { x: 0, y: 0 } : gravityOn(body, context);
  const half = seconds / 2;
  const middle = { x: body.pose.positionMeters.x + (x + gravity.x * half) * half, y: body.pose.positionMeters.y + (y + gravity.y * half) * half };
  return readRegions(context, [{ id: body.id, chargeCoulombs, armMeters: { x: 0, y: 0 } }], middle, body.massKilograms, 0);
}

// The same for a welded group.
export function regionPushOnGroup(cluster: WeldCluster, seconds: number, context: TickContext): RegionPush | undefined {
  const { body } = cluster;
  if (context.settings.regions.length === 0 || cannotMove(body)) {
    return undefined;
  }
  const { linearMetersPerSecond: velocity, angularRadiansPerSecond: spin } = body.velocity;
  const half = seconds / 2;
  const angle = body.pose.angleRadians + spin * half;
  const parts = cluster.members.flatMap((member): ChargedPart[] => {
    const chargeCoulombs = context.bodies.find((other) => other.id === member.bodyId)?.chargeCoulombs ?? 0;
    return chargeCoulombs === 0 ? [] : [{ id: member.bodyId, chargeCoulombs, armMeters: memberPosition(member, { x: 0, y: 0 }, angle) }];
  });
  const inertia = momentOfInertia(body.massKilograms, body.shape, body.declaredMomentOfInertiaKilogramMetersSquared);
  const middle = { x: body.pose.positionMeters.x + velocity.x * half, y: body.pose.positionMeters.y + velocity.y * half };
  return readRegions(context, parts, middle, body.massKilograms, Math.sqrt(inertia / body.massKilograms));
}

// Before a step: how hard the regions push each body and group, for the checks that need a bound, and the fastest turn.
export function startRegionPushes(context: TickContext, seconds: number): void {
  if (context.settings.regions.length === 0) {
    return;
  }
  context.electricPulls = new Map();
  context.fastestTurnRate = 0;
  const note = (mover: MutableDynamicBody, push: RegionPush | undefined) => {
    if (push !== undefined) {
      context.electricPulls.set(mover.id, Math.hypot(push.acceleration.x, push.acceleration.y));
      context.fastestTurnRate = Math.max(context.fastestTurnRate, Math.hypot(push.turn.x, push.turn.y, push.turn.z));
      push.electricForces.forEach(({ id }) => context.pulledBodyIds.add(id));
    }
  };
  const grouped = new Set(context.weldClusters.flatMap((cluster) => cluster.members.map((member) => member.bodyId)));
  for (const body of context.bodies) {
    if (body.kind === "dynamic" && !grouped.has(body.id)) {
      note(body, regionPushOn(body, seconds, context));
    }
  }
  for (const cluster of context.weldClusters) {
    note(cluster.body, regionPushOnGroup(cluster, seconds, context));
  }
}

// Count the work done on these bodies so far, and note the electric force each one feels from here on.
export function noteRegionForces(context: TickContext, bodyIds: readonly string[], push: RegionPush | undefined): void {
  if (context.settings.regions.length === 0) {
    return;
  }
  for (const id of bodyIds) {
    const body = context.bodies.find((other) => other.id === id);
    if (body === undefined) {
      continue;
    }
    const { x, y } = body.pose.positionMeters;
    const felt = context.regionForces.get(id);
    if (felt !== undefined) {
      context.fieldWorkJoules += felt.force.x * (x - felt.fromMeters.x) + felt.force.y * (y - felt.fromMeters.y);
      context.regionForces.delete(id);
    }
    const force = push?.electricForces.find((electric) => electric.id === id)?.force;
    if (force !== undefined) {
      context.regionForces.set(id, { force, fromMeters: { x, y } });
    }
  }
}

// A box or group at rest on something takes its electric push after the drift, as it does gravity.
export function pushSupported(context: TickContext, seconds: number): void {
  for (const [id, { force }] of context.regionForces) {
    const body = context.bodies.find((other) => other.id === id);
    const mover = context.weldClusters.find((cluster) => cluster.members.some((member) => member.bodyId === id))?.body ?? body;
    if (body !== undefined && mover !== undefined && context.supportedBoxIds.has(mover.id)) {
      applyImpulseToBody(mover, body.pose.positionMeters, { x: force.x * seconds, y: force.y * seconds });
    }
  }
}
