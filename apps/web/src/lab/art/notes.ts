// What is written over the scene: the arrows of every vector, dashed guides, the protractor and the track's handles.
import { DEGREE, rect, type Point, type Shape } from "./geometry.js";
import { TONES, mix, type Inks, type Tone } from "./palette.js";
import { dot, fill, line, ring, type Piece } from "./pieces.js";

// The approved drawings are on a canvas a little smaller than the app's, so notes are drawn this much of their design size.
const WEIGHT = .92;

// Told apart by shape as well as colour: a force is thick with a bar at its foot, a velocity slim with a swept head,
// a momentum a wide open shaft, a component dashed, a contact's normal open-headed.
export type ArrowKind = "force" | "velocity" | "momentum" | "component" | "normal";

const SHAPES = {
  force: { width: 5.5, head: 16, half: 9 },
  velocity: { width: 3.6, head: 16, half: 7 },
  momentum: { width: 9, head: 20, half: 12 },
  component: { width: 2.4, head: 11, half: 5 },
  normal: { width: 2.6, head: 12, half: 7 },
} as const;

// `size` is below 1 beside a body drawn small.
export function arrowPieces(start: Point, tip: Point, color: number, halo: number, kind: ArrowKind, size = 1): Piece[] {
  const length = Math.hypot(tip[0] - start[0], tip[1] - start[1]);

  if (length === 0) {
    return [];
  }

  const [cosine, sine] = [(tip[0] - start[0]) / length, (tip[1] - start[1]) / length];
  const at = (along: number, across: number): Point => [start[0] + along * cosine - across * sine, start[1] + along * sine + across * cosine];
  const scale = WEIGHT * (.55 + .45 * Math.min(1, size));
  const shape = SHAPES[kind];
  const width = scale * shape.width;
  const head = Math.min(scale * shape.head, length * .5);
  const half = Math.min(scale * shape.half, length * .35);

  if (kind === "normal") {
    const open = (tone: number, more: number) => [line([start, tip], tone, width + more), line([at(length - head, half), tip, at(length - head, -half)], tone, width + more)];
    return [...open(halo, 3.4 * scale), ...open(color, 0)];
  }

  const notch = kind === "velocity" ? head * .28 : 0;
  const neck = length - head + notch;
  const point: Shape = [tip, at(length - head, half), at(length - head + notch, 0), at(length - head, -half)];
  const shaft: Shape = [at(kind === "momentum" ? width / 2 : 0, 0), at(neck, 0)];
  const draw = (tone: number, more: number): Piece[] => [
    ...kind === "component" && more === 0 ? dashPieces(shaft, 5.5, 5, tone, width) : [line(shaft, tone, width + more, { flatEnds: kind !== "component" })],
    fill(point, tone),
    line(point, tone, 1.8 + more, { closed: true }),
    ...kind === "force" ? [line([at(0, -6 * scale), at(0, 6 * scale)], tone, 3.4 * scale + more)] : [],
  ];
  const open = kind === "momentum" && neck - 1 > width / 2 ? [line([at(width / 2, 0), at(neck - 1, 0)], mix(color, halo, .78), width * .45, { flatEnds: true })] : [];
  return [...draw(halo, 3.4 * scale), ...draw(color, 0), ...open];
}

// The small square that says two parts are at right angles.
export function rightAngle(corner: Point, along: number, up: number, color: number, halo: number): Piece[] {
  const [x, y] = corner;
  const mark: Shape = [[x - along * 12, y], [x - along * 12, y + up * 12], [x, y + up * 12]];
  return [line(mark, halo, 3.6), line(mark, color, 1.4)];
}

// Spin as an arc over the body, ending in a head; positive `turn` is clockwise on screen.
export function spinPieces(x: number, y: number, radius: number, turn: 1 | -1, color: number, halo: number, size = 1): { readonly pieces: Piece[]; readonly end: Point } {
  const scale = WEIGHT * (.55 + .45 * Math.min(1, size));
  const from = turn > 0 ? 210 : -30;
  const to = from + turn * 145;
  const arc: Point[] = Array.from({ length: 49 }, (_, index): Point => {
    const angle = (from + (to - from) * index / 48) * DEGREE;
    return [x + radius * Math.cos(angle), y + radius * Math.sin(angle)];
  });
  const angle = to * DEGREE;
  const end = arc[48] as Point;
  const head: Shape = [
    [end[0] + 13 * scale * Math.cos(angle + turn * Math.PI / 2), end[1] + 13 * scale * Math.sin(angle + turn * Math.PI / 2)],
    [end[0] + 6.5 * scale * Math.cos(angle), end[1] + 6.5 * scale * Math.sin(angle)],
    [end[0] - 6.5 * scale * Math.cos(angle), end[1] - 6.5 * scale * Math.sin(angle)],
  ];
  const draw = (tone: number, more: number) => [line(arc, tone, 3.6 * scale + more), fill(head, tone), line(head, tone, 1.8 + more, { closed: true })];
  return { pieces: [...draw(halo, 3.4 * scale), ...draw(color, 0)], end };
}

