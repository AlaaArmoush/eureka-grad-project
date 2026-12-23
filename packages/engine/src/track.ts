// Finds where a track's surface line is closest to a point. A track is one line of straight and arc pieces that
// start where the one before ends, with the same heading, so it has no corners. Contact asks the whole line at once
// for the nearest point, which makes the push direction continuous across every join instead of catching on one.
import type { Pose, TrackShape, Vector2 } from "@eureka/contracts";

export interface TrackState {
  readonly pose: Pose;
  readonly shape: TrackShape;
}

export interface TrackPoint {
  readonly pointMeters: Vector2;
  // Unit direction to the rider's side (left of travel) at that point.
  readonly leftNormal: Vector2;
  // How far the query point is from the line along leftNormal; negative on the far side.
  readonly offsetMeters: number;
  readonly distanceMeters: number;
  // The nearest point is the start or end of the whole track and the query lies past it.
  readonly pastEnd: boolean;
  // The nearest point is on an arc.
  readonly onArc: boolean;
}

const FULL_TURN_RADIANS = 2 * Math.PI;

// Length of the line; every point of it lies within this distance of the track's start.
export function trackLengthMeters(shape: TrackShape): number {
  return shape.pieces.reduce((total, piece) => total + (piece.kind === "straight" ? piece.lengthMeters : piece.radiusMeters * Math.abs(piece.turnRadians)), 0);
}

// The points of the track's arcs whose surface normal on the rider's side is `leftNormal` (a unit vector). A flat face
// laid on a curve touches it there, which can be nowhere near a corner. Arcs with no point within reach of `near` may be
// left out.
export function arcPointsFacing(track: TrackState, leftNormal: Vector2, near?: Vector2, reachMeters = Infinity): Vector2[] {
  const points: Vector2[] = [];
  for (const { arc, minX, maxX, minY, maxY } of measureTrack(track).pieces) {
    if (arc === undefined || (near !== undefined && (near.x < minX - reachMeters || near.x > maxX + reachMeters || near.y < minY - reachMeters || near.y > maxY + reachMeters))) {
      continue;
    }
    const { centreX, centreY, startUX, startUY, radiusMeters, turnSign, sweep } = arc;
    // The wanted normal is -turnSign times the unit vector from the centre to the point.
    const wantedUX = -turnSign * leftNormal.x;
    const wantedUY = -turnSign * leftNormal.y;
    let angle = turnSign * Math.atan2(startUX * wantedUY - startUY * wantedUX, startUX * wantedUX + startUY * wantedUY);
    if (angle < 0) {
      angle += FULL_TURN_RADIANS;
    }
    if (angle <= sweep) {
      points.push({ x: centreX + radiusMeters * wantedUX, y: centreY + radiusMeters * wantedUY });
    }
  }
  return points;
}

// One piece laid out in the world. Directions run along the line at the piece's start and end.
interface PlacedPiece {
  readonly start: Vector2;
  readonly end: Vector2;
  readonly startDirection: Vector2;
  readonly endDirection: Vector2;
  readonly lengthMeters: number;
  readonly arc: { readonly centre: Vector2; readonly radiusMeters: number; readonly turnSign: number; readonly overHalfTurn: boolean } | undefined;
}

