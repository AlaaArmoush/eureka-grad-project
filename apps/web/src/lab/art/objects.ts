// The things that move, and the target, as pieces. Light comes from straight above on the screen and stays there, so a drawing is made for
// the angle it is shown at (`turn`, clockwise on screen). Without gravity there is no "down", and every edge is shaded alike.
import { circle, clamp, clip, DEGREE, rect, shift, shrink, sweep, type Point, type Shape } from "./geometry.js";
import { dot, fill, line, ring, type Piece } from "./pieces.js";
import { mix, shadeOf, TONES, type Tone, type ToneName } from "./palette.js";

// The lab's colour swatches, each with the canvas colour it stands for.
const SWATCH_TONES: Readonly<Record<number, ToneName>> = { 0xf36b3f: "coral", 0xe0a21a: "amber", 0x66bd7d: "green", 0x1fa79a: "teal", 0x4777b8: "blue", 0x8a63d2: "violet", 0xd9478f: "pink", 0x4b5563: "slate" };

// Balls and boxes without a colour of their own take these in turn.
export const BODY_TONES: readonly Tone[] = [TONES.coral, TONES.violet, TONES.teal, TONES.pink, TONES.amber];

// Any other colour: itself, with a paler face up and a darker one down, moved to plum from warm colours and to blue from cool ones.
export function toneOfColor(color: number): Tone {
  const swatch = SWATCH_TONES[color];
  return swatch === undefined ? { lit: mix(color, 0xfff2e0, .34), rim: color, side: mix(color, color >> 16 > (color & 255) ? 0x8f3269 : 0x45438a, .52) } : TONES[swatch];
}

// Enough corners for the edge to be within a third of a pixel of the circle.
const round = (radius: number) => circle(0, 0, radius, Math.round(clamp(6 * Math.sqrt(radius), 16, 300)));

// The part of a convex shape that it no longer covers once moved `by`: a sliver along the edges it moves away from.
function uncovered(shape: Shape, by: Point): Point[] {
  const at = (index: number): Point => shape[(index + shape.length) % shape.length] ?? [0, 0];
  const area = shape.reduce((sum, [x, y], index) => sum + x * at(index + 1)[1] - at(index + 1)[0] * y, 0);
  const behind = (index: number) => ((at(index + 1)[1] - at(index)[1]) * by[0] - (at(index + 1)[0] - at(index)[0]) * by[1]) * area < 0;
  const start = shape.findIndex((_, index) => behind(index) && !behind(index - 1));

  if (start < 0) {
    return [];
  }

  const chain = [at(start)];

  for (let index = start; behind(index); index++) {
    chain.push(at(index + 1));
  }

  return clip([...chain, ...shift(chain, by).reverse()], shape);
}

// A board: flat, a thin light where it looks up, a dark edge where it looks down.
function board(shape: Shape, color: number, tone: Tone, edge: number, gravity: boolean): Piece[] {
  if (shape.length < 3) {
    return [];
  }

  return [
    fill(shape, mix(tone.rim, tone.side, .72)),
    fill(clip(shape, shift(shape, [0, gravity ? -edge : 0])), color),
    ...(gravity ? [fill(uncovered(shape, [0, edge * .8]), mix(tone.rim, tone.lit, .75))] : []),
  ];
}