// The dashes along a line, each its own piece; the dash carries on round the corners.
export function dashPieces(points: Shape, dash: number, gap: number, color: number, width: number, alpha = 1): Piece[] {
  const pieces: Piece[] = [];
  let drawing = true;
  let left = dash;
  let run: Point[] = [];
  const close = () => {
    if (run.length > 1) {
      pieces.push(line(run, color, width, { alpha }));
    }
    run = [];
  };

  for (const [index, to] of points.entries()) {
    const from = points[index - 1];

    if (from === undefined) {
      run = [to];
      continue;
    }

    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);

    for (let done = 0; done < length;) {
      const step = Math.min(left, length - done);
      done += step;
      left -= step;
      const point: Point = [from[0] + (to[0] - from[0]) * done / length, from[1] + (to[1] - from[1]) * done / length];

      if (drawing) {
        run.push(point);
      }

      if (left <= 0) {
        if (drawing) {
          close();
        } else {
          run = [point];
        }
        drawing = !drawing;
        left = drawing ? dash : gap;
      }
    }
  }

  if (drawing) {
    close();
  }

  return pieces;
}

// Dashes on an unbroken halo, so they read over any backdrop.
export function guidePieces(points: Shape, color: number, halo: number, width: number, dash: number, gap: number, alpha = 1): Piece[] {
  return [line(points, halo, width + 3.4, { alpha }), ...dashPieces(points, dash, gap, color, width, alpha)];
}

// A faint half circle of marks round the pivot, the rest line dashed and the swept angle in colour. `at` gives the point at an angle from rest.
export function protractorPieces(at: (degrees: number, distance: number) => Point, radius: number, swept: number, inks: Inks): Piece[] {
  const arc = (from: number, to: number, distance: number): Point[] => {
    const steps = Math.max(1, Math.ceil(Math.abs(to - from) / 3));
    return Array.from({ length: steps + 1 }, (_, index) => at(from + (to - from) * index / steps, distance));
  };
  const marks = Array.from({ length: 19 }, (_, index) => {
    const angle = index * 10 - 90;
    const long = angle % 30 === 0;
    return line([at(angle, radius), at(angle, radius + (long ? 11 : 6))], inks.muted, long ? 2 : 1.4);
  });
  return [
    fill([at(0, 0), ...arc(0, swept, radius)], inks.path, { alpha: .2 }),
    line(arc(-90, 90, radius), inks.muted, 1.4),
    ...marks,
    ...dashPieces([at(0, 12), at(0, radius + 14)], 5, 5, inks.muted, 1.8),
    line(arc(0, swept, radius), inks.path, 4),
  ];
}

// Squares mark a track's ends and circles its corners; the picked one has an amber middle.
export function handlePieces(square: boolean, picked: boolean, inks: Inks): Piece[] {
  const middle = picked ? TONES.amber.rim : inks.halo;
  return square
    ? [fill(rect(0, 0, 13, 13, 3), inks.ink), fill(rect(0, 0, 7.5, 7.5, 1.5), middle)]
    : [dot(0, 0, 7, inks.ink), dot(0, 0, 4, middle)];
}

// The marks of what the ruler has caught: centre, corner, midpoint, surface or grid.
export function snapMarkPieces(x: number, y: number, kind: "centre" | "corner" | "midpoint" | "surface" | "grid", inks: Inks): Piece[] {
  if (kind === "centre") {
    return [ring(x, y, 10, inks.halo, 7), ring(x, y, 10, inks.ink, 3)];
  }

  const strokes: Shape[] = kind === "corner" ? [[[x - 9, y - 9], [x + 9, y - 9], [x + 9, y + 9], [x - 9, y + 9], [x - 9, y - 9]]]
    : kind === "midpoint" ? [[[x, y - 11], [x + 11, y + 8], [x - 11, y + 8], [x, y - 11]]]
    : kind === "surface" ? [[[x - 9, y - 9], [x + 9, y + 9]], [[x + 9, y - 9], [x - 9, y + 9]]]
    : [[[x - 11, y], [x + 11, y]], [[x, y - 11], [x, y + 11]]];
  return [...strokes.map((stroke) => line(stroke, inks.halo, 7)), ...strokes.map((stroke) => line(stroke, inks.ink, 3))];
}

// The tone of a body's colour: the palette's own when it is one, else one made the same way.
export function toneNear(color: number): Tone {
  const away = (other: number) => Math.hypot((color >> 16) - (other >> 16), (color >> 8 & 255) - (other >> 8 & 255), (color & 255) - (other & 255));
  const nearest = Object.values<Tone>(TONES).reduce((best, tone) => away(tone.rim) < away(best.rim) ? tone : best);
  return away(nearest.rim) < 40 ? nearest : { lit: mix(color, 0xffffff, .35), rim: color, side: mix(color, 0x3a2a5a, .35) };
}
