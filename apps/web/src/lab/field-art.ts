// The drawings of planets, satellites, particles and charge marks as plain shapes in pixels around the object's centre, y down.
// The canvas paints them with Pixi and the Curriculum picture as SVG, so both show the same object.
import type { Vector2 } from "@eureka/contracts";
import { ELEMENTARY_CHARGE_COULOMBS, PARTICLES, type ParticleKind } from "./field-objects.js";
import type { BallPigment } from "./materials.js";

// Light and shade that fade out inside the shape they fill.
export type WashKind = "spot" | "lowerRight" | "down" | "halo" | "cloud";

// Each fades from one place of the shape's own square to another, or outwards from its middle, through these [offset, opacity] stops.
export const WASHES: Readonly<Record<WashKind, { readonly line?: readonly [number, number, number, number]; readonly stops: readonly (readonly [number, number])[] }>> = {
  spot: { stops: [[0, 1], [.5, 1], [1, 0]] },
  lowerRight: { line: [.15, .15, .85, .85], stops: [[0, 0], [.4, 0], [1, 1]] },
  down: { line: [0, 0, 0, 1], stops: [[0, 1], [1, 0]] },
  halo: { stops: [[0, 1], [.9, 1], [.94, .5], [1, 0]] },
  cloud: { stops: [[0, 1], [.5, .9], [1, 0]] },
};

export interface ArtPiece {
  readonly shape: { readonly kind: "circle"; readonly x: number; readonly y: number; readonly radius: number } | { readonly kind: "line"; readonly points: readonly Vector2[]; readonly closed: boolean };
  readonly fill?: number;
  readonly wash?: WashKind;
  readonly alpha?: number;
  readonly stroke?: number;
  readonly width?: number;
}

type Style = Omit<ArtPiece, "shape">;
type Pair = readonly [number, number];

const circle = (x: number, y: number, radius: number, style: Style): ArtPiece => ({ shape: { kind: "circle", x, y, radius }, ...style });
const line = (points: readonly Vector2[], closed: boolean, style: Style): ArtPiece => ({ shape: { kind: "line", points, closed }, ...style });

// A closed curve through every point.
function smooth(points: readonly Pair[], steps = 4): Pair[] {
  const at = (index: number): Pair => points[(index + points.length) % points.length] ?? [0, 0];
  return points.flatMap((_, index) => Array.from({ length: steps }, (__, step): Pair => {
    const t = step / steps;
    const [a, b, c, d] = [at(index - 1), at(index), at(index + 1), at(index + 2)];
    const through = (axis: 0 | 1) => b[axis] + t / 2 * (c[axis] - a[axis] + t * (2 * a[axis] - 5 * b[axis] + 4 * c[axis] - d[axis] + t * (3 * (b[axis] - c[axis]) + d[axis] - a[axis])));
    return [through(0), through(1)];
  }));
}

const DEGREE = Math.PI / 180;
// The place on Earth facing the viewer, and how far the axis leans to the right.
const FACING = { longitude: 14, latitude: 5, lean: 16 * DEGREE };

// Longitude and latitude to a point of the unit disc; what is behind the edge moves onto it.
function onGlobe([longitude, latitude]: Pair): Vector2 {
  const across = (longitude - FACING.longitude) * DEGREE;
  const up = latitude * DEGREE;
  const facing = FACING.latitude * DEGREE;
  const x = Math.cos(up) * Math.sin(across);
  const y = Math.cos(facing) * Math.sin(up) - Math.sin(facing) * Math.cos(up) * Math.cos(across);
  const depth = Math.sin(facing) * Math.sin(up) + Math.cos(facing) * Math.cos(up) * Math.cos(across);
  const size = depth < 0 ? Math.hypot(x, y) || 1 : 1;
  const [cosine, sine] = [Math.cos(FACING.lean) / size, Math.sin(FACING.lean) / size];
  return { x: x * cosine + y * sine, y: x * sine - y * cosine };
}

const land = (...points: readonly Pair[]): Vector2[] => smooth(points).map(onGlobe);
const ring = (latitudes: readonly number[]): Vector2[] => land(...latitudes.map((latitude, index): Pair => [index * 360 / latitudes.length, latitude]));

