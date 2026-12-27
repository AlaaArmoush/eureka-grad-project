// What light of one wavelength looks like on the dark canvas, and the colours a laser can be given.
import type { LightElement } from "@eureka/contracts";
import { clamp } from "./geometry.js";
import { LIGHT } from "./optics.js";
import { mix } from "./palette.js";

export type Rgb = readonly [red: number, green: number, blue: number];

// By wavelength in nm. Deep red and violet are kept as bright as the rest, or the ends of a rainbow would be lost.
const SPECTRUM: readonly (readonly [nanometers: number, color: number])[] = [
  [400, 0xb23cff], [420, 0x9644ff], [440, 0x6a50ff], [460, 0x3f76ff], [480, 0x22aaff], [495, 0x18e0e8], [510, 0x22f29a], [530, 0x3dfb4c],
  [555, 0xa0ff2e], [575, 0xf4f52c], [589, 0xffd824], [605, 0xffa01e], [625, 0xff5f22], [650, 0xff2e2e], [700, 0xff1838],
];

export function spectralColor(wavelengthMeters: number): number {
  const nanometers = wavelengthMeters * 1e9;
  const next = Math.max(1, SPECTRUM.findIndex(([at]) => at >= nanometers));
  const [low, high] = [SPECTRUM[next - 1] ?? [400, 0xffffff], SPECTRUM[next] ?? [700, 0xffffff]];
  return nanometers >= 700 ? 0xff1838 : mix(low[1], high[1], clamp((nanometers - low[0]) / (high[0] - low[0]), 0, 1));
}

export const channels = (color: number): Rgb => [(color >> 16 & 255) / 255, (color >> 8 & 255) / 255, (color & 255) / 255];

export interface LightColors {
  readonly core: number;
  readonly body: number;
  readonly glow: number;
}

// How a light's ray is drawn.
export function lightColors(wavelengthMeters: LightElement["wavelengthMeters"]): LightColors {
  if (wavelengthMeters === undefined) {
    return LIGHT;
  }

  const color = wavelengthMeters === "white" ? 0xffffff : spectralColor(wavelengthMeters);
  return { core: mix(color, 0xffffff, .72), body: mix(color, 0xffffff, .12), glow: color };
}

export const LASER_COLORS = [
  { value: "white", label: "White", wavelengthMeters: "white" },
  { value: "red", label: "Red", wavelengthMeters: 650e-9 },
  { value: "orange", label: "Orange", wavelengthMeters: 610e-9 },
  { value: "yellow", label: "Yellow", wavelengthMeters: undefined },
  { value: "green", label: "Green", wavelengthMeters: 530e-9 },
  { value: "blue", label: "Blue", wavelengthMeters: 460e-9 },
  { value: "violet", label: "Violet", wavelengthMeters: 410e-9 },
] as const satisfies readonly { readonly value: string; readonly label: string; readonly wavelengthMeters: LightElement["wavelengthMeters"] }[];
