// Turns touching points and joints into pushes. Each substep, stepping hands it the contacts geometry.ts found;
// it nudges the bodies' velocities over and over until nothing is moving into anything and friction either holds
// or slides, then moves overlapping bodies apart. Pins and ropes from constraints.ts join the same passes, so a
// block that rests on a slope and is pulled by a rope gets one answer that satisfies both.
import type { Vector2, Pose } from "@eureka/contracts";
import { cannotMove, type MutableBodyState, type MutableDynamicBody } from "./body-state.js";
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

// Describe one side of a contact for the impulse formula; a fixed or held body can't be moved, so its inverses are 0.
export function impulseBodyOf(
  member: MutableBodyState,
  pointMeters: Vector2,
): ImpulseBody {
  const body = moverOf(member);
  const offsetMeters = {
    x: pointMeters.x - body.pose.positionMeters.x,
    y: pointMeters.y - body.pose.positionMeters.y,
  };
  if (body.kind === "static" || cannotMove(body)) {
    return {
      inverseMassPerKilogram: 0,
      inverseInertia: 0,
      linearVelocity: { x: 0, y: 0 },
      angularVelocity: 0,
      offsetMeters,
    };
  }
  return {
    inverseMassPerKilogram: body.inverseMassPerKilogram,
    inverseInertia: body.inverseInertia,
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
  if (body.kind === "static" || (impulse.x === 0 && impulse.y === 0)) {
    return;
  }
  if (cannotMove(body)) {
    return;
  }
  const { pose: { positionMeters }, velocity } = body;
  velocity.linearMetersPerSecond.x += impulse.x * body.inverseMassPerKilogram;
  velocity.linearMetersPerSecond.y += impulse.y * body.inverseMassPerKilogram;
  velocity.angularRadiansPerSecond += ((pointMeters.x - positionMeters.x) * impulse.y - (pointMeters.y - positionMeters.y) * impulse.x) * body.inverseInertia;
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

// What a touching point got before the drift: its push and the friction with it, on B (N·s).
export interface AimedPush {
  readonly normal: number;
  readonly tangent: number;
  readonly slip: number; // m/s, how fast B then slides past A along t
}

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
  aimed: AimedPush | undefined; // given before the drift, which friction and the record count too
  readonly staticFriction: number;
  readonly kineticFriction: number;
  accumulatedTangentImpulse: number; // total friction push on B along t
  slipping: boolean; // friction is at its sliding limit; sticking friction does no work
  readonly startSeparationMeters: number; // gap at the start
  readonly startPoseA: Pose;
  readonly startPoseB: Pose;
  // A welded side: the solver moves its whole group (bodyA/B), but records name this member.
  readonly memberA: MutableDynamicBody | undefined;
  readonly memberB: MutableDynamicBody | undefined;
}

// The separation speed a bounce must reach, from the speed A and B approach at (negative is approaching).
function bounceTarget(normalSpeed: number, restitution: number, restitutionSpeedThreshold: number): number {
  return normalSpeed < 0 && -normalSpeed >= restitutionSpeedThreshold ? -restitution * normalSpeed : 0;
}

// Take the bounce target again from the bodies' velocities now, after something else (a joint) changed them.
export function refreshBounceTarget(contact: SolverContact): void {
  const speed = relativeSpeed(prepareSide(contact.bodyA, contact.pointMeters), prepareSide(contact.bodyB, contact.pointMeters), contact.normal.x, contact.normal.y);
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
  const speed = relativeSpeed(prepareSide(bodyA, pointMeters), prepareSide(bodyB, pointMeters), normal.x, normal.y);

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
    pointMeters,
    normal,
    targetNormalSpeed,
    restitution,
    restitutionSpeedThreshold,
    accumulatedNormalImpulse: 0,
    aimed: undefined,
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
    memberA: undefined,
    memberB: undefined,
  };
}

// Energy the contacts took out in one solve (J).
export interface ContactLosses {
  readonly restitutionJoules: number;
  readonly frictionJoules: number;
}