export const EARTH_LAND = [
  // Africa and Madagascar.
  land([-6, 35.5], [3, 37], [10, 37], [11, 33.5], [19, 30.5], [23, 32.5], [32, 31], [34, 27.5], [37, 21], [39.5, 15], [43, 11.5], [51, 12], [48, 5], [42, -2], [39, -7], [40.5, -15], [35, -20], [35, -24], [32, -28], [27, -34], [19, -35], [17, -30], [12, -17], [13, -8], [9, -1], [9, 4], [5, 6], [-4, 5], [-8, 4.5], [-13, 9], [-17, 14.5], [-17, 21], [-13, 28], [-9.5, 31.5]),
  land([49, -12], [50.5, -16], [47, -25], [44, -24], [44, -17]),
  // Europe and Asia with Arabia and India.
  land([-9, 37], [-9, 43], [-2, 43.5], [-1, 46], [-4.5, 48.5], [2, 51], [5, 53], [8.5, 54], [8, 57], [10.5, 57.5], [11, 54], [19, 54.5], [21, 57], [24, 59], [29, 60], [22, 60.5], [25, 65], [22, 66], [17, 61], [18.5, 59.5], [16, 56], [13, 55.5], [11, 59], [5.5, 58.5], [5, 62], [14, 68], [25, 71], [40, 67], [45, 68], [60, 69], [70, 73], [80, 73], [105, 77], [130, 71], [160, 70], [178, 68], [160, 60], [140, 55], [135, 43], [127, 38], [121, 30], [109, 20], [107, 10], [103, 2], [100, 8], [98, 16], [92, 22], [87, 21], [80, 15], [80, 10], [77, 8], [73, 18], [70, 21], [67, 25], [57, 26.5], [50, 30], [48, 30], [51, 25], [55, 25], [59, 22], [55, 17], [44, 12.5], [42, 16], [39, 21], [35, 28], [34.5, 31.5], [36, 36], [30, 36.5], [27, 37], [26, 40], [30, 41], [40, 41], [41, 43], [37, 45], [38, 47], [33, 46], [30, 46], [28, 42], [23, 40.5], [24, 38], [22, 36.5], [20, 40], [19, 42], [13.5, 45.5], [13, 43.5], [18, 40], [16, 38], [10, 44], [3, 43], [0, 39], [-2, 37], [-5, 36]),
  // Britain, Ireland and Iceland.
  land([-5, 50], [1, 51], [0, 53.5], [-2, 56], [-2, 57.5], [-5, 58.5], [-6, 56], [-3, 54], [-5, 52]),
  land([-10, 52], [-6, 52], [-6, 55], [-9, 54]),
  land([-24, 65.5], [-20, 63.5], [-14, 65], [-16, 66.5], [-22, 66.3]),
  // South America.
  land([-50, 0], [-44, -2.5], [-35, -6], [-35, -9], [-39, -14], [-41, -22], [-48, -26], [-53, -34], [-58, -38], [-65, -42], [-69, -52], [-75, -50], [-71, -30], [-70, -18], [-81, -5], [-77, 8], [-72, 12], [-62, 10], [-52, 5]),
];
export const EARTH_SAND = [
  land([-15, 26], [-8, 30], [0, 33], [10, 31.5], [20, 29], [30, 29.5], [34, 24], [36, 18], [28, 15], [15, 15], [5, 17], [-6, 16], [-15, 18]),
  land([37, 29], [45, 29], [50, 24], [56, 21], [50, 16.5], [45, 14.5], [41, 20]),
  land([51, 34], [60, 39], [74, 43], [68, 33], [61, 28]),
  land([15, -20], [22, -20], [23, -27], [18, -29]),
];
export const EARTH_FOREST = [
  land([10, 4], [18, 6], [28, 4], [30, -3], [22, -8], [13, -5]),
  land([-52, 1], [-46, -4], [-50, -12], [-62, -14], [-72, -8], [-68, 3]),
  land([30, 57], [45, 62], [70, 64], [90, 62], [75, 57], [50, 54]),
];
export const CASPIAN = land([50, 45.5], [53, 46], [52, 41], [54, 37], [50, 37.5], [49.5, 41], [47.5, 44]);
const EARTH_ICE = [
  land([-45, 60], [-53, 66], [-55, 70], [-68, 76], [-60, 82], [-30, 83.5], [-18, 80], [-20, 74], [-24, 70], [-38, 65.5]),
  ring([78, 76, 79, 77, 80, 77, 78, 75, 79, 77, 80, 76]),
  ring([-67, -65, -69, -65, -67, -64, -68, -66, -71, -74, -72, -68]),
];

