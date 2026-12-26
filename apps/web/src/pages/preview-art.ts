// The drawings only the Curriculum pictures still use: planets, satellites, particles and charge marks as plain shapes in pixels
// around the object's centre, y down.
import type { Body, Vector2 } from "@eureka/contracts";
import { BANDS, CASPIAN, CRATERS, EARTH_FOREST, EARTH_LAND, EARTH_SAND, isRocky, land, onGlobe, SATELLITE_SPAN, STORM } from "../lab/field-art.js";
import { ELEMENTARY_CHARGE_COULOMBS, isFixedBall, isPlanet, isPoint, isSatellite, particleOf, PARTICLES, type ParticleKind } from "../lab/field-objects.js";
import type { BallPigment } from "../lab/materials.js";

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

const DEGREE = Math.PI / 180;
const scaled = (points: readonly Vector2[], size: number): Vector2[] => points.map(({ x, y }) => ({ x: x * size, y: y * size }));

const ring = (latitudes: readonly number[]): Vector2[] => land(...latitudes.map((latitude, index): Pair => [index * 360 / latitudes.length, latitude]));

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

// The light and shade of every ball: brighter at the upper left, darker at the lower right.
function roundLight(x: number, y: number, radius: number, light: number, shade: number, strength: number): ArtPiece[] {
  return [circle(x, y, radius, { fill: shade, wash: "lowerRight", alpha: .5 * strength }), circle(x - radius * .18, y - radius * .2, radius * .74, { fill: light, wash: "spot", alpha: .7 * strength })];
}

function ball(x: number, y: number, radius: number, { fill, light, shade, edge }: BallPigment, width: number): ArtPiece[] {
  return [circle(x, y, radius, { fill }), ...roundLight(x, y, radius, light, shade, 1), circle(x, y, radius, { stroke: edge, width })];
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

// The whole drawing of a particle, satellite or planet; undefined for what is drawn as a ball.
export function ownArt(entity: Body, { radius, ring }: { readonly radius: number; readonly ring?: number }, pigment: BallPigment): ArtPiece[] | undefined {
  const particle = particleOf(entity);
  return particle !== undefined ? particleArt(particle, radius, ring === undefined ? undefined : radius + ring, pigment)
    : isSatellite(entity) ? satelliteArt(radius, pigment)
    : isPlanet(entity) && radius >= 5 ? planetArt(radius, pigment, entity.color === undefined)
    : undefined;
}

// What goes around a ball: its spread charge, and the pin of one held in place.
export function ballMarks(entity: Body, radius: number, pigment: BallPigment): ArtPiece[] {
  const charge = entity.chargeCoulombs ?? 0;
  const held = isFixedBall(entity);
  return radius < 5 || isPoint(entity) || isPlanet(entity) || particleOf(entity) !== undefined ? [] : [...(charge === 0 ? [] : chargeMarks(radius, charge, pigment.edge, held)), ...(held ? pinArt(radius) : [])];
}
