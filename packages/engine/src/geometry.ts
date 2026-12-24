// Answers "do these two shapes touch, and if so where and in which direction?" without moving anything.
// Stepping uses it to find the exact moment within a substep that a ball first reaches a wall, another ball
// or a target, and to find where boxes overlap at the end of a substep; validation uses it to reject scenes
// that start with a body inside a wall. The solver then turns these touching points into pushes.
import type { Body, StaticBody, Vector2, TargetTrigger, BoxShape, CircleShape, Pose, TrackShape } from "@eureka/contracts";
import { arcPointsFacing, clearOfTrack, nearestOnTrack, placeTrack, type PlacedTrack, type TrackState } from "./track.js";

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
export const BOUNDS_SLACK_METERS = 0.01;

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
// With room, it stays clear however it turns while its centre moves less than that.
export function boxClearOfTrack(box: BoxState, track: PlacedTrack, roomMeters = 0): boolean {
  return clearOfTrack(track, box.pose.positionMeters, Math.hypot(box.shape.widthMeters, box.shape.heightMeters) / 2 + BOUNDS_SLACK_METERS + roomMeters, roomMeters);
}

// A fixed body with what its place and shape settle, worked out once for as long as nothing edits it.
export interface PlacedSurface {
  readonly bounds: Bounds; // the real ones, for a track too
  readonly box: BoxFrame | undefined;
  readonly track: PlacedTrack | undefined;
}

export function placeSurface({ pose, shape }: SurfaceState): PlacedSurface {
  const track = shape.kind === "track" ? placeTrack({ pose, shape }) : undefined;
  return { bounds: track ?? boundsOf({ pose, shape }), box: shape.kind === "box" ? boxFrame({ pose, shape }) : undefined, track };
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

  return circleBoxGeometry(circle.positionMeters, circle.radiusMeters, boxAxes({ pose: surface.pose, shape }));
}

// The same for a circle and a box whose directions are known.
function circleBoxGeometry(position: Vector2, radiusMeters: number, box: BoxAxes): SurfaceContactGeometry {
  const { centre, halfWidth, halfHeight, cosine, sine } = box;
  const offsetX = position.x - centre.x;
  const offsetY = position.y - centre.y;

  const localX = cosine * offsetX + sine * offsetY;
  const localY = -sine * offsetX + cosine * offsetY;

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
    clearanceMeters: signedCentreDistance - radiusMeters,
    pointMeters: { x: centre.x + cosine * pointLocalX - sine * pointLocalY, y: centre.y + sine * pointLocalX + cosine * pointLocalY },
    normal: { x: cosine * normalLocalX - sine * normalLocalY, y: sine * normalLocalX + cosine * normalLocalY },
  };
}

// Only the gap of circleBoxGeometry, which a sweep asks for again and again.
function circleBoxClearance(x: number, y: number, radiusMeters: number, box: BoxAxes): number {
  const offsetX = x - box.centre.x;
  const offsetY = y - box.centre.y;
  const localX = box.cosine * offsetX + box.sine * offsetY;
  const localY = -box.sine * offsetX + box.cosine * offsetY;
  const separationX = localX - Math.max(-box.halfWidth, Math.min(box.halfWidth, localX));
  const separationY = localY - Math.max(-box.halfHeight, Math.min(box.halfHeight, localY));
  const outsideDistance = Math.hypot(separationX, separationY);
  const centreDistance = outsideDistance > 0 ? outsideDistance : -Math.min(box.halfWidth - Math.abs(localX), box.halfHeight - Math.abs(localY));
  return centreDistance - radiusMeters;
}

// Which way a track pushes: +1 on the side it is travelled on (its left), -1 on the other. A track is a line, so a body
// that touches it from the far side is pushed that way instead.
function trackSide(track: TrackState, positionMeters: Vector2): 1 | -1 {
  return nearestOnTrack(track, positionMeters).offsetMeters < 0 ? -1 : 1;
}

