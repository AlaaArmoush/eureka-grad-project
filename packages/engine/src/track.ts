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
// laid on a curve touches it there, which can be nowhere near a corner.
export function arcPointsFacing(track: TrackState, leftNormal: Vector2): Vector2[] {
  const points: Vector2[] = [];
  let startX = track.pose.positionMeters.x;
  let startY = track.pose.positionMeters.y;
  let heading = track.pose.angleRadians;

  for (const piece of track.shape.pieces) {
    const cosine = Math.cos(heading);
    const sine = Math.sin(heading);
    if (piece.kind === "straight") {
      startX += cosine * piece.lengthMeters;
      startY += sine * piece.lengthMeters;
      continue;
    }

    const turnSign = Math.sign(piece.turnRadians);
    const centreX = startX - turnSign * piece.radiusMeters * sine;
    const centreY = startY + turnSign * piece.radiusMeters * cosine;
    const startUX = turnSign * sine;
    const startUY = -turnSign * cosine;
    // The wanted normal is -turnSign times the unit vector from the centre to the point.
    const wantedUX = -turnSign * leftNormal.x;
    const wantedUY = -turnSign * leftNormal.y;
    let angle = turnSign * Math.atan2(startUX * wantedUY - startUY * wantedUX, startUX * wantedUX + startUY * wantedUY);
    if (angle < 0) {
      angle += FULL_TURN_RADIANS;
    }
    if (angle <= Math.abs(piece.turnRadians)) {
      points.push({ x: centreX + piece.radiusMeters * wantedUX, y: centreY + piece.radiusMeters * wantedUY });
    }
    const turned = piece.turnRadians;
    startX = centreX + piece.radiusMeters * (startUX * Math.cos(turned) - startUY * Math.sin(turned));
    startY = centreY + piece.radiusMeters * (startUY * Math.cos(turned) + startUX * Math.sin(turned));
    heading += piece.turnRadians;
  }

  return points;
}

export function nearestOnTrack(track: TrackState, query: Vector2): TrackPoint {
  const { pieces } = track.shape;
  let startX = track.pose.positionMeters.x;
  let startY = track.pose.positionMeters.y;
  let heading = track.pose.angleRadians;
  let best: TrackPoint | undefined;

  for (const [index, piece] of pieces.entries()) {
    const cosine = Math.cos(heading);
    const sine = Math.sin(heading);
    const isFirst = index === 0;
    const isLast = index === pieces.length - 1;
    let point: Vector2;
    let leftNormal: Vector2;
    let pastEnd: boolean;
    let endX: number;
    let endY: number;

    if (piece.kind === "straight") {
      const along = (query.x - startX) * cosine + (query.y - startY) * sine;
      const reach = Math.max(0, Math.min(piece.lengthMeters, along));
      point = { x: startX + cosine * reach, y: startY + sine * reach };
      leftNormal = { x: -sine, y: cosine };
      pastEnd = (isFirst && along < 0) || (isLast && along > piece.lengthMeters);
      endX = startX + cosine * piece.lengthMeters;
      endY = startY + sine * piece.lengthMeters;
    } else {
      // The circle's centre is on the side the track turns toward; u is the unit vector from the centre to the track.
      const turnSign = Math.sign(piece.turnRadians);
      const centreX = startX - turnSign * piece.radiusMeters * sine;
      const centreY = startY + turnSign * piece.radiusMeters * cosine;
      const startUX = turnSign * sine;
      const startUY = -turnSign * cosine;
      const sweep = Math.abs(piece.turnRadians);
      const offsetX = query.x - centreX;
      const offsetY = query.y - centreY;

      // How far round the arc, in the turning direction, the query's direction from the centre lies.
      let angle = turnSign * Math.atan2(startUX * offsetY - startUY * offsetX, startUX * offsetX + startUY * offsetY);
      if (angle < 0) {
        angle += FULL_TURN_RADIANS;
      }
      const pointAt = (arcAngle: number): Vector2 => {
        const turned = turnSign * arcAngle;
        return {
          x: centreX + piece.radiusMeters * (startUX * Math.cos(turned) - startUY * Math.sin(turned)),
          y: centreY + piece.radiusMeters * (startUY * Math.cos(turned) + startUX * Math.sin(turned)),
        };
      };
      const endPoint = pointAt(sweep);
      endX = endPoint.x;
      endY = endPoint.y;
      pastEnd = false;

      let arcAngle = angle;
      if (angle > sweep) {
        // Off the arc's ends: the nearer end is the nearest point.
        const toStart = Math.hypot(query.x - startX, query.y - startY);
        const toEnd = Math.hypot(query.x - endX, query.y - endY);
        arcAngle = toStart <= toEnd ? 0 : sweep;
        pastEnd = arcAngle === 0 ? isFirst : isLast;
      }
      point = pointAt(arcAngle);
      const radialX = (point.x - centreX) / piece.radiusMeters;
      const radialY = (point.y - centreY) / piece.radiusMeters;
      leftNormal = { x: -turnSign * radialX, y: -turnSign * radialY };
    }

    const distanceMeters = Math.hypot(query.x - point.x, query.y - point.y);
    if (best === undefined || distanceMeters < best.distanceMeters) {
      best = {
        pointMeters: point,
        leftNormal,
        offsetMeters: (query.x - point.x) * leftNormal.x + (query.y - point.y) * leftNormal.y,
        distanceMeters,
        pastEnd,
        onArc: piece.kind === "arc",
      };
    }

    startX = endX;
    startY = endY;
    if (piece.kind === "arc") {
      heading += piece.turnRadians;
    }
  }

  return best!;
}
