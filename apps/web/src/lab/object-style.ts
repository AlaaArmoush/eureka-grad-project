// The ink-and-wash look shared by the canvas, the Object Library icons, the scene outline and the Curriculum picture: how a
// colour gives its shade, highlight and line, the default colour of each kind of object, and the few outlines that are not
// plain circles or rectangles. Pure numbers, so Pixi and SVG draw the same shapes.

export function mixColor(from: number, to: number, amount: number): number {
  const channel = (shift: number) => Math.round((from >> shift & 255) + ((to >> shift & 255) - (from >> shift & 255)) * amount);
  return channel(16) << 16 | channel(8) << 8 | channel(0);
}

export const cssColor = (color: number): string => `#${color.toString(16).padStart(6, "0")}`;

const DEEP = 0x2b1d33;
const CREAM = 0xfff1cf;

// Everything an object's drawing needs from one colour. A user-chosen colour gets the same treatment.
export interface Pigment {
  readonly fill: number;
  readonly shade: number;
  readonly light: number;
  readonly edge: number;
}

export function derivePigment(fill: number): Pigment {
  return { fill, shade: mixColor(fill, DEEP, .38), light: mixColor(fill, CREAM, .6), edge: mixColor(fill, DEEP, .35) };
}

// The colour each kind of object has until it is given another.
export const objectFills = {
  ball: 0xf36b3f,
  ground: 0x66bd7d,
  platform: 0x32b6c7,
  ramp: 0xf5b82f,
  target: 0xe0513f,
  pulley: 0x9bbf3a,
  pin: 0x4a5fd0,
  rope: 0xa9722f,
  spring: 0x2f7fd8,
  rod: 0xb4408f,
} as const;

// Points as [x0, y0, x1, y1, ...] for Pixi's poly() and for SVG paths alike.
// Where a circle of radius r overlaps the same circle moved by (dx, dy): the dense wash that stops short of one edge.
export function lensPoints(radius: number, dx: number, dy: number, steps = 20): number[] {
  const gap = Math.hypot(dx, dy);
  const facing = Math.atan2(dy, dx);
  const half = Math.acos(Math.min(1, gap / (2 * radius)));
  const points: number[] = [];

  for (let index = 0; index <= steps; index++) {
    const angle = facing - half + 2 * half * index / steps;
    points.push(radius * Math.cos(angle), radius * Math.sin(angle));
  }
  for (let index = 0; index <= steps; index++) {
    const angle = facing + Math.PI - half + 2 * half * index / steps;
    points.push(dx + radius * Math.cos(angle), dy + radius * Math.sin(angle));
  }
  return points;
}

// The part of a circle left uncovered by the same circle moved by (dx, dy): the shaded side of a ball.
export function crescentPoints(radius: number, dx: number, dy: number, steps = 24): number[] {
  const gap = Math.hypot(dx, dy);
  const facing = Math.atan2(dy, dx);
  const half = Math.acos(Math.min(1, gap / (2 * radius)));
  const points: number[] = [];

  for (let index = 0; index <= steps; index++) {
    const angle = facing + half + (2 * Math.PI - 2 * half) * index / steps;
    points.push(radius * Math.cos(angle), radius * Math.sin(angle));
  }
  for (let index = steps; index >= 0; index--) {
    const angle = facing + Math.PI - half + 2 * half * index / steps;
    points.push(dx + radius * Math.cos(angle), dy + radius * Math.sin(angle));
  }
  return points;
}

// An arc of an ellipse, turned by `turn` radians about its centre; the whole ellipse by default.
export function ellipsePoints(centerX: number, centerY: number, radiusX: number, radiusY: number, turn = 0, from = 0, to = 2 * Math.PI, steps = 18): number[] {
  const points: number[] = [];

  for (let index = 0; index <= steps; index++) {
    const angle = from + (to - from) * index / steps;
    const x = radiusX * Math.cos(angle);
    const y = radiusY * Math.sin(angle);
    points.push(centerX + x * Math.cos(turn) - y * Math.sin(turn), centerY + x * Math.sin(turn) + y * Math.cos(turn));
  }
  return points;
}

// Short parallel pencil strokes on the lower-right side of a circle, as segments [x0, y0, x1, y1, ...].
export function shadeHatch(radius: number, spacing: number, from = .3): number[] {
  const segments: number[] = [];

  for (let distance = from * radius; distance < radius * .96; distance += spacing) {
    const half = Math.sqrt(radius * radius - distance * distance);
    const centre = distance / Math.SQRT2;
    const along = half / Math.SQRT2;
    segments.push(centre + along, centre - along, centre - along, centre + along);
  }
  return segments;
}