// One side of a contact or joint with what stays fixed through one solve. A welded side is its whole group (see moverOf).
export interface PreparedSide {
  readonly velocity: MutableBodyState["velocity"]; // the body's own, read and pushed live
  readonly linear: { x: number; y: number }; // the linear part of it; always zero for a fixed body
  readonly inverseMassPerKilogram: number; // 0 for a body that cannot move
  readonly inverseInertia: number;
  readonly offsetX: number; // r: from the body's centre to the point
  readonly offsetY: number;
}

interface PreparedContact {
  readonly contact: SolverContact;
  readonly a: PreparedSide;
  readonly b: PreparedSide;
  readonly normalX: number;
  readonly normalY: number;
  readonly tangentX: number; // n turned 90°
  readonly tangentY: number;
  readonly normalDenominator: number;
  readonly tangentDenominator: number;
  readonly startNormalSpeed: number;
  readonly startTangentSpeed: number;
  readonly targetNormalSpeed: number;
  readonly staticFriction: number;
  readonly kineticFriction: number;
  readonly givenNormal: number; // before the drift (see AimedPush)
  readonly givenTangent: number;
  // The contact's running values, given back to it at the end.
  normalImpulse: number;
  tangentImpulse: number;
  slipping: boolean;
  isPair: boolean; // solved together with the next contact, with k12 and the determinant of their masses
  coupling: number;
  determinant: number;
}

export function prepareSide(member: MutableBodyState, pointMeters: Vector2): PreparedSide {
  const body = moverOf(member);
  const moves = body.kind === "dynamic" && body.heldById === undefined;
  const { positionMeters } = body.pose;
  return {
    velocity: body.velocity,
    linear: body.velocity.linearMetersPerSecond,
    inverseMassPerKilogram: moves ? body.inverseMassPerKilogram : 0,
    inverseInertia: moves ? body.inverseInertia : 0,
    offsetX: pointMeters.x - positionMeters.x,
    offsetY: pointMeters.y - positionMeters.y,
  };
}

// 1 / effective mass of two sides along a direction.
export function denominatorBetween(a: PreparedSide, b: PreparedSide, directionX: number, directionY: number): number {
  const rA = a.offsetX * directionY - a.offsetY * directionX;
  const rB = b.offsetX * directionY - b.offsetY * directionX;
  return a.inverseMassPerKilogram + b.inverseMassPerKilogram + rA * rA * a.inverseInertia + rB * rB * b.inverseInertia;
}

function prepareContact(contact: SolverContact): PreparedContact {
  const { x: normalX, y: normalY } = contact.normal;
  const [tangentX, tangentY] = [-normalY, normalX];
  const a = prepareSide(contact.bodyA, contact.pointMeters);
  const b = prepareSide(contact.bodyB, contact.pointMeters);
  return {
    contact,
    a,
    b,
    normalX,
    normalY,
    tangentX,
    tangentY,
    normalDenominator: denominatorBetween(a, b, normalX, normalY),
    tangentDenominator: denominatorBetween(a, b, tangentX, tangentY),
    startNormalSpeed: relativeSpeed(a, b, normalX, normalY),
    startTangentSpeed: relativeSpeed(a, b, tangentX, tangentY),
    targetNormalSpeed: contact.targetNormalSpeed,
    staticFriction: contact.staticFriction,
    kineticFriction: contact.kineticFriction,
    givenNormal: contact.aimed?.normal ?? 0,
    givenTangent: contact.aimed?.tangent ?? 0,
    normalImpulse: contact.accumulatedNormalImpulse,
    tangentImpulse: contact.accumulatedTangentImpulse,
    slipping: contact.slipping,
    isPair: false,
    coupling: 0,
    determinant: 0,
  };
}

