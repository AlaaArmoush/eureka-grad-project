// Works out what charges and planets do to ordinary bodies. The pull at the start of a substep acts through the drift
// like gravity, so hits, rests and speed limits see it; afterwards each body gets the half-step difference between the
// pull there and the pull it started with, which makes the whole a half push before the drift and half after. Points
// are moved by points.ts, and what they gave back is passed on here.
import type { Vector2 } from "@eureka/contracts";
import { cannotMove, separationMeters, type MutableBodyState, type MutableDynamicBody } from "./body-state.js";
import { placeWeldMembers, type WeldCluster } from "./constraints.js";
import { centralForce, electricStrength, gravityStrength } from "./fields.js";
import { momentOfInertia } from "./mechanics.js";
import { cross } from "./solver.js";
import type { TickContext } from "./tick-context.js";

// The most a pair may turn or close in one substep, in radians, before the tick is run with more substeps.
export const MAXIMUM_FIELD_PHASE_PER_SUBSTEP = 0.1;

// The force on one ordinary body (N), kept apart by where it comes from: points report their own share at the end.
export interface FieldForce {
  readonly body: MutableDynamicBody;
  readonly fromBodies: { x: number; y: number };
  readonly fromPoints: { x: number; y: number };
}

const NO_FORCE = { fromBodies: { x: 0, y: 0 }, fromPoints: { x: 0, y: 0 } };

function clustersByMember(context: TickContext): Map<string, WeldCluster> {
  return new Map(context.weldClusters.flatMap((cluster) => cluster.members.map((member) => [member.bodyId, cluster] as const)));
}

// The force on every awake body that something acts on, even when it adds up to zero, and the fastest rate (rad/s) at
// which one of these pairs could turn or close.
function measureForces(context: TickContext, withPoints: boolean): { readonly forces: Map<string, FieldForce>; readonly fastestRate: number } {
  const forces = new Map<string, FieldForce>();
  let fastestRate = 0;
  const clusters = clustersByMember(context);
  const byId = new Map([...context.ordinaryBodies, ...context.points].map((body) => [body.id, body]));
  // The ordinary body that carries this one: itself, or what a held point is held by; none for a free point.
  const carrierOf = (body: MutableBodyState): MutableBodyState | undefined => {
    let carrier: MutableBodyState | undefined = body;
    while (carrier?.kind === "dynamic" && carrier.path !== undefined) {
      carrier = byId.get(carrier.path.hold?.byId ?? "");
    }
    return carrier;
  };
  const moverOf = (body: MutableDynamicBody) => clusters.get(body.id)?.body ?? body;

  for (const body of withPoints ? [...context.ordinaryBodies, ...context.points] : context.ordinaryBodies) {
    const carrier = body.kind === "static" ? undefined : carrierOf(body);
    if (body.kind === "static" || carrier?.kind !== "dynamic" || carrier.asleep || cannotMove(carrier)) {
      continue;
    }
    const mover = moverOf(carrier);
    const push = (force: Vector2, byPoint: boolean) => {
      const entry = forces.get(carrier.id) ?? { body: carrier, fromBodies: { x: 0, y: 0 }, fromPoints: { x: 0, y: 0 } };
      forces.set(carrier.id, entry);
      const total = byPoint ? entry.fromPoints : entry.fromBodies;
      total.x += force.x;
      total.y += force.y;
    };

    // A held point hands its weight to its carrier.
    if (body.point) {
      const gravity = context.settings.gravityMetersPerSecondSquared;
      push({ x: body.massKilograms * gravity.x, y: body.massKilograms * gravity.y }, true);
    }
    for (const source of context.fieldSources) {
      const sourceIsPoint = source.kind === "dynamic" && source.point === true;
      if (source === body || (sourceIsPoint && !withPoints)) {
        continue;
      }
      const strength = electricStrength(body, source) + gravityStrength(body, source);
      if (strength === 0) {
        continue;
      }
      // Bodies that move as one do not push each other.
      const sourceCarrier = carrierOf(source);
      if (sourceCarrier === carrier || (sourceCarrier?.kind === "dynamic" && moverOf(sourceCarrier) === mover)) {
        continue;
      }
      const offset = separationMeters(source, body);
      push(centralForce(strength, offset), sourceIsPoint || body.point === true);
      // Points take shorter steps of their own.
      const distance = Math.hypot(offset.x, offset.y);
      if (!sourceIsPoint && !body.point && distance > 0) {
        const inverseMass = 1 / mover.massKilograms + (source.kind === "static" || cannotMove(source) ? 0 : 1 / moverOf(source).massKilograms);
        fastestRate = Math.max(fastestRate, Math.sqrt(Math.abs(strength) * inverseMass / distance) / distance);
      }
    }
  }
  return { forces, fastestRate };
}

