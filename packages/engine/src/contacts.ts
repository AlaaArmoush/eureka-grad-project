// Calculate contact between a circular projectile and static ground, walls, or ramps.
import type {
  Body,
  StaticBody,
  Vector2,
  TargetTrigger,
  BoxShape,
  Pose,
  Velocity,
} from "@eureka/contracts";
import type { MutableBodyState, MutableDynamicBody } from "./body-state.js";
import { momentOfInertia } from "./mechanics.js";

export const CONTACT_TOLERANCE_METERS = 1e-10;

export interface MovingCircleState {
  readonly id: string;
  readonly radiusMeters: number;
  readonly positionMeters: Vector2;
}

export interface SurfaceContactGeometry {
  readonly clearanceMeters: number;
  readonly pointMeters: Vector2;
  readonly normal: Vector2;
}
export interface BoxState {
  readonly pose: Pose;
  readonly shape: BoxShape;
}
export interface InitialSurfaceOverlap {
  readonly bodyIndex: number;
  readonly bodyId: string;
  readonly surfaceBodyId: string;
}
// Find the gap, contact point, and A-to-B normal between two circles.
export function circleCircleContactGeometry(
  a: MovingCircleState,
  b: MovingCircleState,
): SurfaceContactGeometry {
  const offsetX = b.positionMeters.x - a.positionMeters.x;
  const offsetY = b.positionMeters.y - a.positionMeters.y;
  const centreDistance = Math.hypot(offsetX, offsetY);

  // Unit normal from A to B.
  let normalX: number;
  let normalY: number;
  if (centreDistance === 0) {
    normalX = 1;
    normalY = 0;
  } else {
    normalX = offsetX / centreDistance;
    normalY = offsetY / centreDistance;
  }

  // Gap between the two edges.
  const clearanceMeters = centreDistance - a.radiusMeters - b.radiusMeters;

  // Contact point: start at A's centre and walk along the normal.
  const walkMeters = a.radiusMeters + clearanceMeters / 2;

  return {
    clearanceMeters,
    pointMeters: {
      x: a.positionMeters.x + normalX * walkMeters,
      y: a.positionMeters.y + normalY * walkMeters,
    },
    normal: { x: normalX, y: normalY },
  };
}
// Find the gap, closest contact point, and direction pointing from any box (static or moving) toward the circle.
export function surfaceContactGeometry(
  circle: MovingCircleState,
  surface: BoxState,
): SurfaceContactGeometry {
  const cosine = Math.cos(surface.pose.angleRadians);
  const sine = Math.sin(surface.pose.angleRadians);
  const offsetX = circle.positionMeters.x - surface.pose.positionMeters.x;
  const offsetY = circle.positionMeters.y - surface.pose.positionMeters.y;

  const localX = cosine * offsetX + sine * offsetY;
  const localY = -sine * offsetX + cosine * offsetY;
  const halfWidth = surface.shape.widthMeters / 2;
  const halfHeight = surface.shape.heightMeters / 2;

  let pointLocalX = Math.max(-halfWidth, Math.min(halfWidth, localX));
  let pointLocalY = Math.max(-halfHeight, Math.min(halfHeight, localY));

  const separationX = localX - pointLocalX;
  const separationY = localY - pointLocalY;
  const outsideDistance = Math.hypot(separationX, separationY);

  let normalLocalX: number;
  let normalLocalY: number;
  let signedCentreDistance: number;

  if (outsideDistance > 0) {
    // When the projectile centre is outside, the closest point gives the outward direction.
    normalLocalX = separationX / outsideDistance;
    normalLocalY = separationY / outsideDistance;
    signedCentreDistance = outsideDistance;
  } else {
    // If it starts inside, use the nearest side so scene validation can reject the overlap.
    const distanceToVerticalFace = halfWidth - Math.abs(localX);
    const distanceToHorizontalFace = halfHeight - Math.abs(localY);

    if (distanceToVerticalFace <= distanceToHorizontalFace) {
      normalLocalX = localX >= 0 ? 1 : -1;
      normalLocalY = 0;
      pointLocalX = normalLocalX * halfWidth;
      pointLocalY = localY;
      signedCentreDistance = -distanceToVerticalFace;
    } else {
      normalLocalX = 0;
      normalLocalY = localY >= 0 ? 1 : -1;
      pointLocalX = localX;
      pointLocalY = normalLocalY * halfHeight;
      signedCentreDistance = -distanceToHorizontalFace;
    }
  }

  return {
    clearanceMeters: signedCentreDistance - circle.radiusMeters,
    pointMeters: {
      x:
        surface.pose.positionMeters.x +
        cosine * pointLocalX -
        sine * pointLocalY,
      y:
        surface.pose.positionMeters.y +
        sine * pointLocalX +
        cosine * pointLocalY,
    },
    normal: {
      x: cosine * normalLocalX - sine * normalLocalY,
      y: sine * normalLocalX + cosine * normalLocalY,
    },
  };
}

