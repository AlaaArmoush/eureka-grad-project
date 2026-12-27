// The light things as pieces, drawn at angle 0: the axis points right, y is down and the element's own centre is at the origin.
// Everything is drawn at its true size, and grows and shrinks with the zoom like any other object. The pieces are
// turned with the element, so they are shaded alike on both sides of the axis.
import type { GlassElement, LensElement, LightElement, MirrorElement, OpticalElement } from "@eureka/contracts";
import { beside, circle, clamp, clip, DEGREE, rect, type Point, type Shape } from "./geometry.js";
import { lightColors } from "./light-colors.js";
import { mix, TONES } from "./palette.js";
import { dot, fill, line, type Piece } from "./pieces.js";

// The colour of light. Nothing else on the canvas is this yellow or glows.
export const LIGHT = { core: 0xfffbe0, body: 0xffee58, glow: 0xffc81f } as const;

export const GLASS = { fill: 0x74c3ff, edge: 0xb4e2ff, deep: 0x3f8df0 };
const STEEL = { dark: 0x2d3350, side: TONES.slate.side, rim: TONES.slate.rim, lit: 0xc9d2e2 };
const BRASS = TONES.amber;

export const LIGHT_SIZE_METERS = 1;
// How long a laser or lamp is.
const deviceLength = ({ sizeMeters = LIGHT_SIZE_METERS }: LightElement, pixelsPerMeter: number) => Math.max(4, sizeMeters * pixelsPerMeter);
// Half the thickness of a mirror or sensor `length` pixels long; one drawn small is at most this `share` of its length thick.
const halfThickness = (length: number, share = .06) => Math.max(.5, length * .025, Math.min(3.5, length * share));

const flipped = (shape: Shape): Point[] => shape.map(([x, y]): Point => [x, -y]).reverse();
// A shape alike on both sides of the axis, from its upper half listed left to right.
const both = (upper: Shape): Point[] => [...upper, ...flipped(upper)];

export type LightLook = "laser" | "beam" | "lamp";

// One ray is a laser, a fan from one point a lamp, and anything wide a beam.
export function lightLook({ rayCount, beamWidthMeters, spreadRadians }: LightElement): LightLook {
  return rayCount > 1 && beamWidthMeters > 0 ? "beam" : rayCount > 1 && spreadRadians > 0 ? "lamp" : "laser";
}

// A red tube with grips, a warning sign and a steel nose, whose tip is where the beam starts.
export function laserPieces(length: number, on: boolean, wavelengthMeters?: LightElement["wavelengthMeters"]): Piece[] {
  const { lit, rim, side } = TONES.red;
  const half = length * .165;
  const at = (share: number) => -length * share;
  const tube = (from: number, to: number, height: number, corner = 0) => rect((at(from) + at(to)) / 2, 0, length * (from - to), 2 * height, corner);
  const nose = both([[at(.24), -half * .86], [at(.15), -half * .86], [at(.03), -half * .5], [0, -half * .5]]);

  if (length < 30) {
    return [fill(tube(1, .2, half), rim), fill(nose, STEEL.lit)];
  }

  const grips = [.93, .87, .81].map((share) => line([[at(share), -half * .96], [at(share), half * .96]], side, Math.max(1.2, length * .022), { flatEnds: true }));
  const sign = length * .085;
  const [signX, warn] = [at(.6), 0x3a2430];
  return [
    fill(tube(1, .2, half, half * .45), side),
    fill(tube(.985, .2, half * .8, half * .35), rim),
    fill(tube(.96, .2, half * .3, half * .2), mix(rim, lit, .75)),
    ...grips,
    // The triangle of a laser's warning sign.
    fill([[signX - sign, sign * .82], [signX, -sign], [signX + sign, sign * .82]], warn),
    line([[signX - sign, sign * .82], [signX, -sign], [signX + sign, sign * .82]], warn, length * .035, { closed: true }),
    fill([[signX - sign * .8, sign * .7], [signX, -sign * .72], [signX + sign * .8, sign * .7]], BRASS.rim),
    dot(signX, sign * .28, sign * .24, warn),
    // The switch.
    dot(at(.36), 0, length * .058, STEEL.dark),
    dot(at(.36), 0, length * .036, on ? 0x9cff9e : mix(side, STEEL.dark, .5)),
    fill(nose, STEEL.side),
    fill(both([[at(.24), -half * .62], [at(.15), -half * .62], [at(.03), -half * .3], [0, -half * .3]]), STEEL.rim),
    fill(both([[at(.24), -half * .2], [at(.04), -half * .14]]), STEEL.lit),
    line([[at(.215), -half * .98], [at(.215), half * .98]], STEEL.lit, length * .035),
    dot(at(.02), 0, half * .34, on ? wavelengthMeters === undefined ? LIGHT.core : lightColors(wavelengthMeters).body : STEEL.dark),
  ];
}

