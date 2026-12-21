// Turns touching points and joints into pushes. Each substep, stepping hands it the contacts geometry.ts found;
// it nudges the bodies' velocities over and over until nothing is moving into anything and friction either holds
// or slides, then moves overlapping bodies apart. Pins and ropes from constraints.ts join the same passes, so a
// block that rests on a slope and is pulled by a rope gets one answer that satisfies both.
import type { Vector2, Pose, Velocity } from "@eureka/contracts";
import type { MutableBodyState, MutableDynamicBody } from "./body-state.js";
import { momentOfInertia } from "./mechanics.js";

// Apply a frictionless normal impulse against an immovable static body.
export function resolveStaticContactVelocity(
  velocityMetersPerSecond: Vector2,
  normal: Vector2,
  projectileRestitution: number,
  surfaceRestitution: number,
): Vector2 {
  const normalSpeed =
    velocityMetersPerSecond.x * normal.x + velocityMetersPerSecond.y * normal.y;

  if (normalSpeed >= 0) {
    return { ...velocityMetersPerSecond };
  }

  const restitution = Math.min(projectileRestitution, surfaceRestitution);
  const normalSpeedChange = -(1 + restitution) * normalSpeed;

  return {
    x: velocityMetersPerSecond.x + normalSpeedChange * normal.x,
    y: velocityMetersPerSecond.y + normalSpeedChange * normal.y,
  };
}

// One side of a contact, in the form the impulse formulas read.
export interface ImpulseBody {
  readonly inverseMassPerKilogram: number; // 1 / m, or 0 for a static body
  readonly inverseInertia: number; // 1 / I, or 0 for a static body
  readonly linearVelocity: Vector2; // v (m/s)
  readonly angularVelocity: number; // ω (rad/s)
  readonly offsetMeters: Vector2; // r: from the body's centre to the contact point
}

// Dot product: how much of a points along b.
function dot(a: Vector2, b: Vector2): number {
  return a.x * b.x + a.y * b.y;
}

// 2D cross product: how much a turns toward b (a single number).
export function cross(a: Vector2, b: Vector2): number {
  return a.x * b.y - a.y * b.x;
}

// How fast the contact point on this body is moving: v + ω × r.
export function contactPointVelocity(body: ImpulseBody): Vector2 {
  return {
    x: body.linearVelocity.x - body.angularVelocity * body.offsetMeters.y,
    y: body.linearVelocity.y + body.angularVelocity * body.offsetMeters.x,
  };
}

// B's point speed minus A's, along a direction.
export function speedAlong(
  a: ImpulseBody,
  b: ImpulseBody,
  direction: Vector2,
): number {
  const pointA = contactPointVelocity(a);
  const pointB = contactPointVelocity(b);
  return dot({ x: pointB.x - pointA.x, y: pointB.y - pointA.y }, direction);
}

// 1 / effective mass along a direction.
export function denominatorAlong(
  a: ImpulseBody,
  b: ImpulseBody,
  direction: Vector2,
): number {
  const rA = cross(a.offsetMeters, direction);
  const rB = cross(b.offsetMeters, direction);
  return (
    a.inverseMassPerKilogram +
    b.inverseMassPerKilogram +
    rA * rA * a.inverseInertia +
    rB * rB * b.inverseInertia
  );
}

// √(μA·μB); missing means 0.
export function mixFriction(a: number | undefined, b: number | undefined): number {
  return Math.sqrt((a ?? 0) * (b ?? 0));
}

// A welded member stands for its group: a push on it moves the group, which turns about its own centre.
function moverOf(body: MutableBodyState): MutableBodyState {
  return body.kind === "dynamic" && body.weldGroup !== undefined ? body.weldGroup : body;
}