// Drifting clouds, flat below and puffy above: where each begins, how long and how high it is in degrees, and its puffs.
const EARTH_CLOUDS = ([
  [-50, 39, 42, 7, 4], [-32, 31, 24, 4, 3], [-40, 5, 36, 6, 4], [-22, -11, 24, 4, 3], [-38, -35, 48, 7, 4], [0, -46, 36, 5, 4], [50, -11, 26, 5, 3], [28, 51, 28, 5, 3],
] as const).map(([longitude, latitude, length, height, puffs]) => {
  const steps = Array.from({ length: puffs * 10 + 1 }, (_, index) => index / (puffs * 10));
  const above = steps.map((t): Pair => [longitude + length * t, latitude + height * Math.max(0, Math.sin(Math.PI * t)) ** .7 * (.62 + .38 * Math.abs(Math.sin(Math.PI * puffs * t)) ** .6)]);
  const below = steps.map((t): Pair => [longitude + length * t, latitude - height * .3 * Math.sin(Math.PI * t)]);
  return [...above, ...below.reverse()].map(onGlobe);
});

const BAND_LATITUDES: readonly (readonly [number, number, "light" | "shade", number])[] = [[66, 90, "shade", .2], [36, 50, "light", .5], [14, 26, "shade", .26], [-6, 7, "light", .55], [-27, -15, "shade", .3], [-50, -40, "light", .35], [-90, -64, "shade", .22]];
export const BANDS = BAND_LATITUDES.map(([low, high, tone, alpha], band) => {
  const longitudes = Array.from({ length: 31 }, (_, index) => FACING.longitude - 90 + index * 6);
  const edge = (latitude: number, phase: number) => longitudes.map((longitude): Pair => [longitude, Math.max(-90, Math.min(90, latitude + 1.5 * Math.sin(longitude / 13 + phase)))]);
  return { points: [...edge(high, band), ...edge(low, band * 2 + 1).reverse()].map(onGlobe), tone, alpha };
});

const around = (longitude: number, latitude: number, size: number, stretch = 1): Vector2[] => Array.from({ length: 28 }, (_, index) => {
  const angle = index * Math.PI / 14;
  const wobble = size * (1 + .06 * Math.sin(3 * angle + longitude));
  return onGlobe([longitude + stretch * wobble * Math.cos(angle) / Math.cos(latitude * DEGREE), latitude + wobble * Math.sin(angle)]);
});
export const STORM = [around(38, -21, 8, 1.7), around(38, -21, 4.6, 1.7)];
export const CRATERS = ([[-22, 34, 13], [30, 12, 17], [-34, -12, 9], [2, -30, 12], [52, -26, 9], [8, 52, 7], [-2, 6, 6], [58, 38, 8], [-52, 14, 6], [-26, -46, 7], [30, -52, 6], [18, 33, 4], [-12, -8, 3.5], [36, -14, 3.5]] as const)
  .map(([longitude, latitude, size]) => ({ rim: around(longitude, latitude, size), floor: around(longitude + size * .12, latitude - size * .12, size * .8) }));

const scaled = (points: readonly Vector2[], size: number): Vector2[] => points.map(({ x, y }) => ({ x: x * size, y: y * size }));

// The light and shade of every ball: brighter at the upper left, darker at the lower right.
function roundLight(x: number, y: number, radius: number, light: number, shade: number, strength: number): ArtPiece[] {
  return [circle(x, y, radius, { fill: shade, wash: "lowerRight", alpha: .5 * strength }), circle(x - radius * .18, y - radius * .2, radius * .74, { fill: light, wash: "spot", alpha: .7 * strength })];
}

function ball(x: number, y: number, radius: number, { fill, light, shade, edge }: BallPigment, width: number): ArtPiece[] {
  return [circle(x, y, radius, { fill }), ...roundLight(x, y, radius, light, shade, 1), circle(x, y, radius, { stroke: edge, width })];
}

