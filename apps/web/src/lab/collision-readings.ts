import type { Body, CollisionEnergyLosses, ContactObservation, DynamicBody, GroundContactEvent, Vector2, Velocity } from "@eureka/contracts";

// Momentum and kinetic energy of one body on one side of the contact.
export interface MotionQuantities {
  readonly momentum: Vector2;
  readonly translationalEnergyJoules: number;
  readonly rotationalEnergyJoules: number;
}

export interface MotionReading {
  readonly velocity: Velocity;
  readonly quantities: MotionQuantities | undefined;
}

export interface ContactBodyReading {
  readonly bodyId: string;
  readonly isStatic: boolean;
  readonly massKilograms: number | undefined;
  readonly before: MotionReading;
  readonly after: MotionReading;
}

export interface PairTotals {
  readonly momentumBefore: Vector2;
  readonly momentumAfter: Vector2;
  readonly kineticEnergyBeforeJoules: number;
  readonly kineticEnergyAfterJoules: number;
}

export interface CollisionReading {
  readonly bodyA: ContactBodyReading;
  readonly bodyB: ContactBodyReading;
  readonly totals: PairTotals | undefined;
}

// Resistance to spinning about the centre: a declared value wins, otherwise the uniform disc or rectangle.
export function momentOfInertia(body: DynamicBody): number {
  if (body.momentOfInertiaKilogramMetersSquared !== undefined) {
    return body.momentOfInertiaKilogramMetersSquared;
  }
  const mass = body.massKilograms;
  return body.shape.kind === "circle" ? 0.5 * mass * body.shape.radiusMeters ** 2 : mass * (body.shape.widthMeters ** 2 + body.shape.heightMeters ** 2) / 12;
}

// p = m·v, translational ½m|v|², rotational ½Iω².
function readMotion(velocity: Velocity, body: DynamicBody | undefined): MotionReading {
  if (body === undefined) {
    return { velocity, quantities: undefined };
  }
  const mass = body.massKilograms;
  const linear = velocity.linearMetersPerSecond;
  return {
    velocity,
    quantities: {
      momentum: { x: mass * linear.x, y: mass * linear.y },
      translationalEnergyJoules: 0.5 * mass * (linear.x ** 2 + linear.y ** 2),
      rotationalEnergyJoules: 0.5 * momentOfInertia(body) * velocity.angularRadiansPerSecond ** 2,
    },
  };
}

// Looks the body up by its own ID, so a child inside a joined group keeps its own mass and shape.
function readBody(bodyId: string, before: Velocity, after: Velocity, bodies: readonly Body[]): ContactBodyReading {
  const body = bodies.find((item) => item.id === bodyId);
  const dynamicBody = body?.kind === "dynamic" ? body : undefined;
  return { bodyId, isStatic: body?.kind === "static", massKilograms: dynamicBody?.massKilograms, before: readMotion(before, dynamicBody), after: readMotion(after, dynamicBody) };
}

function totalEnergy(quantities: MotionQuantities): number {
  return quantities.translationalEnergyJoules + quantities.rotationalEnergyJoules;
}

// Sums both bodies only when both have known mass; a static body or missing mass gives no total.
function pairTotals(bodyA: ContactBodyReading, bodyB: ContactBodyReading): PairTotals | undefined {
  const aBefore = bodyA.before.quantities;
  const bBefore = bodyB.before.quantities;
  const aAfter = bodyA.after.quantities;
  const bAfter = bodyB.after.quantities;
  if (aBefore === undefined || bBefore === undefined || aAfter === undefined || bAfter === undefined) {
    return undefined;
  }
  return {
    momentumBefore: { x: aBefore.momentum.x + bBefore.momentum.x, y: aBefore.momentum.y + bBefore.momentum.y },
    momentumAfter: { x: aAfter.momentum.x + bAfter.momentum.x, y: aAfter.momentum.y + bAfter.momentum.y },
    kineticEnergyBeforeJoules: totalEnergy(aBefore) + totalEnergy(bBefore),
    kineticEnergyAfterJoules: totalEnergy(aAfter) + totalEnergy(bAfter),
  };
}

export function readCollision(contact: ContactObservation, bodies: readonly Body[]): CollisionReading {
  const bodyA = readBody(contact.bodyAId, contact.bodyAVelocityBefore, contact.bodyAVelocityAfter, bodies);
  const bodyB = readBody(contact.bodyBId, contact.bodyBVelocityBefore, contact.bodyBVelocityAfter, bodies);
  return { bodyA, bodyB, totals: pairTotals(bodyA, bodyB) };
}

export interface RecordedCollision {
  readonly contact: ContactObservation;
  readonly bodies: readonly Body[];
  readonly losses: CollisionEnergyLosses | undefined;
  // The tick length the impulse was delivered over.
  readonly stepSeconds: number;
}

// The impact recorded with a hit: the same two bodies within one tick of the hit's time.
export function impactForHit(collisions: readonly RecordedCollision[], hit: GroundContactEvent): RecordedCollision | undefined {
  return collisions.find(({ contact, stepSeconds }) =>
    Math.abs(contact.timeSeconds - hit.timeSeconds) <= stepSeconds &&
    ((contact.bodyAId === hit.bodyId && contact.bodyBId === hit.surfaceBodyId) || (contact.bodyBId === hit.bodyId && contact.bodyAId === hit.surfaceBodyId)));
}

// One body's speed just before and after an impact, and the bounce ratio e = −(relative normal speed after) / (before).
export function impactSpeeds(contact: ContactObservation, bodyId: string): { readonly before: number; readonly after: number; readonly bounce: number | undefined } {
  const isA = contact.bodyAId === bodyId;
  const before = (isA ? contact.bodyAVelocityBefore : contact.bodyBVelocityBefore).linearMetersPerSecond;
  const after = (isA ? contact.bodyAVelocityAfter : contact.bodyBVelocityAfter).linearMetersPerSecond;
  const relativeNormal = (a: Vector2, b: Vector2) => (b.x - a.x) * contact.normal.x + (b.y - a.y) * contact.normal.y;
  const approach = relativeNormal(contact.bodyAVelocityBefore.linearMetersPerSecond, contact.bodyBVelocityBefore.linearMetersPerSecond);
  const separation = relativeNormal(contact.bodyAVelocityAfter.linearMetersPerSecond, contact.bodyBVelocityAfter.linearMetersPerSecond);
  return { before: Math.hypot(before.x, before.y), after: Math.hypot(after.x, after.y), bounce: Math.abs(approach) > 1e-9 ? -separation / approach : undefined };
}

// The impacts one body took part in; every impact when no body is given.
export function impactsInvolving(collisions: readonly RecordedCollision[], bodyId: string | null): readonly RecordedCollision[] {
  return bodyId === null ? collisions : collisions.filter(({ contact }) => contact.bodyAId === bodyId || contact.bodyBId === bodyId);
}