// Half as high as the beam's housing is at the front.
const beamHalf = (element: LightElement, length: number, pixelsPerMeter: number) => element.beamWidthMeters * pixelsPerMeter / 2 + length * .11;

// A floodlight: as wide as the beam, a glass front with one opening per ray, a green reflector and cooling fins behind.
export function beamPieces(half: number, length: number, on: boolean, openings: readonly number[]): Piece[] {
  const { lit, rim, side } = TONES.green;
  const depth = length * .6;
  const back = Math.max(length * .17, half - depth * .62);
  const finBack = Math.max(length * .12, back - length * .1);
  const body = both([[-depth * .74, -back], [-depth * .2, -half], [-depth * .08, -half]]);
  const inside = both([[-depth * .69, -back * .84], [-depth * .22, -half + length * .06], [-depth * .15, -half + length * .06]]);
  const fins = [1, .91, .82].map((share) => line([[-depth * share, -finBack], [-depth * share, finBack]], STEEL.rim, Math.max(1.5, depth * .055)));
  const front = rect(-depth * .06, 0, depth * .17, 2 * half, depth * .05);
  const spacing = openings.length < 2 ? Infinity : Math.abs((openings[1] ?? 0) - (openings[0] ?? 0));
  return [
    fill(rect(-depth * .86, 0, depth * .3, finBack * 1.1), STEEL.dark),
    ...fins,
    fill(body, side),
    fill(inside, rim),
    fill(both([[-depth * .69, -back * .3], [-depth * .15, -half * .3]]), mix(rim, lit, .7)),
    fill(front, STEEL.dark),
    fill(rect(-depth * .05, 0, depth * .08, 2 * half - length * .08, depth * .03), on ? LIGHT.body : mix(STEEL.side, STEEL.dark, .3)),
    ...(spacing < 7 ? [] : openings.map((y) => dot(-depth * .03, y, clamp(spacing * .2, 1.6, length * .035), on ? LIGHT.core : STEEL.rim))),
  ];
}

// The glass of a bulb around the light's own point, narrowing to the neck.
const bulbShape = (radius: number): Point[] => both([
  [-radius * 1.55, -radius * .5],
  [-radius * 1.25, -radius * .56],
  ...Array.from({ length: 25 }, (_, index): Point => [radius * Math.cos((222 + index * 5.75) * DEGREE), radius * Math.sin((222 + index * 5.75) * DEGREE)]),
]);

const LAMP_RADIUS = .27;
// How far a lamp's bulb reaches round the point its rays start from.
export const bulbRadius = (lamp: LightElement, pixelsPerMeter: number): number => LAMP_RADIUS * deviceLength(lamp, pixelsPerMeter);

export function lampPieces(length: number, on: boolean): Piece[] {
  const radius = length * LAMP_RADIUS;
  const wire = Math.max(1.2, radius * .1);
  const glass = bulbShape(radius);
  const threads = [1.72, 1.98, 2.24].map((share) => line([[-radius * share, -radius * .5], [-radius * share, radius * .5]], BRASS.lit, radius * .13));

  if (length < 30) {
    return [fill(rect(-radius * 1.9, 0, radius, radius, 0), BRASS.rim), fill(glass, on ? LIGHT.body : GLASS.fill)];
  }

  return [
    ...(on ? [dot(0, 0, radius * 1.75, LIGHT.glow, { alpha: .1 }), dot(0, 0, radius * 1.35, LIGHT.glow, { alpha: .16 })] : []),
    fill(rect(-radius * 2.52, 0, radius * .3, radius * .5, radius * .12), STEEL.dark),
    fill(rect(-radius * 2, 0, radius * .86, radius * 1.04, radius * .12), BRASS.side),
    fill(rect(-radius * 2, 0, radius * .86, radius * .6), BRASS.rim),
    ...threads,
    fill(glass, on ? 0xffc93d : GLASS.fill, { alpha: on ? .82 : .4 }),
    fill(circle(0, 0, radius * .78), on ? 0xffe682 : GLASS.edge, { alpha: on ? .9 : .16 }),
    line(glass, on ? 0xfff0b0 : GLASS.edge, wire * 1.1, { closed: true, alpha: on ? .9 : .8 }),
    line([[-radius * 1.5, -radius * .2], [-radius * .3, -radius * .34], [0, 0], [-radius * .3, radius * .34], [-radius * 1.5, radius * .2]], on ? BRASS.side : STEEL.lit, wire),
    dot(0, 0, radius * .2, on ? 0xffffff : STEEL.lit),
  ];
}