// Rust, sand and grey worlds are rock with craters; the others are banded gas.
export function isRocky(color: number): boolean {
  const [red, green, blue] = [color >> 16 & 255, color >> 8 & 255, color & 255];
  return Math.max(red, green, blue) - Math.min(red, green, blue) < 50 || (red > green && green > blue && green < .72 * red);
}

// Earth, or another world in `pigment`. `air` fades the glow around it as the view comes down to the ground.
export function planetArt(radius: number, pigment: BallPigment, isEarth: boolean, air = 1): ArtPiece[] {
  const fine = Math.min(1.1, .35 + radius / 200);
  const area = (points: readonly Vector2[], style: Style) => line(scaled(points, radius), true, style);
  const halo = circle(0, 0, radius * 1.07, { fill: isEarth ? 0x6fc0ea : pigment.light, wash: "halo", alpha: .8 * air });

  if (!isEarth) {
    const surface = isRocky(pigment.fill)
      ? CRATERS.flatMap(({ rim, floor }) => [area(rim, { fill: pigment.light, alpha: .5 }), area(floor, { fill: pigment.shade, alpha: .34 }), area(rim, { stroke: pigment.edge, width: fine * .8, alpha: .45 })])
      : [...BANDS.map(({ points, tone, alpha }) => area(points, { fill: pigment[tone], alpha })), area(STORM[0] ?? [], { fill: pigment.light, alpha: .75, stroke: pigment.edge, width: fine * .8 }), area(STORM[1] ?? [], { fill: pigment.shade, alpha: .3 })];
    return [halo, circle(0, 0, radius, { fill: pigment.fill }), ...surface, ...roundLight(0, 0, radius, pigment.light, pigment.shade, .72), circle(0, 0, radius, { stroke: pigment.edge, width: 1.3 })];
  }

  return [
    halo,
    circle(0, 0, radius, { fill: pigment.fill }),
    // Shallow water around the coasts.
    ...EARTH_LAND.map((points) => area(points, { stroke: 0xa5dcec, width: Math.max(1, Math.min(7, radius * .03)), alpha: .45 })),
    ...EARTH_LAND.map((points) => area(points, { fill: 0x74bd74 })),
    ...EARTH_FOREST.map((points) => area(points, { fill: 0x3f9a5f, alpha: .6 })),
    ...EARTH_SAND.map((points) => area(points, { fill: 0xf0cf86, alpha: .92 })),
    area(CASPIAN, { fill: pigment.fill }),
    ...EARTH_LAND.map((points) => area(points, { stroke: 0x2f7a4f, width: fine, alpha: .8 })),
    ...EARTH_ICE.map((points) => area(points, { fill: 0xfbfdfb })),
    ...EARTH_CLOUDS.map((points) => area(points, { fill: 0xffffff, alpha: .8 })),
    ...roundLight(0, 0, radius, 0xeaf7ff, 0x0f2c52, 1).map((piece) => piece.wash === "spot" ? { ...piece, alpha: .36 } : piece),
    circle(0, 0, radius, { stroke: pigment.edge, width: 1.3 }),
  ];
}

// Half the span of a satellite's wings, in radii of the ball it collides as.
export const SATELLITE_SPAN = 3.2;
const SATELLITE_LEAN = -20 * DEGREE;