// Describe one side of a contact for the impulse formula; a static body can't be moved, so its inverses are 0.
export function impulseBodyOf(
  member: MutableBodyState,
  pointMeters: Vector2,
): ImpulseBody {
  const body = moverOf(member);
  const offsetMeters = {
    x: pointMeters.x - body.pose.positionMeters.x,
    y: pointMeters.y - body.pose.positionMeters.y,
  };
  if (body.kind === "static") {
    return {
      inverseMassPerKilogram: 0,
      inverseInertia: 0,
      linearVelocity: { x: 0, y: 0 },
      angularVelocity: 0,
      offsetMeters,
    };
  }
  return {
    inverseMassPerKilogram: 1 / body.massKilograms,
    inverseInertia:
      1 /
      momentOfInertia(
        body.massKilograms,
        body.shape,
        body.declaredMomentOfInertiaKilogramMetersSquared,
      ), // 1 / I
    linearVelocity: { ...body.velocity.linearMetersPerSecond }, // a copy, so later pushes don't change this description
    angularVelocity: body.velocity.angularRadiansPerSecond, // ω (rad/s)
    offsetMeters,
  };
}

// Change one body's motion by an impulse at a point: Δv = J/m and Δω = (r × J)/I; static bodies never move.
export function applyImpulseToBody(
  member: MutableBodyState,
  pointMeters: Vector2,
  impulse: Vector2,
): void {
  const body = moverOf(member);
  if (body.kind === "static") {
    return;
  }
  const side = impulseBodyOf(body, pointMeters);
  body.velocity.linearMetersPerSecond.x +=
    impulse.x * side.inverseMassPerKilogram;
  body.velocity.linearMetersPerSecond.y +=
    impulse.y * side.inverseMassPerKilogram;
  body.velocity.angularRadiansPerSecond +=
    cross(side.offsetMeters, impulse) * side.inverseInertia;
}

// Fixed number of passes the solver makes over all contacts in one solve.
export const VELOCITY_ITERATIONS = 20;

// A solve for a hit with no joint is short-lived and starts from the bodies' motion, so it needs fewer passes than the
// resting solves that keep a pile still, whose leftover motion decides whether the pile can sleep.
export const HIT_VELOCITY_ITERATIONS = 15;
export const HIT_POSITION_ITERATIONS = 4;

// Two points closer to dependent than this are solved one at a time.
const MAX_CONDITION_NUMBER = 1000;

// Fixed number of passes that push overlapping bodies apart.
export const POSITION_ITERATIONS = 10;

// Small overlap we allow, so resting bodies stay touching (m).
const ALLOWED_PENETRATION_METERS = 1e-6;

// Part of the overlap removed in one pass
// 0.2 left a resting box 2.9e-4 m deep at 60 Hz so 0.4 keeps it near 3e-5 m
const POSITION_CORRECTION_FRACTION = 0.4;

// Biggest move in one pass, so bodies never jump (m).
const MAXIMUM_POSITION_CORRECTION_METERS = 0.2;

// One touching point the solver works on; A sorts first by name and n points from A to B.
export interface SolverContact {
  readonly bodyA: MutableBodyState;
  readonly bodyB: MutableBodyState;
  readonly feature: string; // which point of the pair: "circle", or a box corner like "a2"
  readonly pointMeters: Vector2;
  readonly normal: Vector2;
  targetNormalSpeed: number; // separation speed the bounce must reach
  readonly restitution: number;
  readonly restitutionSpeedThreshold: number;
  accumulatedNormalImpulse: number; // total push given so far
  readonly staticFriction: number;
  readonly kineticFriction: number;
  accumulatedTangentImpulse: number; // total friction push on B along t
  slipping: boolean; // friction is at its sliding limit; sticking friction does no work
  readonly startSeparationMeters: number; // gap at the start
  readonly startPoseA: Pose;
  readonly startPoseB: Pose;
  // A welded side: the solver moves its whole group (bodyA/B), but records name this member.
  readonly memberA?: MutableDynamicBody;
  readonly memberB?: MutableDynamicBody;
}

