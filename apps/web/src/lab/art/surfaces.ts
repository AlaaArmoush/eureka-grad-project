// The things that stay, as pieces: brick walls, timber ramps, the stone quay of the ground with plain earth under it, and the rail of a
// track. Walls and ramps are drawn in their own coordinates, their upper face at `edges.top`; `drawn` is the part worth drawing.
import { beside, chance, clamp, walk, type Point, type Shape } from "./geometry.js";
import { dot, fill, line, type Piece } from "./pieces.js";
import { mix, TONES, type Tone } from "./palette.js";

export interface Edges {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

// A fixed thing's colours: the same tones, a little greyer than on something that moves.
export function wallLook({ lit, rim, side }: Tone, dark: boolean) {
  const face = mix(rim, dark ? 0x4a5274 : 0x9aa39a, dark ? .3 : .24);
  const low = mix(side, 0x1c2036, dark ? .25 : .12);
  return { top: mix(lit, rim, .15), face, light: mix(face, lit, .38), dark: mix(face, low, .24), joint: mix(face, low, .42), low };
}

export type WallLook = ReturnType<typeof wallLook>;

export const groundLook = (dark: boolean) => dark ? { top: 0x8296b8, face: 0x546a90, low: 0x2c3a5e, soil: 0x292e49, layer: 0x242941 } : { top: 0xcf8e6b, face: 0xa9654a, low: 0x7b3f34, soil: 0xe3d0b0, layer: 0xd8c19c };

export const trackLook = (dark: boolean) => dark ? { top: 0xc3cbfa, brace: 0x8a96d8, low: 0x5b66ad } : { top: 0xaab5f2, brace: 0x7280c8, low: 0x454e94 };

export type TrackLook = ReturnType<typeof trackLook>;

// The height of the face along the top of a wall or of the ground, which is where things stand and shadows lie.
export const wallTop = (height: number) => clamp(height * .2, 2, 9);
export const groundTop = (height: number) => clamp(height * .26, 2.6, 11);

// A level piece, cut to what is drawn.
function band(drawn: Edges, left: number, right: number, top: number, bottom: number, color: number, alpha = 1): Piece[] {
  const [a, b, c, d] = [Math.max(left, drawn.left), Math.min(right, drawn.right), Math.max(top, drawn.top), Math.min(bottom, drawn.bottom)];
  return a < b && c < d ? [fill([[a, c], [b, c], [b, d], [a, d]], color, { alpha })] : [];
}

// Bricks laid in bond under a bright top course: the edge that can be touched.
export function wallPieces(edges: Edges, drawn: Edges, look: WallLook): Piece[] {
  const { left, right, top, bottom } = edges;
  const [width, height] = [right - left, bottom - top];
  const course = wallTop(height);
  const rows = Math.round(clamp((height - course) / clamp(height * .4, 8, 20), 1, 40));
  const rowHeight = (height - course) / rows;
  const length = rowHeight * 2.3;
  const joint = clamp(rowHeight * .1, .8, 2.6);
  const pieces = band(drawn, left, right, top, bottom, look.joint);
  // A longer wall ends in whole, slightly darker stones, long and short by turns.
  const wide = width > length * 6;
  const end = (row: number) => wide ? length * (row % 2 === 0 ? 1 : .62) : 0;

  for (let row = 0; rowHeight > 1 && row < rows; row++) {
    const y = top + course + row * rowHeight;

    if (y > drawn.bottom || y + rowHeight < drawn.top) {
      continue;
    }

    const stone = (from: number, to: number, color: number) => pieces.push(...band(drawn, from, to, y + joint / 2, y + rowHeight - joint / 2, color));
    const start = left - (row % 2 === 0 ? 0 : length / 2);

    if (wide) {
      stone(left, left + end(row) - joint, mix(look.face, look.dark, .75));
      stone(right - end(row + 1), right, mix(look.face, look.dark, .75));
    }

    for (let index = Math.max(0, Math.floor((drawn.left - start) / length)), x = start + index * length; x < Math.min(right - .5, drawn.right); index++, x += length) {
      const from = Math.max(left + end(row), x);
      const to = Math.min(right - end(row + 1) - (wide ? joint : 0), x + length - joint);
      const seen = chance(index + row * 7, row);

      if (to - from > 1.5) {
        stone(from, to, seen < .16 ? look.dark : seen > .84 ? look.light : look.face);
      }
    }
  }

  return [...pieces, ...band(drawn, left, right, top + course, top + course * 1.6, look.low, .28), ...band(drawn, left, right, top, top + course, look.top)];
}

// A squared beam: a few lines of grain, and an iron strap near each end.
export function timberPieces(edges: Edges, drawn: Edges, look: WallLook): Piece[] {
  const { left, right, top, bottom } = edges;
  const [width, height] = [right - left, bottom - top];
  const course = wallTop(height);
  const pieces = [...band(drawn, left, right, top, bottom, look.face), ...band(drawn, left, right, bottom - course * .8, bottom, look.dark)];

  for (let index = Math.max(0, Math.floor((drawn.left - left) / 62) - 2); height > 9 && index < width / 62 && left + index * 62 < drawn.right; index++) {
    const from = left + 34 + index * 62 + chance(index) * 26;
    const to = Math.min(right - 6, from + 22 + chance(index, 3) * 30);
    const y = top + course * 1.4 + (height - 2.8 * course) * chance(index, 2);

    if (to > from + 5) {
      pieces.push(line([[from, y], [to, y]], look.dark, clamp(height * .05, 1.1, 2.6)));
    }
  }

  pieces.push(...band(drawn, left, right, top, top + course, look.top));

  if (width > height * 3.5) {
    const half = clamp(height * .5, 6, 26) / 2;

    for (const x of [left + clamp(height * .7, 6, 30), right - clamp(height * .7, 6, 30)]) {
      pieces.push(...band(drawn, x - half, x + half, top, bottom, TONES.slate.rim), ...band(drawn, x - half, x + half, bottom - course * .7, bottom, TONES.slate.side));

      if (x > drawn.left && x < drawn.right && (top + bottom) / 2 > drawn.top && (top + bottom) / 2 < drawn.bottom) {
        pieces.push(dot(x, (top + bottom) / 2, clamp(height * .1, 1.2, 4), TONES.slate.side));
      }
    }
  }

  return pieces;
}

// The ground is a quay of long cut stones.
export function quayPieces(edges: Edges, drawn: Edges, { top: topColor, face, low }: { readonly top: number; readonly face: number; readonly low: number }): Piece[] {
  const { left, right, top, bottom } = edges;
  const height = bottom - top;
  const course = groundTop(height);
  const stone = clamp(height * 5, 60, 230);
  const pieces = band(drawn, left, right, top, bottom, face);

  for (let index = Math.max(1, Math.floor((drawn.left - left) / stone) - 1); height > 9 && left + index * stone < Math.min(right, drawn.right + stone); index++) {
    const x = left + (index + .24 * (chance(index, 61) - .5)) * stone;

    if (x > drawn.left && x < drawn.right) {
      pieces.push(line([[x, top + course], [x, bottom - 1]], low, clamp(height * .05, 1, 2), { flatEnds: true, alpha: .55 }));
    }
  }

  return [...pieces, ...band(drawn, left, right, top, top + course, topColor), ...band(drawn, left, right, bottom - Math.max(1.4, course * .4), bottom, mix(face, low, .5))];
}

// Plain earth below the ground, from y 0 down: two straight layers, broken once by a fault at x `fault`.
export function earthPieces(left: number, right: number, depth: number, fault: number, { soil, layer }: { readonly soil: number; readonly layer: number }): Piece[] {
  const room = 170;
  const lean = (y: number) => -y * .35;
  const pieces = [fill([[left, 0], [right, 0], [right, depth], [left, depth]], soil)];

  for (const [share, thick] of [[.58, .13], [.82, .3]] as const) {
    for (const [from, to, rise] of [[left, fault, 0], [fault, right, 9]] as const) {
      const top = room * share - rise;
      const bottom = top + room * thick;
      const corner = (x: number, y: number): Point => [x === fault ? fault + lean(y) : x, y];

      if (to > from) {
        pieces.push(fill([corner(from, top), corner(to, top), corner(to, bottom), corner(from, bottom)], layer));
      }
    }
  }

  return pieces;
}

// Which side of a track the spine is on: the lower one, taken as a whole.
export const spineSide = (points: Shape): 1 | -1 => beside(points, 1).reduce((sum, [, y], index) => sum + y - (points[index]?.[1] ?? y), 0) >= 0 ? 1 : -1;

// A track drawn short has a thinner rail, so it stays a track.
export const railSize = (lengthPixels: number): number => Math.max(.12, Math.min(1, lengthPixels / 120));

// A roller-coaster rail with a braced spine under it. The upper edge of the rail is the track itself.
export function railPieces(points: Shape, look: TrackLook, size = 1): Piece[] {
  const below = spineSide(points);
  const rail = beside(points, below * 3.5 * size);
  const spine = beside(points, below * 16 * size);
  const [first, last] = [rail[0], rail.at(-1)];

  if (first === undefined || last === undefined || points.length < 2) {
    return [];
  }

  const pieces = walk(rail, 17 * size).filter(({ x, y }) => Math.hypot(x - last[0], y - last[1]) > 6 * size).map(({ x, y, along: [ux, uy] }) => line([[x - ux * 7 * size, y - uy * 7 * size], [x - uy * below * 12.5 * size, y + ux * below * 12.5 * size], [x + ux * 7 * size, y + uy * 7 * size]], look.brace, 2.3 * size));
  return [
    ...pieces,
    line([first, spine[0] ?? first], look.brace, 2.3 * size),
    line([last, spine.at(-1) ?? last], look.brace, 2.3 * size),
    line(spine, look.low, 5.6 * size),
    line(beside(points, below * 15 * size), look.brace, 1.8 * size),
    line(rail, look.low, 7 * size),
    line(beside(points, below * 2 * size), look.top, 3.2 * size),
  ];
}