// Sequential impulses: correct every contact a little, many times over, so contacts that share bodies settle together.
// solveJoints runs the joint rows once per pass, before the contacts.
export function solveContactVelocities(
  contacts: readonly SolverContact[],
  hits: readonly boolean[] | undefined, // which contacts are part of a real hit, if any
  solveJoints?: () => void,
  iterations = VELOCITY_ITERATIONS,
): ContactLosses {
  // Positions don't change during the velocity passes, so each contact's arms and masses are worked out once.
  const prepared = contacts.map(prepareContact);
  prepared.forEach(applyWarmStart);
  pairUp(prepared);

  for (let pass = 0; pass < iterations; pass += 1) {
    solveJoints?.();
    for (let index = 0; index < prepared.length; index += 1) {
      const first = prepared[index]!;
      if (first.isPair) {
        solvePair(first, prepared[index + 1]!);
        index += 1;
      } else {
        solvePoint(first);
      }
    }
  }

  for (const { contact, normalImpulse, tangentImpulse, slipping } of prepared) {
    contact.accumulatedNormalImpulse = normalImpulse;
    contact.accumulatedTangentImpulse = tangentImpulse;
    contact.slipping = slipping;
  }
  return measureLosses(prepared, hits);
}

// Give back last substep's pushes before solving.
function applyWarmStart({ a, b, normalX, normalY, tangentX, tangentY, normalImpulse, tangentImpulse }: PreparedContact): void {
  const x = normalImpulse * normalX + tangentImpulse * tangentX;
  const y = normalImpulse * normalY + tangentImpulse * tangentY;
  pushSide(a, -x, -y);
  pushSide(b, x, y);
}

// The two solves below are the innermost loop of every pile, so each keeps the velocities of its two bodies in local
// variables (A's and B's x, y and spin) and gives them back at the end.

// The friction push for a slip along t: stick under μs, else slide with μk. Returns the change of the total.
function changeFriction(row: PreparedContact, slip: number): number {
  const wanted = row.givenTangent + row.tangentImpulse - slip / row.tangentDenominator;
  const pressing = row.normalImpulse + row.givenNormal;
  row.slipping = Math.abs(wanted) > row.staticFriction * pressing;
  const total = (row.slipping ? Math.sign(wanted) * (row.kineticFriction * pressing) : wanted) - row.givenTangent;
  const change = total - row.tangentImpulse;
  row.tangentImpulse = total;
  return change;
}

// One touching point: push its normal impulse toward the bounce target, then friction. A is pushed backward and B forward
// by the same amount (Newton's third law).
function solvePoint(row: PreparedContact): void {
  const { a, b, normalX, normalY, tangentX, tangentY } = row;
  const { offsetX: armAX, offsetY: armAY, inverseMassPerKilogram: massA, inverseInertia: inertiaA } = a;
  const { offsetX: armBX, offsetY: armBY, inverseMassPerKilogram: massB, inverseInertia: inertiaB } = b;
  let ax = a.linear.x;
  let ay = a.linear.y;
  let spinA = a.velocity.angularRadiansPerSecond;
  let bx = b.linear.x;
  let by = b.linear.y;
  let spinB = b.velocity.angularRadiansPerSecond;

  // Clamp the running total, not the change: a contact may take back push it gave earlier, but may never pull.
  const speed = (bx - spinB * armBY - (ax - spinA * armAY)) * normalX + (by + spinB * armBX - (ay + spinA * armAX)) * normalY;
  const total = Math.max(row.normalImpulse + (row.targetNormalSpeed - speed) / row.normalDenominator, 0);
  const push = total - row.normalImpulse;
  row.normalImpulse = total;
  let x = push * normalX;
  let y = push * normalY;
  ax -= x * massA;
  ay -= y * massA;
  spinA -= (armAX * y - armAY * x) * inertiaA;
  bx += x * massB;
  by += y * massB;
  spinB += (armBX * y - armBY * x) * inertiaB;

  const rub = changeFriction(row, (bx - spinB * armBY - (ax - spinA * armAY)) * tangentX + (by + spinB * armBX - (ay + spinA * armAX)) * tangentY);
  x = rub * tangentX;
  y = rub * tangentY;
  a.linear.x = ax - x * massA;
  a.linear.y = ay - y * massA;
  a.velocity.angularRadiansPerSecond = spinA - (armAX * y - armAY * x) * inertiaA;
  b.linear.x = bx + x * massB;
  b.linear.y = by + y * massB;
  b.velocity.angularRadiansPerSecond = spinB + (armBX * y - armBY * x) * inertiaB;
}