// Find the first moving ball or box whose starting position overlaps a static body; with changedIds, only pairs involving a changed body.
export function findInitialSurfaceOverlap(
  bodies: readonly Body[],
  changedIds?: ReadonlySet<string>,
): InitialSurfaceOverlap | undefined {
  const surfaces = bodies
    .filter((body): body is StaticBody => body.kind === "static")
    .sort((left, right) => left.id.localeCompare(right.id));

  for (let bodyIndex = 0; bodyIndex < bodies.length; bodyIndex += 1) {
    const body = bodies[bodyIndex];

    if (body?.kind !== "dynamic") {
      continue;
    }

    for (const surface of surfaces) {
      if (
        changedIds !== undefined &&
        !changedIds.has(body.id) &&
        !changedIds.has(surface.id)
      ) {
        continue;
      }

      // Balls use the ball-and-box check; boxes use the box-and-box check.
      let overlapping: boolean;
      if (body.shape.kind === "circle") {
        const circle: MovingCircleState = {
          id: body.id,
          radiusMeters: body.shape.radiusMeters,
          positionMeters: body.pose.positionMeters,
        };
        overlapping =
          surfaceContactGeometry(circle, surface).clearanceMeters <
          -CONTACT_TOLERANCE_METERS;
      } else {
        // Just touching is fine; only a real overlap is rejected.
        const overlap = findBoxBoxOverlap(
          { pose: body.pose, shape: body.shape },
          surface,
        );
        overlapping =
          overlap !== undefined &&
          overlap.depthMeters > CONTACT_TOLERANCE_METERS;
      }

      if (overlapping) {
        return {
          bodyIndex,
          bodyId: body.id,
          surfaceBodyId: surface.id,
        };
      }
    }
  }

  return undefined;
}

// Describes the first non-solid target entry during one internal substep.
export interface TargetEntryCandidate {
  readonly timeOffsetSeconds: number;
  readonly bodyId: string;
  readonly targetId: string;
}

export interface StaticContactCandidate {
  readonly timeOffsetSeconds: number;
  readonly bodyId: string;
  readonly surfaceBodyId: string;
  readonly pointMeters: Vector2;
  readonly normal: Vector2;
}

const SWEEP_TIME_TOLERANCE_SECONDS = 1e-12;
const MAXIMUM_SWEEP_SEARCH_ITERATIONS = 96;
const SWEEP_BISECTION_ITERATIONS = 48;