// The separation speed a bounce must reach, from the speed A and B approach at (negative is approaching).
function bounceTarget(normalSpeed: number, restitution: number, restitutionSpeedThreshold: number): number {
  return normalSpeed < 0 && -normalSpeed >= restitutionSpeedThreshold ? -restitution * normalSpeed : 0;
}

// Take the bounce target again from the bodies' velocities now, after something else (a joint) changed them.
export function refreshBounceTarget(contact: SolverContact): void {
  const speed = speedAlong(impulseBodyOf(contact.bodyA, contact.pointMeters), impulseBodyOf(contact.bodyB, contact.pointMeters), contact.normal);
  contact.targetNormalSpeed = bounceTarget(speed, contact.restitution, contact.restitutionSpeedThreshold);
}

// Prepare one touching point before solving; the bounce target comes from the speed at the moment of impact.
export function createSolverContact(
  bodyA: MutableBodyState,
  bodyB: MutableBodyState,
  pointMeters: Vector2,
  normal: Vector2,
  separationMeters: number,
  restitutionSpeedThreshold: number,
  feature: string,
): SolverContact {
  const speed = speedAlong(
    impulseBodyOf(bodyA, pointMeters),
    impulseBodyOf(bodyB, pointMeters),
    normal,
  );

  // The less bouncy material decides; slow, resting and separating contacts get no bounce.
  const restitution = Math.min(
    bodyA.material.restitution,
    bodyB.material.restitution,
  );
  const targetNormalSpeed = bounceTarget(speed, restitution, restitutionSpeedThreshold);

  // Copy the poses, so later moves don't change the saved start.
  return {
    bodyA,
    bodyB,
    feature,
    pointMeters: { ...pointMeters },
    normal: { ...normal },
    targetNormalSpeed,
    restitution,
    restitutionSpeedThreshold,
    accumulatedNormalImpulse: 0,
    staticFriction: mixFriction(
      bodyA.material.staticFrictionCoefficient,
      bodyB.material.staticFrictionCoefficient,
    ),
    kineticFriction: mixFriction(
      bodyA.material.kineticFrictionCoefficient,
      bodyB.material.kineticFrictionCoefficient,
    ),
    accumulatedTangentImpulse: 0,
    slipping: false,
    startSeparationMeters: separationMeters,
    startPoseA: {
      positionMeters: { ...bodyA.pose.positionMeters },
      angleRadians: bodyA.pose.angleRadians,
    },
    startPoseB: {
      positionMeters: { ...bodyB.pose.positionMeters },
      angleRadians: bodyB.pose.angleRadians,
    },
  };
}

// Energy the contacts took out in one solve (J).
export interface ContactLosses {
  readonly restitutionJoules: number;
  readonly frictionJoules: number;
}

// Sequential impulses: correct every contact a little, many times over, so contacts that share bodies settle together.
// solveJoints runs the joint rows once per pass, before the contacts.
export function solveContactVelocities(
  contacts: readonly SolverContact[],
  isHit: (contact: SolverContact) => boolean,
  solveJoints?: () => void,
  iterations = VELOCITY_ITERATIONS,
): ContactLosses {
  const bodies = bodiesOf(contacts);
  const before = bodies.map(velocityOf);
  applyWarmStart(contacts);

  // Positions don't change during the velocity passes, so each contact's arms and masses are worked out once.
  const prepared = contacts.map(prepareContact);

  for (let pass = 0; pass < iterations; pass += 1) {
    solveJoints?.();
    for (let index = 0; index < prepared.length; index += 1) {
      const first = prepared[index];
      const second = prepared[index + 1];
      if (first === undefined) {
        continue;
      }
      const block = second === undefined ? undefined : pairStiffness(first, second);
      if (second !== undefined && block !== undefined) {
        solveFriction(first);
        solveFriction(second);
        solveNormalPair(first, second, block);
        index += 1;
      } else {
        solveNormal(first);
        solveFriction(first);
      }
    }
  }

  return measureLosses(contacts, isHit, bodies, before);
}