// Two points of one box-box manifold share bodies and a normal, so their normal impulses are coupled; solving them one after
// the other crawls when the points are close together. Neighbours that are such a pair, and not nearly dependent, get their coupling.
function pairUp(prepared: readonly PreparedContact[]): void {
  for (let index = 0; index + 1 < prepared.length; index += 1) {
    const first = prepared[index]!;
    const second = prepared[index + 1]!;
    const { a, b, normalX, normalY } = first;
    if (a.velocity !== second.a.velocity || b.velocity !== second.b.velocity || normalX !== second.normalX || normalY !== second.normalY) {
      continue;
    }
    const coupling =
      a.inverseMassPerKilogram + b.inverseMassPerKilogram +
      (a.offsetX * normalY - a.offsetY * normalX) * (second.a.offsetX * normalY - second.a.offsetY * normalX) * a.inverseInertia +
      (b.offsetX * normalY - b.offsetY * normalX) * (second.b.offsetX * normalY - second.b.offsetY * normalX) * b.inverseInertia;
    const determinant = first.normalDenominator * second.normalDenominator - coupling * coupling;
    if (first.normalDenominator * first.normalDenominator < MAX_CONDITION_NUMBER * determinant) {
      first.isPair = true;
      first.coupling = coupling;
      first.determinant = determinant;
      index += 1;
    }
  }
}