// Find the first time a continuous clearance reaches exact tangency.
function findFirstTouchTime(
  durationSeconds: number,
  maximumSpeedMetersPerSecond: number,
  clearanceAtTime: (timeSeconds: number) => number,
): number | undefined {
  let lowerTimeSeconds = 0;
  let lowerClearanceMeters = clearanceAtTime(0);

  if (lowerClearanceMeters <= CONTACT_TOLERANCE_METERS) {
    return 0;
  }

  if (maximumSpeedMetersPerSecond <= 0 || durationSeconds <= 0) {
    return undefined;
  }

  for (
    let searchIteration = 0;
    searchIteration < MAXIMUM_SWEEP_SEARCH_ITERATIONS;
    searchIteration += 1
  ) {
    // Clearance divided by the speed bound cannot step past first contact.
    const safeAdvanceSeconds = Math.max(
      (lowerClearanceMeters - CONTACT_TOLERANCE_METERS) /
        maximumSpeedMetersPerSecond,
      SWEEP_TIME_TOLERANCE_SECONDS,
    );
    const upperTimeSeconds = Math.min(
      durationSeconds,
      lowerTimeSeconds + safeAdvanceSeconds,
    );
    const upperClearanceMeters = clearanceAtTime(upperTimeSeconds);

    if (upperClearanceMeters <= 0) {
      let bracketStartSeconds = lowerTimeSeconds;
      let bracketEndSeconds = upperTimeSeconds;

      // Narrow the separated/overlapping interval to a stable contact time.
      for (
        let bisectionIteration = 0;
        bisectionIteration < SWEEP_BISECTION_ITERATIONS;
        bisectionIteration += 1
      ) {
        const middleTimeSeconds =
          (bracketStartSeconds + bracketEndSeconds) * 0.5;

        if (clearanceAtTime(middleTimeSeconds) > 0) {
          bracketStartSeconds = middleTimeSeconds;
        } else {
          bracketEndSeconds = middleTimeSeconds;
        }
      }

      return bracketEndSeconds;
    }

    if (upperClearanceMeters <= CONTACT_TOLERANCE_METERS) {
      return upperTimeSeconds;
    }

    if (upperTimeSeconds === durationSeconds) {
      return undefined;
    }

    lowerTimeSeconds = upperTimeSeconds;
    lowerClearanceMeters = upperClearanceMeters;
  }

  return undefined;
}

// Positive clearance means separated; zero is exact tangency.
function targetClearanceMeters(
  circle: MovingCircleState,
  target: TargetTrigger,
  positionMeters: Vector2,
): number {
  return (
    Math.hypot(
      positionMeters.x - target.pose.positionMeters.x,
      positionMeters.y - target.pose.positionMeters.y,
    ) -
    (circle.radiusMeters + target.shape.radiusMeters)
  );
}

// Tracks whether a pair is already overlapping so entry fires only once.
export function isCircleInsideTarget(
  circle: MovingCircleState,
  target: TargetTrigger,
): boolean {
  return (
    targetClearanceMeters(circle, target, circle.positionMeters) <=
    CONTACT_TOLERANCE_METERS
  );
}

// Finds the earliest target boundary crossing without changing motion.
export function findTargetEntryCandidate(
  circle: MovingCircleState,
  target: TargetTrigger,
  durationSeconds: number,
  positionAtTime: (timeSeconds: number) => Vector2,
  maximumSpeedMetersPerSecond: number,
): TargetEntryCandidate | undefined {
  const timeOffsetSeconds = findFirstTouchTime(
    durationSeconds,
    maximumSpeedMetersPerSecond,
    (timeSeconds) =>
      targetClearanceMeters(circle, target, positionAtTime(timeSeconds)),
  );

  return timeOffsetSeconds === undefined
    ? undefined
    : {
        timeOffsetSeconds,
        bodyId: circle.id,
        targetId: target.id,
      };
}

// Find the first contact with a finite rotated static body.
export function findStaticContactCandidate(
  circle: MovingCircleState,
  surface: StaticBody,
  durationSeconds: number,
  positionAtTime: (timeSeconds: number) => Vector2,
  maximumSpeedMetersPerSecond: number,
): StaticContactCandidate | undefined {
  const timeOffsetSeconds = findFirstTouchTime(
    durationSeconds,
    maximumSpeedMetersPerSecond,
    (timeSeconds) =>
      surfaceContactGeometry(
        {
          ...circle,
          positionMeters: positionAtTime(timeSeconds),
        },
        surface,
      ).clearanceMeters,
  );

  if (timeOffsetSeconds === undefined) {
    return undefined;
  }

  const geometry = surfaceContactGeometry(
    {
      ...circle,
      positionMeters: positionAtTime(timeOffsetSeconds),
    },
    surface,
  );

  return {
    timeOffsetSeconds,
    bodyId: circle.id,
    surfaceBodyId: surface.id,
    pointMeters: geometry.pointMeters,
    normal: geometry.normal,
  };
}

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

