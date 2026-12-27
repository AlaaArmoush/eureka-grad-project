// What makes and shows fields: particles, charged balls, field regions and the marks of a field. Pixels around the object's centre, y down.
import type { ParticleKind } from "../field-objects.js";
import { chargeMarkReach } from "../field-art.js";
import { clamp, DEGREE, rect, type Point } from "./geometry.js";
import { dot, fill, line, ring, type Piece } from "./pieces.js";
import { mix, shadeOf, TONES, type Tone } from "./palette.js";

export function sign(x: number, y: number, reach: number, positive: boolean, color: number, width: number): Piece[] {
  const across = line([[x - reach, y], [x + reach, y]], color, width);
  return positive ? [across, line([[x, y - reach], [x, y + reach]], color, width)] : [across];
}

// Charges are shaded alike all round, because their field is the same all round.
const chargeDisc = (x: number, y: number, r: number, tone: Tone): Piece[] => [dot(x, y, r, shadeOf(tone)), dot(x, y, r - clamp(r * .1, 1, 5), tone.rim), ...(r < 7 ? [] : [dot(x, y, r * .66, mix(tone.rim, tone.lit, .3))])];

// A metal terminal: a collar with four studs, and a plate set into it for the sign.
function terminal(r: number, tone: Tone): Piece[] {
  const { rim, side, lit } = tone;
  return [dot(0, 0, r, side), dot(0, 0, r * .94, shadeOf(tone)), dot(0, 0, r * .8, rim), dot(0, 0, r * .62, mix(rim, side, .42)), dot(0, 0, r * .57, mix(rim, lit, .28)),
    ...[45, 135, 225, 315].map((a) => dot(r * .87 * Math.cos(a * DEGREE), r * .87 * Math.sin(a * DEGREE), r * .055, mix(rim, lit, .6)))];
}

const PIN_ANGLE = -52;

// A charged ball: more signs around it for more charge; a held one leaves room for its pin at the upper right.
export function chargedBall(radius: number, chargeCoulombs: number, tone: Tone, dark: boolean, held: boolean): Piece[] {
  const body = radius < 13 ? chargeDisc(0, 0, radius, tone) : terminal(radius, tone);

  if (radius < 7) {
    return body;
  }

  const positive = chargeCoulombs > 0;
  const reach = chargeMarkReach(radius);
  const [away, size] = [radius + reach, reach / 9];
  const wanted = Math.round(8 + 4 * Math.log10(Math.abs(chargeCoulombs) / 5e-6));
  const count = Math.max(4, Math.min(wanted, 24, Math.floor(2 * Math.PI * away / (16 * size))));
  const around = Array.from({ length: count }, (_, index) => held ? PIN_ANGLE + 40 + index * 280 / (count - 1) : index * 360 / count - 90)
    .flatMap((degrees) => sign(away * Math.cos(degrees * DEGREE), away * Math.sin(degrees * DEGREE), 3 * size, positive, dark ? tone.lit : tone.side, 1.9 * size)).map((piece) => ({ ...piece, alpha: Math.min(1, (radius - 6) / 4) }));
  return [...body, ...sign(0, 0, radius * .34, positive, 0xffffff, Math.max(Math.min(2.4, radius * .2), radius * .16)), ...around];
}

