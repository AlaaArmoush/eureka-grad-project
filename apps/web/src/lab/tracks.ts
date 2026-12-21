// Supplies the ready-made track shapes, the line every drawing of a track follows, and the corner-point view the editor
// reshapes it by. A track is stored as joined pieces from the contracts; the editor shows it as a polyline whose corners
// are rounded by arcs, so dragging a point rebuilds straight and arc pieces that still join smoothly.
import type { TrackShape, Vector2 } from "@eureka/contracts";

export type TrackPreset = "slope" | "valley" | "hill";

const DEGREES = Math.PI / 180;

interface TrackBlueprint {
  readonly angleRadians: number;
  readonly shape: TrackShape;
}

// The track starts at its pose and runs along its angle; a body rides above it when the line is read from left to right.
const BLUEPRINTS: Record<TrackPreset, TrackBlueprint> = {
  // Down a straight slope, round a bend, then flat.
  slope: { angleRadians: -30 * DEGREES, shape: { kind: "track", pieces: [{ kind: "straight", lengthMeters: 3 }, { kind: "arc", radiusMeters: 2.5, turnRadians: 30 * DEGREES }, { kind: "straight", lengthMeters: 3 }] } },
  valley: { angleRadians: -30 * DEGREES, shape: { kind: "track", pieces: [{ kind: "straight", lengthMeters: 2.5 }, { kind: "arc", radiusMeters: 2.5, turnRadians: 60 * DEGREES }, { kind: "straight", lengthMeters: 2.5 }] } },
  hill: { angleRadians: 30 * DEGREES, shape: { kind: "track", pieces: [{ kind: "straight", lengthMeters: 2.5 }, { kind: "arc", radiusMeters: 3, turnRadians: -60 * DEGREES }, { kind: "straight", lengthMeters: 2.5 }] } },
};

export function trackBlueprint(preset: TrackPreset): TrackBlueprint {
  return structuredClone(BLUEPRINTS[preset]);
}

export function trackLengthMeters(shape: TrackShape): number {
  return shape.pieces.reduce((total, piece) => total + (piece.kind === "straight" ? piece.lengthMeters : piece.radiusMeters * Math.abs(piece.turnRadians)), 0);
}

// The line as points in metres, y up, starting at (0, 0) and heading along +x; a body's angle turns it afterwards.
// Arcs get a point every few degrees, enough to look round at any zoom the editor allows.
export function trackLine(shape: TrackShape): Vector2[] {
  const points: Vector2[] = [{ x: 0, y: 0 }];
  let x = 0;
  let y = 0;
  let heading = 0;

  for (const piece of shape.pieces) {
    if (piece.kind === "straight") {
      x += Math.cos(heading) * piece.lengthMeters;
      y += Math.sin(heading) * piece.lengthMeters;
      points.push({ x, y });
      continue;
    }

    const sign = Math.sign(piece.turnRadians);
    const centreX = x - sign * piece.radiusMeters * Math.sin(heading);
    const centreY = y + sign * piece.radiusMeters * Math.cos(heading);
    const steps = Math.max(2, Math.ceil(Math.abs(piece.turnRadians) / (4 * DEGREES)));

    for (let step = 1; step <= steps; step += 1) {
      const turned = heading + piece.turnRadians * step / steps;
      points.push({ x: centreX + sign * piece.radiusMeters * Math.sin(turned), y: centreY - sign * piece.radiusMeters * Math.cos(turned) });
    }

    heading += piece.turnRadians;
    const end = points[points.length - 1];
    x = end?.x ?? x;
    y = end?.y ?? y;
  }

  return points;
}

// The line turned by the body's angle, as pixel offsets from its start (screen y points down).
export function trackLinePixels(shape: TrackShape, angleRadians: number, pixelsPerMeter: number): Vector2[] {
  const cosine = Math.cos(angleRadians);
  const sine = Math.sin(angleRadians);
  return trackLine(shape).map(({ x, y }) => ({ x: (x * cosine - y * sine) * pixelsPerMeter, y: -(x * sine + y * cosine) * pixelsPerMeter }));
}