// The surface of a mirror from its top end down, bent towards the axis when it has a radius.
function mirrorLine({ lengthMeters, radiusMeters }: MirrorElement, pixelsPerMeter: number): Point[] {
  const half = lengthMeters * pixelsPerMeter / 2;

  if (radiusMeters === undefined) {
    return [[0, -half], [0, half]];
  }

  const radius = radiusMeters * pixelsPerMeter;
  const sweep = Math.asin(Math.min(1, half / radius));
  const steps = Math.round(clamp(sweep * Math.sqrt(radius) * 2, 12, 240));
  return Array.from({ length: steps + 1 }, (_, index): Point => {
    const angle = sweep * (2 * index / steps - 1);
    return [2 * radius * Math.sin(angle / 2) ** 2, radius * Math.sin(angle)];
  });
}

// The direction of a line's first piece, for what holds its end.
function endAngle(way: Shape, last: boolean): number {
  const [a, b] = last ? [way.at(-2), way.at(-1)] : [way[1], way[0]];
  return a === undefined || b === undefined ? 0 : Math.atan2(b[1] - a[1], b[0] - a[0]);
}

// Holders at both ends of a thin thing.
function holders(way: Shape, half: number, color: { readonly lit: number; readonly rim: number; readonly side: number }): Piece[] {
  return [false, true].flatMap((last) => {
    const [x, y] = (last ? way.at(-1) : way[0]) ?? [0, 0];
    const angle = endAngle(way, last);
    const at = (along: number): Point => [x + along * Math.cos(angle), y + along * Math.sin(angle)];
    return [
      fill(rect(...at(half * .7), half * 2.4, half * 3.4, half * .8, angle), color.side),
      fill(rect(...at(half * .7), half * 1.7, half * 2.5, half * .5, angle), color.rim),
      fill(rect(...at(half * .7), half * .6, half * 1.7, half * .3, angle), color.lit),
    ];
  });
}

// Polished on both sides, because both reflect: a bright silver strip held in brass.
function mirrorPieces(element: MirrorElement, pixelsPerMeter: number, share?: number): Piece[] {
  const way = mirrorLine(element, pixelsPerMeter);
  const half = halfThickness(element.lengthMeters * pixelsPerMeter, share);
  return [
    line(way, 0x5a7cc4, 2 * half, { flatEnds: true }),
    line(way, 0xa9c8f5, 1.35 * half, { flatEnds: true }),
    line(way, 0xffffff, .62 * half, { flatEnds: true }),
    ...holders(way, half, BRASS),
  ];
}

// Half the height of a lens and half its thickness in the middle and at its edge. A stronger one bulges more.
function lensSize({ heightMeters, focalLengthMeters }: LensElement, pixelsPerMeter: number) {
  const half = heightMeters * pixelsPerMeter / 2;
  const bulge = half * clamp(.62 * half / (Math.abs(focalLengthMeters) * pixelsPerMeter), .1, .34);
  const thin = Math.max(half * .035, Math.min(2, half * .1));
  return { half, middle: focalLengthMeters > 0 ? thin + bulge : thin, edge: focalLengthMeters > 0 ? thin : thin + bulge };
}

function lensShape(element: LensElement, pixelsPerMeter: number, grow = 0): Point[] {
  const { half, middle, edge } = lensSize(element, pixelsPerMeter);
  const right = Array.from({ length: 33 }, (_, index): Point => {
    const share = index / 16 - 1;
    return [middle + (edge - middle) * share * share + grow, share * (half + grow)];
  });
  return [...right, ...right.map(([x, y]): Point => [-x, y]).reverse()];
}

