// What holds bodies together: push pin, pulley bolt, tying ring, rod, laid rope, wound spring and the pull line.
import { beside, circle, clip, DEGREE, rect, shift, walk, type Point, type Shape } from "./geometry.js";
import { mix, TONES, type Inks } from "./palette.js";
import { dot, fill, line, ring, type Piece } from "./pieces.js";

const ROD = { lit: 0xc5ccda, rim: 0x97a1b5, side: 0x4d5470 };

// The pin holds exactly at (0, 0), its point.
export function pinPieces({ dark, halo }: Inks): Piece[] {
  const k = 1.15;
  const tone = TONES.red;
  const [cosine, sine] = [Math.cos(.5), Math.sin(.5)];
  const at = (u: number, v: number): Point => [(u * cosine - v * sine) * k, (u * sine + v * cosine) * k];
  const oval = (cy: number, rx: number, ry: number) => Array.from({ length: 28 }, (_, index) => at(rx * Math.cos(index * 2 * Math.PI / 28), cy + ry * Math.sin(index * 2 * Math.PI / 28)));
  const neck = [at(-4.4, -15), at(4.4, -15), at(5.6, -27), at(-5.6, -27)];
  const outline = [oval(-14, 9.5, 3.6), oval(-28.6, 8.6, 3.4), neck];
  return [
    ...outline.flatMap((shape) => [fill(shape, halo), line(shape, halo, 3.2, { closed: true })]),
    line([at(0, 0), at(0, -13)], halo, 2.6 * k + 3),
    line([at(0, 0), at(0, -13)], dark ? 0xaab4ce : 0x6d768b, 2.6 * k),
    line([at(-.5, -2), at(-.5, -13)], 0xe9edf5, k),
    fill(oval(-14, 9.5, 3.6), tone.side),
    fill(oval(-15.4, 9.5, 3.6), tone.rim),
    fill(neck, tone.rim),
    fill([at(1.4, -15), at(4.4, -15), at(5.6, -27), at(2, -27)], mix(tone.rim, tone.side, .6)),
    fill(oval(-27, 8.6, 3.4), mix(tone.rim, tone.side, .6)),
    fill(oval(-28.6, 8.6, 3.4), tone.lit),
  ];
}

// The brass bolt a wheel or pulley turns on.
export function axlePieces(radius: number, { dark, ink, halo }: Inks): Piece[] {
  const tone = TONES.amber;
  const foot = circle(0, 0, radius);
  const slot = radius * .56;
  const edge = dark ? halo : ink;
  return [
    dot(0, 0, radius + Math.min(1.4, radius * .4), edge),
    fill(foot, tone.side),
    fill(clip(foot, shift(foot, [0, -radius * .4])), tone.rim),
    line([[-slot * .76, slot * .64], [slot * .76, -slot * .64]], edge, Math.min(radius * .4, Math.max(1.4, radius * .28))),
  ];
}

export const eyePieces = (x: number, y: number, radius: number, { dark, ink, halo }: Inks): Piece[] => [dot(x, y, radius, dark ? 0x9aa9bb : ink), dot(x, y, radius * .45, halo)];

// A bar from (0, 0) to (length, 0), lit from -y.
export function rodPieces(length: number, width: number, { dark, halo }: Inks): Piece[] {
  const bar = rect(length / 2, 0, length, width);
  const end = width * .92;
  const lip = Math.max(1, width * .14);
  const groove = rect(length / 2, 0, Math.max(0, length - end * 2.9), width * .36, width * .18);
  const shapes = [bar, circle(0, 0, end), circle(length, 0, end)];
  return [
    ...shapes.flatMap((shape) => [fill(shape, dark ? halo : ROD.side), line(shape, dark ? halo : ROD.side, Math.min(2.4, width * .35), { closed: true })]),
    ...shapes.flatMap((shape) => {
      const upper = clip(shape, shift(shape, [0, -lip]));
      return [fill(shape, ROD.side), fill(upper, ROD.lit), fill(clip(upper, shift(shape, [0, lip])), ROD.rim)];
    }),
    ...(length > end * 2.9 ? [fill(groove, mix(ROD.rim, ROD.side, .55)), fill(clip(groove, shift(groove, [0, lip])), mix(ROD.rim, ROD.side, .3))] : []),
    ...(width < 7 || length < end * 2.6 ? [] : [dot(end * 1.3, 0, width * .1, ROD.side), dot(length - end * 1.3, 0, width * .1, ROD.side)]),
  ];
}

export const ropeColours = ({ dark }: Inks) => dark ? { edge: 0x6b4430, mid: 0xc98f5a, lit: 0xf0c58a } : { edge: 0x8a5636, mid: 0xd9a066, lit: 0xf6d49b };