// A sphere drawn as relief in flat steps: the more a part looks up, the lighter. The painted band shows it turn.
export function spherePieces(radius: number, tone: Tone, turn: number, gravity: boolean): Piece[] {
  const foot = round(radius);

  if (radius < 4) {
    return [fill(foot, tone.rim)];
  }

  const lit = gravity ? clip(foot, shift(foot, [0, -radius * .2])) : shrink(foot, .9);
  const top = gravity ? clip(foot, shift(foot, [0, -radius * 1.05])) : shrink(foot, .6);
  const pieces = [fill(foot, shadeOf(tone)), fill(lit, tone.rim), fill(top, mix(tone.rim, tone.lit, .42))];

  if (radius < 7) {
    return pieces;
  }

  const [cosine, sine] = [Math.cos(turn), Math.sin(turn)];
  const arc = (share: number): Point[] => Array.from({ length: 25 }, (_, index): Point => {
    const along = (-90 + index * 7.5) * DEGREE;
    const [u, v] = [share * radius * Math.cos(along), radius * Math.sin(along)];
    return [u * cosine - v * sine, u * sine + v * cosine];
  });
  const band = [...arc(.5), ...arc(.16).reverse()];
  const tint = (color: number) => mix(color, tone.side, .62);
  return [...pieces, fill(band, mix(shadeOf(tone), tone.side, .8)), fill(gravity ? clip(band, lit) : band, tint(tone.rim))];
}

// A solid disk is a barrel lid: planks, a rim and a batten across them.
export function diskPieces(radius: number, tone: Tone, turn: number, gravity: boolean): Piece[] {
  const foot = round(radius);
  const [cosine, sine] = [Math.cos(turn), Math.sin(turn)];
  const at = (u: number, v: number): Point => [u * cosine - v * sine, u * sine + v * cosine];
  const shade = mix(tone.rim, tone.side, .66);

  if (radius < 7) {
    return [fill(foot, tone.rim), line([at(-radius * .7, 0), at(radius * .7, 0)], shade, Math.max(1.2, radius * .3), { flatEnds: true })];
  }

  const inner = round(radius * .84);
  const batten = clip(rect(0, 0, radius * 1.7, radius * .3, 0, turn), inner);
  const pieces = [...board(foot, tone.rim, tone, radius * .045, gravity), fill(inner, mix(tone.rim, tone.side, .3))];

  if (radius > 13) {
    for (const k of [-.42, 0, .42]) {
      const half = Math.sqrt(.84 ** 2 - k * k) * radius;
      pieces.push(line([at(k * radius, -half), at(k * radius, half)], shade, clamp(radius * .03, 1, 2.6), { flatEnds: true }));
    }
  }

  if (gravity) {
    pieces.push(fill(uncovered(inner, [0, radius * .1]), shade));
  }

  pieces.push(fill(clip(sweep(batten, [0, gravity ? radius * .1 : 0]), inner), shade), ...board(batten, mix(tone.rim, tone.lit, .25), tone, radius * .04, gravity));

  if (radius > 15) {
    pieces.push(dot(...at(-radius * .62, 0), radius * .05, tone.side), dot(...at(radius * .62, 0), radius * .05, tone.side));
  }

  return pieces;
}

// The hollow one is a bolted iron ring. One bolt is painted, so its turning can be followed.
export function ironRingPieces(radius: number, tone: Tone, turn: number, gravity: boolean): Piece[] {
  const foot = round(radius);
  const hole = round(radius * .56);
  const shade = mix(tone.rim, tone.side, .66);
  const pieces = [fill(foot, shade, { hole }), fill(clip(foot, shift(foot, [0, gravity ? -radius * .06 : 0])), tone.rim, { hole })];

  if (gravity && radius > 7) {
    pieces.push(fill(uncovered(foot, [0, radius * .04]), mix(tone.rim, tone.lit, .75)), fill(uncovered(hole, [0, radius * .09]), tone.side));
  }

  if (radius > 11) {
    pieces.push(ring(0, 0, radius * .62, shade, Math.max(1, radius * .03)));
  }

  for (let index = 0; radius >= 13 && index < 6; index++) {
    const along = turn + index * 60 * DEGREE;
    const [x, y] = [radius * .78 * Math.cos(along), radius * .78 * Math.sin(along)];
    pieces.push(dot(x, y + (gravity ? radius * .02 : 0), radius * .085, tone.side), dot(x, y, radius * .07, index === 0 ? tone.lit : mix(tone.rim, tone.side, .3)));
  }

  return pieces;
}

