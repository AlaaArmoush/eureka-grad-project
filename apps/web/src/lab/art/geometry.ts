// Plain 2D geometry for the drawings, in pixels with y down. Points are pairs, so a drawing reads like a list of places.
export type Point = readonly [number, number];
export type Shape = readonly Point[];

export const DEGREE = Math.PI / 180;

export const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value));

export function circle(x: number, y: number, radius: number, count = 72): Point[] {
  return Array.from({ length: count }, (_, index): Point => [x + radius * Math.cos(index * 2 * Math.PI / count), y + radius * Math.sin(index * 2 * Math.PI / count)]);
}

// A rounded rectangle around (x, y), turned by `angle` clockwise on screen.
export function rect(x: number, y: number, width: number, height: number, corner = 0, angle = 0): Point[] {
  const radius = Math.min(corner, width / 2, height / 2);
  const [cosine, sine] = [Math.cos(angle), Math.sin(angle)];
  return ([[1, -1, -90], [1, 1, 0], [-1, 1, 90], [-1, -1, 180]] as const).flatMap(([sideX, sideY, from]) => Array.from({ length: radius > 0 ? 7 : 1 }, (_, index): Point => {
    const turn = (from + index * 15) * DEGREE;
    const px = sideX * (width / 2 - radius) + (radius > 0 ? radius * Math.cos(turn) : 0);
    const py = sideY * (height / 2 - radius) + (radius > 0 ? radius * Math.sin(turn) : 0);
    return [x + px * cosine - py * sine, y + px * sine + py * cosine];
  }));
}

export const shift = (shape: Shape, [dx, dy]: Point): Point[] => shape.map(([x, y]): Point => [x + dx, y + dy]);

// The shape made smaller about its middle.
export function shrink(shape: Shape, share: number): Point[] {
  const x = shape.reduce((sum, point) => sum + point[0], 0) / shape.length;
  const y = shape.reduce((sum, point) => sum + point[1], 0) / shape.length;
  return shape.map(([px, py]): Point => [x + (px - x) * share, y + (py - y) * share]);
}

function hull(points: Shape): Point[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: Shape): Point[] => {
    const kept: Point[] = [];

    for (const point of list) {
      for (let a = kept.at(-2), b = kept.at(-1); a !== undefined && b !== undefined && (b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0]) <= 0; a = kept.at(-2), b = kept.at(-1)) {
        kept.pop();
      }

      kept.push(point);
    }

    kept.pop();
    return kept;
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}

// What a convex shape covers while it slides along `by`.
export const sweep = (shape: Shape, by: Point): Point[] => hull([...shape, ...shift(shape, by)]);

// The part of `shape` inside the convex `inside`; empty when they do not meet.
export function clip(shape: Shape, inside: Shape): Point[] {
  const after = (points: Shape, index: number): Point => points[(index + 1) % points.length] ?? [0, 0];
  const area = inside.reduce((sum, [x, y], index) => sum + x * after(inside, index)[1] - after(inside, index)[0] * y, 0);
  const edges = area > 0 ? inside : [...inside].reverse();
  let kept: Point[] = [...shape];

  for (const [index, from] of edges.entries()) {
    const to = after(edges, index);
    const side = ([x, y]: Point) => (to[0] - from[0]) * (y - from[1]) - (to[1] - from[1]) * (x - from[0]);
    const input = kept;
    kept = [];

    for (const [place, a] of input.entries()) {
      const b = after(input, place);
      const [sideA, sideB] = [side(a), side(b)];

      if (sideA >= 0) {
        kept.push(a);
      }

      if (sideA * sideB < 0) {
        const share = sideA / (sideA - sideB);
        kept.push([a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share]);
      }
    }

    if (kept.length === 0) {
      return [];
    }
  }

  return kept;
}

// A line moved sideways by `distance`.
export function beside(line: Shape, distance: number): Point[] {
  return line.map(([x, y], index): Point => {
    const [a, b] = [line[Math.max(0, index - 1)] ?? [x, y], line[Math.min(line.length - 1, index + 1)] ?? [x, y]];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [x - (b[1] - a[1]) / length * distance, y + (b[0] - a[0]) / length * distance];
  });
}

export interface Step {
  readonly x: number;
  readonly y: number;
  // The direction of the line there.
  readonly along: Point;
}

// Places along a line at equal distances, the first half a step from its start.
export function walk(line: Shape, step: number): Step[] {
  const places: Step[] = [];
  let next = step / 2;

  for (const [index, b] of line.entries()) {
    const a = line[index - 1];

    if (a === undefined) {
      continue;
    }

    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);

    for (; next <= length && length > 0; next += step) {
      places.push({ x: a[0] + (b[0] - a[0]) * next / length, y: a[1] + (b[1] - a[1]) * next / length, along: [(b[0] - a[0]) / length, (b[1] - a[1]) / length] });
    }

    next -= length;
  }

  return places;
}

// A number from 0 to 1 that is always the same for the same place, so a brick or a stone never changes.
export function chance(index: number, row = 0): number {
  const value = Math.sin(index * 12.9898 + row * 78.233) * 43758.5453;
  return value - Math.floor(value);
}
