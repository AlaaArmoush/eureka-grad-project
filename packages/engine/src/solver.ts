// Turns touching points and joints into pushes. Each substep, stepping hands it the contacts geometry.ts found;
// it nudges the bodies' velocities over and over until nothing is moving into anything and friction either holds
// or slides, then moves overlapping bodies apart. Pins and ropes from constraints.ts join the same passes, so a
// block that rests on a slope and is pulled by a rope gets one answer that satisfies both.
import type { Vector2, Pose, Velocity } from "@eureka/contracts";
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
  if (body.kind === "static" || (impulse.x === 0 && impulse.y === 0)) {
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
  aimed?: AimedPush | undefined; // given before the drift, which friction and the record count too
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

// One side of a contact with what stays fixed through one solve. A welded side is its whole group (see moverOf).
interface PreparedSide {
  readonly velocity: MutableBodyState["velocity"]; // the body's own, read and pushed live
  readonly still: boolean;
  readonly inverseMassPerKilogram: number;
  readonly inverseInertia: number;
  readonly offsetX: number; // r: from the body's centre to the contact point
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
  coupling: number | undefined; // k12 with the next contact, when the two are solved as a pair
  determinant: number;
}

function prepareSide(body: MutableBodyState, side: ImpulseBody): PreparedSide {
  return {
    velocity: moverOf(body).velocity,
    still: body.kind === "static",
    inverseMassPerKilogram: side.inverseMassPerKilogram,
    inverseInertia: side.inverseInertia,
    offsetX: side.offsetMeters.x,
    offsetY: side.offsetMeters.y,
  };
}

function prepareContact(contact: SolverContact): PreparedContact {
  const sideA = impulseBodyOf(contact.bodyA, contact.pointMeters);
  const sideB = impulseBodyOf(contact.bodyB, contact.pointMeters);
  const { normal } = contact;
  const tangent = { x: -normal.y, y: normal.x };
  const a = prepareSide(contact.bodyA, sideA);
  const b = prepareSide(contact.bodyB, sideB);
  return {
    contact,
    a,
    b,
    normalX: normal.x,
    normalY: normal.y,
    tangentX: tangent.x,
    tangentY: tangent.y,
    normalDenominator: denominatorAlong(sideA, sideB, normal),
    tangentDenominator: denominatorAlong(sideA, sideB, tangent),
    startNormalSpeed: relativeSpeed(a, b, normal.x, normal.y),
    startTangentSpeed: relativeSpeed(a, b, tangent.x, tangent.y),
    coupling: undefined,
    determinant: 0,
  };
}

// Sequential impulses: correct every contact a little, many times over, so contacts that share bodies settle together.
// solveJoints runs the joint rows once per pass, before the contacts.
export function solveContactVelocities(
  contacts: readonly SolverContact[],
  isHit: (contact: SolverContact) => boolean,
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
      if (first.coupling !== undefined) {
        const second = prepared[index + 1]!;
        solveFriction(first);
        solveFriction(second);
        solveNormalPair(first, second, first.coupling);
        index += 1;
      } else {
        solveNormal(first);
        solveFriction(first);
      }
    }
  }

  return measureLosses(prepared, isHit);
}

// Give back last substep's pushes before solving.
function applyWarmStart({ contact, a, b, normalX, normalY, tangentX, tangentY }: PreparedContact): void {
  const jn = contact.accumulatedNormalImpulse;
  const jt = contact.accumulatedTangentImpulse;
  const x = jn * normalX + jt * tangentX;
  const y = jn * normalY + jt * tangentY;
  pushSide(a, -x, -y);
  pushSide(b, x, y);
}

// Bring one contact's total normal push to this value.
function setNormalImpulse({ contact, a, b, normalX, normalY }: PreparedContact, total: number): void {
  const applied = total - contact.accumulatedNormalImpulse;
  contact.accumulatedNormalImpulse = total;

  // A is pushed backward along n and B forward by the same amount (Newton's third law).
  pushSide(a, -applied * normalX, -applied * normalY);
  pushSide(b, applied * normalX, applied * normalY);
}

// Push one contact's normal impulse toward its bounce target.
function solveNormal(prepared: PreparedContact): void {
  const { contact, a, b, normalX, normalY } = prepared;
  const change = (contact.targetNormalSpeed - relativeSpeed(a, b, normalX, normalY)) / prepared.normalDenominator;

  // Clamp the running total, not the change: a contact may take back push it gave earlier, but may never pull.
  setNormalImpulse(prepared, Math.max(contact.accumulatedNormalImpulse + change, 0));
}