// The gap, nearest point and direction toward the circle for a track. The circle's own side of the line is the side it
// is pushed to, unless `side` fixes one (a box corner uses its centre's side, so a corner dipping across the line is
// pushed back, not through). Past the track's start or end the nearest point is the end itself, as for any rounded tip.
function trackContactGeometry(circle: MovingCircleState, track: TrackState, side?: 1 | -1): SurfaceContactGeometry & { readonly onArc: boolean } {
  const near = nearestOnTrack(track, circle.positionMeters);
  const pushSide = side ?? (near.offsetMeters < 0 ? -1 : 1);

  if (near.pastEnd) {
    const normal = near.distanceMeters > 0
      ? { x: (circle.positionMeters.x - near.pointMeters.x) / near.distanceMeters, y: (circle.positionMeters.y - near.pointMeters.y) / near.distanceMeters }
      : { x: pushSide * near.leftNormal.x, y: pushSide * near.leftNormal.y };
    return { clearanceMeters: near.distanceMeters - circle.radiusMeters, pointMeters: near.pointMeters, normal, onArc: near.onArc };
  }

  return {
    clearanceMeters: pushSide * near.offsetMeters - circle.radiusMeters,
    pointMeters: near.pointMeters,
    normal: { x: pushSide * near.leftNormal.x, y: pushSide * near.leftNormal.y },
    onArc: near.onArc,
  };
}

// Names of the points of a box that can touch something, the same strings every time, so comparing them is quick.
const TRACK_CORNERS = ["track0", "track1", "track2", "track3"] as const;
const TRACK_FACES = ["face0p", "face0n", "face1p", "face1n"] as const;
const CIRCLE_CORNERS = ["circle0", "circle1", "circle2", "circle3"] as const;
const CORNERS_OF_A = ["a0", "a1", "a2", "a3"] as const;
const CORNERS_OF_B = ["b0", "b1", "b2", "b3"] as const;

// One corner of a box that touches a track line or is across it; the normal points from the track to the box.
export interface BoxTrackContact {
  readonly pointMeters: Vector2;
  readonly feature: string;
  readonly clearanceMeters: number;
  readonly normal: Vector2;
  readonly onArc: boolean; // on a track's arc or a fixed circle
}

// Where a box touches a track line, on the side the box centre is on: each corner within the contact margin (a ball of
// radius 0), and where a face lies on an arc, the arc point facing it. On a hill that point is mid-face while the
// corners lift away, so corners alone would let the box sink through.
function boxTrackContacts(box: BoxFrame, track: TrackState): BoxTrackContact[] {
  const { centre, corners, halfWidth, halfHeight, cosine, sine } = box;
  const side = trackSide(track, centre);
  const contacts: BoxTrackContact[] = [];
  for (let corner = 0; corner < 4; corner += 1) {
    const pointMeters = { x: corners[2 * corner]!, y: corners[2 * corner + 1]! };
    const geometry = trackContactGeometry({ id: "", radiusMeters: 0, positionMeters: pointMeters }, track, side);
    if (geometry.clearanceMeters <= CONTACT_MARGIN_METERS) {
      contacts.push({ pointMeters, feature: TRACK_CORNERS[corner]!, clearanceMeters: geometry.clearanceMeters, normal: geometry.normal, onArc: geometry.onArc });
    }
  }

  // Only a point on the box or within the margin of it counts.
  const reachMeters = halfWidth + halfHeight + BOUNDS_SLACK_METERS;
  for (let face = 0; face < 4; face += 1) {
    // Faces 0 and 1 are the box's right and left, 2 and 3 its top and bottom.
    const alongWidth = face < 2;
    const faceSign = face % 2 === 0 ? 1 : -1;
    const [half, halfAcross] = alongWidth ? [halfWidth, halfHeight] : [halfHeight, halfWidth];
    const across = alongWidth ? { x: -sine, y: cosine } : { x: cosine, y: sine };
    // The face's outward normal points at the track; the contact normal runs the other way.
    const outward = alongWidth ? { x: faceSign * cosine, y: faceSign * sine } : { x: faceSign * -sine, y: faceSign * cosine };
    const toBox = { x: -outward.x, y: -outward.y };
    for (const point of arcPointsFacing(track, { x: side * toBox.x, y: side * toBox.y }, centre, reachMeters)) {
      const fromCentreX = point.x - centre.x;
      const fromCentreY = point.y - centre.y;
      const depth = fromCentreX * outward.x + fromCentreY * outward.y - half;
      const along = fromCentreX * across.x + fromCentreY * across.y;
      if (Math.abs(along) <= halfAcross && depth <= CONTACT_MARGIN_METERS && depth > -2 * half) {
        contacts.push({ pointMeters: point, feature: TRACK_FACES[face]!, clearanceMeters: depth, normal: toBox, onArc: true });
      }
    }
  }
  return contacts;
}