// Push one contact's normal impulse toward its bounce target.
function solveNormal({ contact, a, b, normalDenominator }: PreparedContact): void {
  const change = (contact.targetNormalSpeed - relativeSpeed(a, b, contact.normal)) / normalDenominator;

  // Clamp the running total, not the change: a contact may take back push it gave earlier, but may never pull.
  const total = Math.max(contact.accumulatedNormalImpulse + change, 0);
  const applied = total - contact.accumulatedNormalImpulse;
  contact.accumulatedNormalImpulse = total;

  // A is pushed backward along n and B forward by the same amount (Newton's third law).
  pushSide(a, -applied * contact.normal.x, -applied * contact.normal.y);
  pushSide(b, applied * contact.normal.x, applied * contact.normal.y);
}

// Friction along t (n turned 90°): stick under μs, else slide with μk.
function solveFriction({ contact, a, b, tangent, tangentDenominator }: PreparedContact): void {
  const wanted = contact.accumulatedTangentImpulse - relativeSpeed(a, b, tangent) / tangentDenominator;
  const staticLimit = contact.staticFriction * contact.accumulatedNormalImpulse;
  const kineticLimit = contact.kineticFriction * contact.accumulatedNormalImpulse;
  contact.slipping = Math.abs(wanted) > staticLimit;
  const tangentTotal = contact.slipping ? Math.sign(wanted) * kineticLimit : wanted;
  const tangentApplied = tangentTotal - contact.accumulatedTangentImpulse;
  contact.accumulatedTangentImpulse = tangentTotal;
  pushSide(a, -tangentApplied * tangent.x, -tangentApplied * tangent.y);
  pushSide(b, tangentApplied * tangent.x, tangentApplied * tangent.y);
}

// Two points of one box-box manifold share bodies and a normal, so their normal impulses are coupled; solving them one after
// the other crawls when the points are close together. Returns the coupling k12, or undefined when they are not such a pair or nearly dependent.
function pairStiffness(first: PreparedContact, second: PreparedContact): number | undefined {
  const n = first.contact.normal;
  if (first.a.body !== second.a.body || first.b.body !== second.b.body || n.x !== second.contact.normal.x || n.y !== second.contact.normal.y) {
    return undefined;
  }
  const coupling =
    first.a.inverseMassPerKilogram + first.b.inverseMassPerKilogram +
    cross(first.a.offsetMeters, n) * cross(second.a.offsetMeters, n) * first.a.inverseInertia +
    cross(first.b.offsetMeters, n) * cross(second.b.offsetMeters, n) * first.b.inverseInertia;
  const determinant = first.normalDenominator * second.normalDenominator - coupling * coupling;
  return first.normalDenominator * first.normalDenominator < MAX_CONDITION_NUMBER * determinant ? coupling : undefined;
}

// Solve both normal impulses at once: try both pushing, then each alone, then neither, and keep the first answer that pulls on nothing.
function solveNormalPair(first: PreparedContact, second: PreparedContact, coupling: number): void {
  const k1 = first.normalDenominator;
  const k2 = second.normalDenominator;
  const a1 = first.contact.accumulatedNormalImpulse;
  const a2 = second.contact.accumulatedNormalImpulse;
  // Speed beyond the bounce target at each point, with the old impulses taken out.
  const excess1 = relativeSpeed(first.a, first.b, first.contact.normal) - first.contact.targetNormalSpeed - (k1 * a1 + coupling * a2);
  const excess2 = relativeSpeed(second.a, second.b, second.contact.normal) - second.contact.targetNormalSpeed - (coupling * a1 + k2 * a2);

  let x1 = 0;
  let x2 = 0;
  const determinant = k1 * k2 - coupling * coupling;
  const bothX1 = (-k2 * excess1 + coupling * excess2) / determinant;
  const bothX2 = (coupling * excess1 - k1 * excess2) / determinant;
  if (bothX1 >= 0 && bothX2 >= 0) {
    x1 = bothX1;
    x2 = bothX2;
  } else if (-excess1 / k1 >= 0 && coupling * (-excess1 / k1) + excess2 >= 0) {
    x1 = -excess1 / k1;
  } else if (-excess2 / k2 >= 0 && coupling * (-excess2 / k2) + excess1 >= 0) {
    x2 = -excess2 / k2;
  }

  for (const [prepared, total] of [[first, x1], [second, x2]] as const) {
    const { contact, a, b } = prepared;
    const applied = total - contact.accumulatedNormalImpulse;
    contact.accumulatedNormalImpulse = total;
    pushSide(a, -applied * contact.normal.x, -applied * contact.normal.y);
    pushSide(b, applied * contact.normal.x, applied * contact.normal.y);
  }
}