// The amber push pin of a ball held in place, its point on the ball's upper right.
export function holdingPin(radius: number, dark: boolean, halo: number): Piece[] {
  const [x, y] = [radius * .62, -radius * .62];
  const k = Math.min(radius * .2, 9) / 7 * 1.15;
  const { rim, side, lit } = TONES.amber;
  const [cosine, sine] = [Math.cos(.5), Math.sin(.5)];
  const at = ([u, v]: Point): Point => [x + (u * cosine - v * sine) * k, y + (u * sine + v * cosine) * k];
  const oval = (cy: number, rx: number, ry: number) => Array.from({ length: 28 }, (_, i): Point => at([rx * Math.cos(i * Math.PI / 14), cy + ry * Math.sin(i * Math.PI / 14)]));
  const neck = ([[-4.4, -15], [4.4, -15], [5.6, -27], [-5.6, -27]] as const).map(at);
  return [
    ...[oval(-14, 9.5, 3.6), oval(-28.6, 8.6, 3.4), neck].map((shape) => line(shape, halo, 3.2 * Math.min(1, k), { closed: true })),
    line([at([0, 0]), at([0, -13])], halo, 2.6 * k + 3 * Math.min(1, k)),
    line([at([0, 0]), at([0, -13])], dark ? 0xaab4ce : 0x6d768b, 2.6 * k),
    line([at([-.5, -2]), at([-.5, -13])], 0xe9edf5, k),
    fill(oval(-14, 9.5, 3.6), side), fill(oval(-15.4, 9.5, 3.6), rim), fill(neck, rim),
    fill(([[1.4, -15], [4.4, -15], [5.6, -27], [2, -27]] as const).map(at), mix(rim, side, .6)),
    fill(oval(-27, 8.6, 3.4), mix(rim, side, .6)), fill(oval(-28.6, 8.6, 3.4), lit),
  ];
}

export const PARTICLE_TONES: Readonly<Record<ParticleKind, Tone>> = { electron: TONES.blue, positron: TONES.red, proton: TONES.red, "alpha-particle": TONES.amber, ion: TONES.violet };

// How far each picture reaches at its drawn size, and that of its nucleus or core alone.
const PICTURE: Readonly<Record<ParticleKind, readonly [number, number]>> = { electron: [15, 9], positron: [15, 9], proton: [17.5, 12.5], "alpha-particle": [22, 18], ion: [18, 11] };

// `ringRadius` is missing at true size: then only the particle itself is drawn. `own` is a colour chosen for it.
export function particle(kind: ParticleKind, radius: number, ringRadius: number | undefined, dark: boolean, own?: Tone): Piece[] {
  const [whole, core] = PICTURE[kind];
  const s = ringRadius === undefined ? radius / core : ringRadius / whole;
  const tone = own ?? PARTICLE_TONES[kind];
  const up = ({ lit, rim }: Tone) => dark ? lit : rim;
  const orbit = (r: number, color: number): Piece[] => ringRadius === undefined ? [] : [ring(0, 0, r * s, color, 2 * s)];
  const at = (r: number, a: number): Point => [r * s * Math.cos(a * DEGREE), r * s * Math.sin(a * DEGREE)];
  const small = (r: number, a: number, size: number, of: Tone) => chargeDisc(...at(r, a), size * s, of);
  const signAt = (r: number, a: number, reach: number, positive: boolean, width: number) => sign(...at(r, a), reach * s, positive, 0xffffff, width * s);

  switch (kind) {
    case "electron":
    case "positron":
      return [
        ...(ringRadius === undefined ? [] : [dot(0, 0, 15 * s, up(tone), { alpha: .22 }), ring(0, 0, 15 * s, up(tone), 1.3 * s)]),
        ...chargeDisc(0, 0, 9 * s, tone), ...sign(0, 0, 4 * s, kind === "positron", 0xffffff, 2.5 * s),
      ];
    case "proton": {
      const red = own ?? TONES.red;
      return [
        ...orbit(17.5, up(tone)), dot(0, 0, 12.5 * s, shadeOf(red)), dot(0, 0, 11.3 * s, red.rim),
        ...[-90, 30, 150].flatMap((a) => [dot(...at(5, a), 4.9 * s, shadeOf(red)), dot(...at(5, a), 4.2 * s, mix(red.rim, red.lit, .5))]),
        ...sign(0, 0, 5.6 * s, true, 0xffffff, 3 * s),
      ];
    }
    case "alpha-particle":
      return [...orbit(22, up(tone)), ...[-60, 120].flatMap((a) => small(9.6, a, 8.4, TONES.stone)), ...[210, 30].flatMap((a) => [...small(9.6, a, 8.4, TONES.red), ...signAt(9.6, a, 3.8, true, 2.3)])];
    case "ion": {
      // Three protons but only two electrons, with the dashed gap of the one it lost where there is room to read it.
      const nucleus = [...[-30, 90, 210].flatMap((a) => small(6.4, a, 4.6, TONES.stone)), ...[-90, 30, 150].flatMap((a) => [...small(6, a, 5.2, TONES.red), ...signAt(6, a, 2.5, true, 1.6)])];

      if (ringRadius === undefined) {
        return nucleus;
      }

      const [gx, gy] = at(18, -50);
      const dashes = Array.from({ length: s < 1.3 ? 0 : 6 }, (_, i) => line(Array.from({ length: 4 }, (__, j): Point => {
        const a = (i * 60 + j * 12) * DEGREE;
        return [gx + 3.6 * s * Math.cos(a), gy + 3.6 * s * Math.sin(a)];
      }), up(TONES.blue), 1.3 * s, { flatEnds: true }));
      return [line(Array.from({ length: 41 }, (_, i) => at(18, -30 + 260 * i / 40)), up(tone), 2 * s), ...nucleus, ...dashes,
        ...[70, 190].flatMap((a) => [...small(18, a, 4, TONES.blue), ...signAt(18, a, 1.8, false, 1.2)])];
    }
  }
}