// The same line moved `distance` sideways (to its left, as drawn on screen for a track heading right), for edges and hit areas.
export function offsetLine(points: readonly Vector2[], distance: number): Vector2[] {
  return points.map((point, index) => {
    const before = points[Math.max(0, index - 1)] ?? point;
    const after = points[Math.min(points.length - 1, index + 1)] ?? point;
    const length = Math.hypot(after.x - before.x, after.y - before.y) || 1;
    return { x: point.x + (after.y - before.y) / length * distance, y: point.y - (after.x - before.x) / length * distance };
  });
}

// A track as the editor sees it: the ends and corners of its polyline, and the radius of the arc rounding each corner.
export interface TrackPoints {
  readonly points: readonly Vector2[];
  readonly radii: readonly number[];
}

export const MIN_TRACK_RADIUS_METERS = 0.3;
export const DEFAULT_CORNER_RADIUS_METERS = 1.5;
const MIN_SEGMENT_METERS = 0.05;
const MAX_TURN_RADIANS = Math.PI - 0.05;

// The polyline in the track's own frame (start at the origin, heading along +x). A corner sits where the two tangent lines
// of its arc meet; undefined when an arc turns too sharply to be edited this way.
export function trackPoints(shape: TrackShape): TrackPoints | undefined {
  const points: Vector2[] = [{ x: 0, y: 0 }];
  const radii: number[] = [];
  let x = 0;
  let y = 0;
  let heading = 0;

  for (const piece of shape.pieces) {
    if (piece.kind === "straight") {
      x += Math.cos(heading) * piece.lengthMeters;
      y += Math.sin(heading) * piece.lengthMeters;
      continue;
    }

    if (Math.abs(piece.turnRadians) > MAX_TURN_RADIANS) {
      return undefined;
    }

    const reach = piece.radiusMeters * Math.tan(Math.abs(piece.turnRadians) / 2);
    const corner = { x: x + Math.cos(heading) * reach, y: y + Math.sin(heading) * reach };
    points.push(corner);
    radii.push(piece.radiusMeters);
    heading += piece.turnRadians;
    x = corner.x + Math.cos(heading) * reach;
    y = corner.y + Math.sin(heading) * reach;
  }

  points.push({ x, y });
  return { points, radii };
}

// The polyline in world metres, for a track at the given pose.
export function trackWorldPoints(shape: TrackShape, pose: { readonly positionMeters: Vector2; readonly angleRadians: number }): TrackPoints | undefined {
  const local = trackPoints(shape);
  const cosine = Math.cos(pose.angleRadians);
  const sine = Math.sin(pose.angleRadians);
  return local && { radii: local.radii, points: local.points.map(({ x, y }) => ({ x: pose.positionMeters.x + x * cosine - y * sine, y: pose.positionMeters.y + x * sine + y * cosine })) };
}

// Each segment's length, and the signed turn at each corner between two segments.
function segmentsOf(points: readonly Vector2[]): { lengths: number[]; turns: number[] } {
  const headings = points.slice(1).map((point, index) => Math.atan2(point.y - (points[index]?.y ?? 0), point.x - (points[index]?.x ?? 0)));
  const lengths = points.slice(1).map((point, index) => Math.hypot(point.x - (points[index]?.x ?? 0), point.y - (points[index]?.y ?? 0)));
  const turns = headings.slice(1).map((heading, index) => {
    const turn = heading - (headings[index] ?? 0);
    return Math.atan2(Math.sin(turn), Math.cos(turn));
  });
  return { lengths, turns };
}

// How far a corner's arc reaches back along each of its two straights.
function reachOf(radius: number, turn: number): number {
  return Math.abs(turn) < 1e-9 ? 0 : radius * Math.tan(Math.abs(turn) / 2);
}