// One side of a contact with its fixed arm and inverse masses; velocities are read live from the body.
interface PreparedSide {
  readonly body: MutableBodyState;
  readonly inverseMassPerKilogram: number;
  readonly inverseInertia: number;
  readonly offsetMeters: Vector2;
}

interface PreparedContact {
  readonly contact: SolverContact;
  readonly a: PreparedSide;
  readonly b: PreparedSide;
  readonly tangent: Vector2;
  readonly normalDenominator: number;
  readonly tangentDenominator: number;
}

function prepareContact(contact: SolverContact): PreparedContact {
  const sideA = impulseBodyOf(contact.bodyA, contact.pointMeters);
  const sideB = impulseBodyOf(contact.bodyB, contact.pointMeters);
  const tangent = { x: -contact.normal.y, y: contact.normal.x };
  const prepared = (body: MutableBodyState, side: ImpulseBody): PreparedSide => ({ body, inverseMassPerKilogram: side.inverseMassPerKilogram, inverseInertia: side.inverseInertia, offsetMeters: side.offsetMeters });
  return {
    contact,
    a: prepared(contact.bodyA, sideA),
    b: prepared(contact.bodyB, sideB),
    tangent,
    normalDenominator: denominatorAlong(sideA, sideB, contact.normal),
    tangentDenominator: denominatorAlong(sideA, sideB, tangent),
  };
}

// B's point speed minus A's along a direction, from the bodies' current velocities (static bodies are still).
function relativeSpeed(a: PreparedSide, b: PreparedSide, direction: Vector2): number {
  const pointA = sideVelocity(a);
  const pointB = sideVelocity(b);
  return (pointB.x - pointA.x) * direction.x + (pointB.y - pointA.y) * direction.y;
}

function sideVelocity(side: PreparedSide): Vector2 {
  if (side.body.kind === "static") {
    return { x: 0, y: 0 };
  }
  const velocity = side.body.velocity.linearMetersPerSecond;
  const spin = side.body.velocity.angularRadiansPerSecond;
  return { x: velocity.x - spin * side.offsetMeters.y, y: velocity.y + spin * side.offsetMeters.x };
}

function pushSide(side: PreparedSide, impulseX: number, impulseY: number): void {
  if (side.body.kind === "static") {
    return;
  }
  side.body.velocity.linearMetersPerSecond.x += impulseX * side.inverseMassPerKilogram;
  side.body.velocity.linearMetersPerSecond.y += impulseY * side.inverseMassPerKilogram;
  side.body.velocity.angularRadiansPerSecond += (side.offsetMeters.x * impulseY - side.offsetMeters.y * impulseX) * side.inverseInertia;
}

// B's point speed minus A's along the normal and along the tangent
function contactSpeeds(contact: SolverContact): {
  normal: number;
  tangent: number;
} {
  const a = impulseBodyOf(contact.bodyA, contact.pointMeters);
  const b = impulseBodyOf(contact.bodyB, contact.pointMeters);
  const tangent = { x: -contact.normal.y, y: contact.normal.x };
  return {
    normal: speedAlong(a, b, contact.normal),
    tangent: speedAlong(a, b, tangent),
  };
}