// The field's direction, as a slim needle pointing right: wide at the head, pointed at the tail, on a thin halo.
export function needle(x: number, y: number, angle: number, half: number, color: number, halo: number): Piece[] {
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const at = (u: number, v: number): Point => [x + u * c - v * s, y + u * s + v * c];
  const wide = Math.max(4.4, half * .44);
  const thin = Math.max(1.15, half * .12);
  const shape = [at(half, 0), at(half * .02, wide), at(half * .22, thin), at(-half, thin * .55), at(-half, -thin * .55), at(half * .22, -thin), at(half * .02, -wide)];
  return [line(shape, halo, 2.6, { closed: true }), fill(shape, color)];
}

export interface Sides {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

const boxShape = ({ left, right, top, bottom }: Sides) => rect((left + right) / 2, (top + bottom) / 2, right - left, bottom - top);

// Places `first + i * step` for i below `count` that lie in the part shown.
function shownPlaces(first: number, step: number, count: number, from: number, to: number): number[] {
  const low = step === 0 ? 0 : Math.max(0, Math.ceil((from - first) / step));
  const high = step === 0 ? count - 1 : Math.min(count - 1, Math.floor((to - first) / step));
  return Array.from({ length: Math.max(0, high - low + 1) }, (_, index) => first + (low + index) * step);
}

// The bound that keeps the number of marks in a region many screens wide to about a thousand.
const roomyEnough = (width: number, height: number) => Math.sqrt(Math.min(width * height, 2.5e7) / 1000);

// Places evenly over the whole region, as far from its left and right as from its top and bottom; only those in the part shown.
function lattice(edges: Sides, part: Sides, spacing: number, fewest = 1): { readonly xs: number[]; readonly ys: number[]; readonly margin: number } {
  const [width, height] = [edges.right - edges.left, edges.bottom - edges.top];
  const [columns, rows] = [width, height].map((side) => Math.max(fewest, Math.round(side / spacing))) as [number, number];
  const margin = Math.min(width / columns, height / rows) / 2;
  const along = (from: number, side: number, count: number, low: number, high: number) =>
    count === 1 ? [from + side / 2] : shownPlaces(from + margin, (side - 2 * margin) / (count - 1), count, low - 10, high + 10);
  return { xs: along(edges.left, width, columns, part.left, part.right), ys: along(edges.top, height, rows, part.top, part.bottom), margin };
}

// A field into the page is a cross, the feathers of an arrow; out of it the point, a dot in a ring.
function fieldMark(x: number, y: number, out: boolean, color: number, scale: number): Piece[] {
  const reach = 4.2 * scale;

  if (out) {
    return [ring(x, y, reach + .8 * scale, color, 1.4 * scale), dot(x, y, 2.1 * scale, color)];
  }

  return [line([[x - reach, y - reach], [x + reach, y + reach]], color, 2 * scale), line([[x + reach, y - reach], [x - reach, y + reach]], color, 2 * scale)];
}

// The tint of a region and its fine edge.
function ground(part: Sides, tint: number, alpha: number, edge: number): Piece[] {
  const shape = boxShape(part);
  return [fill(shape, tint, { alpha }), line(shape, edge, 4, { closed: true, alpha: .14 }), line(shape, edge, 1.2, { closed: true, alpha: .55 })];
}

// Marks evenly over the whole region. `way` is 1 out of the page, -1 into it.
// `over` draws the marks alone, on a region that already shows its electric field.
export function magneticRegion(edges: Sides, part: Sides, way: number, dark: boolean, color: number, over = false): Piece[] {
  const [width, height] = [edges.right - edges.left, edges.bottom - edges.top];
  const pieces = over ? [] : ground(part, dark ? 0x55488c : 0xdfd3fa, dark ? .34 : .44, color);
  const small = Math.min(width, height);

  if (small < 8) {
    return pieces;
  }

  const spacing = Math.max(clamp(Math.sqrt(width * height) / 9, 24, 46), roomyEnough(width, height));
  const { xs, ys } = lattice(edges, part, spacing);
  // Bigger with the room between them, smaller in a small region.
  const scale = small < 28 ? small / 28 : clamp(spacing / 28, 1, 1.45);

  for (const x of xs) {
    for (const y of ys) {
      pieces.push(...fieldMark(x, y, way > 0, color, scale));
    }
  }

  return pieces;
}

// The colour of the field lines and of the tint under them.
export const electricLook = (dark: boolean) => dark ? { mark: 0x7fd3e2, tint: 0x0c8a94, alpha: .3 } : { mark: 0x0a5c6e, tint: 0xa9e2df, alpha: .48 };

interface FieldLine {
  // From where the line enters the region to where it leaves, as distances along the field from the middle of the region.
  readonly start: number;
  readonly end: number;
  // The stretch of it that is shown.
  readonly from: number;
  readonly to: number;
  at(t: number, side?: number): Point;
}

// Straight field lines evenly spaced across the region.
function fieldLines(edges: Sides, part: Sides, [u, v]: Point, spacing: number): FieldLine[] {
  const [width, height] = [edges.right - edges.left, edges.bottom - edges.top];
  const [x, y] = [edges.left + width / 2, edges.top + height / 2];
  const across = Math.abs(v) * width + Math.abs(u) * height;
  const count = Math.max(1, Math.round(across / Math.max(spacing, roomyEnough(width, height))));
  const step = across / count;
  // The stretch of the line through `offset` that lies in a box.
  const chord = (offset: number, box: Sides): readonly [number, number] => {
    const [px, py] = [x - v * offset, y + u * offset];
    let [from, to] = [-Infinity, Infinity];

    for (const [at, along, low, high] of [[px, u, box.left, box.right], [py, v, box.top, box.bottom]] as const) {
      if (Math.abs(along) > 1e-9) {
        const ends = [(low - at) / along, (high - at) / along];
        [from, to] = [Math.max(from, Math.min(...ends)), Math.min(to, Math.max(...ends))];
      } else if (at < low || at > high) {
        return [0, 0];
      }
    }

    return [from, to];
  };
  const projected = [[part.left, part.top], [part.right, part.top], [part.left, part.bottom], [part.right, part.bottom]].map(([px = 0, py = 0]) => u * (py - y) - v * (px - x));
  return shownPlaces(step / 2 - across / 2, step, count, Math.min(...projected), Math.max(...projected)).flatMap((offset) => {
    const [start, end] = chord(offset, edges);
    const [from, to] = chord(offset, part);
    const at = (t: number, side = 0): Point => [x - v * (offset + side) + u * t, y + u * (offset + side) + v * t];
    return to - from < 1 || end - start < Math.min(14, step / 2) ? [] : [{ start, end, from, to, at }];
  });
}

// An arrowhead on a line, its tip `size` past `t`.
const headShape = ({ at }: FieldLine, t: number, size: number): Point[] => [at(t + size), at(t - size, size), at(t - size * .5), at(t - size, -size)];

// Whole lines from plate to plate, each with two or three arrowheads evenly along it.
function linedField(edges: Sides, part: Sides, along: Point, color: number): Piece[] {
  const small = Math.min(edges.right - edges.left, edges.bottom - edges.top);
  const width = clamp(small * .03, Math.min(1.8, small * .06), 2.6);
  const size = Math.min(small * .1, clamp(small * .08, 4.5, 8));
  const inside = ([x, y]: Point) => x >= edges.left - 1 && x <= edges.right + 1 && y >= edges.top - 1 && y <= edges.bottom + 1;
  return fieldLines(edges, part, along, clamp(small / 4, 18, 40)).flatMap((field) => {
    const { start, end, from, to } = field;
    const long = end - start;
    const count = long < 6 * size ? 1 : long < 190 ? 2 : Math.max(3, Math.round(long / 130));
    return [line([field.at(from), field.at(to)], color, width, { flatEnds: true }),
      ...shownPlaces(start + long / (count + 1), long / (count + 1), count, from, to).map((t) => headShape(field, t, size)).filter((head) => head.every(inside)).map((head) => fill(head, color))];
  });
}

// The sides the field crosses squarely enough to carry a plate: plus where it comes in, minus where it goes out.
const plated = ([u, v]: Point) => ([[-1, 0], [1, 0], [0, -1], [0, 1]] as const).map(([outX, outY]) => ({ outX, outY, across: outX * u + outY * v })).filter(({ across }) => Math.abs(across) >= .25);

const plateThickness = (edges: Sides) => Math.min(11, Math.min(edges.right - edges.left, edges.bottom - edges.top) * .12);

// The region with its plates, for the selection outline and the pointer.
export function rimOf(edges: Sides, drawn: Sides, along: Point, gap = 0): Sides {
  const sides = plated(along);
  const more = (x: number, y: number) => sides.some(({ outX, outY }) => outX === x && outY === y) ? plateThickness(edges) + gap : 0;
  return { left: drawn.left - more(-1, 0), right: drawn.right + more(1, 0), top: drawn.top - more(0, -1), bottom: drawn.bottom + more(0, 1) };
}

// Slim charged plates flush against the sides that have them, with their signs.
function plates(edges: Sides, part: Sides, along: Point, dark: boolean): Piece[] {
  const thick = plateThickness(edges);
  const sides = plated(along);
  const has = (x: number, y: number, positive: boolean) => sides.some(({ outX, outY, across }) => outX === x && outY === y && across < 0 === positive);
  return sides.flatMap(({ outX, outY, across }) => {
    const positive = across < 0;
    const color = positive ? (dark ? 0xe8546c : 0xd23b56) : dark ? 0x4f8ae6 : 0x2f69c4;
    const level = outX === 0;
    const [from, to] = level ? [edges.left, edges.right] : [edges.top, edges.bottom];
    const [low, high] = level ? [part.left, part.right] : [part.top, part.bottom];
    // Longer over a corner it shares with another plate.
    const start = Math.max(low, from) - (low <= from && has(level ? -1 : 0, level ? 0 : -1, positive) ? thick : 0);
    const end = Math.min(high, to) + (high >= to && has(level ? 1 : 0, level ? 0 : 1, positive) ? thick : 0);
    const side = level ? (outY < 0 ? edges.top : edges.bottom) : (outX < 0 ? edges.left : edges.right);
    const out = level ? outY : outX;
    const at = (a: number, away: number): Point => level ? [a, side + out * away] : [side + out * away, a];
    const count = Math.max(1, Math.round((to - from) * Math.abs(across) / 24));
    const step = (to - from) / count;
    return [fill([at(start, 0), at(end, 0), at(end, thick), at(start, thick)], color),
      ...shownPlaces(from + step / 2, step, count, low, high).flatMap((a) => sign(...at(a, thick / 2), thick * .34, positive, 0xffffff, Math.min(2.2, thick * .22)))];
  });
}

// Two charged plates and the field from the plus one to the minus one. `along` is the field's direction on screen.
export function electricRegion(edges: Sides, part: Sides, along: Point, dark: boolean): Piece[] {
  const { mark, tint, alpha } = electricLook(dark);
  return [...ground(part, tint, alpha, mark), ...linedField(edges, part, along, mark), ...plates(edges, part, along, dark)];
}
