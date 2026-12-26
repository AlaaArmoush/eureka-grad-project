import type { Body, CollisionEnergyLosses, ContactObservation, DynamicBody, Snapshot, TargetEnteredEvent, Vector2, Velocity } from "@eureka/contracts";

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
  // How fast the two part where they touch, over how fast they came together there; 0 when they stay together.
  readonly bounce: number;
  readonly bodies: readonly Body[];
  readonly losses: CollisionEnergyLosses | undefined;
  // The tick length the impulse was delivered over.
  readonly stepSeconds: number;
}

// The body a hit is told about, with its speed just before and after: the faster of the two before it, never the fixed one.
export function strikerOf({ contact, bodies }: RecordedCollision): { readonly id: string; readonly otherId: string; readonly before: number; readonly after: number } {
  const speed = ({ linearMetersPerSecond: { x, y } }: Velocity): number => Math.hypot(x, y);
  const a = { id: contact.bodyAId, otherId: contact.bodyBId, before: speed(contact.bodyAVelocityBefore), after: speed(contact.bodyAVelocityAfter) };
  const b = { id: contact.bodyBId, otherId: contact.bodyAId, before: speed(contact.bodyBVelocityBefore), after: speed(contact.bodyBVelocityAfter) };
  const isFixed = (id: string): boolean => bodies.some((body) => body.id === id && body.kind === "static");
  return isFixed(a.id) || (b.before > a.before && !isFixed(b.id)) ? b : a;
}

// How fast two bodies come together at the point where they touch, in the tick that ended with this snapshot.
export function closingSpeed({ bodyAId, bodyBId, pointMeters, normal, timeSeconds }: ContactObservation, { bodies, simulationTimeSeconds }: Snapshot, velocityA: Velocity, velocityB: Velocity): number {
  const alongNormal = (id: string, { linearMetersPerSecond: { x, y }, angularRadiansPerSecond }: Velocity): number => {
    const body = bodies.find((item) => item.id === id);

    if (body === undefined || angularRadiansPerSecond === 0) {
      return x * normal.x + y * normal.y;
    }

    // The arm runs from where the centre was when they touched.
    const { pose: { positionMeters: centre }, velocity: { linearMetersPerSecond: velocity } } = body;
    const since = simulationTimeSeconds - timeSeconds;
    const arm = { x: pointMeters.x - centre.x + velocity.x * since, y: pointMeters.y - centre.y + velocity.y * since };
    return (x - angularRadiansPerSecond * arm.y) * normal.x + (y + angularRadiansPerSecond * arm.x) * normal.y;
  };
  return alongNormal(bodyAId, velocityA) - alongNormal(bodyBId, velocityB);
}

// The impacts one body took part in; every impact when no body is given.
export function impactsInvolving(collisions: readonly RecordedCollision[], bodyId: string | null): readonly RecordedCollision[] {
  return bodyId === null ? collisions : collisions.filter(({ contact }) => contact.bodyAId === bodyId || contact.bodyBId === bodyId);
}

// One thing that happened in the run: a hit, or a body entering a target.
export type RunEntry = RecordedCollision | TargetEnteredEvent;

export const timeOf = (entry: RunEntry): number => "contact" in entry ? entry.contact.timeSeconds : entry.timeSeconds;

export function runEntries(collisions: readonly RecordedCollision[], events: readonly TargetEnteredEvent[]): readonly RunEntry[] {
  return [...collisions, ...events].sort((a, b) => timeOf(a) - timeOf(b));
}