// Split the energy change by the work each push does: push × average point speed
// The parts add up to the exact total so the order of normal and friction never matters
// Outside a hit, normal pushes only undo this substep's own gravity kick, so that part is residual, not physical loss
function measureLosses(
  contacts: readonly SolverContact[],
  isHit: (contact: SolverContact) => boolean,
  bodies: readonly MutableBodyState[],
  before: readonly Velocity[],
): ContactLosses {
  const after = bodies.map(velocityOf);
  setVelocities(bodies, before);
  const speedsBefore = contacts.map(contactSpeeds);
  setVelocities(bodies, after);
  const speedsAfter = contacts.map(contactSpeeds);

  let normalLoss = 0;
  let frictionLoss = 0;
  contacts.forEach((contact, index) => {
    const start = speedsBefore[index];
    const end = speedsAfter[index];
    if (start === undefined || end === undefined) {
      return;
    }
    // a push against the motion does negative work which is energy lost
    if (isHit(contact)) {
      normalLoss -= contact.accumulatedNormalImpulse * 0.5 * (start.normal + end.normal);
    }
    // Sticking friction only undoes the gravity kick of this substep, so only slipping contacts lose energy to it.
    if (contact.slipping || isHit(contact)) {
      frictionLoss -= contact.accumulatedTangentImpulse * 0.5 * (start.tangent + end.tangent);
    }
  });

  return {
    restitutionJoules: normalLoss,
    frictionJoules: frictionLoss,
  };
}

// Each body in these contacts once, in first-seen order.
function bodiesOf(contacts: readonly SolverContact[]): MutableBodyState[] {
  const bodies: MutableBodyState[] = [];
  for (const contact of contacts) {
    for (const body of [contact.bodyA, contact.bodyB]) {
      if (!bodies.includes(body)) {
        bodies.push(body);
      }
    }
  }
  return bodies;
}

function velocityOf(body: MutableBodyState): Velocity {
  return {
    linearMetersPerSecond: { ...body.velocity.linearMetersPerSecond },
    angularRadiansPerSecond: body.velocity.angularRadiansPerSecond,
  };
}

function setVelocities(
  bodies: readonly MutableBodyState[],
  velocities: readonly Velocity[],
): void {
  bodies.forEach((body, index) => {
    const velocity = velocities[index];
    if (velocity !== undefined) {
      body.velocity = {
        linearMetersPerSecond: { ...velocity.linearMetersPerSecond },
        angularRadiansPerSecond: velocity.angularRadiansPerSecond,
      };
    }
  });
}

// ½mv² + ½Iω² of the moving bodies.
export function kineticEnergy(bodies: readonly MutableBodyState[]): number {
  let total = 0;
  for (const body of bodies) {
    if (body.kind === "static") {
      continue;
    }
    const { x, y } = body.velocity.linearMetersPerSecond;
    const inertia = momentOfInertia(
      body.massKilograms,
      body.shape,
      body.declaredMomentOfInertiaKilogramMetersSquared,
    );
    total +=
      0.5 * body.massKilograms * (x * x + y * y) +
      0.5 * inertia * body.velocity.angularRadiansPerSecond ** 2;
  }
  return total;
}

// Normal speed at this contact if A and B moved with these velocities.
export function normalSpeedWith(
  contact: SolverContact,
  velocityA: Velocity,
  velocityB: Velocity,
): number {
  const a = {
    ...impulseBodyOf(contact.bodyA, contact.pointMeters),
    linearVelocity: velocityA.linearMetersPerSecond,
    angularVelocity: velocityA.angularRadiansPerSecond,
  };
  const b = {
    ...impulseBodyOf(contact.bodyB, contact.pointMeters),
    linearVelocity: velocityB.linearMetersPerSecond,
    angularVelocity: velocityB.angularRadiansPerSecond,
  };
  return speedAlong(a, b, contact.normal);
}