// Friction along t: stick under μs, else slide with μk.
function solveFriction({ contact, a, b, tangentX, tangentY, tangentDenominator }: PreparedContact): void {
  const given = contact.aimed?.tangent ?? 0;
  const wanted = given + contact.accumulatedTangentImpulse - relativeSpeed(a, b, tangentX, tangentY) / tangentDenominator;
  const pressing = contact.accumulatedNormalImpulse + (contact.aimed?.normal ?? 0);
  const staticLimit = contact.staticFriction * pressing;
  const kineticLimit = contact.kineticFriction * pressing;
  contact.slipping = Math.abs(wanted) > staticLimit;
  const tangentTotal = (contact.slipping ? Math.sign(wanted) * kineticLimit : wanted) - given;
  const tangentApplied = tangentTotal - contact.accumulatedTangentImpulse;
  contact.accumulatedTangentImpulse = tangentTotal;
  pushSide(a, -tangentApplied * tangentX, -tangentApplied * tangentY);
  pushSide(b, tangentApplied * tangentX, tangentApplied * tangentY);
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
      first.coupling = coupling;
      first.determinant = determinant;
      index += 1;
    }
  }
}

// Solve both normal impulses at once: try both pushing, then each alone, then neither, and keep the first answer that pulls on nothing.
function solveNormalPair(first: PreparedContact, second: PreparedContact, coupling: number): void {
  const k1 = first.normalDenominator;
  const k2 = second.normalDenominator;
  const a1 = first.contact.accumulatedNormalImpulse;
  const a2 = second.contact.accumulatedNormalImpulse;
  // Speed beyond the bounce target at each point, with the old impulses taken out.
  const excess1 = relativeSpeed(first.a, first.b, first.normalX, first.normalY) - first.contact.targetNormalSpeed - (k1 * a1 + coupling * a2);
  const excess2 = relativeSpeed(second.a, second.b, second.normalX, second.normalY) - second.contact.targetNormalSpeed - (coupling * a1 + k2 * a2);

  let x1 = 0;
  let x2 = 0;
  const bothX1 = (-k2 * excess1 + coupling * excess2) / first.determinant;
  const bothX2 = (coupling * excess1 - k1 * excess2) / first.determinant;
  if (bothX1 >= 0 && bothX2 >= 0) {
    x1 = bothX1;
    x2 = bothX2;
  } else if (-excess1 / k1 >= 0 && coupling * (-excess1 / k1) + excess2 >= 0) {
    x1 = -excess1 / k1;
  } else if (-excess2 / k2 >= 0 && coupling * (-excess2 / k2) + excess1 >= 0) {
    x2 = -excess2 / k2;
  }

  setNormalImpulse(first, x1);
  setNormalImpulse(second, x2);
}

// B's point speed minus A's along a direction, from the bodies' current velocities (static bodies are still).
function relativeSpeed(a: PreparedSide, b: PreparedSide, directionX: number, directionY: number): number {
  const velocityA = a.velocity.linearMetersPerSecond;
  const velocityB = b.velocity.linearMetersPerSecond;
  const pointAX = a.still ? 0 : velocityA.x - a.velocity.angularRadiansPerSecond * a.offsetY;
  const pointAY = a.still ? 0 : velocityA.y + a.velocity.angularRadiansPerSecond * a.offsetX;
  const pointBX = b.still ? 0 : velocityB.x - b.velocity.angularRadiansPerSecond * b.offsetY;
  const pointBY = b.still ? 0 : velocityB.y + b.velocity.angularRadiansPerSecond * b.offsetX;
  return (pointBX - pointAX) * directionX + (pointBY - pointAY) * directionY;
}

function pushSide(side: PreparedSide, impulseX: number, impulseY: number): void {
  if (side.still) {
    return;
  }
  const { velocity } = side;
  velocity.linearMetersPerSecond.x += impulseX * side.inverseMassPerKilogram;
  velocity.linearMetersPerSecond.y += impulseY * side.inverseMassPerKilogram;
  velocity.angularRadiansPerSecond += (side.offsetX * impulseY - side.offsetY * impulseX) * side.inverseInertia;
}

