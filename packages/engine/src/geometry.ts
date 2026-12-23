// Answers "do these two shapes touch, and if so where and in which direction?" without moving anything.
// Stepping uses it to find the exact moment within a substep that a ball first reaches a wall, another ball
// or a target, and to find where boxes overlap at the end of a substep; validation uses it to reject scenes
// that start with a body inside a wall. The solver then turns these touching points into pushes.
import type { Body, StaticBody, Vector2, TargetTrigger, BoxShape, CircleShape, Pose, TrackShape } from "@eureka/contracts";
import { arcPointsFacing, clearOfTrack, nearestOnTrack, type PlacedTrack, type TrackState } from "./track.js";

const CONTACT_TOLERANCE_METERS = 1e-10;
// From this coordinate on, 8 rounding steps are more than the tolerance above.
const COARSE_COORDINATE_METERS = 65536;

interface PlacedShape {
  readonly pose: Pose;
  readonly shape: BoxShape | CircleShape | TrackShape;
}

// The gap at which two bodies still count as touching: far from zero, or on a planet, a position is rounded more
// coarsely than the usual tolerance, so it is 8 rounding steps of their largest coordinate or radius there.
export function contactToleranceMeters(a: PlacedShape, b: PlacedShape): number {
  const largest = Math.max(largestCoordinate(a), largestCoordinate(b));
  return largest < COARSE_COORDINATE_METERS ? CONTACT_TOLERANCE_METERS : 8 * 2 ** (Math.floor(Math.log2(largest)) - 52);
}

function largestCoordinate({ pose, shape }: PlacedShape): number {
  const { x, y } = pose.positionMeters;
  return Math.max(Math.abs(x), Math.abs(y), shape.kind === "circle" ? shape.radiusMeters : 0);
}

function placedCircle(circle: MovingCircleState): PlacedShape {
  return { pose: { positionMeters: circle.positionMeters, angleRadians: 0 }, shape: { kind: "circle", radiusMeters: circle.radiusMeters } };
}

// Boxes this close count as touching, and so does a corner this close to the other box. A resting box sits a hair
// apart and leans by a hair; without this margin its contact comes and goes, or only the lower corner touches, and a
// stack shakes itself apart.
export const CONTACT_MARGIN_METERS = 5e-4;

// The world-axis rectangle around a body. A track's is left endless, since a box can count as touching a track from
// outside it (see clearOfTrack); a PlacedTrack has the real one.
export interface Bounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

// Far wider than the contact margin, so a pair whose rectangles are this far apart cannot be touching.
const BOUNDS_SLACK_METERS = 0.01;

export function boundsOf(body: { readonly pose: Pose; readonly shape: BoxShape | CircleShape | TrackShape }): Bounds {
  const { shape } = body;
  const { x, y } = body.pose.positionMeters;
  if (shape.kind === "track") {
    return { minX: -Infinity, maxX: Infinity, minY: -Infinity, maxY: Infinity };
  }
  const halfX = shape.kind === "circle" ? shape.radiusMeters : Math.abs(Math.cos(body.pose.angleRadians)) * shape.widthMeters / 2 + Math.abs(Math.sin(body.pose.angleRadians)) * shape.heightMeters / 2;
  const halfY = shape.kind === "circle" ? shape.radiusMeters : Math.abs(Math.sin(body.pose.angleRadians)) * shape.widthMeters / 2 + Math.abs(Math.cos(body.pose.angleRadians)) * shape.heightMeters / 2;
  return { minX: x - halfX, maxX: x + halfX, minY: y - halfY, maxY: y + halfY };
}

export function boundsApart(a: Bounds, b: Bounds, extraMeters = 0): boolean {
  const slack = BOUNDS_SLACK_METERS + extraMeters;
  return a.minX - b.maxX > slack || b.minX - a.maxX > slack || a.minY - b.maxY > slack || b.minY - a.maxY > slack;
}