// Give back last substep's pushes before solving.
function applyWarmStart(contacts: readonly SolverContact[]): void {
  for (const contact of contacts) {
    const tangent = { x: -contact.normal.y, y: contact.normal.x };
    const jn = contact.accumulatedNormalImpulse;
    const jt = contact.accumulatedTangentImpulse;
    const total = {
      x: jn * contact.normal.x + jt * tangent.x,
      y: jn * contact.normal.y + jt * tangent.y,
    };
    applyImpulseToBody(contact.bodyA, contact.pointMeters, {
      x: -total.x,
      y: -total.y,
    });
    applyImpulseToBody(contact.bodyB, contact.pointMeters, total);
  }
}

// How far this body's contact point moved since the start: slide + turn × r.
function pointMovement(
  body: MutableBodyState,
  startPose: Pose,
  pointMeters: Vector2,
): Vector2 {
  const turn = body.pose.angleRadians - startPose.angleRadians;
  const offsetX = pointMeters.x - startPose.positionMeters.x;
  const offsetY = pointMeters.y - startPose.positionMeters.y;
  return {
    x: body.pose.positionMeters.x - startPose.positionMeters.x - turn * offsetY,
    y: body.pose.positionMeters.y - startPose.positionMeters.y + turn * offsetX,
  };
}

// The gap at this contact now; negative means overlap (m).
function currentSeparation(contact: SolverContact): number {
  const movedA = pointMovement(
    contact.bodyA,
    contact.startPoseA,
    contact.pointMeters,
  );
  const movedB = pointMovement(
    contact.bodyB,
    contact.startPoseB,
    contact.pointMeters,
  );
  return (
    contact.startSeparationMeters +
    dot({ x: movedB.x - movedA.x, y: movedB.y - movedA.y }, contact.normal)
  );
}

// Move one body: Δx = P/m, Δθ = (r × P)/I. Static bodies stay put.
export function moveBody(
  member: MutableBodyState,
  pointMeters: Vector2,
  correction: Vector2,
): void {
  const body = moverOf(member);
  if (body.kind === "static") {
    return;
  }
  const side = impulseBodyOf(body, pointMeters);
  body.pose.positionMeters.x += correction.x * side.inverseMassPerKilogram;
  body.pose.positionMeters.y += correction.y * side.inverseMassPerKilogram;
  body.pose.angleRadians +=
    cross(side.offsetMeters, correction) * side.inverseInertia;
}

// Push overlapping bodies apart a little at a time. Only positions change, never speed.
export function solveContactPositions(
  contacts: readonly SolverContact[],
  solveJoints?: () => void,
  passes = POSITION_ITERATIONS,
): void {
  for (let pass = 0; pass < passes; pass += 1) {
    solveJoints?.();
    // Measure every contact first, so the order of contacts can't tilt anything.
    const pushes = contacts.map((contact) => {
      // Fix part of the overlap beyond the allowed amount, between -0.2 m and 0.
      const overlapToFix =
        currentSeparation(contact) + ALLOWED_PENETRATION_METERS;
      const correction = Math.max(
        -MAXIMUM_POSITION_CORRECTION_METERS,
        Math.min(POSITION_CORRECTION_FRACTION * overlapToFix, 0),
      );

      // Lighter bodies move more.
      const a = impulseBodyOf(contact.bodyA, contact.pointMeters);
      const b = impulseBodyOf(contact.bodyB, contact.pointMeters);
      return -correction / denominatorAlong(a, b, contact.normal);
    });

    // Then move the bodies: A goes back, B goes forward.
    contacts.forEach((contact, index) => {
      const size = pushes[index] ?? 0;
      if (size === 0) {
        return;
      }
      moveBody(contact.bodyA, contact.pointMeters, {
        x: -size * contact.normal.x,
        y: -size * contact.normal.y,
      });
      moveBody(contact.bodyB, contact.pointMeters, {
        x: size * contact.normal.x,
        y: size * contact.normal.y,
      });
    });
  }
}
