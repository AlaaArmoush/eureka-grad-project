// What makes and shows fields: particles, charged balls, field regions and the marks of a field. Pixels around the object's centre, y down.
import type { ParticleKind } from "../field-objects.js";
import { clamp, clip, DEGREE, rect, shift, type Point } from "./geometry.js";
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
  const away = radius + 9;
  const wanted = Math.round(8 + 4 * Math.log10(Math.abs(chargeCoulombs) / 5e-6));
  const count = Math.max(4, Math.min(wanted, 24, Math.floor(2 * Math.PI * away / 16)));
  const around = Array.from({ length: count }, (_, index) => held ? PIN_ANGLE + 40 + index * 280 / (count - 1) : index * 360 / count - 90)
    .flatMap((degrees) => sign(away * Math.cos(degrees * DEGREE), away * Math.sin(degrees * DEGREE), 3, positive, dark ? tone.lit : tone.side, 1.9));
  return [...body, ...sign(0, 0, radius * .34, positive, 0xffffff, Math.max(2.4, radius * .16)), ...around];
}

// The amber push pin of a ball held in place, its point on the ball's upper right.
export function holdingPin(radius: number, dark: boolean, halo: number): Piece[] {
  const [x, y] = [radius * .62, -radius * .62];
  const k = clamp(radius * .2, 4.2, 9) / 7 * 1.15;
  const { rim, side, lit } = TONES.amber;
  const [cosine, sine] = [Math.cos(.5), Math.sin(.5)];
  const at = ([u, v]: Point): Point => [x + (u * cosine - v * sine) * k, y + (u * sine + v * cosine) * k];
  const oval = (cy: number, rx: number, ry: number) => Array.from({ length: 28 }, (_, i): Point => at([rx * Math.cos(i * Math.PI / 14), cy + ry * Math.sin(i * Math.PI / 14)]));
  const neck = ([[-4.4, -15], [4.4, -15], [5.6, -27], [-5.6, -27]] as const).map(at);
  return [
    ...[oval(-14, 9.5, 3.6), oval(-28.6, 8.6, 3.4), neck].map((shape) => line(shape, halo, 3.2, { closed: true })),
    line([at([0, 0]), at([0, -13])], halo, 2.6 * k + 3),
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

// A field out of the page is an arrow's point, a dot in a ring; one into it the arrow's feathers, a cross in a ring.
export function pageMark(out: boolean, color: number): Piece[] {
  return [ring(0, 0, 7.2, color, 2), ...(out ? [dot(0, 0, 2.7, color)] : [line([[-3.4, -3.4], [3.4, 3.4]], color, 2), line([[3.4, -3.4], [-3.4, 3.4]], color, 2)])];
}

export interface Sides {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

// Lets the grid under a region still be read.
const REGION_ALPHA = .82;

const boxShape = ({ left, right, top, bottom }: Sides, more = 0, corner = 0) => rect((left + right) / 2, (top + bottom) / 2, right - left + 2 * more, bottom - top + 2 * more, corner);
export const rimOf = ({ left, right, top, bottom }: Sides): number => clamp(Math.min(right - left, bottom - top) * .055, 4, 18);

// The potential falling in steps along the field, from plus to minus. `part` is what is drawn of `edges`; `along` is the field's direction on screen.
export function potentialSteps(edges: Sides, part: Sides, along: Point | undefined, dark: boolean): Piece[] {
  const [warm, cool] = dark ? [0x6a3a5a, 0x2d5488] : [0xffd3cd, 0xc4dcf8];
  const foot = boxShape(part);

  if (along === undefined) {
    return [fill(foot, mix(warm, cool, .5), { alpha: REGION_ALPHA })];
  }

  const [ux, uy] = along;
  const [x, y] = [(edges.left + edges.right) / 2, (edges.top + edges.bottom) / 2];
  const [width, height] = [edges.right - edges.left, edges.bottom - edges.top];
  const reach = Math.abs(ux) * width / 2 + Math.abs(uy) * height / 2;
  const count = clamp(Math.round(2 * reach / 40), 4, 10);
  const long = width + height;
  const at = (q: number, k: number): Point => [x + ux * q - uy * k, y + uy * q + ux * k];
  // Strips side by side, so that none shows through another.
  return Array.from({ length: count }, (_, i) => {
    const [from, to] = [-reach + 2 * reach * i / count, i === count - 1 ? reach + 1 : -reach + 2 * reach * (i + 1) / count];
    return fill(clip([at(from, -long), at(from, long), at(to, long), at(to, -long)], foot), mix(warm, cool, i / (count - 1)), { alpha: REGION_ALPHA });
  });
}

// A charged plate just outside one side. `outX`, `outY` point out of the region, and the signs stand at `places` along the side.
export function plate(edges: Sides, part: Sides, outX: number, outY: number, positive: boolean, places: readonly number[]): Piece[] {
  const rim = rimOf(edges);
  const tone = positive ? TONES.red : TONES.blue;
  const x = outX === 0 ? (part.left + part.right) / 2 : (outX < 0 ? edges.left : edges.right) + outX * rim / 2;
  const y = outY === 0 ? (part.top + part.bottom) / 2 : (outY < 0 ? edges.top : edges.bottom) + outY * rim / 2;
  const [width, height] = outX === 0 ? [part.right - part.left, rim] : [rim, part.bottom - part.top];
  const corner = Math.min(3, rim * .25);
  const reach = clamp(rim * .28, 1.4, 3.6);
  return [
    fill(rect(x, y, width, height, corner), tone.side),
    fill(rect(x, y - rim * .09, width, height - rim * .18, corner), tone.rim),
    ...places.flatMap((place) => sign(outX === 0 ? place : x, (outX === 0 ? y : place) - rim * .09, reach, positive, 0xffffff, 2.2)),
  ];
}

// A copper coil just outside the region, its arrows the way the current runs: `way` is 1 for a field out of the page, -1 into it, 0 for none.
export function coil(edges: Sides, part: Sides, way: number, dark: boolean): Piece[] {
  const rim = rimOf(edges);
  const [deep, copper, shine] = dark ? [0x6e3f35, 0xc97a48, 0xefae74] : [0x8a4a34, 0xd98247, 0xf5b67c];
  const [face, mark] = dark ? [0x483f72, 0xb9a9f5] : [0xe8d3ee, 0x7d52a5];
  const corner = Math.min(14, rim * 1.1);
  const hole = boxShape(part, 0, corner);
  // The top of the hole, where the coil throws its shade.
  const lip = [...hole.slice(21), ...hole.slice(0, 7)];
  const pieces: Piece[] = [
    fill(boxShape(part, rim, rim * 1.8), deep, { hole }),
    fill(shift(boxShape(part, rim * .85, rim * 1.6), [0, -rim * .1]), copper, { hole }),
    ...[.45, .95, 1.4].map((k) => line(boxShape(part, k * rim / 2, rim * (1.1 + k * .3)), k > 1 ? shine : deep, Math.max(.8, rim * .1), { closed: true })),
    fill(hole, face, { alpha: REGION_ALPHA }),
    fill([...lip, ...shift(lip, [0, clamp(rim * .5, 2, 6)]).reverse()], mix(face, mark, .35), { alpha: REGION_ALPHA }),
  ];

  if (way === 0 || rim <= 5) {
    return pieces;
  }

  const [width, height] = [part.right - part.left, part.bottom - part.top];
  const [x, y] = [part.left + width / 2, part.top + height / 2];
  const size = clamp(rim * .34, 1.6, 4);
  const badge = clamp(rim * .7, 5, 8.8);

  for (const [cx, cy, dx, dy, length] of [[x, part.top - rim / 2, -way, 0, width], [x, part.bottom + rim / 2, way, 0, width], [part.left - rim / 2, y, 0, way, height], [part.right + rim / 2, y, 0, -way, height]] as const) {
    for (const k of [-.25, .25]) {
      const [px, py] = [cx + dx * k * length, cy + dy * k * length];
      const chevron: Point[] = [[px - dx * size - dy * size * 1.1, py - dy * size - dx * size * 1.1], [px + dx * size, py + dy * size], [px - dx * size + dy * size * 1.1, py - dy * size + dx * size * 1.1]];
      pieces.push(dot(px, py, badge, 0xf7c391), line(chevron, 0x3d1a10, 2.4));
    }
  }

  return pieces;
}