// A crate. Its boards throw real little shadows on the panel behind them, always downwards, so the light stays put while it tumbles.
export function cratePieces(width: number, height: number, tone: Tone, turn: number, gravity: boolean): Piece[] {
  const least = Math.min(width, height);
  const [cosine, sine] = [Math.cos(turn), Math.sin(turn)];
  const at = (u: number, v: number): Point => [u * cosine - v * sine, u * sine + v * cosine];
  const part = (u: number, v: number, w: number, h: number, more = 0) => rect(...at(u, v), w, h, 0, turn + more);
  const foot = rect(0, 0, width, height, least * .035, turn);
  const post = least * (least < 34 ? .19 : .16);
  const [innerWidth, innerHeight] = [width - 2 * post, height - 2 * post];
  const inner = part(0, 0, innerWidth, innerHeight);
  const edge = clamp(least * .022, .8, 3);
  const shade = mix(tone.rim, tone.side, .68);

  if (least < 13) {
    return [fill(foot, tone.rim), fill(part(0, 0, width * .56, height * .56), shade)];
  }

  const frame = [part(0, -height / 2 + post / 2, width, post), part(0, height / 2 - post / 2, width, post)].map((shape) => clip(shape, foot));
  const posts = [part(-width / 2 + post / 2, 0, post, innerHeight), part(width / 2 - post / 2, 0, post, innerHeight)];
  const brace = least > 32 ? clip(part(0, 0, Math.hypot(innerWidth, innerHeight) + post, post * .95, -Math.atan2(innerHeight, innerWidth)), inner) : [];
  const pieces = [fill(foot, mix(tone.rim, tone.side, least < 34 ? .52 : .36))];

  for (let index = 1; least > 32 && index < 4; index++) {
    const u = -innerWidth / 2 + innerWidth * index / 4;
    pieces.push(line([at(u, -innerHeight / 2), at(u, innerHeight / 2)], shade, clamp(least * .014, 1, 2.4), { flatEnds: true }));
  }

  if (gravity) {
    for (const shape of [...frame, ...posts, brace]) {
      if (shape.length > 2) {
        pieces.push(fill(clip(sweep(shape, [0, least * .055]), inner), shade));
      }
    }
  }

  pieces.push(...board(brace, mix(tone.rim, tone.lit, .22), tone, edge, gravity), ...posts.flatMap((shape) => board(shape, tone.rim, tone, edge, gravity)), ...frame.flatMap((shape) => board(shape, mix(tone.rim, tone.lit, .12), tone, edge, gravity)));

  if (least > 38) {
    for (const [u, v] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
      pieces.push(dot(...at(u * (width / 2 - post / 2), v * (height / 2 - post / 2)), least * .022, tone.side));
    }
  }

  return pieces;
}

// Polished to a mirror: the room shows in its own colour, bright above a dark horizon that stays level while it rolls. A small rivet shows it turn.
export function mirrorBallPieces(radius: number, tone: Tone, turn: number, axle?: number): Piece[] {
  const { lit, rim, side } = tone;
  const foot = round(radius);
  const pale = mix(lit, 0xffffff, .62);

  if (radius < 5) {
    return [fill(foot, rim), dot(0, -radius * .3, radius * .5, pale)];
  }

  const inner = round(radius * .94);
  // The part of the ball that a circle as wide, moved down by this share of the radius, covers.
  const covered = (down: number) => clip(inner, shift(round(radius * 1.05), [0, radius * down]));
  const [cosine, sine] = [Math.cos(turn), Math.sin(turn)];
  const at = (u: number, v: number): Point => [(u * cosine - v * sine) * radius, (u * sine + v * cosine) * radius];
  const pieces = [
    fill(foot, side),
    fill(inner, pale),
    // The ceiling, darker towards the top.
    fill(covered(-.92), mix(rim, lit, .6)),
    fill(covered(-1.3), rim),
    fill(covered(-1.66), mix(rim, side, .4)),
    // The floor, dark at the horizon and lighter towards the ball's foot.
    fill(clip(inner, [[-radius, radius * .14], [radius, radius * .14], [radius, radius], [-radius, radius]]), mix(side, 0x1c2036, .2)),
    fill(covered(1.2), rim),
    fill(covered(1.52), mix(rim, lit, .8)),
  ];

  if (radius >= 9) {
    pieces.push(
dot(...at(0, -.7), radius * .075, side),
      dot(...at(0, -.7), radius * .04, pale),
      line(Array.from({ length: 9 }, (_, index): Point => [radius * .72 * Math.cos((200 + index * 6) * DEGREE), radius * .72 * Math.sin((200 + index * 6) * DEGREE)]), 0xffffff, radius * .13),
    );
  }

  return axle === undefined || radius < 9 ? pieces : [...pieces, ...axlePieces(axleRadius(radius), true, axle)];
}