// A fixed track worked out once, so a body far from it need not measure the line.
export interface PlacedTrack {
  readonly pieces: readonly PlacedPiece[];
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

export function placeTrack(track: TrackState): PlacedTrack {
  let start = track.pose.positionMeters;
  let heading = track.pose.angleRadians;
  const pieces = track.shape.pieces.map((piece): PlacedPiece => {
    const startDirection = { x: Math.cos(heading), y: Math.sin(heading) };
    const from = start;
    if (piece.kind === "straight") {
      start = { x: from.x + startDirection.x * piece.lengthMeters, y: from.y + startDirection.y * piece.lengthMeters };
      return { start: from, end: start, startDirection, endDirection: startDirection, lengthMeters: piece.lengthMeters, arc: undefined };
    }
    const { radiusMeters, turnRadians } = piece;
    const turnSign = Math.sign(turnRadians);
    const centre = { x: from.x - turnSign * radiusMeters * startDirection.y, y: from.y + turnSign * radiusMeters * startDirection.x };
    heading += turnRadians;
    const endDirection = { x: Math.cos(heading), y: Math.sin(heading) };
    start = { x: centre.x + turnSign * radiusMeters * endDirection.y, y: centre.y - turnSign * radiusMeters * endDirection.x };
    return { start: from, end: start, startDirection, endDirection, lengthMeters: radiusMeters * Math.abs(turnRadians), arc: { centre, radiusMeters, turnSign, overHalfTurn: Math.abs(turnRadians) > Math.PI } };
  });

  // The line reaches farthest along an axis at a piece's end or where an arc faces that axis.
  const outermost = [
    ...pieces.flatMap((piece) => [piece.start, piece.end]),
    ...[{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }].flatMap((normal) => arcPointsFacing(track, normal)),
  ];
  const xs = outermost.map((point) => point.x);
  const ys = outermost.map((point) => point.y);
  return { pieces, minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

// Whether everything within `radiusMeters` of the centre is off the line and sees the same side of it. Distance alone
// is not enough for a box: a corner whose nearest point shows it the other side than the box centre counts as across
// the line, however far away it is. A piece can be nearest only to points beside it, so pieces the circle is not
// beside are left out; the rest must all show the side the centre is pushed to. With `roomMeters` the answer also
// holds for every smaller circle whose centre is that much off, as long as the radius given covers it.
export function clearOfTrack(track: PlacedTrack, centre: Vector2, radiusMeters: number, roomMeters = 0): boolean {
  let side = 0;
  for (const { start, end, startDirection, endDirection, lengthMeters, arc } of track.pieces) {
    const fromStart = (centre.x - start.x) * startDirection.x + (centre.y - start.y) * startDirection.y;
    let left: number;
    if (arc === undefined) {
      if (fromStart < -radiusMeters || fromStart > lengthMeters + radiusMeters) {
        continue;
      }
      left = (centre.y - start.y) * startDirection.x - (centre.x - start.x) * startDirection.y;
    } else {
      const pastFinish = (centre.x - end.x) * endDirection.x + (centre.y - end.y) * endDirection.y;
      if (!arc.overHalfTurn && (fromStart < -radiusMeters || pastFinish > radiusMeters)) {
        continue;
      }
      left = arc.turnSign * (arc.radiusMeters - Math.hypot(centre.x - arc.centre.x, centre.y - arc.centre.y));
    }
    if (Math.abs(left) <= radiusMeters || (side !== 0 && Math.sign(left) !== side)) {
      return false;
    }
    side = Math.sign(left);
  }
  if (side === 0) {
    return true;
  }

  // Past an end of the track the centre's side is read off the line's direction there.
  const first = track.pieces[0]!;
  const last = track.pieces.at(-1)!;
  // On the line's own extension the side is down to rounding, so that counts as the wrong one.
  const showsSide = (point: Vector2, direction: Vector2) => side * ((centre.y - point.y) * direction.x - (centre.x - point.x) * direction.y) > 1e-6 + roomMeters;
  const pastStart = (centre.x - first.start.x) * first.startDirection.x + (centre.y - first.start.y) * first.startDirection.y < radiusMeters;
  const pastFinish = (centre.x - last.end.x) * last.endDirection.x + (centre.y - last.end.y) * last.endDirection.y > -radiusMeters;
  return (!pastStart || showsSide(first.start, first.startDirection)) && (!pastFinish || showsSide(last.end, last.endDirection));
}

// One piece as nearestOnTrack measures it; u is the unit vector from an arc's centre to its start.
interface MeasuredPiece {
  readonly startX: number;
  readonly startY: number;
  readonly endX: number;
  readonly endY: number;
  readonly cosine: number;
  readonly sine: number;
  readonly lengthMeters: number;
  // The rectangle around the piece, a hair wide for rounding.
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly arc: { readonly centreX: number; readonly centreY: number; readonly startUX: number; readonly startUY: number; readonly radiusMeters: number; readonly turnSign: number; readonly sweep: number } | undefined;
}

// A contact asks the same track for many points, so its layout is kept for as long as its shape is.
interface MeasuredTrack {
  readonly x: number;
  readonly y: number;
  readonly angleRadians: number;
  readonly pieces: readonly MeasuredPiece[];
  nearest: number; // the piece last found nearest, a good first guess for the next point
}

const measuredTracks = new WeakMap<TrackShape, MeasuredTrack>();

function measureTrack({ pose, shape }: TrackState): MeasuredTrack {
  const { positionMeters: { x, y }, angleRadians } = pose;
  const known = measuredTracks.get(shape);
  if (known !== undefined && known.x === x && known.y === y && known.angleRadians === angleRadians) {
    return known;
  }

  let startX = x;
  let startY = y;
  let heading = angleRadians;
  const pieces = shape.pieces.map((piece): MeasuredPiece => {
    const cosine = Math.cos(heading);
    const sine = Math.sin(heading);
    const start = { startX, startY, cosine, sine };
    if (piece.kind === "straight") {
      startX += cosine * piece.lengthMeters;
      startY += sine * piece.lengthMeters;
      return { ...start, endX: startX, endY: startY, lengthMeters: piece.lengthMeters, ...rectangleAround(start, startX, startY, 0), arc: undefined };
    }
    // The circle's centre is on the side the track turns toward.
    const { radiusMeters, turnRadians } = piece;
    const turnSign = Math.sign(turnRadians);
    const arc = { centreX: startX - turnSign * radiusMeters * sine, centreY: startY + turnSign * radiusMeters * cosine, startUX: turnSign * sine, startUY: -turnSign * cosine, radiusMeters, turnSign, sweep: Math.abs(turnRadians) };
    const end = pointOnArc(arc, arc.sweep);
    startX = end.x;
    startY = end.y;
    heading += turnRadians;
    // An arc bulges past the line between its ends by R(1 − cos(sweep/2)), or by up to 2R beyond half a turn.
    const bulgeMeters = arc.sweep < Math.PI ? radiusMeters * (1 - Math.cos(arc.sweep / 2)) : 2 * radiusMeters;
    return { ...start, endX: startX, endY: startY, lengthMeters: radiusMeters * arc.sweep, ...rectangleAround(start, startX, startY, bulgeMeters), arc };
  });
  const measured: MeasuredTrack = { x, y, angleRadians, pieces, nearest: 0 };
  measuredTracks.set(shape, measured);
  return measured;
}

function rectangleAround({ startX, startY }: { readonly startX: number; readonly startY: number }, endX: number, endY: number, extraMeters: number) {
  const extra = extraMeters * (1 + 1e-9) + 1e-9 * (Math.abs(startX) + Math.abs(startY) + Math.abs(endX) + Math.abs(endY));
  return { minX: Math.min(startX, endX) - extra, maxX: Math.max(startX, endX) + extra, minY: Math.min(startY, endY) - extra, maxY: Math.max(startY, endY) + extra };
}

function pointOnArc({ centreX, centreY, startUX, startUY, radiusMeters, turnSign }: NonNullable<MeasuredPiece["arc"]>, arcAngle: number): Vector2 {
  const turned = turnSign * arcAngle;
  return {
    x: centreX + radiusMeters * (startUX * Math.cos(turned) - startUY * Math.sin(turned)),
    y: centreY + radiusMeters * (startUY * Math.cos(turned) + startUX * Math.sin(turned)),
  };
}

export function nearestOnTrack(track: TrackState, query: Vector2): TrackPoint {
  const measured = measureTrack(track);
  const { pieces } = measured;
  const lastIndex = pieces.length - 1;
  const guess = measured.nearest;
  let bestIndex = -1;
  let bestMeters = Infinity;
  let bestX = 0;
  let bestY = 0;
  let bestNormalX = 0;
  let bestNormalY = 0;
  let bestPastEnd = false;
  let bestOnArc = false;

  // The guess is measured first, then the others in order; of two pieces equally near, the earlier one counts.
  for (let turn = -1; turn <= lastIndex; turn += 1) {
    const index = turn < 0 ? guess : turn;
    if (turn === guess) {
      continue;
    }
    const piece = pieces[index]!;
    if (query.x < piece.minX - bestMeters || query.x > piece.maxX + bestMeters || query.y < piece.minY - bestMeters || query.y > piece.maxY + bestMeters) {
      continue;
    }
    const { startX, startY, endX, endY, cosine, sine, lengthMeters, arc } = piece;
    let pointX: number;
    let pointY: number;
    let normalX: number;
    let normalY: number;
    let pastEnd: boolean;

    // A piece whose whole rectangle, line or circle is farther than one already measured is left out (the slack covers rounding).
    if (arc === undefined) {
      const fromStartX = query.x - startX;
      const fromStartY = query.y - startY;
      if (Math.abs(fromStartY * cosine - fromStartX * sine) > bestMeters * (1 + 1e-9) + 1e-9 * lengthMeters) {
        continue;
      }
      const along = fromStartX * cosine + fromStartY * sine;
      const reach = Math.max(0, Math.min(lengthMeters, along));
      pointX = startX + cosine * reach;
      pointY = startY + sine * reach;
      normalX = -sine;
      normalY = cosine;
      pastEnd = (index === 0 && along < 0) || (index === lastIndex && along > lengthMeters);
    } else {
      const { centreX, centreY, startUX, startUY, radiusMeters, turnSign, sweep } = arc;
      const offsetX = query.x - centreX;
      const offsetY = query.y - centreY;
      if (Math.abs(Math.hypot(offsetX, offsetY) - radiusMeters) > bestMeters * (1 + 1e-9) + 1e-9 * radiusMeters) {
        continue;
      }

      // How far round the arc, in the turning direction, the query's direction from the centre lies.
      let angle = turnSign * Math.atan2(startUX * offsetY - startUY * offsetX, startUX * offsetX + startUY * offsetY);
      if (angle < 0) {
        angle += FULL_TURN_RADIANS;
      }
      pastEnd = false;
      if (angle > sweep) {
        // Off the arc's ends: the nearer end is the nearest point.
        const toStart = Math.hypot(query.x - startX, query.y - startY);
        const toEnd = Math.hypot(query.x - endX, query.y - endY);
        angle = toStart <= toEnd ? 0 : sweep;
        pastEnd = angle === 0 ? index === 0 : index === lastIndex;
      }
      const turned = turnSign * angle;
      const cosineTurned = Math.cos(turned);
      const sineTurned = Math.sin(turned);
      pointX = centreX + radiusMeters * (startUX * cosineTurned - startUY * sineTurned);
      pointY = centreY + radiusMeters * (startUY * cosineTurned + startUX * sineTurned);
      normalX = -turnSign * ((pointX - centreX) / radiusMeters);
      normalY = -turnSign * ((pointY - centreY) / radiusMeters);
    }

    const distanceMeters = Math.hypot(query.x - pointX, query.y - pointY);
    if (distanceMeters < bestMeters || (distanceMeters === bestMeters && index < bestIndex)) {
      bestIndex = index;
      bestMeters = distanceMeters;
      bestX = pointX;
      bestY = pointY;
      bestNormalX = normalX;
      bestNormalY = normalY;
      bestPastEnd = pastEnd;
      bestOnArc = arc !== undefined;
    }
  }

  measured.nearest = bestIndex;
  return {
    pointMeters: { x: bestX, y: bestY },
    leftNormal: { x: bestNormalX, y: bestNormalY },
    offsetMeters: (query.x - bestX) * bestNormalX + (query.y - bestY) * bestNormalY,
    distanceMeters: bestMeters,
    pastEnd: bestPastEnd,
    onArc: bestOnArc,
  };
}