// The same for a box on a fixed circle: its corners, and the point of a face nearest the centre when that is not a corner.
function boxCircleContacts(box: BoxFrame, circle: { readonly pose: Pose; readonly shape: CircleShape }, toleranceMeters: number): BoxTrackContact[] {
  const nearest = circleBoxGeometry(circle.pose.positionMeters, circle.shape.radiusMeters, box);
  if (nearest.clearanceMeters > CONTACT_MARGIN_METERS) {
    return [];
  }

  const contacts: BoxTrackContact[] = [];
  let nearestIsCorner = false;
  for (let corner = 0; corner < 4; corner += 1) {
    const pointMeters = { x: box.corners[2 * corner]!, y: box.corners[2 * corner + 1]! };
    const geometry = surfaceContactGeometry({ id: "", radiusMeters: 0, positionMeters: pointMeters }, circle);
    if (geometry.clearanceMeters <= CONTACT_MARGIN_METERS) {
      contacts.push({ pointMeters, feature: CIRCLE_CORNERS[corner]!, clearanceMeters: geometry.clearanceMeters, normal: geometry.normal, onArc: true });
    }
    nearestIsCorner ||= Math.hypot(pointMeters.x - nearest.pointMeters.x, pointMeters.y - nearest.pointMeters.y) <= toleranceMeters;
  }
  if (!nearestIsCorner) {
    contacts.push({ pointMeters: nearest.pointMeters, feature: "face", clearanceMeters: nearest.clearanceMeters, normal: { x: -nearest.normal.x, y: -nearest.normal.y }, onArc: true });
  }
  return contacts;
}