// Describe one side of a contact for the impulse formula; a static body can't be moved, so its inverses are 0.
export function impulseBodyOf(
  body: MutableBodyState,
  pointMeters: Vector2,
): ImpulseBody {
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
  body: MutableBodyState,
  pointMeters: Vector2,
  impulse: Vector2,
): void {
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
  readonly targetNormalSpeed: number; // separation speed the bounce must reach
  accumulatedNormalImpulse: number; // total push given so far
  readonly staticFriction: number;
  readonly kineticFriction: number;
  accumulatedTangentImpulse: number; // total friction push on B along t
  readonly startSeparationMeters: number; // gap at the start
  readonly startPoseA: Pose;
  readonly startPoseB: Pose;
  // A welded side: the solver moves its whole group (bodyA/B), but records name this member.
  readonly memberA?: MutableDynamicBody;
  readonly memberB?: MutableDynamicBody;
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
  let targetNormalSpeed = 0;
  if (speed < 0 && -speed >= restitutionSpeedThreshold) {
    targetNormalSpeed = -restitution * speed;
  }

  // Copy the poses, so later moves don't change the saved start.
  return {
    bodyA,
    bodyB,
    feature,
    pointMeters: { ...pointMeters },
    normal: { ...normal },
    targetNormalSpeed,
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
  isHit: boolean,
  solveJoints?: () => void,
): ContactLosses {
  const bodies = bodiesOf(contacts);
  const before = bodies.map(velocityOf);
  applyWarmStart(contacts);

  for (let pass = 0; pass < VELOCITY_ITERATIONS; pass += 1) {
    solveJoints?.();
    for (const contact of contacts) {
      const a = impulseBodyOf(contact.bodyA, contact.pointMeters);
      const b = impulseBodyOf(contact.bodyB, contact.pointMeters);
      const change =
        (contact.targetNormalSpeed - speedAlong(a, b, contact.normal)) /
        denominatorAlong(a, b, contact.normal);

      // Clamp the running total, not the change: a contact may take back push it gave earlier, but may never pull.
      const total = Math.max(contact.accumulatedNormalImpulse + change, 0);
      const applied = total - contact.accumulatedNormalImpulse;
      contact.accumulatedNormalImpulse = total;

      // A is pushed backward along n and B forward by the same amount (Newton's third law).
      applyImpulseToBody(contact.bodyA, contact.pointMeters, {
        x: -applied * contact.normal.x,
        y: -applied * contact.normal.y,
      });
      applyImpulseToBody(contact.bodyB, contact.pointMeters, {
        x: applied * contact.normal.x,
        y: applied * contact.normal.y,
      });

      // Friction along t (n turned 90°).
      const tangent = { x: -contact.normal.y, y: contact.normal.x };
      const aNow = impulseBodyOf(contact.bodyA, contact.pointMeters);
      const bNow = impulseBodyOf(contact.bodyB, contact.pointMeters);
      const wanted =
        contact.accumulatedTangentImpulse -
        speedAlong(aNow, bNow, tangent) / denominatorAlong(aNow, bNow, tangent);

      // Stick under μs, else slide with μk.
      const staticLimit =
        contact.staticFriction * contact.accumulatedNormalImpulse;
      const kineticLimit =
        contact.kineticFriction * contact.accumulatedNormalImpulse;
      const tangentTotal =
        Math.abs(wanted) <= staticLimit
          ? wanted
          : Math.sign(wanted) * kineticLimit;
      const tangentApplied = tangentTotal - contact.accumulatedTangentImpulse;
      contact.accumulatedTangentImpulse = tangentTotal;
      applyImpulseToBody(contact.bodyA, contact.pointMeters, {
        x: -tangentApplied * tangent.x,
        y: -tangentApplied * tangent.y,
      });
      applyImpulseToBody(contact.bodyB, contact.pointMeters, {
        x: tangentApplied * tangent.x,
        y: tangentApplied * tangent.y,
      });
    }
  }

  return measureLosses(contacts, isHit, bodies, before);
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
// Without a hit normal pushes only undo this substep's own gravity kick so that part is residual not physical loss
function measureLosses(
  contacts: readonly SolverContact[],
  isHit: boolean,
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
    normalLoss -=
      contact.accumulatedNormalImpulse * 0.5 * (start.normal + end.normal);
    frictionLoss -=
      contact.accumulatedTangentImpulse * 0.5 * (start.tangent + end.tangent);
  });

  return {
    restitutionJoules: isHit ? normalLoss : 0,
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
  body: MutableBodyState,
  pointMeters: Vector2,
  correction: Vector2,
): void {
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
): void {
  for (let pass = 0; pass < POSITION_ITERATIONS; pass += 1) {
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

// Return a box's four world-space corners, counter-clockwise from bottom-left.
function boxCorners(box: BoxState): Vector2[] {
  const cosine = Math.cos(box.pose.angleRadians);
  const sine = Math.sin(box.pose.angleRadians);
  const halfWidth = box.shape.widthMeters / 2;
  const halfHeight = box.shape.heightMeters / 2;
  const centre = box.pose.positionMeters;

  const localCorners = [
    { x: -halfWidth, y: -halfHeight },
    { x: halfWidth, y: -halfHeight },
    { x: halfWidth, y: halfHeight },
    { x: -halfWidth, y: halfHeight },
  ];

  // Rotate each corner by the box angle, then move it to the box centre.
  return localCorners.map((corner) => ({
    x: centre.x + cosine * corner.x - sine * corner.y,
    y: centre.y + sine * corner.x + cosine * corner.y,
  }));
}

// A box's two edge normals: its rotated "right" and "up" directions (already unit length).
function boxAxes(box: BoxState): Vector2[] {
  const cosine = Math.cos(box.pose.angleRadians);
  const sine = Math.sin(box.pose.angleRadians);
  return [
    { x: cosine, y: sine },
    { x: -sine, y: cosine },
  ];
}

// The shadow of a box on one axis: the smallest and largest corner positions along it.
function projectBox(
  corners: Vector2[],
  axis: Vector2,
): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (const corner of corners) {
    const value = axis.x * corner.x + axis.y * corner.y;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return { min, max };
}

// Positive: the two shadows overlap by that much. Negative: there is a gap.
function intervalOverlap(
  a: { min: number; max: number },
  b: { min: number; max: number },
): number {
  return Math.min(a.max, b.max) - Math.max(a.min, b.min);
}

// Result of the box/box test: contact direction (A to B), overlap depth, and which box owns that face.
export interface BoxBoxOverlap {
  readonly normal: Vector2;
  readonly depthMeters: number;
  readonly referenceIsA: boolean;
}

// Separating axis test for two boxes; undefined means they are not touching.
export function findBoxBoxOverlap(
  a: BoxState,
  b: BoxState,
): BoxBoxOverlap | undefined {
  const cornersA = boxCorners(a);
  const cornersB = boxCorners(b);

  // A's two axes first, then B's, in a fixed order so ties pick the same axis every run.
  const allAxes = [...boxAxes(a), ...boxAxes(b)];

  let bestOverlap = Infinity;
  let bestAxis: Vector2 = { x: 1, y: 0 };
  let bestAxisIndex = 0;

  for (let axisIndex = 0; axisIndex < allAxes.length; axisIndex += 1) {
    const axis = allAxes[axisIndex]!;
    const overlap = intervalOverlap(
      projectBox(cornersA, axis),
      projectBox(cornersB, axis),
    );

    // A gap on any axis means the boxes are apart; the tolerance keeps exactly-touching boxes in contact.
    if (overlap < -CONTACT_TOLERANCE_METERS) {
      return undefined;
    }

    // The smallest overlap is the side where they really touch; "<" keeps the earlier axis on a tie.
    if (overlap < bestOverlap) {
      bestOverlap = overlap;
      bestAxis = axis;
      bestAxisIndex = axisIndex;
    }
  }

  // Flip the axis if needed so the normal points from A's centre toward B's centre.
  const towardBX = b.pose.positionMeters.x - a.pose.positionMeters.x;
  const towardBY = b.pose.positionMeters.y - a.pose.positionMeters.y;
  let normal = bestAxis;
  if (bestAxis.x * towardBX + bestAxis.y * towardBY < 0) {
    normal = { x: -bestAxis.x, y: -bestAxis.y };
  }

  // Axes 0 and 1 came from A; axes 2 and 3 came from B.
  return { normal, depthMeters: bestOverlap, referenceIsA: bestAxisIndex < 2 };
}

// Where two boxes touch: one point (corner on a face) or two (flat side on flat side).
export interface BoxBoxContact {
  readonly normal: Vector2; // A to B, from findBoxBoxOverlap
  readonly depthMeters: number; // how much they overlap
  readonly points: BoxContactPoint[];
}

// One touching corner and its stable name, like "a2".
export interface BoxContactPoint {
  readonly pointMeters: Vector2;
  readonly feature: string;
}

// Find the corners of each box that touch the other box; undefined means not touching.
export function boxBoxContact(
  a: BoxState,
  b: BoxState,
): BoxBoxContact | undefined {
  // even if they are touching using SAT
  const overlap = findBoxBoxOverlap(a, b);
  if (overlap === undefined) {
    return undefined;
  }

  const points: BoxContactPoint[] = [];
  // Add a corner if it touches the other box and is not already in the list.
  const addTouchingCorners = (
    cornerBox: BoxState,
    otherBox: BoxState,
    side: string,
  ) => {
    for (const [cornerIndex, corner] of boxCorners(cornerBox).entries()) {
      // A corner is a circle with radius 0.
      const clearance = surfaceContactGeometry(
        { id: "", radiusMeters: 0, positionMeters: corner },
        otherBox,
      ).clearanceMeters;

      // Floating above the other box: not a contact point.
      if (clearance > CONTACT_TOLERANCE_METERS) {
        continue;
      }
      // Same spot as a point we already have, like when two equal boxes are stacked.
      const alreadyHave = points.some(
        (point) =>
          Math.hypot(
            point.pointMeters.x - corner.x,
            point.pointMeters.y - corner.y,
          ) <= CONTACT_TOLERANCE_METERS,
      );
      if (!alreadyHave) {
        points.push({ pointMeters: corner, feature: `${side}${cornerIndex}` });
      }
    }
  };

  // A first, so the order and names are the same every run.
  addTouchingCorners(a, b, "a");
  addTouchingCorners(b, a, "b");

  if (points.length === 0) {
    return undefined;
  }
  return { normal: overlap.normal, depthMeters: overlap.depthMeters, points };
}
// A predicted touch between two moving circles inside the current substep.
export interface CircleContactCandidate {
  readonly timeOffsetSeconds: number; // time from the start of this substep until they touch
  readonly bodyAId: string;
  readonly bodyBId: string;
  readonly pointMeters: Vector2;
  readonly normal: Vector2; // A to B
}

// Find the first time two moving circles touch during this substep, so fast balls cannot pass through each other.
export function findCircleContactCandidate(
  a: MovingCircleState,
  b: MovingCircleState,
  durationSeconds: number,
  positionAtTimeA: (timeSeconds: number) => Vector2,
  positionAtTimeB: (timeSeconds: number) => Vector2,
  maximumSpeedA: number,
  maximumSpeedB: number,
): CircleContactCandidate | undefined {
  // The gap between the two balls at any time t in the substep.
  const clearanceAtTime = (timeSeconds: number) =>
    circleCircleContactGeometry(
      { ...a, positionMeters: positionAtTimeA(timeSeconds) },
      { ...b, positionMeters: positionAtTimeB(timeSeconds) },
    ).clearanceMeters;

  // Worst case they fly straight at each other, so the gap can shrink at both speeds together.
  const timeOffsetSeconds = findFirstTouchTime(
    durationSeconds,
    maximumSpeedA + maximumSpeedB,
    clearanceAtTime,
  );

  if (timeOffsetSeconds === undefined) {
    return undefined;
  }

  // Where and which way they touch, at that exact time.
  const geometry = circleCircleContactGeometry(
    { ...a, positionMeters: positionAtTimeA(timeOffsetSeconds) },
    { ...b, positionMeters: positionAtTimeB(timeOffsetSeconds) },
  );

  return {
    timeOffsetSeconds,
    bodyAId: a.id,
    bodyBId: b.id,
    pointMeters: geometry.pointMeters,
    normal: geometry.normal,
  };
}