// Shrinks radii that no longer fit between their neighbouring corners, each segment scaling the two arcs that share it.
export function fitRadii(points: readonly Vector2[], radii: readonly number[]): number[] {
  const { lengths, turns } = segmentsOf(points);
  const fitted = [...radii];

  lengths.forEach((length, segment) => {
    const before = segment > 0 ? reachOf(fitted[segment - 1] ?? 0, turns[segment - 1] ?? 0) : 0;
    const after = segment < lengths.length - 1 ? reachOf(fitted[segment] ?? 0, turns[segment] ?? 0) : 0;

    if (before + after > length) {
      const factor = length / (before + after);
      if (segment > 0) fitted[segment - 1] = (fitted[segment - 1] ?? 0) * factor;
      if (segment < lengths.length - 1) fitted[segment] = (fitted[segment] ?? 0) * factor;
    }
  });

  return fitted;
}

// The largest radius corner `index` (1 to count-2) can take beside its neighbours' arcs.
export function maxCornerRadius(points: readonly Vector2[], radii: readonly number[], index: number): number {
  const { lengths, turns } = segmentsOf(points);
  const turn = Math.abs(turns[index - 1] ?? 0);
  const room = Math.min(
    (lengths[index - 1] ?? 0) - (index > 1 ? reachOf(radii[index - 2] ?? 0, turns[index - 2] ?? 0) : 0),
    (lengths[index] ?? 0) - (index < lengths.length - 1 ? reachOf(radii[index] ?? 0, turns[index] ?? 0) : 0),
  );
  return turn < 1e-9 ? Infinity : room / Math.tan(turn / 2);
}

// Rebuilds straight and arc pieces from a polyline and its corner radii, with the heading the first piece starts at.
// Undefined when the result would not be a valid, smooth track.
export function buildTrack(points: readonly Vector2[], radii: readonly number[]): { angleRadians: number; shape: TrackShape } | undefined {
  if (points.length < 2 || radii.length !== points.length - 2) {
    return undefined;
  }

  const { lengths, turns } = segmentsOf(points);
  const first = points[0];
  const second = points[1];

  if (first === undefined || second === undefined || lengths.some((length) => !(length >= MIN_SEGMENT_METERS)) || turns.some((turn) => Math.abs(turn) > MAX_TURN_RADIANS)) {
    return undefined;
  }

  const pieces: TrackShape["pieces"][number][] = [];

  for (let segment = 0; segment < lengths.length; segment += 1) {
    const turnAfter = segment < turns.length ? turns[segment] ?? 0 : 0;
    const radius = segment < radii.length ? radii[segment] ?? 0 : 0;
    const arcs = Math.abs(turnAfter) >= 1e-9;

    if (arcs && !(radius >= MIN_TRACK_RADIUS_METERS - 1e-9)) {
      return undefined;
    }

    const before = segment > 0 ? reachOf(radii[segment - 1] ?? 0, turns[segment - 1] ?? 0) : 0;
    const straight = (lengths[segment] ?? 0) - before - (arcs ? reachOf(radius, turnAfter) : 0);

    if (straight < -1e-9) {
      return undefined;
    }

    if (straight > 1e-9) {
      pieces.push({ kind: "straight", lengthMeters: straight });
    }

    if (arcs) {
      pieces.push({ kind: "arc", radiusMeters: radius, turnRadians: turnAfter });
    }
  }

  return pieces.length === 0 ? undefined : { angleRadians: Math.atan2(second.y - first.y, second.x - first.x), shape: { kind: "track", pieces } };
}

// The segment (0 to count-2) closest to a point, with how far along it the point falls, from 0 to 1.
export function nearestSegment(points: readonly Vector2[], point: Vector2): { segment: number; along: number; distance: number } {
  let best = { segment: 0, along: 0, distance: Infinity };

  points.slice(1).forEach((end, segment) => {
    const start = points[segment] ?? end;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const along = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / (dx * dx + dy * dy || 1)));
    const distance = Math.hypot(point.x - start.x - dx * along, point.y - start.y - dy * along);

    if (distance < best.distance) {
      best = { segment, along, distance };
    }
  });

  return best;
}
