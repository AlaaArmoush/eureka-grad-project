// Calculate contact between a circular projectile and static ground, walls, or ramps.
import type {
  Body,
  StaticBody,
  Vector2,
  TargetTrigger,
  BoxShape,
  Pose,
} from "@eureka/contracts";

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

export interface ImpulseBody {
  readonly inverseMassPerKilogram: number; // 1 / m, or 0 for a static body
  readonly inverseInertia: number; // 1 / I, or 0 for a static body
  readonly linearVelocity: Vector2; //v
  readonly angularVelocity: number; //w
  readonly offsetMeters: Vector2;
}

function dot(a: Vector2, b: Vector2): number {
  return a.x * b.x + a.y * b.y;
}

export function cross(a: Vector2, b: Vector2): number {
  return a.x * b.y - a.y * b.x;
}

// How fast the contact point on this body is moving: v + ω × r.
function contactPointVelocity(body: ImpulseBody): Vector2 {
  return {
    x: body.linearVelocity.x - body.angularVelocity * body.offsetMeters.y,
    y: body.linearVelocity.y + body.angularVelocity * body.offsetMeters.x,
  };
}

// Size of the normal push j (N·s) for one contact; 0 when the bodies are not approaching.
export function normalImpulseMagnitude(
  a: ImpulseBody,
  b: ImpulseBody,
  normal: Vector2,
  restitution: number,
): number {
  // Relative point velocity: how fast B's contact point moves compared with A's.
  const pointA = contactPointVelocity(a);
  const pointB = contactPointVelocity(b);
  const relative = { x: pointB.x - pointA.x, y: pointB.y - pointA.y };

  // Closing speed along the normal (negative means the bodies are approaching).
  const vn = dot(relative, normal);

  if (vn >= 0) {
    return 0;
  }

  //  Lever arms: how much a push along the normal would turn each body.
  const rAn = cross(a.offsetMeters, normal);
  const rBn = cross(b.offsetMeters, normal);

  //  Effective mass (inverse): straight-line resistance plus spin resistance of both bodies.
  const denominator =
    a.inverseMassPerKilogram +
    b.inverseMassPerKilogram +
    rAn * rAn * a.inverseInertia +
    rBn * rBn * b.inverseInertia;

  // Impulse size from the restitution rule: vn_after = −e · vn_before.
  return (-(1 + restitution) * vn) / denominator;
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
  readonly points: Vector2[];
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

  const points: Vector2[] = [];

  // Add a corner if it touches the other box and is not already in the list.
  const addTouchingCorners = (cornerBox: BoxState, otherBox: BoxState) => {
    for (const corner of boxCorners(cornerBox)) {
      // A corner is a circle with radius 0.
      const clearance = surfaceContactGeometry(
        { id: "", radiusMeters: 0, positionMeters: corner },
        otherBox,
      ).clearanceMeters;

      // Floating above the other box: not a contact point.
      if (clearance > CONTACT_TOLERANCE_METERS) {
        continue;
      }
      // Same spot as a point we already have like if two equal boxes are stacked
      const alreadyHave = points.some(
        (point) =>
          Math.hypot(point.x - corner.x, point.y - corner.y) <=
          CONTACT_TOLERANCE_METERS,
      );
      if (!alreadyHave) {
        points.push(corner);
      }
    }
  };

  // Both directions, A first so the order is the same every run.
  addTouchingCorners(a, b);
  addTouchingCorners(b, a);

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