function lensPieces(element: LensElement, pixelsPerMeter: number): Piece[] {
  const { half, middle, edge } = lensSize(element, pixelsPerMeter);
  const shape = lensShape(element, pixelsPerMeter);
  const weight = clamp(half * .035, 1.2, 2.6);
  const shine = Array.from({ length: 17 }, (_, index): Point => {
    const share = -.78 + index * .05;
    return [-(middle + (edge - middle) * share * share) * .62, share * half];
  });
  const brass = Math.min(weight, half * .08);
  const hold = (side: 1 | -1) => [
    fill(rect(0, side * half, 2 * edge + 4 * brass, 4.2 * brass, brass), BRASS.side),
    fill(rect(0, side * half, 2 * edge + 2.6 * brass, 2.4 * brass, brass), BRASS.rim),
  ];
  return [
    fill(shape, GLASS.fill, { alpha: .42 }),
    // The plane where the rays bend.
    line([[0, -half], [0, half]], GLASS.edge, Math.max(1, weight * .5), { flatEnds: true, alpha: .55 }),
    line(shape, GLASS.edge, weight, { closed: true }),
    ...(half < 16 ? [] : [line(shine, 0xffffff, weight * 1.5, { alpha: .85 })]),
    ...hold(-1),
    ...hold(1),
  ];
}

// The corners of a glass piece from the top left on, clockwise on screen; a prism's apex comes first.
function glassShape({ shape }: GlassElement, pixelsPerMeter: number, grow = 0): Point[] {
  if (shape.kind === "block") {
    return rect(0, 0, shape.widthMeters * pixelsPerMeter + 2 * grow, shape.heightMeters * pixelsPerMeter + 2 * grow);
  }

  const side = shape.sideMeters * pixelsPerMeter;
  const height = side * Math.cos(shape.apexRadians / 2);
  const half = side * Math.sin(shape.apexRadians / 2);
  return grow === 0 ? [[0, -2 * height / 3], [half, height / 3], [-half, height / 3]]
    : [[0, -2 * height / 3 - 2 * grow], [half + 2 * grow, height / 3 + grow], [-half - 2 * grow, height / 3 + grow]];
}

// The shape with every side moved in by the same distance.
function inset(shape: Shape, by: number): Point[] {
  const area = shape.reduce((sum, [x, y], index) => { const next = shape[(index + 1) % shape.length] ?? [0, 0]; return sum + x * next[1] - next[0] * y; }, 0);
  return shape.map((corner, index): Point => {
    const from = shape[(index + shape.length - 1) % shape.length] ?? corner;
    const to = shape[(index + 1) % shape.length] ?? corner;
    const [aLength, bLength] = [Math.hypot(corner[0] - from[0], corner[1] - from[1]), Math.hypot(to[0] - corner[0], to[1] - corner[1])];
    const [ax, ay, bx, by2] = [(corner[0] - from[0]) / aLength, (corner[1] - from[1]) / aLength, (to[0] - corner[0]) / bLength, (to[1] - corner[1]) / bLength];
    const turn = ax * by2 - ay * bx;
    const step = by * Math.sign(area) / turn;
    return [corner[0] + (bx - ax) * step, corner[1] + (by2 - ay) * step];
  });
}

function glassPieces(element: GlassElement, pixelsPerMeter: number): Piece[] {
  const shape = glassShape(element, pixelsPerMeter);
  const least = element.shape.kind === "block" ? Math.min(element.shape.widthMeters, element.shape.heightMeters) * pixelsPerMeter : element.shape.sideMeters * Math.sin(element.shape.apexRadians / 2) * pixelsPerMeter;
  const weight = clamp(least * .022, 1, 2.4);
  // Denser glass is deeper in colour.
  const depth = clamp((element.refractiveIndex - 1) * .16, 0, .24);
  const bevel = least * .09;
  const pieces = [fill(shape, mix(GLASS.fill, GLASS.deep, 2 * depth), { alpha: .3 + depth })];

  if (least > 22) {
    const inner = inset(shape, bevel);
    // The bevelled rim, its sides lighter and darker by turns.
    shape.forEach((corner, index) => {
      const next = shape[(index + 1) % shape.length] ?? corner;
      const [a, b] = [inner[index] ?? corner, inner[(index + 1) % shape.length] ?? next];
      pieces.push(fill([corner, next, b, a], index % 2 === 0 ? 0xffffff : GLASS.deep, { alpha: index % 2 === 0 ? .3 : .34 }));
    });
    // Two bands of shine: slanting over a block, along one side of a prism.
    const isBlock = element.shape.kind === "block";
    const [x, y] = inner[isBlock ? 3 : 0] ?? [0, 0];
    const half = isBlock ? .64 : element.shape.apexRadians / 2;
    const [cosine, sine] = [Math.cos(half), Math.sin(half)];
    const at = (across: number, along: number): Point => [x + across * cosine - along * sine, y + across * sine + along * cosine];
    const far = 2 * Math.max(...shape.map(([px, py]) => Math.hypot(px, py)));
    pieces.push(...([[.3, .56], [.66, .75]] as const).map(([from, to]) => {
      const [near, end] = [from * least * (isBlock ? 1 : .8), to * least * (isBlock ? 1 : .8)];
      return fill(clip([at(near, -far), at(end, -far), at(end, far), at(near, far)], inner), 0xffffff, { alpha: .2 });
    }));
  }

  return [...pieces, line(shape, GLASS.edge, weight, { closed: true })];
}

