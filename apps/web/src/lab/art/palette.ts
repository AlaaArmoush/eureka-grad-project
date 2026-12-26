// The canvas colours: three tones for each object colour, and for each look of the canvas the ink its notes are written in.
// The look follows from the zoom alone, so everything that knows the zoom knows its colours.

// `lit` faces up into the light, `rim` is the colour itself, `side` faces down: darker and moved towards plum or blue.
export interface Tone {
  readonly lit: number;
  readonly rim: number;
  readonly side: number;
}

export const TONES = {
  coral: { lit: 0xffa07d, rim: 0xf4734d, side: 0xb83f58 },
  amber: { lit: 0xffd68c, rim: 0xf9b03f, side: 0xcf6a52 },
  green: { lit: 0x98e0a4, rim: 0x55bd7b, side: 0x2f7f77 },
  teal: { lit: 0x7fe3d6, rim: 0x2fb9b1, side: 0x336fa0 },
  blue: { lit: 0x93b9ee, rim: 0x5583d1, side: 0x45438a },
  violet: { lit: 0xb9b1f7, rim: 0x8c7fe0, side: 0x5f3f8f },
  pink: { lit: 0xffb9d0, rim: 0xf27ca9, side: 0xae4796 },
  slate: { lit: 0xaab2c2, rim: 0x7b859b, side: 0x434868 },
  red: { lit: 0xff8c98, rim: 0xe94b67, side: 0x8f3269 },
  stone: { lit: 0xfbf6ec, rim: 0xddd5c8, side: 0xa08a8c },
} as const satisfies Record<string, Tone>;

export type ToneName = keyof typeof TONES;

export function mix(from: number, to: number, amount: number): number {
  const channel = (shift: number) => Math.round((from >> shift & 255) * (1 - amount) + (to >> shift & 255) * amount) << shift;
  return channel(16) | channel(8) | channel(0);
}

// The part of a body that looks down.
export const shadeOf = ({ rim, side }: Tone): number => mix(rim, side, .62);

// "small" is for cells, atoms and nuclei, "lab" for coins and rooms.
export type LookName = "small" | "lab" | "city" | "space";

// The looks change half way, by ratio, between the familiar sizes they belong to. In metres per grid square of 60 pixels.
const LOOK_LIMITS: readonly (readonly [number, LookName])[] = [[1.6e-4, "small"], [31, "lab"], [7e4, "city"], [Infinity, "space"]];

export function lookAt(pixelsPerMeter: number): LookName {
  return LOOK_LIMITS.find(([limit]) => 60 / pixelsPerMeter < limit)?.[1] ?? "space";
}

const DAY = {
  dark: false,
  // Lines and numbers, their pale outline, and quieter notes.
  ink: 0x2b3342, halo: 0xfbf7f1, muted: 0x574639, plate: 0xffffff, plateEdge: 0xcdbfae, grid: 0xa98d7c,
  axisX: 0x923527, axisY: 0x285596,
  velocity: 0x1f50ad, momentum: 0x934b10, normal: 0x80479c, gravity: 0x17613f, friction: 0xab3437, tension: 0x0b687b, spring: 0xa72e75, drive: 0x6d49b0, drag: 0x4a5a68, pull: 0x7a5a00,
  electric: 0x0a5c6e, magnetic: 0x553fa0, path: 0x6d49b0, field: 0x46505f, positive: 0xcf3453, negative: 0x3a68bf,
};

export type Inks = Readonly<Record<Exclude<keyof typeof DAY, "dark">, number>> & { readonly dark: boolean };

const NIGHT: Inks = {
  dark: true,
  ink: 0xf4ecdc, halo: 0x0e1a26, muted: 0xd3d9e6, plate: 0x3b4460, plateEdge: 0x7f8bab, grid: 0x8595ae,
  axisX: 0xff9c88, axisY: 0x93bcf7,
  velocity: 0x8ab6ff, momentum: 0xffb563, normal: 0xd8a8f0, gravity: 0x79d9a2, friction: 0xff8c83, tension: 0x6ad5e2, spring: 0xff94c8, drive: 0xc2a8f7, drag: 0xc3d0dc, pull: 0xf7d774,
  electric: 0x7fd3e2, magnetic: 0xb9a9f5, path: 0xc2a8f7, field: 0xdcdfe6, positive: 0xff8c98, negative: 0x8fbcff,
};

// The room and the city in the evening: the night inks with a blue-green outline, and a grid no stronger than on a pale wall.
const EVENING: Inks = { ...NIGHT, halo: 0x0a242b, grid: 0x3b6974, plate: 0x1e4650, plateEdge: 0x6f9aa2, muted: 0xd2e4e4 };

// The pictures in the light panels.
export const PANEL_INKS: Inks = DAY;

const INKS: Readonly<Record<LookName, Inks>> = {
  lab: EVENING,
  city: { ...EVENING, grid: 0x4b7179 },
  small: NIGHT,
  space: { ...NIGHT, halo: 0x0c1424, ink: 0xfffaf0, muted: 0xeef1f8, velocity: 0xb3d0ff, gravity: 0x93ebb8, axisX: 0xffc9bc, axisY: 0xbcd6ff },
};

export const inksAt = (pixelsPerMeter: number): Inks => INKS[lookAt(pixelsPerMeter)];

// An object's own colour for lines and words about it: dark on a light look, light on a dark one.
export const lineTone = ({ lit, side }: Tone, { dark }: Inks): number => dark ? lit : side;