// Whether a box surely does not touch a track: everything within its corners' reach is off the line and on one side of it.
export function boxClearOfTrack(box: BoxState, track: PlacedTrack): boolean {
  return clearOfTrack(track, box.pose.positionMeters, Math.hypot(box.shape.widthMeters, box.shape.heightMeters) / 2 + BOUNDS_SLACK_METERS);
}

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
// Any fixed surface a ball can touch.
export interface SurfaceState {
  readonly pose: Pose;
  readonly shape: BoxShape | TrackShape | CircleShape;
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
// Find the gap, closest contact point, and direction pointing from any box (static or moving), track or fixed circle toward the circle.
export function surfaceContactGeometry(
  circle: MovingCircleState,
  surface: SurfaceState,
): SurfaceContactGeometry {
  const shape = surface.shape;
  if (shape.kind === "track") {
    return trackContactGeometry(circle, { pose: surface.pose, shape });
  }
  if (shape.kind === "circle") {
    const centre = surface.pose.positionMeters;
    const { clearanceMeters, normal } = circleCircleContactGeometry({ id: "", radiusMeters: shape.radiusMeters, positionMeters: centre }, circle);
    return { clearanceMeters, pointMeters: { x: centre.x + normal.x * shape.radiusMeters, y: centre.y + normal.y * shape.radiusMeters }, normal };
  }

  const cosine = Math.cos(surface.pose.angleRadians);
  const sine = Math.sin(surface.pose.angleRadians);
  const offsetX = circle.positionMeters.x - surface.pose.positionMeters.x;
  const offsetY = circle.positionMeters.y - surface.pose.positionMeters.y;

  const localX = cosine * offsetX + sine * offsetY;
  const localY = -sine * offsetX + cosine * offsetY;
  const halfWidth = shape.widthMeters / 2;
  const halfHeight = shape.heightMeters / 2;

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

// Which way a track pushes: +1 on the side it is travelled on (its left), -1 on the other. A track is a line, so a body
// that touches it from the far side is pushed that way instead.
function trackSide(track: TrackState, positionMeters: Vector2): 1 | -1 {
  return nearestOnTrack(track, positionMeters).offsetMeters < 0 ? -1 : 1;
}

// The gap, nearest point and direction toward the circle for a track. The circle's own side of the line is the side it
// is pushed to, unless `side` fixes one (a box corner uses its centre's side, so a corner dipping across the line is
// pushed back, not through). Past the track's start or end the nearest point is the end itself, as for any rounded tip.
function trackContactGeometry(circle: MovingCircleState, track: TrackState, side?: 1 | -1): SurfaceContactGeometry {
  const near = nearestOnTrack(track, circle.positionMeters);
  const pushSide = side ?? (near.offsetMeters < 0 ? -1 : 1);

  if (near.pastEnd) {
    const normal = near.distanceMeters > 0
      ? { x: (circle.positionMeters.x - near.pointMeters.x) / near.distanceMeters, y: (circle.positionMeters.y - near.pointMeters.y) / near.distanceMeters }
      : { x: pushSide * near.leftNormal.x, y: pushSide * near.leftNormal.y };
    return { clearanceMeters: near.distanceMeters - circle.radiusMeters, pointMeters: near.pointMeters, normal };
  }

  return {
    clearanceMeters: pushSide * near.offsetMeters - circle.radiusMeters,
    pointMeters: near.pointMeters,
    normal: { x: pushSide * near.leftNormal.x, y: pushSide * near.leftNormal.y },
  };
}

// One corner of a box that touches a track line or is across it; the normal points from the track to the box.
export interface BoxTrackContact {
  readonly pointMeters: Vector2;
  readonly feature: string;
  readonly clearanceMeters: number;
  readonly normal: Vector2;
}

// Where a box touches a track line, on the side the box centre is on: each corner within the contact margin (a ball of
// radius 0), and where a face lies on an arc, the arc point facing it. On a hill that point is mid-face while the
// corners lift away, so corners alone would let the box sink through.
function boxTrackContacts(box: BoxState, track: TrackState): BoxTrackContact[] {
  const side = trackSide(track, box.pose.positionMeters);
  const contacts: BoxTrackContact[] = [];
  for (const [cornerIndex, corner] of boxCorners(box).entries()) {
    const geometry = trackContactGeometry({ id: "", radiusMeters: 0, positionMeters: corner }, track, side);
    if (geometry.clearanceMeters <= CONTACT_MARGIN_METERS) {
      contacts.push({ pointMeters: corner, feature: `track${cornerIndex}`, clearanceMeters: geometry.clearanceMeters, normal: geometry.normal });
    }
  }

  const halves = [box.shape.widthMeters / 2, box.shape.heightMeters / 2];
  for (const [axisIndex, axis] of boxAxes(box).entries()) {
    const across = boxAxes(box)[1 - axisIndex]!;
    for (const faceSign of [1, -1]) {
      // The face's outward normal points at the track; the contact normal runs the other way.
      const outward = { x: faceSign * axis.x, y: faceSign * axis.y };
      const toBox = { x: -outward.x, y: -outward.y };
      for (const point of arcPointsFacing(track, { x: side * toBox.x, y: side * toBox.y })) {
        const fromFace = {
          x: point.x - box.pose.positionMeters.x,
          y: point.y - box.pose.positionMeters.y,
        };
        const depth = fromFace.x * outward.x + fromFace.y * outward.y - halves[axisIndex]!;
        const along = fromFace.x * across.x + fromFace.y * across.y;
        if (Math.abs(along) <= halves[1 - axisIndex]! && depth <= CONTACT_MARGIN_METERS && depth > -2 * halves[axisIndex]!) {
          contacts.push({ pointMeters: point, feature: `face${axisIndex}${faceSign > 0 ? "p" : "n"}`, clearanceMeters: depth, normal: toBox });
        }
      }
    }
  }
  return contacts;
}

// The same for a box on a fixed circle: its corners, and the point of a face nearest the centre when that is not a corner.
function boxCircleContacts(box: BoxState, circle: { readonly pose: Pose; readonly shape: CircleShape }): BoxTrackContact[] {
  const nearest = surfaceContactGeometry({ id: "", radiusMeters: circle.shape.radiusMeters, positionMeters: circle.pose.positionMeters }, box);
  if (nearest.clearanceMeters > CONTACT_MARGIN_METERS) {
    return [];
  }

  const contacts: BoxTrackContact[] = [];
  const corners = boxCorners(box);
  for (const [cornerIndex, corner] of corners.entries()) {
    const geometry = surfaceContactGeometry({ id: "", radiusMeters: 0, positionMeters: corner }, circle);
    if (geometry.clearanceMeters <= CONTACT_MARGIN_METERS) {
      contacts.push({ pointMeters: corner, feature: `circle${cornerIndex}`, clearanceMeters: geometry.clearanceMeters, normal: geometry.normal });
    }
  }
  const tolerance = contactToleranceMeters(box, circle);
  if (!corners.some((corner) => Math.hypot(corner.x - nearest.pointMeters.x, corner.y - nearest.pointMeters.y) <= tolerance)) {
    contacts.push({ pointMeters: nearest.pointMeters, feature: "face", clearanceMeters: nearest.clearanceMeters, normal: { x: -nearest.normal.x, y: -nearest.normal.y } });
  }
  return contacts;
}

// Where a box touches a fixed line or circle; the normals point to the box.
export function boxCurveContacts(box: BoxState, { pose, shape }: { readonly pose: Pose; readonly shape: TrackShape | CircleShape }): BoxTrackContact[] {
  return shape.kind === "track" ? boxTrackContacts(box, { pose, shape }) : boxCircleContacts(box, { pose, shape });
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
      const tolerance = contactToleranceMeters(body, surface);
      if (body.shape.kind === "circle") {
        const circle: MovingCircleState = {
          id: body.id,
          radiusMeters: body.shape.radiusMeters,
          positionMeters: body.pose.positionMeters,
        };
        overlapping =
          surfaceContactGeometry(circle, surface).clearanceMeters <
          -tolerance;
      } else if (surface.shape.kind === "track") {
        // A corner across the line means the track runs through the box.
        overlapping = boxTrackContacts({ pose: body.pose, shape: body.shape }, { pose: surface.pose, shape: surface.shape }).some((contact) => contact.clearanceMeters < -tolerance);
      } else if (surface.shape.kind === "circle") {
        // The same ball-and-box check with the fixed circle as the ball.
        const circle: MovingCircleState = { id: surface.id, radiusMeters: surface.shape.radiusMeters, positionMeters: surface.pose.positionMeters };
        overlapping = surfaceContactGeometry(circle, { pose: body.pose, shape: body.shape }).clearanceMeters < -tolerance;
      } else {
        // Just touching is fine; only a real overlap is rejected.
        const overlap = findBoxBoxOverlap(
          boxFrame({ pose: body.pose, shape: body.shape }),
          boxFrame({ pose: surface.pose, shape: surface.shape }),
        );
        overlapping =
          overlap !== undefined &&
          overlap.depthMeters > tolerance;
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
  toleranceMeters: number,
  clearanceAtTime: (timeSeconds: number) => number,
): number | undefined {
  let lowerTimeSeconds = 0;
  let lowerClearanceMeters = clearanceAtTime(0);

  if (lowerClearanceMeters <= toleranceMeters) {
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
      (lowerClearanceMeters - toleranceMeters) /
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

    if (upperClearanceMeters <= toleranceMeters) {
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
    contactToleranceMeters(placedCircle(circle), target)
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
    contactToleranceMeters(placedCircle(circle), target),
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
  surface: SurfaceState & { readonly id: string },
  durationSeconds: number,
  positionAtTime: (timeSeconds: number) => Vector2,
  maximumSpeedMetersPerSecond: number,
): StaticContactCandidate | undefined {
  const timeOffsetSeconds = findFirstTouchTime(
    durationSeconds,
    maximumSpeedMetersPerSecond,
    contactToleranceMeters(placedCircle(circle), surface),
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

// A box at one pose, worked out once for the touch tests; make a new one when the box moves.
export interface BoxFrame {
  readonly centre: Vector2;
  readonly halfWidth: number;
  readonly halfHeight: number;
  readonly cosine: number;
  readonly sine: number;
  readonly corners: readonly number[]; // x, y pairs in the order boxCorners gives them
}

export function boxFrame(box: BoxState): BoxFrame {
  const cosine = Math.cos(box.pose.angleRadians);
  const sine = Math.sin(box.pose.angleRadians);
  const halfWidth = box.shape.widthMeters / 2;
  const halfHeight = box.shape.heightMeters / 2;
  const { x, y } = box.pose.positionMeters;
  const corners = [
    x + cosine * -halfWidth - sine * -halfHeight, y + sine * -halfWidth + cosine * -halfHeight,
    x + cosine * halfWidth - sine * -halfHeight, y + sine * halfWidth + cosine * -halfHeight,
    x + cosine * halfWidth - sine * halfHeight, y + sine * halfWidth + cosine * halfHeight,
    x + cosine * -halfWidth - sine * halfHeight, y + sine * -halfWidth + cosine * halfHeight,
  ];
  return { centre: { x, y }, halfWidth, halfHeight, cosine, sine, corners };
}

// How far the shadows of two boxes overlap on one axis, from their corner coordinates.
function projectedOverlap(cornersA: readonly number[], cornersB: readonly number[], axis: Vector2): number {
  let minA = Infinity;
  let maxA = -Infinity;
  let minB = Infinity;
  let maxB = -Infinity;
  for (let index = 0; index < 8; index += 2) {
    const valueA = axis.x * cornersA[index]! + axis.y * cornersA[index + 1]!;
    const valueB = axis.x * cornersB[index]! + axis.y * cornersB[index + 1]!;
    minA = Math.min(minA, valueA);
    maxA = Math.max(maxA, valueA);
    minB = Math.min(minB, valueB);
    maxB = Math.max(maxB, valueB);
  }
  return Math.min(maxA, maxB) - Math.max(minA, minB);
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

// Closing speeds closer than this are the same speed; parallel faces of a resting stack differ only by rounding.
const CLOSING_SPEED_NOISE_METERS_PER_SECOND = 1e-6;

// Separating axis test for two boxes; undefined means they are not touching. The contact direction is the axis of least
// overlap. Where two axes are both that close to touching (within the contact margin), as at the join of two
// platforms or a corner brushing past, the one the boxes are closing along least is the face they only graze, so
// the velocities of A and B before the substep's own gravity let the boxes slide past each other instead of
// catching on the corner.
export function findBoxBoxOverlap(
  a: BoxFrame,
  b: BoxFrame,
  velocityA?: Vector2,
  velocityB?: Vector2,
): BoxBoxOverlap | undefined {
  // A's two axes first, then B's, in a fixed order so ties pick the same axis every run.
  const allAxes = [{ x: a.cosine, y: a.sine }, { x: -a.sine, y: a.cosine }, { x: b.cosine, y: b.sine }, { x: -b.sine, y: b.cosine }];
  const overlaps: number[] = [];

  for (const axis of allAxes) {
    const overlap = projectedOverlap(a.corners, b.corners, axis);

    // A gap on any axis means the boxes are apart; the margin keeps boxes resting a hair apart in contact.
    if (overlap < -CONTACT_MARGIN_METERS) {
      return undefined;
    }
    overlaps.push(overlap);
  }

  // The smallest overlap is the side where they really touch; the earlier axis wins a tie.
  let bestAxisIndex = 0;
  let touchingAxes = 0;
  for (let axisIndex = 0; axisIndex < overlaps.length; axisIndex += 1) {
    if (overlaps[axisIndex]! < overlaps[bestAxisIndex]!) {
      bestAxisIndex = axisIndex;
    }
    if (overlaps[axisIndex]! <= CONTACT_MARGIN_METERS) {
      touchingAxes += 1;
    }
  }

  // Flip an axis if needed so the normal points from A's centre toward B's centre.
  const towardBX = b.centre.x - a.centre.x;
  const towardBY = b.centre.y - a.centre.y;
  const pointingAxis = (axisIndex: number): Vector2 => {
    const axis = allAxes[axisIndex]!;
    return axis.x * towardBX + axis.y * towardBY < 0 ? { x: -axis.x, y: -axis.y } : axis;
  };

  // Only when several faces touch does the way the boxes were moving matter.
  if (velocityA !== undefined && velocityB !== undefined && touchingAxes > 1) {
    const closingSpeed = (axisIndex: number): number => {
      const normal = pointingAxis(axisIndex);
      return -((velocityB.x - velocityA.x) * normal.x + (velocityB.y - velocityA.y) * normal.y);
    };
    for (let axisIndex = 0; axisIndex < allAxes.length; axisIndex += 1) {
      if (overlaps[axisIndex]! <= CONTACT_MARGIN_METERS && closingSpeed(axisIndex) < closingSpeed(bestAxisIndex) - CLOSING_SPEED_NOISE_METERS_PER_SECOND) {
        bestAxisIndex = axisIndex;
      }
    }
  }

  // Axes 0 and 1 came from A; axes 2 and 3 came from B.
  return { normal: pointingAxis(bestAxisIndex), depthMeters: overlaps[bestAxisIndex]!, referenceIsA: bestAxisIndex < 2 };
}

// How far apart two boxes surely are: the widest gap on any of their four edge directions (negative when overlapping).
export function boxGapMeters(a: BoxState, b: BoxState): number {
  const cornersA = boxCorners(a);
  const cornersB = boxCorners(b);
  return Math.max(...[...boxAxes(a), ...boxAxes(b)].map((axis) => -intervalOverlap(projectBox(cornersA, axis), projectBox(cornersB, axis))));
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

// Whether a point is inside the box or within the contact margin of it, as surfaceContactGeometry measures it.
function pointTouchesBox(x: number, y: number, box: BoxFrame): boolean {
  const offsetX = x - box.centre.x;
  const offsetY = y - box.centre.y;
  const localX = box.cosine * offsetX + box.sine * offsetY;
  const localY = -box.sine * offsetX + box.cosine * offsetY;
  const separationX = localX - Math.max(-box.halfWidth, Math.min(box.halfWidth, localX));
  const separationY = localY - Math.max(-box.halfHeight, Math.min(box.halfHeight, localY));
  if (Math.abs(separationX) > CONTACT_MARGIN_METERS || Math.abs(separationY) > CONTACT_MARGIN_METERS) {
    return false;
  }
  return !(Math.hypot(separationX, separationY) > CONTACT_MARGIN_METERS);
}

// Whether boxBoxContact would find a touching point, without building one.
export function boxesTouch(a: BoxFrame, b: BoxFrame): boolean {
  if (findBoxBoxOverlap(a, b) === undefined) {
    return false;
  }
  for (let index = 0; index < 8; index += 2) {
    if (pointTouchesBox(a.corners[index]!, a.corners[index + 1]!, b) || pointTouchesBox(b.corners[index]!, b.corners[index + 1]!, a)) {
      return true;
    }
  }
  return false;
}

// Find the corners of each box that touch the other box; undefined means not touching.
export function boxBoxContact(
  a: BoxState,
  b: BoxState,
  velocityA?: Vector2,
  velocityB?: Vector2,
): BoxBoxContact | undefined {
  const frameA = boxFrame(a);
  const frameB = boxFrame(b);
  // even if they are touching using SAT
  const overlap = findBoxBoxOverlap(frameA, frameB, velocityA, velocityB);
  if (overlap === undefined) {
    return undefined;
  }

  const points: BoxContactPoint[] = [];
  const tolerance = contactToleranceMeters(a, b);
  // Add a corner if it touches the other box and is not already in the list.
  const addTouchingCorners = (cornerBox: BoxFrame, otherBox: BoxFrame, side: string) => {
    for (let cornerIndex = 0; cornerIndex < 4; cornerIndex += 1) {
      const corner = { x: cornerBox.corners[2 * cornerIndex]!, y: cornerBox.corners[2 * cornerIndex + 1]! };
      if (!pointTouchesBox(corner.x, corner.y, otherBox)) {
        continue;
      }
      // Same spot as a point we already have, like when two equal boxes are stacked.
      const alreadyHave = points.some(
        (point) =>
          Math.hypot(
            point.pointMeters.x - corner.x,
            point.pointMeters.y - corner.y,
          ) <= tolerance,
      );
      if (!alreadyHave) {
        points.push({ pointMeters: corner, feature: `${side}${cornerIndex}` });
      }
    }
  };

  // A first, so the order and names are the same every run.
  addTouchingCorners(frameA, frameB, "a");
  addTouchingCorners(frameB, frameA, "b");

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
  const clearanceAtTime = (timeSeconds: number) => {
    const positionA = positionAtTimeA(timeSeconds);
    const positionB = positionAtTimeB(timeSeconds);
    return Math.hypot(positionB.x - positionA.x, positionB.y - positionA.y) - a.radiusMeters - b.radiusMeters;
  };

  // Worst case they fly straight at each other, so the gap can shrink at both speeds together.
  const timeOffsetSeconds = findFirstTouchTime(
    durationSeconds,
    maximumSpeedA + maximumSpeedB,
    contactToleranceMeters(placedCircle(a), placedCircle(b)),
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