// The two points of a pair: friction at each, then both normal impulses at once: try both pushing, then each alone, then
// neither, and keep the first answer that pulls on nothing.
function solvePair(first: PreparedContact, second: PreparedContact): void {
  const { a, b, normalX, normalY, tangentX, tangentY, coupling, determinant } = first;
  const { inverseMassPerKilogram: massA, inverseInertia: inertiaA, offsetX: armAX1, offsetY: armAY1 } = a;
  const { inverseMassPerKilogram: massB, inverseInertia: inertiaB, offsetX: armBX1, offsetY: armBY1 } = b;
  const { offsetX: armAX2, offsetY: armAY2 } = second.a;
  const { offsetX: armBX2, offsetY: armBY2 } = second.b;
  let ax = a.linear.x;
  let ay = a.linear.y;
  let spinA = a.velocity.angularRadiansPerSecond;
  let bx = b.linear.x;
  let by = b.linear.y;
  let spinB = b.velocity.angularRadiansPerSecond;

  const rub1 = changeFriction(first, (bx - spinB * armBY1 - (ax - spinA * armAY1)) * tangentX + (by + spinB * armBX1 - (ay + spinA * armAX1)) * tangentY);
  let x = rub1 * tangentX;
  let y = rub1 * tangentY;
  ax -= x * massA;
  ay -= y * massA;
  spinA -= (armAX1 * y - armAY1 * x) * inertiaA;
  bx += x * massB;
  by += y * massB;
  spinB += (armBX1 * y - armBY1 * x) * inertiaB;

  const rub2 = changeFriction(second, (bx - spinB * armBY2 - (ax - spinA * armAY2)) * tangentX + (by + spinB * armBX2 - (ay + spinA * armAX2)) * tangentY);
  x = rub2 * tangentX;
  y = rub2 * tangentY;
  ax -= x * massA;
  ay -= y * massA;
  spinA -= (armAX2 * y - armAY2 * x) * inertiaA;
  bx += x * massB;
  by += y * massB;
  spinB += (armBX2 * y - armBY2 * x) * inertiaB;

  // Speed beyond the bounce target at each point, with the old impulses taken out.
  const k1 = first.normalDenominator;
  const k2 = second.normalDenominator;
  const speed1 = (bx - spinB * armBY1 - (ax - spinA * armAY1)) * normalX + (by + spinB * armBX1 - (ay + spinA * armAX1)) * normalY;
  const speed2 = (bx - spinB * armBY2 - (ax - spinA * armAY2)) * normalX + (by + spinB * armBX2 - (ay + spinA * armAX2)) * normalY;
  const excess1 = speed1 - first.targetNormalSpeed - (k1 * first.normalImpulse + coupling * second.normalImpulse);
  const excess2 = speed2 - second.targetNormalSpeed - (coupling * first.normalImpulse + k2 * second.normalImpulse);

  let total1 = (-k2 * excess1 + coupling * excess2) / determinant;
  let total2 = (coupling * excess1 - k1 * excess2) / determinant;
  if (!(total1 >= 0 && total2 >= 0)) {
    const alone1 = -excess1 / k1;
    const alone2 = -excess2 / k2;
    const isAlone1 = alone1 >= 0 && coupling * alone1 + excess2 >= 0;
    total1 = isAlone1 ? alone1 : 0;
    total2 = !isAlone1 && alone2 >= 0 && coupling * alone2 + excess1 >= 0 ? alone2 : 0;
  }

  const push1 = total1 - first.normalImpulse;
  const push2 = total2 - second.normalImpulse;
  first.normalImpulse = total1;
  second.normalImpulse = total2;
  x = push1 * normalX;
  y = push1 * normalY;
  ax -= x * massA;
  ay -= y * massA;
  spinA -= (armAX1 * y - armAY1 * x) * inertiaA;
  bx += x * massB;
  by += y * massB;
  spinB += (armBX1 * y - armBY1 * x) * inertiaB;
  x = push2 * normalX;
  y = push2 * normalY;
  a.linear.x = ax - x * massA;
  a.linear.y = ay - y * massA;
  a.velocity.angularRadiansPerSecond = spinA - (armAX2 * y - armAY2 * x) * inertiaA;
  b.linear.x = bx + x * massB;
  b.linear.y = by + y * massB;
  b.velocity.angularRadiansPerSecond = spinB + (armBX2 * y - armBY2 * x) * inertiaB;
}

// B's point speed minus A's along a direction, from the bodies' current velocities.
export function relativeSpeed(a: PreparedSide, b: PreparedSide, directionX: number, directionY: number): number {
  const spinA = a.velocity.angularRadiansPerSecond;
  const spinB = b.velocity.angularRadiansPerSecond;
  const gapX = b.linear.x - spinB * b.offsetY - (a.linear.x - spinA * a.offsetY);
  const gapY = b.linear.y + spinB * b.offsetX - (a.linear.y + spinA * a.offsetX);
  return gapX * directionX + gapY * directionY;
}

export function pushSide(side: PreparedSide, impulseX: number, impulseY: number): void {
  const { velocity, linear, inverseMassPerKilogram } = side;
  linear.x += impulseX * inverseMassPerKilogram;
  linear.y += impulseY * inverseMassPerKilogram;
  velocity.angularRadiansPerSecond += (side.offsetX * impulseY - side.offsetY * impulseX) * side.inverseInertia;
}