// A polished plate in a frame of its own colour, with bands of light slanting across it that stay put while it tumbles.
export function mirrorBoxPieces(width: number, height: number, tone: Tone, turn: number, gravity: boolean): Piece[] {
  const { lit, rim, side } = tone;
  const least = Math.min(width, height);
  const foot = rect(0, 0, width, height, least * .06, turn);
  const pale = mix(lit, 0xffffff, .5);

  if (least < 9) {
    return [fill(foot, rim), fill(rect(0, 0, width * .6, height * .5, 0, turn), pale)];
  }

  const border = clamp(least * .085, 2, 11);
  const plate = rect(0, 0, width - 2 * border, height - 2 * border, least * .03, turn);
  const far = Math.hypot(width, height) / 2;
  const [cosine, sine] = [Math.cos(.62), Math.sin(.62)];
  const at = (across: number, along: number): Point => [across * cosine - along * sine, across * sine + along * cosine];
  const pieces = [...board(foot, rim, tone, clamp(least * .03, 1, 4), gravity), fill(plate, mix(rim, lit, .7))];

  // Wide and narrow bands, light and dark, over and over on a long one.
  for (let start = -Math.ceil(far / least) * least; start < far; start += least) {
    for (const [from, to, color] of [[.02, .3, pale], [.38, .46, 0xffffff], [.6, .84, mix(rim, side, .2)]] as const) {
      pieces.push(fill(clip([at(start + from * least, -far), at(start + to * least, -far), at(start + to * least, far), at(start + from * least, far)], plate), color));
    }
  }

  return [...pieces, line(plate, side, clamp(least * .014, .8, 1.8), { closed: true })];
}

// The axle of a wheel or pulley this large.
export const axleRadius = (radius: number): number => Math.max(1, Math.min(10, Math.max(radius * .2, Math.min(3.5, radius * .3))));

// The brass bolt a wheel or pulley turns on.
function axlePieces(radius: number, gravity: boolean, ink: number): Piece[] {
  const foot = round(radius);
  const q = radius * .56;
  return [
    dot(0, 0, radius + 1.4, ink),
    fill(foot, TONES.amber.rim),
    fill(gravity ? uncovered(foot, [0, -radius * .4]) : [], TONES.amber.side),
    line([[-q * .76, q * .64], [q * .76, -q * .64]], ink, Math.max(1.4, radius * .28)),
  ];
}

// A grooved wheel. The rope lies in the dark groove; the spokes turn.
export function pulleyPieces(radius: number, turn: number, gravity: boolean, dark: boolean, ink: number): Piece[] {
  const inner = round(radius * .78);
  const spoke = TONES.slate.side;
  const pieces = [dot(0, 0, radius, dark ? 0x7c89aa : TONES.slate.side), fill(inner, TONES.stone.rim), fill(gravity ? uncovered(inner, [0, -radius * .12]) : [], mix(TONES.stone.rim, TONES.stone.side, .6))];

  if (radius >= 9) {
    for (let index = 0; index < 3; index++) {
      const along = turn + index * 60 * DEGREE;
      const [x, y] = [radius * .6 * Math.cos(along), radius * .6 * Math.sin(along)];
      pieces.push(line([[-x, -y], [x, y]], spoke, Math.max(1.6, radius * .07), { flatEnds: true }));
    }

    pieces.push(ring(0, 0, radius * .6, spoke, clamp(radius * .045, 1.3, 4)));
  }

  return radius < 5 ? pieces : [...pieces, ...axlePieces(axleRadius(radius), gravity, ink)];
}