// Before a substep: measure the pulls and turn them into the acceleration each body or welded group drifts with.
export function startFieldPushes(context: TickContext): void {
  if (context.fieldSources.length === 0 && context.points.length === 0) {
    return;
  }
  const { forces, fastestRate } = measureForces(context, true);
  context.fieldForces = forces;
  context.fastestFieldRate = fastestRate;
  context.fieldAccelerations = new Map();
  const clusters = clustersByMember(context);
  for (const [id, { body, fromBodies, fromPoints }] of forces) {
    context.pulledBodyIds.add(id);
    const mover = clusters.get(id)?.body ?? body;
    const total = context.fieldAccelerations.get(mover.id) ?? { x: 0, y: 0 };
    context.fieldAccelerations.set(mover.id, { x: total.x + (fromBodies.x + fromPoints.x) / mover.massKilograms, y: total.y + (fromBodies.y + fromPoints.y) / mover.massKilograms });
  }
}

function armOf(body: MutableDynamicBody, group: MutableDynamicBody): Vector2 {
  return { x: body.pose.positionMeters.x - group.pose.positionMeters.x, y: body.pose.positionMeters.y - group.pose.positionMeters.y };
}

function turn(group: MutableDynamicBody, angularImpulse: number): void {
  group.velocity.angularRadiansPerSecond += angularImpulse / momentOfInertia(group.massKilograms, group.shape, group.declaredMomentOfInertiaKilogramMetersSquared);
}

// The first half of the turn that pulls on its members give a welded group. A group at rest on something takes all of
// it after the drift instead. Returns the groups that were turned.
export function turnGroups(context: TickContext, seconds: number): ReadonlySet<string> {
  const turned = new Set<string>();
  if (context.fieldForces.size === 0) {
    return turned;
  }
  for (const cluster of context.weldClusters) {
    if (context.supportedBoxIds.has(cluster.id) || cannotMove(cluster.body)) {
      continue;
    }
    turned.add(cluster.id);
    for (const { bodyId } of cluster.members) {
      const force = context.fieldForces.get(bodyId);
      if (force !== undefined) {
        const { body, fromBodies, fromPoints } = force;
        turn(cluster.body, cross(armOf(body, cluster.body), { x: fromBodies.x + fromPoints.x, y: fromBodies.y + fromPoints.y }) * seconds / 2);
      }
    }
  }
  return turned;
}

// After the drift: what is left of each body's push, so that all of it is the mean of the pulls before and after, and
// exactly the opposite of what the points took.
export function finishFieldPushes(context: TickContext, seconds: number, turnedGroups: ReadonlySet<string>): void {
  const { fieldForces, pointReactions } = context;
  if (fieldForces.size === 0 && pointReactions.size === 0) {
    return;
  }
  const { forces } = measureForces(context, false);
  const clusters = clustersByMember(context);
  const half = seconds / 2;
  for (const body of context.bodies) {
    const start = fieldForces.get(body.id);
    const end = forces.get(body.id);
    const reaction = pointReactions.get(body.id);
    if (body.kind === "static" || cannotMove(body) || (start === undefined && end === undefined && reaction === undefined)) {
      continue;
    }
    const { fromBodies: before, fromPoints } = start ?? NO_FORCE;
    const { fromBodies: after } = end ?? NO_FORCE;
    const { x, y } = reaction ?? { x: 0, y: 0 };
    const cluster = clusters.get(body.id);
    const mover = cluster?.body ?? body;
    mover.velocity.linearMetersPerSecond.x += ((after.x - before.x) * half + (x - fromPoints.x * seconds)) / mover.massKilograms;
    mover.velocity.linearMetersPerSecond.y += ((after.y - before.y) * half + (y - fromPoints.y * seconds)) / mover.massKilograms;
    if (cluster !== undefined) {
      const rest = turnedGroups.has(cluster.id)
        ? { x: after.x * half + x - fromPoints.x * half, y: after.y * half + y - fromPoints.y * half }
        : { x: (after.x + before.x) * half + x, y: (after.y + before.y) * half + y };
      turn(mover, cross(armOf(body, mover), rest));
    }
  }
  const dynamicBodies = context.bodies.filter((body): body is MutableDynamicBody => body.kind === "dynamic");
  for (const cluster of context.weldClusters) {
    placeWeldMembers(cluster, dynamicBodies);
  }
}
