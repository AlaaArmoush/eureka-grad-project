// The ruler's dimensions as editor state in world metres: their shape, the distance and legs, the snap points a click can land on and where an end attached to a body is now; no React, Pixi or engine.
import type { BoxShape, CircleShape, TrackShape, Vector2 } from "@eureka/contracts";

// One end of a dimension. An end attached to a body is kept as a point in that body's own frame, so it follows the body.
export interface MeasureEnd {
  readonly world: Vector2;
  readonly attached?: { readonly bodyId: string; readonly local: Vector2 };
}

// Dimensions never enter the scene, its commands, Undo or a saved question. The dimension line sits `offsetMeters` from the two ends, along their normal.
export interface Dimension {
  readonly id: string;
  readonly start: MeasureEnd;
  readonly end: MeasureEnd;
  readonly offsetMeters: number;
}

export interface MeasureState {
  readonly dimensions: readonly Dimension[];
  readonly selectedId: string | null;
}

export const NO_MEASURE: MeasureState = { dimensions: [], selectedId: null };

// A body as the snapping sees it: its shape and where it is now.
export interface SnapBody {
  readonly id: string;
  readonly kind: "static" | "dynamic";
  readonly shape: CircleShape | BoxShape | TrackShape;
  readonly position: Vector2;
  readonly angleRadians: number;
}

export type SnapKind = "centre" | "corner" | "midpoint" | "surface" | "grid";

export interface Snap {
  readonly world: Vector2;
  readonly kind: SnapKind;
  readonly attached?: { readonly bodyId: string; readonly local: Vector2 };
}

export function rulerReading(a: Vector2, b: Vector2): { readonly distance: number; readonly dx: number; readonly dy: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return { distance: Math.hypot(dx, dy), dx, dy };
}

// The unit normal the offset is measured along, turned to point up (or right for a level line) so a new dimension sits above its points.
export function dimensionNormal(a: Vector2, b: Vector2): Vector2 {
  const length = Math.hypot(b.x - a.x, b.y - a.y);

  if (length === 0) {
    return { x: 0, y: 1 };
  }

  const x = -(b.y - a.y) / length;
  const y = (b.x - a.x) / length;
  return y > 1e-9 || (Math.abs(y) <= 1e-9 && x > 0) ? { x, y } : { x: -x, y: -y };
}

export function toLocal(world: Vector2, position: Vector2, angleRadians: number): Vector2 {
  const dx = world.x - position.x;
  const dy = world.y - position.y;
  const cos = Math.cos(angleRadians);
  const sin = Math.sin(angleRadians);
  return { x: dx * cos + dy * sin, y: -dx * sin + dy * cos };
}

export function toWorld(local: Vector2, position: Vector2, angleRadians: number): Vector2 {
  const cos = Math.cos(angleRadians);
  const sin = Math.sin(angleRadians);
  return { x: position.x + local.x * cos - local.y * sin, y: position.y + local.x * sin + local.y * cos };
}

// Where an end is now: on its body while that body exists, otherwise undefined.
export function endPosition(end: MeasureEnd, bodies: readonly SnapBody[]): Vector2 | undefined {
  if (end.attached === undefined) {
    return end.world;
  }

  const body = bodies.find((candidate) => candidate.id === end.attached?.bodyId);
  return body === undefined ? undefined : toWorld(end.attached.local, body.position, body.angleRadians);
}

// A box's corners counter-clockwise from its lower left, in the world.
export function boxCorners(shape: BoxShape, position: Vector2, angleRadians: number): readonly Vector2[] {
  const hw = shape.widthMeters / 2;
  const hh = shape.heightMeters / 2;
  return [{ x: -hw, y: -hh }, { x: hw, y: -hh }, { x: hw, y: hh }, { x: -hw, y: hh }].map((local) => toWorld(local, position, angleRadians));
}

function nearestOnSegment(point: Vector2, a: Vector2, b: Vector2): Vector2 {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const lengthSquared = abx * abx + aby * aby;
  const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * abx + (point.y - a.y) * aby) / lengthSquared));
  return { x: a.x + abx * t, y: a.y + aby * t };
}

// The point a click near `point` lands on: a body's centre, box corner or edge midpoint first, then the nearest point on a fixed box's top surface, then a grid intersection; undefined when none is within `toleranceMeters`.
export function snapPoint(point: Vector2, bodies: readonly SnapBody[], gridStepMeters: number, toleranceMeters: number, gridZero: Vector2): Snap | undefined {
  let best: Snap | undefined;
  let bestDistance = toleranceMeters;
  const near = (candidate: Vector2) => Math.hypot(candidate.x - point.x, candidate.y - point.y);
  const consider = (body: SnapBody, world: Vector2, kind: SnapKind) => {
    const distance = near(world);

    if (distance <= bestDistance) {
      bestDistance = distance;
      best = { world, kind, attached: { bodyId: body.id, local: toLocal(world, body.position, body.angleRadians) } };
    }
  };

  for (const body of bodies) {
    consider(body, body.position, "centre");

    if (body.shape.kind === "box") {
      const corners = boxCorners(body.shape, body.position, body.angleRadians);
      corners.forEach((corner, index) => {
        const next = corners[(index + 1) % 4] ?? corner;
        consider(body, corner, "corner");
        consider(body, { x: (corner.x + next.x) / 2, y: (corner.y + next.y) / 2 }, "midpoint");
      });
    }
  }

  if (best !== undefined) {
    return best;
  }

  for (const body of bodies) {
    if (body.kind !== "static" || body.shape.kind !== "box") {
      continue;
    }

    // Counter-clockwise, an edge's outward normal is (dy, -dx): the top edge is the one running most to the left.
    const corners = boxCorners(body.shape, body.position, body.angleRadians);
    const edges = corners.map((corner, index) => ({ a: corner, b: corners[(index + 1) % 4] ?? corner }));
    const top = edges.reduce((highest, edge) => edge.b.x - edge.a.x < highest.b.x - highest.a.x ? edge : highest);
    consider(body, nearestOnSegment(point, top.a, top.b), "surface");
  }

  if (best !== undefined) {
    return best;
  }

  const grid = { x: gridZero.x + Math.round((point.x - gridZero.x) / gridStepMeters) * gridStepMeters, y: gridZero.y + Math.round((point.y - gridZero.y) / gridStepMeters) * gridStepMeters };
  return near(grid) <= toleranceMeters ? { world: grid, kind: "grid" } : undefined;
}

// Decimals that the zoom can actually show, by how many pixels one of the shown unit takes.
export function lengthDecimals(pixelsPerUnit: number): number {
  return pixelsPerUnit < 10 ? 1 : pixelsPerUnit < 400 ? 2 : 3;
}

// A value with a true minus sign, and no sign on a result that rounds to zero.
export function formatLength(value: number, decimals: number): string {
  const text = Math.abs(value).toFixed(decimals);

  return `${value < 0 && Number(text) !== 0 ? "\u2212" : ""}${text}`;
}