// Dark cells in a steel frame, like a solar panel seen from its edge.
function sensorPieces(length: number, share?: number): Piece[] {
  const half = halfThickness(length, share) * 1.35;
  const count = Math.round(clamp(length / (half * 3.2), 1, 40));
  const step = length / count;
  const gap = Math.min(half * .4, step * .15);
  const way: Point[] = [[0, -length / 2], [0, length / 2]];
  return [
    fill(rect(0, 0, 2 * half, length), STEEL.dark),
    ...Array.from({ length: count }, (_, index) => rect(0, (index + .5) * step - length / 2, 1.3 * half, step - gap)).map((cell) => fill(cell, 0x4a5fd6)),
    line(way, 0x9fb4ff, half * .28, { flatEnds: true }),
    ...holders(way, half * .85, { lit: STEEL.lit, rim: STEEL.rim, side: STEEL.dark }),
  ];
}

// `share` makes a mirror or sensor thicker, for an icon.
export function opticPieces(element: OpticalElement, pixelsPerMeter: number, share?: number): Piece[] {
  switch (element.kind) {
    case "light": {
      const length = deviceLength(element, pixelsPerMeter);
      const on = element.off !== true;
      const look = lightLook(element);
      const spacing = element.beamWidthMeters * pixelsPerMeter / Math.max(1, element.rayCount - 1);
      const openings = spacing < 7 ? [] : Array.from({ length: element.rayCount }, (_, index) => (index - (element.rayCount - 1) / 2) * spacing);
      return look === "laser" ? laserPieces(length, on, element.wavelengthMeters) : look === "lamp" ? lampPieces(length, on) : beamPieces(beamHalf(element, length, pixelsPerMeter), length, on, openings);
    }
    case "mirror": return mirrorPieces(element, pixelsPerMeter, share);
    case "lens": return lensPieces(element, pixelsPerMeter);
    case "glass": return glassPieces(element, pixelsPerMeter);
    case "sensor": return sensorPieces(element.lengthMeters * pixelsPerMeter, share);
  }
}

// What is clicked: a little outside the drawing, and never thinner than a finger can hit. The selection goes round a smaller one where the
// element is drawn small.
export function opticOutline(element: OpticalElement, pixelsPerMeter: number, size = 1): Shape {
  const [gap, least] = [5 * size, 9 * size];

  switch (element.kind) {
    case "light": {
      const length = deviceLength(element, pixelsPerMeter);
      const look = lightLook(element);

      if (look === "lamp") {
        const radius = bulbRadius(element, pixelsPerMeter) + gap;
        return both([[-length * .72 - gap, -length * .15 - gap], [-length * .4, -length * .15 - gap], ...Array.from({ length: 25 }, (_, index): Point => [radius * Math.cos((222 + index * 5.75) * DEGREE), radius * Math.sin((222 + index * 5.75) * DEGREE)])]);
      }

      const [long, half] = look === "laser" ? [length, length * .165 + gap] : [length * .61, beamHalf(element, length, pixelsPerMeter) + gap];
      return rect(-long / 2, 0, long + 2 * gap, 2 * Math.max(half, least), gap);
    }
    case "mirror":
    case "sensor": {
      const way: Point[] = element.kind === "mirror" ? mirrorLine(element, pixelsPerMeter) : [[0, -element.lengthMeters * pixelsPerMeter / 2], [0, element.lengthMeters * pixelsPerMeter / 2]];
      const half = Math.max(least, 1.8 * halfThickness(element.lengthMeters * pixelsPerMeter) + gap);
      const longer = (last: boolean): Point => {
        const [x, y] = (last ? way.at(-1) : way[0]) ?? [0, 0];
        const angle = endAngle(way, last);
        return [x + half * Math.cos(angle), y + half * Math.sin(angle)];
      };
      const long = [longer(false), ...way, longer(true)];
      return [...beside(long, half), ...beside(long, -half).reverse()];
    }
    case "lens": return lensShape(element, pixelsPerMeter, gap);
    case "glass": return glassShape(element, pixelsPerMeter, gap);
  }
}