// `radius` is half the span. The body's own ball fits around the foil-wrapped box in the middle.
export function satelliteArt(radius: number, pigment: BallPigment): ArtPiece[] {
  const unit = radius / SATELLITE_SPAN;
  const [cosine, sine] = [Math.cos(SATELLITE_LEAN) * unit, Math.sin(SATELLITE_LEAN) * unit];
  const at = ([x, y]: Pair): Vector2 => ({ x: x * cosine - y * sine, y: x * sine + y * cosine });
  const shape = (points: readonly Pair[], closed: boolean, style: Style) => line(points.map(at), closed, style);
  const box = (left: number, top: number, right: number, bottom: number, style: Style) => shape([[left, top], [right, top], [right, bottom], [left, bottom]], true, style);
  const ink = Math.max(.9, Math.min(1.5, unit * .06));
  const fine = ink * .6;
  const close = unit > 16;
  const metal = 0x5b6b75;
  const navy = 0x24457c;

  const wing = (side: 1 | -1): ArtPiece[] => {
    const [near, far] = [1.08 * side, SATELLITE_SPAN * side];
    const columns = close ? 5 : 3;
    const rows = close ? [-.31, 0, .31] : [0];
    return [
      shape([[.7 * side, 0], [near, 0]], false, { stroke: metal, width: ink * 1.8 }),
      ...(close ? [shape([[near, -.36], [.82 * side, 0], [near, .36]], false, { stroke: metal, width: ink })] : []),
      box(near, -.62, far, .62, { fill: 0x3f74bd }),
      shape([[near, -.62], [near + .95 * side, -.62], [near + .4 * side, .62], [near, .62]], true, { fill: 0x8fbdee, alpha: .5 }),
      ...Array.from({ length: columns - 1 }, (_, index) => near + (far - near) * (index + 1) / columns).map((x) => shape([[x, -.62], [x, .62]], false, { stroke: 0xd3e6fb, width: fine * 1.25, alpha: .85 })),
      ...rows.map((y) => shape([[near, y], [far, y]], false, { stroke: 0xd3e6fb, width: y === 0 ? fine * 1.25 : fine * .8, alpha: .85 })),
      box(near, -.62, far, .62, { stroke: navy, width: ink }),
    ];
  };

  // Creases in the foil, lit from the upper left.
  const foil: ArtPiece[] = close ? [
    shape([[-.7, -.8], [-.1, -.8], [-.38, -.3], [-.7, -.42]], true, { fill: pigment.light, alpha: .85 }),
    shape([[-.1, -.8], [.42, -.8], [.16, -.36], [-.38, -.3]], true, { fill: pigment.light, alpha: .4 }),
    shape([[.42, -.8], [.7, -.8], [.7, -.1], [.16, -.36]], true, { fill: pigment.shade, alpha: .16 }),
    shape([[-.7, -.42], [-.38, -.3], [-.46, .3], [-.7, .16]], true, { fill: pigment.light, alpha: .45 }),
    shape([[.7, -.1], [.7, .8], [.3, .8], [.44, .3]], true, { fill: pigment.shade, alpha: .42 }),
    shape([[-.46, .3], [-.06, .44], [-.22, .8], [-.7, .8], [-.7, .16]], true, { fill: pigment.shade, alpha: .14 }),
    shape([[-.06, .44], [.44, .3], [.3, .8], [-.22, .8]], true, { fill: pigment.shade, alpha: .28 }),
    shape([[-.7, -.42], [-.38, -.3], [.16, -.36], [.7, -.1]], false, { stroke: pigment.edge, width: fine, alpha: .5 }),
    shape([[-.7, .16], [-.46, .3], [-.06, .44], [.44, .3], [.7, -.1]], false, { stroke: pigment.edge, width: fine, alpha: .5 }),
  ] : [
    box(-.7, -.8, -.12, .8, { fill: pigment.light, alpha: .6 }),
    box(.34, -.8, .7, .8, { fill: pigment.shade, alpha: .28 }),
  ];

  // The dish on its mast, seen from the side and opening up and to the right.
  const dish = (points: readonly Pair[]): Pair[] => points.map(([x, y]) => [.12 + x * .9 - y * .42, -1.2 + x * .42 + y * .9]);
  const bowl = Array.from({ length: 13 }, (_, index): Pair => [(index / 6 - 1) * .74, .34 * (1 - (index / 6 - 1) ** 2)]);
  const mouth = Array.from({ length: 13 }, (_, index): Pair => [Math.cos(index * Math.PI / 12) * .74, -.13 * Math.sin(index * Math.PI / 12)]);

  return [
    ...wing(-1),
    ...wing(1),
    // A nozzle below.
    shape([[-.16, .8], [.16, .8], [.28, 1.08], [-.28, 1.08]], true, { fill: 0xa9b4ba, stroke: metal, width: ink * .8 }),
    shape([[0, -.8], [-.02, -1.02]], false, { stroke: metal, width: ink * 2 }),
    box(-.7, -.8, .7, .8, { fill: pigment.fill }),
    ...foil,
    box(-.7, -.8, .7, .8, { stroke: pigment.edge, width: ink }),
    ...(close ? [circle(at([0, .02]).x, at([0, .02]).y, unit * .2, { fill: 0x33475a, stroke: 0xe9eef0, width: ink }), circle(at([-.06, -.05]).x, at([-.06, -.05]).y, unit * .06, { fill: 0xbfe3f5 })] : []),
    shape(dish([...bowl, ...mouth]), true, { fill: 0xf4f3ec, stroke: metal, width: ink }),
    shape(dish([...mouth, ...mouth.map(([x, y]): Pair => [x, -y * .8]).reverse()]), true, { fill: 0xc9d3d6, stroke: metal, width: fine }),
    shape(dish([[-.34, 0], [0, -.52], [.34, 0]]), false, { stroke: metal, width: fine }),
    circle(at(dish([[0, -.54]])[0] ?? [0, 0]).x, at(dish([[0, -.54]])[0] ?? [0, 0]).y, Math.max(1.1, unit * .085), { fill: 0xd4473b }),
  ];
}