// Split the energy change by the work each push does: push × average point speed
// The parts add up to the exact total so the order of normal and friction never matters
// Outside a hit, normal pushes only undo this substep's own gravity kick, so that part is residual, not physical loss
function measureLosses(prepared: readonly PreparedContact[], hits: readonly boolean[] | undefined): ContactLosses {
  let normalLoss = 0;
  let frictionLoss = 0;
  for (let index = 0; index < prepared.length; index += 1) {
    const { contact, a, b, normalX, normalY, tangentX, tangentY, startNormalSpeed, startTangentSpeed } = prepared[index]!;
    const hit = hits?.[index] === true;
    // a push against the motion does negative work which is energy lost
    if (hit) {
      normalLoss -= contact.accumulatedNormalImpulse * 0.5 * (startNormalSpeed + relativeSpeed(a, b, normalX, normalY));
    }
    // Sticking friction only undoes the gravity kick of this substep, so only slipping contacts lose energy to it.
    if (contact.slipping || hit) {
      // The slip in the drift, not with the pull that came after it, which friction only undoes.
      frictionLoss -= contact.accumulatedTangentImpulse * 0.5 * ((contact.aimed?.slip ?? startTangentSpeed) + relativeSpeed(a, b, tangentX, tangentY));
    }
  }

  return {
    restitutionJoules: normalLoss,
    frictionJoules: frictionLoss,
  };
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

// Normal speed at this contact if A and B moved as they did when the substep began.
export function startNormalSpeed({ bodyA, bodyB, pointMeters, normal }: SolverContact): number {
  const centreA = moverOf(bodyA).pose.positionMeters;
  const centreB = moverOf(bodyB).pose.positionMeters;
  const pointAX = bodyA.startVelocityX - bodyA.startSpin * (pointMeters.y - centreA.y);
  const pointAY = bodyA.startVelocityY + bodyA.startSpin * (pointMeters.x - centreA.x);
  const pointBX = bodyB.startVelocityX - bodyB.startSpin * (pointMeters.y - centreB.y);
  const pointBY = bodyB.startVelocityY + bodyB.startSpin * (pointMeters.x - centreB.x);
  return (pointBX - pointAX) * normal.x + (pointBY - pointAY) * normal.y;
}

// Move one body: Δx = P/m, Δθ = (r × P)/I. Fixed and held bodies stay put.
export function moveBody(member: MutableBodyState, pointMeters: Vector2, x: number, y: number): void {
  const body = moverOf(member);
  if (body.kind === "dynamic" && !cannotMove(body)) {
    shiftPose(body.pose, pointMeters.x, pointMeters.y, x, y, body.inverseMassPerKilogram, body.inverseInertia);
  }
}

function shiftPose(pose: MutableBodyState["pose"], pointX: number, pointY: number, x: number, y: number, inverseMass: number, inverseInertia: number): void {
  const centre = pose.positionMeters;
  const offsetX = pointX - centre.x;
  const offsetY = pointY - centre.y;
  centre.x += x * inverseMass;
  centre.y += y * inverseMass;
  pose.angleRadians += (offsetX * y - offsetY * x) * inverseInertia;
}

// What one contact's position pass reads again and again.
interface PreparedCorrection {
  readonly poseA: MutableBodyState["pose"]; // the bodies' own, read and moved live
  readonly poseB: MutableBodyState["pose"];
  readonly inverseMassA: number;
  readonly inverseMassB: number;
  readonly inverseInertiaA: number;
  readonly inverseInertiaB: number;
  readonly pointX: number;
  readonly pointY: number;
  readonly normalX: number;
  readonly normalY: number;
  readonly startSeparation: number;
  readonly startPoseA: Pose;
  readonly startPoseB: Pose;
  readonly armAX: number; // from each body's centre to the point at the start
  readonly armAY: number;
  readonly armBX: number;
  readonly armBY: number;
  push: number;
}

function prepareCorrection({ bodyA, bodyB, pointMeters, normal, startPoseA, startPoseB, startSeparationMeters }: SolverContact): PreparedCorrection {
  const aMoves = bodyA.kind === "dynamic" && !cannotMove(bodyA);
  const bMoves = bodyB.kind === "dynamic" && !cannotMove(bodyB);
  return {
    poseA: bodyA.pose,
    poseB: bodyB.pose,
    inverseMassA: aMoves ? bodyA.inverseMassPerKilogram : 0,
    inverseMassB: bMoves ? bodyB.inverseMassPerKilogram : 0,
    inverseInertiaA: aMoves ? bodyA.inverseInertia : 0,
    inverseInertiaB: bMoves ? bodyB.inverseInertia : 0,
    pointX: pointMeters.x,
    pointY: pointMeters.y,
    normalX: normal.x,
    normalY: normal.y,
    startSeparation: startSeparationMeters,
    startPoseA,
    startPoseB,
    armAX: pointMeters.x - startPoseA.positionMeters.x,
    armAY: pointMeters.y - startPoseA.positionMeters.y,
    armBX: pointMeters.x - startPoseB.positionMeters.x,
    armBY: pointMeters.y - startPoseB.positionMeters.y,
    push: 0,
  };
}

// The gap at this contact now; negative means overlap (m). Each body's point has moved by its slide + turn × r.
function currentSeparation({ poseA, poseB, startPoseA, startPoseB, armAX, armAY, armBX, armBY, normalX, normalY, startSeparation }: PreparedCorrection): number {
  const turnA = poseA.angleRadians - startPoseA.angleRadians;
  const turnB = poseB.angleRadians - startPoseB.angleRadians;
  const movedAX = poseA.positionMeters.x - startPoseA.positionMeters.x - turnA * armAY;
  const movedAY = poseA.positionMeters.y - startPoseA.positionMeters.y + turnA * armAX;
  const movedBX = poseB.positionMeters.x - startPoseB.positionMeters.x - turnB * armBY;
  const movedBY = poseB.positionMeters.y - startPoseB.positionMeters.y + turnB * armBX;
  return startSeparation + ((movedBX - movedAX) * normalX + (movedBY - movedAY) * normalY);
}

// How hard to push this contact apart now, for part of the overlap beyond the allowed amount.
function correctionPush(row: PreparedCorrection): number {
  const overlapToFix = currentSeparation(row) + ALLOWED_PENETRATION_METERS;
  if (overlapToFix >= 0) {
    return 0;
  }
  const correction = Math.max(-MAXIMUM_POSITION_CORRECTION_METERS, POSITION_CORRECTION_FRACTION * overlapToFix);

  // Lighter bodies move more.
  const { pointX, pointY, normalX, normalY } = row;
  const centreA = row.poseA.positionMeters;
  const centreB = row.poseB.positionMeters;
  const turnA = (pointX - centreA.x) * normalY - (pointY - centreA.y) * normalX;
  const turnB = (pointX - centreB.x) * normalY - (pointY - centreB.y) * normalX;
  return -correction / (row.inverseMassA + row.inverseMassB + turnA * turnA * row.inverseInertiaA + turnB * turnB * row.inverseInertiaB);
}

// Push overlapping bodies apart a little at a time. Only positions change, never speed.
export function solveContactPositions(
  contacts: readonly SolverContact[],
  solveJoints?: () => void,
  passes = POSITION_ITERATIONS,
): void {
  const prepared = contacts.map(prepareCorrection);
  for (let pass = 0; pass < passes; pass += 1) {
    solveJoints?.();
    // Measure every contact first, so the order of contacts can't tilt anything.
    let pushing = false;
    for (const row of prepared) {
      row.push = correctionPush(row);
      pushing ||= row.push !== 0;
    }
    if (!pushing) {
      // With no joints to move anything, every later pass would measure the same.
      if (solveJoints === undefined) {
        return;
      }
      continue;
    }

    // Then move the bodies: A goes back, B goes forward.
    for (const { poseA, poseB, inverseMassA, inverseMassB, inverseInertiaA, inverseInertiaB, pointX, pointY, normalX, normalY, push } of prepared) {
      if (push !== 0 && inverseMassA !== 0) {
        shiftPose(poseA, pointX, pointY, -push * normalX, -push * normalY, inverseMassA, inverseInertiaA);
      }
      if (push !== 0 && inverseMassB !== 0) {
        shiftPose(poseB, pointX, pointY, push * normalX, push * normalY, inverseMassB, inverseInertiaB);
      }
    }
  }
}