// A wheel pinned at its centre with no rope over it.
export function wheelPieces(radius: number, turn: number, gravity: boolean, ink: number): Piece[] {
  const { lit, rim, side } = TONES.slate;
  const foot = round(radius);
  const pieces = [fill(foot, rim), fill(gravity ? uncovered(foot, [0, -radius * .2]) : [], shadeOf(TONES.slate))];

  if (radius >= 9) {
    pieces.push(dot(0, 0, radius * .72, lit), ring(0, 0, radius * .72, side, clamp(radius * .045, 1.3, 4)));

    for (let index = 0; index < 5; index++) {
      const along = turn + index * 72 * DEGREE;
      pieces.push(line([[0, 0], [radius * .72 * Math.cos(along), radius * .72 * Math.sin(along)]], side, Math.max(1.6, radius * .08)));
    }
  }

  return radius < 5 ? pieces : [...pieces, ...axlePieces(axleRadius(radius), gravity, ink)];
}

export type TargetState = "waiting" | "reached" | "missed" | "borderline";

export const TARGET_TONES: Readonly<Record<TargetState, Tone>> = { waiting: TONES.red, reached: TONES.green, missed: TONES.slate, borderline: TONES.amber };

// Red and white rings. Whole while it waits, sending out rings when reached, broken when missed, half broken when too close to call.
export function targetPieces(radius: number, state: TargetState, dark: boolean): Piece[] {
  const tone = TARGET_TONES[state];
  const pale = dark ? 0xf3ead9 : 0xfffaf0;
  const ink = dark ? mix(tone.side, tone.rim, .4) : tone.side;
  const bright = dark ? tone.lit : ink;
  const width = clamp(radius * .045, 1.4, 4);
  const outer = radius - width / 2;
  const dashes = Math.max(5, Math.round(outer / 7)) * 2;
  const arc = (from: number, to: number) => line(Array.from({ length: 25 }, (_, index): Point => {
    const along = (from + (to - from) * index / 24) * DEGREE;
    return [outer * Math.cos(along), outer * Math.sin(along)];
  }), bright, width * 1.15, { flatEnds: true });
  const broken = (from: number, to: number) => Array.from({ length: Math.round(dashes * (to - from) / 360) }, (_, index) => arc(from + index * 360 / dashes, from + (index + .55) * 360 / dashes));
  const shares = radius < 9 ? [1, .66, .33] : [1, .8, .6, .4, .2];
  const rings = shares.map((share, index) => dot(0, 0, radius * share, index % 2 === 0 ? tone.rim : pale));

  if (state === "missed") {
    return [...rings.slice(1), ...broken(0, 360)];
  }

  if (state === "borderline") {
    const upper = Array.from({ length: 41 }, (_, index): Point => [radius * Math.cos((180 + index * 4.5) * DEGREE), radius * Math.sin((180 + index * 4.5) * DEGREE)]);
    return [dot(0, 0, radius, pale), fill(upper, tone.rim), ...rings.slice(1), arc(180, 360), ...broken(0, 180)];
  }

  const waves = state !== "reached" ? [] : [[.17, 3, 1.1, .85], [.38, 6.5, .8, .5]].map(([share = 0, least = 0, weight = 0, alpha = 0]) => ring(0, 0, radius + clamp(radius * share, least, 40), bright, width * weight * 1.3, { alpha }));
  return [...rings, ring(0, 0, outer, ink, width), ...waves];
}