// Around the wings and what stands on the body, this many pixels outside them.
export function satelliteOutline(radius: number, margin: number): Vector2[] {
  const unit = radius / SATELLITE_SPAN;
  const more = margin / unit;
  const [wing, thick, left, right, top, bottom] = [SATELLITE_SPAN + more, .62 + more, -.72 - more, .95 + more, -1.75 - more, 1.08 + more];
  const corners: readonly Pair[] = [[-wing, -thick], [left, -thick], [left, top], [right, top], [right, -thick], [wing, -thick], [wing, thick], [-left, thick], [-left, bottom], [left, bottom], [left, thick], [-wing, thick]];
  return corners.map(([x, y]) => ({ x: (x * Math.cos(SATELLITE_LEAN) - y * Math.sin(SATELLITE_LEAN)) * unit, y: (x * Math.sin(SATELLITE_LEAN) + y * Math.cos(SATELLITE_LEAN)) * unit }));
}

// A + or − drawn as strokes, `reach` to each side.
function sign(x: number, y: number, reach: number, positive: boolean, color: number, width: number): ArtPiece[] {
  const across = line([{ x: x - reach, y }, { x: x + reach, y }], false, { stroke: color, width });
  return positive ? [across, line([{ x, y: y - reach }, { x, y: y + reach }], false, { stroke: color, width })] : [across];
}

const NEUTRON = { fill: 0xa9aca8, light: 0xf0f0ea, shade: 0x4a5257, edge: 0x5f676b };
const ELECTRON_BLUE = 0x3d6fb4;

const arc = (radius: number, from: number, to: number, style: Style): ArtPiece => line(Array.from({ length: 15 }, (_, index) => ({ x: radius * Math.cos((from + (to - from) * index / 14) * DEGREE), y: radius * Math.sin((from + (to - from) * index / 14) * DEGREE) })), false, style);

// `ringRadius` is missing at true size: then only the particle itself is drawn.
export function particleArt(kind: ParticleKind, radius: number, ringRadius: number | undefined, pigment: BallPigment): ArtPiece[] {
  const ink = Math.max(1.1, Math.min(1.6, radius * .1));
  const nuclear = { ...pigment, edge: pigment.shade };
  const orbit = (style: Style) => ringRadius === undefined ? [] : [circle(0, 0, ringRadius, style)];

  switch (kind) {
    case "electron":
    case "positron": {
      // A light core in its cloud, with two quick strokes for a ring.
      const core = ringRadius === undefined ? radius : radius * .8;
      return [
        ...orbit({ fill: pigment.fill, wash: "cloud", alpha: .5 }),
        ...(ringRadius === undefined ? [] : [arc(ringRadius, -62, 72, { stroke: pigment.fill, width: 1.5 }), arc(ringRadius, 118, 252, { stroke: pigment.fill, width: 1.5 })]),
        circle(0, 0, core, { fill: pigment.fill }),
        ...sign(0, 0, core * .56, kind === "positron", 0xffffff, Math.max(1.2, core * .3)),
      ];
    }
    case "proton":
      return [...orbit({ stroke: pigment.fill, width: 1.4 }), ...ball(0, 0, radius, nuclear, ink), ...sign(0, 0, radius * .52, true, 0xffffff, Math.max(1.2, radius * .27))];
    case "alpha-particle": {
      const size = radius * .61;
      const away = radius * .67;
      const nucleon = (degrees: number, colors: BallPigment) => ball(away * Math.cos(degrees * DEGREE), away * Math.sin(degrees * DEGREE), size, colors, ink * .8);
      const proton = (degrees: number) => [...nucleon(degrees, nuclear), ...sign(away * Math.cos(degrees * DEGREE), away * Math.sin(degrees * DEGREE), size * .54, true, 0xffffff, Math.max(1.2, size * .3))];
      return [...orbit({ stroke: pigment.fill, width: 1.4 }), ...nucleon(-58, NEUTRON), ...nucleon(122, NEUTRON), ...proton(212), ...proton(32)];
    }
    case "ion": {
      // A packed nucleus inside its shell of electrons.
      const size = radius * (ringRadius === undefined ? 1 : .8);
      const grain = size * .44;
      const nucleons = [0, 60, 120, 180, 240, 300].flatMap((degrees, index) => ball(size * .56 * Math.cos((degrees + 15) * DEGREE), size * .56 * Math.sin((degrees + 15) * DEGREE), grain, index % 2 === 0 ? nuclear : NEUTRON, ink * .6));
      const electrons = ringRadius === undefined ? [] : [205, 325, 85].map((degrees) => circle(ringRadius * Math.cos(degrees * DEGREE), ringRadius * Math.sin(degrees * DEGREE), 2.7, { fill: ELECTRON_BLUE, stroke: 0xfff3d7, width: 1 }));
      return [...orbit({ fill: pigment.fill, alpha: .1 }), ...orbit({ stroke: pigment.fill, width: 1.4 }), ...nucleons, ...ball(0, 0, grain, nuclear, ink * .6), ...electrons];
    }
  }
}

