// The shapes of Earth's land, another world's bands and craters and a satellite's outline, shared by the canvas drawings and the
// Curriculum pictures.
import type { Vector2 } from "@eureka/contracts";

type Pair = readonly [number, number];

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
export function onGlobe([longitude, latitude]: Pair): Vector2 {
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

export const land = (...points: readonly Pair[]): Vector2[] => smooth(points).map(onGlobe);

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

// Rust, sand and grey worlds are rock with craters; the others are banded gas.
export function isRocky(color: number): boolean {
  const [red, green, blue] = [color >> 16 & 255, color >> 8 & 255, color & 255];
  return Math.max(red, green, blue) - Math.min(red, green, blue) < 50 || (red > green && green > blue && green < .72 * red);
}

// Half the span of a satellite's wings, in radii of the ball it collides as.
export const SATELLITE_SPAN = 3.2;
const SATELLITE_LEAN = -20 * DEGREE;

// Around the wings and what stands on the body, this many pixels outside them.
export function satelliteOutline(radius: number, margin: number): Vector2[] {
  const unit = radius / SATELLITE_SPAN;
  const more = margin / unit;
  const [wing, thick, left, right, top, bottom] = [SATELLITE_SPAN + more, .62 + more, -.72 - more, .95 + more, -1.75 - more, 1.08 + more];
  const corners: readonly Pair[] = [[-wing, -thick], [left, -thick], [left, top], [right, top], [right, -thick], [wing, -thick], [wing, thick], [-left, thick], [-left, bottom], [left, bottom], [left, thick], [-wing, thick]];
  return corners.map(([x, y]) => ({ x: (x * Math.cos(SATELLITE_LEAN) - y * Math.sin(SATELLITE_LEAN)) * unit, y: (x * Math.sin(SATELLITE_LEAN) + y * Math.cos(SATELLITE_LEAN)) * unit }));
}

// How far past a charged ball's edge its marks stand: nearer on one drawn small, and none on one too small to read them.
export const chargeMarkReach = (radius: number): number => radius < 7 ? 0 : Math.min(9, .75 * radius);
