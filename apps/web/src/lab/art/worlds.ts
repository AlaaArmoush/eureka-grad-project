// Planets and the satellite, in pixels around the object's centre, y down. A world's night side is at its lower right.
import { BANDS, CASPIAN, CRATERS, EARTH_FOREST, EARTH_LAND, EARTH_SAND, SATELLITE_SPAN, STORM } from "../field-art.js";
import type { BallPigment } from "../materials.js";
import { circle, clamp, clip, DEGREE, shift, type Point } from "./geometry.js";
import { dot, fill, line, type Piece } from "./pieces.js";
import { mix, TONES, type Tone } from "./palette.js";

// Enough corners that a world far larger than the canvas still looks round.
const corners = (radius: number) => Math.round(clamp(Math.PI * Math.sqrt(radius), 72, 1200));

// What a disc keeps of itself outside a copy moved towards the upper left: the night side.
function night(radius: number): Point[] {
  const [dx, dy] = [-.26 * radius, -.1 * radius];
  const half = Math.hypot(dx, dy) / (2 * radius);
  const facing = Math.atan2(-dy, -dx);
  const count = corners(radius);
  const arc = (x: number, y: number, spread: number) => Array.from({ length: count + 1 }, (_, i): Point => {
    const a = facing - spread + 2 * spread * i / count;
    return [x + radius * Math.cos(a), y + radius * Math.sin(a)];
  });
  return [...arc(0, 0, Math.acos(-half)), ...arc(dx, dy, Math.acos(half)).reverse()];
}

export type WorldKind = "earth" | "rocky" | "gas";

// Earth, or another world in `pigment`. `air` fades the glow around it as the view comes down to the ground.
export function planet(kind: WorldKind, radius: number, pigment: BallPigment, air = 1): Piece[] {
  const scaled = (points: readonly { readonly x: number; readonly y: number }[]) => points.map(({ x, y }): Point => [x * radius, y * radius]);
  const earth = kind === "earth";
  const sea = earth ? 0x5fb4dc : pigment.fill;
  const glow = earth ? 0x7fcbe8 : pigment.light;
  const count = corners(radius);
  const edge = () => circle(0, 0, radius, count);
  const surface: Piece[] = earth ? [
    ...EARTH_LAND.map((points) => fill(scaled(points), 0x7cc98a)),
    ...EARTH_FOREST.map((points) => fill(scaled(points), 0x4aa37c)),
    ...EARTH_SAND.map((points) => fill(scaled(points), 0xfbd694)),
    fill(scaled(CASPIAN), sea),
    // The ice at both poles.
    ...([[.276, -.961, 1.86], [-.276, .961, 1.89]] as const).map(([u, v, k]) => fill(clip(edge(), circle(u * k * radius, v * k * radius, radius, count)), 0xfdfcf6)),
  ] : kind === "rocky" ? CRATERS.flatMap(({ rim, floor }) => [fill(scaled(floor), mix(pigment.fill, pigment.shade, .55)), fill(clip(scaled(rim), shift(scaled(rim), [0, radius * .05])), mix(pigment.fill, pigment.shade, .3))]) : [
    ...BANDS.map(({ points, tone }, i) => fill(scaled(points), tone === "light" ? pigment.light : mix(pigment.fill, pigment.shade, i % 4 === 0 ? .18 : .32))),
    fill(scaled(STORM[0] ?? []), mix(pigment.fill, pigment.shade, .55)),
    fill(scaled(STORM[1] ?? []), mix(pigment.fill, pigment.light, .25)),
  ];
  return [
    dot(0, 0, radius * 1.09, glow, { alpha: .22 * air }),
    dot(0, 0, radius * 1.045, glow, { alpha: .4 * air }),
    dot(0, 0, radius, sea),
    ...surface,
    fill(night(radius), earth ? 0x28286e : mix(pigment.shade, 0x28286e, .35), { alpha: .34 }),
  ];
}

// `radius` is half the span, wings included. `body` is the colour of the foil-wrapped box.
export function satellite(radius: number, body: Tone, lens: number): Piece[] {
  const unit = radius / SATELLITE_SPAN;

  if (radius < 3) {
    return [dot(0, 0, Math.min(radius, 1.8), body.lit)];
  }

  const [c, s] = [Math.cos(-20 * DEGREE), Math.sin(-20 * DEGREE)];
  const at = ([u, v]: Point): Point => [(u * c - v * s) * unit, (u * s + v * c) * unit];
  const poly = (points: readonly Point[], color: number) => fill(points.map(at), color);
  const box = (l: number, t: number, r: number, b: number, color: number) => poly([[l, t], [r, t], [r, b], [l, b]], color);
  const { blue, stone, red } = TONES;

  // Too small for its parts: the box between its two wings, thick enough to be seen.
  if (radius < 12) {
    const half = Math.max(.62, 1 / unit);
    return [line([at([-1.2, 0]), at([1.2, 0])], stone.side, unit * .3), box(-3.2, -half, -1.1, half, blue.lit), box(1.1, -half, 3.2, half, blue.lit), box(-.85, -1.4 * half, .85, 1.4 * half, body.rim)];
  }

  const wing = (from: number, to: number): Piece[] => [box(from, -.62, to, .62, blue.side), ...[0, 1, 2].flatMap((i) => {
    const width = (to - from) / 3;
    const left = from + i * width + .06;
    return [box(left, -.54, left + width - .12, -.03, blue.lit), box(left, .05, left + width - .12, .54, blue.rim)];
  })];
  const bowl = Array.from({ length: 17 }, (_, i): Point => [(i / 8 - 1) * .78, -1.42 + .42 * (1 - (i / 8 - 1) ** 2)]);
  const lensAt = at([0, -.02]);
  return [
    line([at([-1.2, 0]), at([1.2, 0])], stone.side, unit * .17),
    ...wing(-3.2, -1.08), ...wing(1.08, 3.2),
    line([at([0, -.7]), at([0, -1.1])], stone.side, unit * .2),
    poly([[-.2, .8], [.2, .8], [.32, 1.08], [-.32, 1.08]], stone.side),
    box(-.72, -.82, .72, .82, body.rim), box(-.72, -.82, .72, -.56, body.lit), box(-.72, .5, .72, .82, body.side),
    dot(...lensAt, unit * .27, lens), dot(...lensAt, unit * .13, 0xbfe9ff),
    line([at([0, -1.05]), at([0, -1.72])], stone.side, unit * .08),
    poly(bowl, stone.lit), poly([bowl[0] as Point, ...bowl.slice(8)], stone.rim),
    line([at(bowl[0] as Point), at(bowl[16] as Point)], stone.side, unit * .1),
    dot(...at([0, -1.76]), unit * .13, red.rim),
  ];
}

export interface Ground {
  // The strip one stands on: its lit top, its face and its lower edge, then the soil and its deeper layers.
  readonly top: number;
  readonly face: number;
  readonly low: number;
  readonly soil: number;
  readonly deep: number;
}

export const EARTH_GROUND: Ground = { top: TONES.green.lit, face: TONES.green.rim, low: TONES.green.side, soil: 0xe3d0b0, deep: 0xd8c19c };

export function otherGround({ fill: color, light, shade }: BallPigment): Ground {
  const soil = mix(color, 0xf3e4d0, .6);
  return { top: light, face: color, low: mix(color, shade, .55), soil, deep: mix(soil, color, .3) };
}