// What is written beside an ion: Na while it has sodium's mass, and its charge.
export function ionLabel(massKilograms: number, chargeCoulombs: number): { readonly symbol: string; readonly charge: string } {
  const charges = Number((Math.abs(chargeCoulombs) / ELEMENTARY_CHARGE_COULOMBS).toPrecision(2));
  return {
    symbol: Math.abs(massKilograms / PARTICLES.ion.massKilograms - 1) < .01 ? "Na" : "",
    charge: charges === 0 ? "" : `${charges === 1 ? "" : charges}${chargeCoulombs > 0 ? "+" : "−"}`,
  };
}

// How far past a charged ball's edge its marks reach.
export const CHARGE_MARK_REACH = 9;
const PIN_ANGLE = -52;

// Charge spreads over a ball's surface: small signs around it, more for more charge. A held ball leaves room for its pin.
export function chargeMarks(radius: number, chargeCoulombs: number, color: number, held: boolean): ArtPiece[] {
  const away = radius + 5.4;
  const wanted = Math.round(8 + 4 * Math.log10(Math.abs(chargeCoulombs) / 5e-6));
  const count = Math.max(4, Math.min(wanted, 24, Math.floor(2 * Math.PI * away / 16)));
  return Array.from({ length: count }, (_, index) => held ? PIN_ANGLE + 40 + index * 280 / (count - 1) : index * 360 / count - 90)
    .flatMap((degrees) => sign(away * Math.cos(degrees * DEGREE), away * Math.sin(degrees * DEGREE), 2.7, chargeCoulombs > 0, color, 1.4));
}

// A drawing pin at the upper right that holds a ball to the page.
export function pinArt(radius: number): ArtPiece[] {
  const size = Math.max(10, Math.min(17, radius * .5));
  const [cosine, sine] = [Math.cos((PIN_ANGLE + 90) * DEGREE) * size, Math.sin((PIN_ANGLE + 90) * DEGREE) * size];
  const foot = { x: radius * .84 * Math.cos(PIN_ANGLE * DEGREE), y: radius * .84 * Math.sin(PIN_ANGLE * DEGREE) };
  const at = ([x, y]: Pair): Vector2 => ({ x: foot.x + x * cosine - y * sine, y: foot.y + x * sine + y * cosine });
  return [
    line([[0, 0] as const, [0, -.7] as const].map(at), false, { stroke: 0x4b5a61, width: 1.6 }),
    line(([[-.55, -.62], [.55, -.62], [.42, -.86], [.24, -.94], [.2, -1.42], [.44, -1.56], [.44, -1.74], [-.44, -1.74], [-.44, -1.56], [-.2, -1.42], [-.24, -.94], [-.42, -.86]] as const).map(at), true, { fill: 0x3d8f6b, stroke: 0x1f5a41, width: 1.1 }),
  ];
}