// Split the energy change by the work each push does: push × average point speed
// The parts add up to the exact total so the order of normal and friction never matters
// Outside a hit, normal pushes only undo this substep's own gravity kick, so that part is residual, not physical loss
function measureLosses(prepared: readonly PreparedContact[], isHit: (contact: SolverContact) => boolean): ContactLosses {
  let normalLoss = 0;
  let frictionLoss = 0;
  for (const { contact, a, b, normalX, normalY, tangentX, tangentY, startNormalSpeed, startTangentSpeed } of prepared) {
    const hit = isHit(contact);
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

// Normal speed at this contact if A and B moved with these velocities.
export function normalSpeedWith({ bodyA, bodyB, pointMeters, normal }: SolverContact, velocityA: Velocity, velocityB: Velocity): number {
  const centreA = moverOf(bodyA).pose.positionMeters;
  const centreB = moverOf(bodyB).pose.positionMeters;
  const pointAX = velocityA.linearMetersPerSecond.x - velocityA.angularRadiansPerSecond * (pointMeters.y - centreA.y);
  const pointAY = velocityA.linearMetersPerSecond.y + velocityA.angularRadiansPerSecond * (pointMeters.x - centreA.x);
  const pointBX = velocityB.linearMetersPerSecond.x - velocityB.angularRadiansPerSecond * (pointMeters.y - centreB.y);
  const pointBY = velocityB.linearMetersPerSecond.y + velocityB.angularRadiansPerSecond * (pointMeters.x - centreB.x);
  return (pointBX - pointAX) * normal.x + (pointBY - pointAY) * normal.y;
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
  shiftBody(body, pointMeters, correction.x, correction.y, side.inverseMassPerKilogram, side.inverseInertia);
}

// What one contact's position pass reads again and again. A welded side moves its whole group.
interface PreparedCorrection {
  readonly contact: SolverContact;
  readonly moverA: MutableBodyState;
  readonly moverB: MutableBodyState;
  readonly inverseMassA: number;
  readonly inverseMassB: number;
  readonly inverseInertiaA: number;
  readonly inverseInertiaB: number;
  push: number;
}

function prepareCorrection(contact: SolverContact): PreparedCorrection {
  const a = impulseBodyOf(contact.bodyA, contact.pointMeters);
  const b = impulseBodyOf(contact.bodyB, contact.pointMeters);
  return {
    contact,
    moverA: moverOf(contact.bodyA),
    moverB: moverOf(contact.bodyB),
    inverseMassA: a.inverseMassPerKilogram,
    inverseMassB: b.inverseMassPerKilogram,
    inverseInertiaA: a.inverseInertia,
    inverseInertiaB: b.inverseInertia,
    push: 0,
  };
}

// The gap at this contact now; negative means overlap (m). Each body's point has moved by its slide + turn × r.
function currentSeparation({ bodyA, bodyB, startPoseA, startPoseB, pointMeters, normal, startSeparationMeters }: SolverContact): number {
  const poseA = bodyA.pose;
  const poseB = bodyB.pose;
  const startA = startPoseA.positionMeters;
  const startB = startPoseB.positionMeters;
  const turnA = poseA.angleRadians - startPoseA.angleRadians;
  const turnB = poseB.angleRadians - startPoseB.angleRadians;
  const movedAX = poseA.positionMeters.x - startA.x - turnA * (pointMeters.y - startA.y);
  const movedAY = poseA.positionMeters.y - startA.y + turnA * (pointMeters.x - startA.x);
  const movedBX = poseB.positionMeters.x - startB.x - turnB * (pointMeters.y - startB.y);
  const movedBY = poseB.positionMeters.y - startB.y + turnB * (pointMeters.x - startB.x);
  return startSeparationMeters + ((movedBX - movedAX) * normal.x + (movedBY - movedAY) * normal.y);
}

// How hard to push this contact apart now, for part of the overlap beyond the allowed amount.
function correctionPush({ contact, moverA, moverB, inverseMassA, inverseMassB, inverseInertiaA, inverseInertiaB }: PreparedCorrection): number {
  const overlapToFix = currentSeparation(contact) + ALLOWED_PENETRATION_METERS;
  const correction = Math.max(-MAXIMUM_POSITION_CORRECTION_METERS, Math.min(POSITION_CORRECTION_FRACTION * overlapToFix, 0));
  if (correction === 0) {
    return 0;
  }

  // Lighter bodies move more.
  const { pointMeters, normal } = contact;
  const centreA = moverA.pose.positionMeters;
  const centreB = moverB.pose.positionMeters;
  const turnA = (pointMeters.x - centreA.x) * normal.y - (pointMeters.y - centreA.y) * normal.x;
  const turnB = (pointMeters.x - centreB.x) * normal.y - (pointMeters.y - centreB.y) * normal.x;
  return -correction / (inverseMassA + inverseMassB + turnA * turnA * inverseInertiaA + turnB * turnB * inverseInertiaB);
}

// Move one body: Δx = P/m, Δθ = (r × P)/I. Static bodies stay put.
function shiftBody(body: MutableBodyState, pointMeters: Vector2, x: number, y: number, inverseMass: number, inverseInertia: number): void {
  if (body.kind === "static") {
    return;
  }
  const centre = body.pose.positionMeters;
  const offsetX = pointMeters.x - centre.x;
  const offsetY = pointMeters.y - centre.y;
  centre.x += x * inverseMass;
  centre.y += y * inverseMass;
  body.pose.angleRadians += (offsetX * y - offsetY * x) * inverseInertia;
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
    for (const correction of prepared) {
      correction.push = correctionPush(correction);
      pushing ||= correction.push !== 0;
    }
    if (!pushing) {
      // With no joints to move anything, every later pass would measure the same.
      if (solveJoints === undefined) {
        return;
      }
      continue;
    }

    // Then move the bodies: A goes back, B goes forward.
    for (const { contact, moverA, moverB, inverseMassA, inverseMassB, inverseInertiaA, inverseInertiaB, push } of prepared) {
      if (push === 0) {
        continue;
      }
      shiftBody(moverA, contact.pointMeters, -push * contact.normal.x, -push * contact.normal.y, inverseMassA, inverseInertiaA);
      shiftBody(moverB, contact.pointMeters, push * contact.normal.x, push * contact.normal.y, inverseMassB, inverseInertiaB);
    }
  }
}
