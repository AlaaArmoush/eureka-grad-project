// The outline of a glass piece as it stands in the scene, for the light trace and for scene validation. A block or prism
// bulges outward everywhere, so it is kept as its straight faces: a point is inside when it is behind all of them, and
// two pieces are apart when some face of one has the whole other piece in front of it.
import type { GlassElement, Vector2 } from "@eureka/contracts";

// Relative, never a length of its own: two places closer than this times the largest number behind them are the same place.
export const ROUNDING = 16 * Number.EPSILON;

interface GlassFace {
  // Unit vector out of the glass.
  readonly normal: Vector2;
  // How far the face lies from the piece's centre.
  readonly distanceMeters: number;
}

export interface GlassPiece {
  readonly objectId: string;
  // For light of the wavelength it was placed for.
  readonly refractiveIndex: number;
  readonly centre: Vector2;
  readonly faces: readonly GlassFace[];
  // From the centre.
  readonly corners: readonly Vector2[];
  // The largest number in the outline, which sets how coarsely it is rounded.
  readonly largestMeters: number;
}

// What a refractive index is stated for: the yellow light of sodium.
export const YELLOW_METERS = 589.3e-9;

// Cauchy's formula, taken from yellow light.
export function indexAt({ refractiveIndex, dispersionMetersSquared = 0 }: GlassElement, wavelengthMeters: number): number {
  return refractiveIndex + dispersionMetersSquared * (1 / wavelengthMeters ** 2 - 1 / YELLOW_METERS ** 2);
}

export function placeGlass(element: GlassElement, wavelengthMeters = YELLOW_METERS): GlassPiece {
  const { id, centerMeters, angleRadians, shape } = element;
  const cosine = Math.cos(angleRadians);
  const sine = Math.sin(angleRadians);
  const turn = (x: number, y: number): Vector2 => ({ x: cosine * x - sine * y, y: sine * x + cosine * y });
  const makeFace = (x: number, y: number, distanceMeters: number): GlassFace => ({ normal: turn(x, y), distanceMeters });

  let faces: GlassFace[];
  let corners: Vector2[];
  if (shape.kind === "block") {
    const halfWidth = shape.widthMeters / 2;
    const halfHeight = shape.heightMeters / 2;
    faces = [makeFace(1, 0, halfWidth), makeFace(-1, 0, halfWidth), makeFace(0, 1, halfHeight), makeFace(0, -1, halfHeight)];
    corners = [turn(halfWidth, halfHeight), turn(-halfWidth, halfHeight), turn(-halfWidth, -halfHeight), turn(halfWidth, -halfHeight)];
  } else {
    const upward = Math.sin(shape.apexRadians / 2);
    const sideways = Math.cos(shape.apexRadians / 2);
    const halfBase = shape.sideMeters * upward;
    // The centroid is a third of the height above the base.
    const third = shape.sideMeters * sideways / 3;
    faces = [makeFace(0, -1, third), makeFace(sideways, upward, 2 * third * upward), makeFace(-sideways, upward, 2 * third * upward)];
    corners = [turn(0, 2 * third), turn(-halfBase, -third), turn(halfBase, -third)];
  }
  const sizeMeters = Math.max(...corners.map(({ x, y }) => Math.hypot(x, y)));
  return { objectId: id, refractiveIndex: indexAt(element, wavelengthMeters), centre: centerMeters, faces, corners, largestMeters: Math.max(Math.abs(centerMeters.x), Math.abs(centerMeters.y), sizeMeters) };
}

// How far a point is in front of a face; negative behind it.
export function metersOutside({ centre }: GlassPiece, { normal, distanceMeters }: GlassFace, x: number, y: number): number {
  return (x - centre.x) * normal.x + (y - centre.y) * normal.y - distanceMeters;
}

// Whether light at a point of the piece, its surface included, goes on inside it. The steepest is the largest part of its
// direction out of a face it is on that still counts as staying in: just above zero lets it run along the face, just below does not.
export function goesOnInside(piece: GlassPiece, point: Vector2, direction: Vector2, slack: number, steepest: number): boolean {
  return piece.faces.every((face) => {
    const outside = metersOutside(piece, face, point.x, point.y);
    return outside < -slack || (outside <= slack && direction.x * face.normal.x + direction.y * face.normal.y <= steepest);
  });
}

// Touching is fine, along a whole face too; only an overlap deeper than rounding counts.
export function glassOverlaps(a: GlassPiece, b: GlassPiece): boolean {
  const slack = ROUNDING * Math.max(a.largestMeters, b.largestMeters);
  return !hasFaceBefore(a, b, slack) && !hasFaceBefore(b, a, slack);
}

function hasFaceBefore(piece: GlassPiece, other: GlassPiece, slack: number): boolean {
  const apartX = other.centre.x - piece.centre.x;
  const apartY = other.centre.y - piece.centre.y;
  return piece.faces.some(({ normal, distanceMeters }) => other.corners.every((corner) => (apartX + corner.x) * normal.x + (apartY + corner.y) * normal.y - distanceMeters >= -slack));
}