// Where a box touches a fixed line or circle; the normals point to the box. The box comes with its frame.
export function boxCurveContacts(box: BoxState, frame: BoxFrame, { pose, shape }: { readonly pose: Pose; readonly shape: TrackShape | CircleShape }): BoxTrackContact[] {
  return shape.kind === "track" ? boxTrackContacts(frame, { pose, shape }) : boxCircleContacts(frame, { pose, shape }, contactToleranceMeters(box, { pose, shape }));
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
        overlapping = boxTrackContacts(boxFrame({ pose: body.pose, shape: body.shape }), { pose: surface.pose, shape: surface.shape }).some((contact) => contact.clearanceMeters < -tolerance);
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

// Find the first time a continuous clearance reaches exact tangency; undecided when the gap closes too slowly to follow
// to the end, which counts as no touch for now.
function findFirstTouchTime(
  durationSeconds: number,
  maximumSpeedMetersPerSecond: number,
  toleranceMeters: number,
  clearanceAtTime: (timeSeconds: number) => number,
): number | "undecided" | undefined {
  let lowerTimeSeconds = 0;
  let lowerClearanceMeters = clearanceAtTime(0);

  if (lowerClearanceMeters <= toleranceMeters) {
    return 0;
  }

  if (maximumSpeedMetersPerSecond <= 0 || durationSeconds <= 0) {
    return undefined;
  }
  // Too far to close at top speed, a little widened for rounding.
  if (lowerClearanceMeters - toleranceMeters > maximumSpeedMetersPerSecond * durationSeconds * (1 + 1e-6)) {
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

  return "undecided";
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
export function isCircleInsideTarget(circle: MovingCircleState, target: TargetTrigger): boolean {
  return targetClearanceMeters(circle, target, circle.positionMeters) <= contactToleranceMeters(placedCircle(circle), target);
}

// Whether a circle surely stays out of a target while its centre moves no farther than this.
export function clearOfTarget(circle: MovingCircleState, target: TargetTrigger, travelMeters: number): boolean {
  const { positionMeters, radiusMeters } = circle;
  const reach = (radiusMeters + target.shape.radiusMeters + travelMeters) * (1 + 1e-6) + contactToleranceMeters(placedCircle(circle), target);
  return Math.abs(positionMeters.x - target.pose.positionMeters.x) > reach || Math.abs(positionMeters.y - target.pose.positionMeters.y) > reach;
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

  return timeOffsetSeconds === undefined || timeOffsetSeconds === "undecided"
    ? undefined
    : {
        timeOffsetSeconds,
        bodyId: circle.id,
        targetId: target.id,
      };
}

// When a circle first touches a finite rotated static body.
export function findStaticTouchTime(
  circle: MovingCircleState,
  surface: SurfaceState,
  { box }: PlacedSurface,
  durationSeconds: number,
  positionAtTime: (timeSeconds: number) => Vector2,
  maximumSpeedMetersPerSecond: number,
): number | "undecided" | undefined {
  const { id, radiusMeters } = circle;
  return findFirstTouchTime(
    durationSeconds,
    maximumSpeedMetersPerSecond,
    contactToleranceMeters(placedCircle(circle), surface),
    (timeSeconds) => {
      const position = positionAtTime(timeSeconds);
      return box === undefined ? surfaceContactGeometry({ id, radiusMeters, positionMeters: position }, surface).clearanceMeters : circleBoxClearance(position.x, position.y, radiusMeters, box);
    },
  );
}

// Whether a circle touches a fixed body where it is now.
export function touchesSurface(circle: MovingCircleState, surface: SurfaceState, { box }: PlacedSurface): boolean {
  const { x, y } = circle.positionMeters;
  const clearanceMeters = box === undefined ? surfaceContactGeometry(circle, surface).clearanceMeters : circleBoxClearance(x, y, circle.radiusMeters, box);
  return clearanceMeters <= contactToleranceMeters(placedCircle(circle), surface);
}

// surfaceContactGeometry for a fixed body whose directions are known.
export function placedContactGeometry(circle: MovingCircleState, surface: SurfaceState, { box }: PlacedSurface): SurfaceContactGeometry {
  return box === undefined ? surfaceContactGeometry(circle, surface) : circleBoxGeometry(circle.positionMeters, circle.radiusMeters, box);
}

// Whether a circle at this place, whose centre is within reachMeters of all it covers, surely does not touch these bounds.
export function outOfReach(position: Vector2, reachMeters: number, bounds: Bounds): boolean {
  const slack = BOUNDS_SLACK_METERS + reachMeters;
  return position.x - bounds.maxX > slack || bounds.minX - position.x > slack || position.y - bounds.maxY > slack || bounds.minY - position.y > slack;
}

// Where a box is and which way it lies, with the directions worked out.
export interface BoxAxes {
  readonly centre: Vector2;
  readonly halfWidth: number;
  readonly halfHeight: number;
  readonly cosine: number;
  readonly sine: number;
}

function boxAxes({ pose, shape }: BoxState): BoxAxes {
  return { centre: pose.positionMeters, halfWidth: shape.widthMeters / 2, halfHeight: shape.heightMeters / 2, cosine: Math.cos(pose.angleRadians), sine: Math.sin(pose.angleRadians) };
}

// A box at one pose, worked out once for all its tests; make a new one when the box moves.
export interface BoxFrame extends BoxAxes {
  readonly corners: readonly number[]; // x, y pairs, counter-clockwise from bottom-left
  readonly alongWidth: Shadow;
  readonly alongHeight: Shadow;
}

// How far the corners of a box reach along a direction.
interface Shadow {
  readonly min: number;
  readonly max: number;
}

function shadowOf(corners: readonly number[], axisX: number, axisY: number): Shadow {
  let min = Infinity;
  let max = -Infinity;
  for (let index = 0; index < 8; index += 2) {
    const value = axisX * corners[index]! + axisY * corners[index + 1]!;
    min = value < min ? value : min;
    max = value > max ? value : max;
  }
  return { min, max };
}

export function boxFrame(box: BoxState): BoxFrame {
  const { centre: { x, y }, halfWidth, halfHeight, cosine, sine } = boxAxes(box);
  const corners = [
    x + cosine * -halfWidth - sine * -halfHeight, y + sine * -halfWidth + cosine * -halfHeight,
    x + cosine * halfWidth - sine * -halfHeight, y + sine * halfWidth + cosine * -halfHeight,
    x + cosine * halfWidth - sine * halfHeight, y + sine * halfWidth + cosine * halfHeight,
    x + cosine * -halfWidth - sine * halfHeight, y + sine * -halfWidth + cosine * halfHeight,
  ];
  return { centre: { x, y }, halfWidth, halfHeight, cosine, sine, corners, alongWidth: shadowOf(corners, cosine, sine), alongHeight: shadowOf(corners, -sine, cosine) };
}

// How far the shadow of one box on its own axis overlaps that of another box, from the corners of the other.
function overlapWith(own: Shadow, corners: readonly number[], axisX: number, axisY: number): number {
  const other = shadowOf(corners, axisX, axisY);
  return Math.min(own.max, other.max) - Math.max(own.min, other.min);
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
  // A gap on any axis means the boxes are apart; the margin keeps boxes resting a hair apart in contact.
  const overlap0 = overlapWith(a.alongWidth, b.corners, a.cosine, a.sine);
  if (overlap0 < -CONTACT_MARGIN_METERS) {
    return undefined;
  }
  const overlap1 = overlapWith(a.alongHeight, b.corners, -a.sine, a.cosine);
  if (overlap1 < -CONTACT_MARGIN_METERS) {
    return undefined;
  }
  const overlap2 = overlapWith(b.alongWidth, a.corners, b.cosine, b.sine);
  if (overlap2 < -CONTACT_MARGIN_METERS) {
    return undefined;
  }
  const overlap3 = overlapWith(b.alongHeight, a.corners, -b.sine, b.cosine);
  if (overlap3 < -CONTACT_MARGIN_METERS) {
    return undefined;
  }
  const overlaps = [overlap0, overlap1, overlap2, overlap3];

  // The smallest overlap is the side where they really touch; the earlier axis wins a tie.
  let bestAxisIndex = 0;
  let touchingAxes = 0;
  for (let axisIndex = 0; axisIndex < 4; axisIndex += 1) {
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
    const { cosine, sine } = axisIndex < 2 ? a : b;
    const [x, y] = axisIndex % 2 === 0 ? [cosine, sine] : [-sine, cosine];
    return x * towardBX + y * towardBY < 0 ? { x: -x, y: -y } : { x, y };
  };

  // Only when several faces touch does the way the boxes were moving matter.
  if (velocityA !== undefined && velocityB !== undefined && touchingAxes > 1) {
    const closingSpeed = (axisIndex: number): number => {
      const normal = pointingAxis(axisIndex);
      return -((velocityB.x - velocityA.x) * normal.x + (velocityB.y - velocityA.y) * normal.y);
    };
    for (let axisIndex = 0; axisIndex < 4; axisIndex += 1) {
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
  const [frameA, frameB] = [boxFrame(a), boxFrame(b)];
  const gapsFrom = (own: BoxFrame, { corners }: BoxFrame) => [-overlapWith(own.alongWidth, corners, own.cosine, own.sine), -overlapWith(own.alongHeight, corners, -own.sine, own.cosine)];
  return Math.max(...gapsFrom(frameA, frameB), ...gapsFrom(frameB, frameA));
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
export function boxBoxContact(a: BoxFrame, b: BoxFrame, toleranceMeters: number, velocityA?: Vector2, velocityB?: Vector2): BoxBoxContact | undefined {
  // even if they are touching using SAT
  const overlap = findBoxBoxOverlap(a, b, velocityA, velocityB);
  if (overlap === undefined) {
    return undefined;
  }

  // A first, so the order and names are the same every run.
  const points: BoxContactPoint[] = [];
  addTouchingCorners(points, a, b, CORNERS_OF_A, toleranceMeters);
  addTouchingCorners(points, b, a, CORNERS_OF_B, toleranceMeters);

  if (points.length === 0) {
    return undefined;
  }
  return { normal: overlap.normal, depthMeters: overlap.depthMeters, points };
}

// Add each corner that touches the other box and is not at the same spot as a point already there, like when two equal
// boxes are stacked.
function addTouchingCorners(points: BoxContactPoint[], { corners }: BoxFrame, otherBox: BoxFrame, names: readonly string[], toleranceMeters: number): void {
  for (let corner = 0; corner < 4; corner += 1) {
    const x = corners[2 * corner]!;
    const y = corners[2 * corner + 1]!;
    if (pointTouchesBox(x, y, otherBox) && !points.some(({ pointMeters }) => Math.hypot(pointMeters.x - x, pointMeters.y - y) <= toleranceMeters)) {
      points.push({ pointMeters: { x, y }, feature: names[corner]! });
    }
  }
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
): CircleContactCandidate | "undecided" | undefined {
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

  if (timeOffsetSeconds === undefined || timeOffsetSeconds === "undecided") {
    return timeOffsetSeconds;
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