// One slanted strand of laid rope; `thick` is the width of the rope.
export function strand(x: number, y: number, angle: number, thick: number, scale: number, inks: Inks): Piece[] {
  const { edge, mid, lit } = ropeColours(inks);
  const leaf = (length: number, breadth: number, down = 0) => Array.from({ length: 14 }, (_, index): Point => {
    const [u, v] = [length * thick * scale * Math.cos(index * 2 * Math.PI / 14), breadth * thick * scale * Math.sin(index * 2 * Math.PI / 14)];
    return [x + u * Math.cos(angle) - v * Math.sin(angle), y + down + u * Math.sin(angle) + v * Math.cos(angle)];
  });
  return [fill(leaf(.66, .33), edge), fill(leaf(.56, .235), mid), ...(thick > 6.5 ? [fill(leaf(.4, .085, -thick * .06), lit)] : [])];
}

// A square piece of rope, `size` each way with the rope along its middle, that repeats without a seam. It holds four strands.
export function ropeTilePieces(thick: number, size: number, inks: Inks): Piece[] {
  const middle = size / 2;
  return [
    line([[-size, middle], [2 * size, middle]], ropeColours(inks).edge, thick * .8),
    ...walk([[-size, middle], [2 * size, middle]], size / 4).flatMap(({ x, y }) => strand(x, y, -.62, thick, 1, inks)),
  ];
}

// The whipped and frayed end at (0, 0) of a rope that runs towards +x.
export function knotPieces(thick: number, inks: Inks): Piece[] {
  const turn = Math.PI / 2;
  return [
    ...[.5, 1.05].flatMap((k) => strand(-thick * k * .35, thick * k, turn + .5, thick, .7, inks)),
    ...[.2, .72, 1.24].flatMap((k) => strand(thick * k, 0, turn + .12, thick, 1.12, inks)),
  ];
}

export const springColours = ({ dark }: Inks) => ({ behind: TONES.pink.side, front: dark ? TONES.pink.lit : TONES.pink.rim });

// A coil from (0, 0) to (length, 0). Its turns never change in number, so they spread and close with the length.
export function coilStrands(length: number, half: number, turns: number) {
  const lead = Math.min(Math.max(5, Math.min(16, length * .09)), length * .2);
  const pitch = (length - 2 * lead) / turns;
  const bulge = Math.min(5, pitch * .3);
  const run = (from: number, to: number) => Array.from({ length: 11 }, (_, index): Point => {
    const a = from + (to - from) * index / 10;
    return [lead + pitch * a + bulge * (1 - Math.cos(2 * Math.PI * a)) * .5, half * Math.sin(2 * Math.PI * a)];
  });
  return {
    wire: Math.max(1, Math.min(4.4, pitch * .3, half * .45)),
    leads: [[[0, 0], [lead, 0]], [[length - lead, 0], [length, 0]]] as const,
    behind: Array.from({ length: turns }, (_, index) => run(index + .25, index + .75)),
    front: Array.from({ length: turns + 1 }, (_, index) => run(index - (index > 0 ? .25 : 0), index === turns ? turns : index + .25)),
  };
}

// The line round a selected joint, `radius` from the way it runs, `size` times as bold as usual.
export function selectionPieces(way: Shape, radius: number, size: number, { ink, halo }: Inks): Piece[] {
  const [first, second, beforeLast, last] = [way[0], way[1], way.at(-2), way.at(-1)];

  if (first === undefined || second === undefined || beforeLast === undefined || last === undefined) {
    return [];
  }

  const cap = ([x, y]: Point, [fromX, fromY]: Point) => {
    const facing = Math.atan2(y - fromY, x - fromX);
    return Array.from({ length: 13 }, (_, index): Point => [x + radius * Math.cos(facing + (index * 15 - 90) * DEGREE), y + radius * Math.sin(facing + (index * 15 - 90) * DEGREE)]);
  };
  const outline = [...beside(way, -radius), ...cap(last, beforeLast), ...beside(way, radius).reverse(), ...cap(first, second)];
  return [line(outline, halo, 6.5 * size, { closed: true }), line(outline, ink, 2.8 * size, { closed: true })];
}

// From the grabbed point to the pointer while a body is pulled.
export function pullPieces([x1, y1]: Point, [x2, y2]: Point, ways: readonly Shape[], { halo, drive }: Inks): Piece[] {
  return [
    ...ways.map((way) => line(way, halo, 8)),
    ...ways.flatMap((way) => walk(way, 11).map(({ x, y, along: [dx, dy] }) => line([[x - dx, y - dy], [x + dx, y + dy]], drive, 4))),
    dot(x1, y1, 6, drive),
    ring(x2, y2, 12, drive, 3.4),
  ];
}

// The ring at the pointer while the second end of a joint is being placed.
export function placingPieces(x: number, y: number, { ink }: Inks): Piece[] {
  return Array.from({ length: 6 }, (_, dash) => line(Array.from({ length: 6 }, (_, index): Point => {
    const angle = (dash * 60 + index * 6.6) * DEGREE;
    return [x + 9 * Math.cos(angle), y + 9 * Math.sin(angle)];
  }), ink, 2.4, { flatEnds: true }));
}
