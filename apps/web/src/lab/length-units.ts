// How the lab writes and reads lengths and numbers: the grid's unit, a size's own unit, powers of ten, and typed text such as
// "5 mm" or "1.6e-19". Everything stored stays SI; only this module turns SI into what is on screen and back.
import type { SceneDefinition, Vector2 } from "@eureka/contracts";
import { ELEMENTARY_CHARGE_COULOMBS } from "./field-objects.js";

export interface LengthUnit {
  readonly symbol: string;
  readonly meters: number;
}

const METERS: LengthUnit = { symbol: "m", meters: 1 };
const KILOMETERS: LengthUnit = { symbol: "km", meters: 1000 };
// Largest first.
const LENGTH_UNITS: readonly LengthUnit[] = [
  { symbol: "million km", meters: 1e9 },
  KILOMETERS,
  METERS,
  { symbol: "cm", meters: 1e-2 },
  { symbol: "mm", meters: 1e-3 },
  { symbol: "µm", meters: 1e-6 },
  { symbol: "nm", meters: 1e-9 },
  { symbol: "pm", meters: 1e-12 },
  { symbol: "fm", meters: 1e-15 },
];
// Every unit a field accepts, by what it measures, with its size in SI. The first of each is the SI unit itself.
const UNIT_FAMILIES: readonly (readonly { readonly symbol: string; readonly si: number }[])[] = [
  [METERS, ...LENGTH_UNITS.filter((unit) => unit !== METERS)].map(({ symbol, meters }) => ({ symbol, si: meters })),
  [{ symbol: "C", si: 1 }, { symbol: "mC", si: 1e-3 }, { symbol: "µC", si: 1e-6 }, { symbol: "nC", si: 1e-9 }, { symbol: "pC", si: 1e-12 }, { symbol: "e", si: ELEMENTARY_CHARGE_COULOMBS }],
  [{ symbol: "m/s", si: 1 }, { symbol: "km/s", si: 1000 }],
];
const SMALLEST_UNIT: LengthUnit = { symbol: "fm", meters: 1e-15 };
// Squares from 0.05 m up are counted in metres.
const SMALLEST_METER_SQUARE = 0.05;

// What the grid counts in and from, and whether the scene has charges, planets, particles or field regions.
export interface GridFrame {
  readonly unit: LengthUnit;
  readonly zeroMeters: Vector2;
  readonly hasFields: boolean;
}

export const SCENE_ZERO: Vector2 = { x: 0, y: 0 };
export const SCENE_GRID: GridFrame = { unit: METERS, zeroMeters: SCENE_ZERO, hasFields: false };

export function sceneHasFields(scene: SceneDefinition): boolean {
  return (scene.regions ?? []).length > 0 || scene.bodies.some((body) => body.chargeCoulombs !== undefined || "point" in body || "attractingMassKilograms" in body);
}

// The spacing of the grid's main lines at this zoom; the fine lines are half of it.
export function gridStepMeters(pixelsPerMeter: number): number {
  const desired = 60 / pixelsPerMeter;
  const magnitude = 10 ** Math.floor(Math.log10(desired));
  const ratio = desired / magnitude;
  return (ratio <= 1 ? 1 : ratio <= 2 ? 2 : ratio <= 5 ? 5 : 10) * magnitude;
}

// The sizes the toolbar's menu offers, each as the grid square that shows it.
export const FAMILIAR_SIZES = [
  { label: "Planet", stepMeters: 5e6 },
  { label: "City", stepMeters: 1000 },
  { label: "Room", stepMeters: 1 },
  { label: "Coin", stepMeters: 5e-3 },
  { label: "Cell", stepMeters: 5e-6 },
  { label: "Atom", stepMeters: 2e-11 },
  { label: "Nucleus", stepMeters: 2e-15 },
] as const;

// The familiar size nearest to a grid square, by ratio.
export function familiarStepMeters(stepMeters: number): number {
  const distance = (step: number) => Math.abs(Math.log(step / stepMeters));
  return FAMILIAR_SIZES.reduce<number>((best, size) => distance(size.stepMeters) < distance(best) ? size.stepMeters : best, FAMILIAR_SIZES[0].stepMeters);
}

// The next smaller or larger square in the 1, 2, 5 row.
export function neighbourStepMeters(stepMeters: number, direction: 1 | -1): number {
  const exponent = Math.floor(Math.log10(stepMeters) + 1e-9);
  const digit = Math.round(stepMeters / 10 ** exponent);
  const row = [0.5, 1, 2, 5, 10];
  return (row[row.indexOf(digit) + direction] ?? digit) * 10 ** exponent;
}

function unitUpTo(meters: number): LengthUnit {
  return LENGTH_UNITS.find((unit) => unit.meters <= meters * (1 + 1e-9)) ?? SMALLEST_UNIT;
}

export function gridUnit(stepMeters: number): LengthUnit {
  return stepMeters >= SMALLEST_METER_SQUARE * (1 - 1e-9) && stepMeters < 1000 * (1 - 1e-9) ? METERS : unitUpTo(stepMeters);
}

// A size uses the grid's unit while that gives 0.1 to 10,000, otherwise its own. Scenes without fields keep metres on a metre grid.
export function sizeUnit(meters: number, grid: GridFrame): LengthUnit {
  if (!grid.hasFields && grid.unit === METERS) {
    return METERS;
  }

  const shown = Math.abs(meters) / grid.unit.meters;
  return meters === 0 || (shown >= 0.1 && shown <= 10_000) ? grid.unit : unitUpTo(Math.abs(meters));
}

// Conversion noise, such as 0.3 m as 30.000000000000004 cm, stays off the screen.
function inUnit(meters: number, unit: LengthUnit): number {
  return unit === METERS ? meters : Number((meters / unit.meters).toPrecision(12));
}

// A short length in its own unit, such as a grid square: 2 cm, 5000 km.
export function lengthText(meters: number): string {
  const unit = gridUnit(meters);
  const value = Number(inUnit(meters, unit).toPrecision(6));
  return `${value >= 10_000 ? value.toLocaleString("en-US") : value} ${unit.symbol}`;
}

export function sizeText(meters: number, grid: GridFrame, decimals = 3): string {
  const unit = sizeUnit(meters, grid);
  return `${measureText(inUnit(meters, unit), decimals, grid.hasFields)} ${unit.symbol}`;
}

const SUPERSCRIPTS = "⁰¹²³⁴⁵⁶⁷⁸⁹";

// 9.11 × 10⁻³¹, with this many digits.
export function powerText(value: number, digits = 3): string {
  const [mantissa = "0", exponent = "0"] = value.toExponential(digits - 1).split("e");
  const power = [...exponent.replace("+", "")].map((character) => character === "-" ? "⁻" : SUPERSCRIPTS[Number(character)]).join("");
  return `${mantissa.replace("-", "−")} × 10${power}`;
}

function needsPower(value: number): boolean {
  return value !== 0 && Number.isFinite(value) && (Math.abs(value) < 1e-3 || Math.abs(value) >= 1e5);
}

// A readout: this many decimals, or in a scene with fields a power of ten when those would hide or flood the number.
export function readoutText(value: number, decimals: number, hasFields: boolean): string {
  return hasFields && needsPower(value) ? powerText(value) : value.toFixed(decimals);
}

// This many digits, but no more decimals than asked. A round value leaves out the zeros behind it; a changing one keeps its width.
function digitsText(value: number, digits: number, mostDecimals: number): string {
  const decimals = value === 0 ? 0 : Math.min(mostDecimals, Math.max(0, digits - 1 - Math.floor(Math.log10(Math.abs(value)))));
  const text = value.toFixed(decimals);
  const isRound = Math.abs(Number(text) - value) <= 1e-9 * Math.abs(value);
  return (Number(text) === 0 ? "0" : isRound ? String(Number(text)) : text).replace("-", "−");
}

// A measured value in the panels: this many decimals, or in a scene with fields four digits, as a power of ten when it is tiny or huge.
export function measureText(value: number, decimals: number, hasFields: boolean): string {
  return !hasFields ? value.toFixed(decimals) : needsPower(value) ? powerText(value) : digitsText(value, 4, 6);
}

export interface Measure {
  readonly text: string;
  readonly unit: string;
}

// Satellites are timed in km/s, everything else in m/s.
export function speedMeasure(metersPerSecond: number, isSatellite: boolean, decimals: number, hasFields: boolean): Measure {
  return isSatellite ? { text: measureText(metersPerSecond / 1000, decimals, hasFields), unit: "km/s" } : { text: measureText(metersPerSecond, decimals, hasFields), unit: "m/s" };
}

// A particle's charge in e, any other in µC, always with its sign.
export function chargeMeasure(coulombs: number, isParticle: boolean): Measure {
  const { symbol, si } = OWN_UNITS[isParticle ? "particleCharge" : "charge"];
  return { text: `${coulombs > 0 ? "+" : ""}${measureText(coulombs / si, 2, true)}`, unit: symbol };
}

// A value worked out from stored ones, such as a speed from its components, without the last digit's rounding: 1000 m/s, not 999.9999999999999.
export function withoutNoise(value: number): number {
  return Number(value.toPrecision(15));
}

// One component of a motion. Beside a power of ten, rounding across the motion would look like a part of it.
export function componentOf(part: number, whole: number, hasFields: boolean): number {
  return hasFields && Math.abs(part) < 1e-9 * whole ? 0 : part;
}

function digitCount(value: number): number {
  return value.toExponential().split("e")[0]?.replace(/[-.]/g, "").length ?? 1;
}

// Every digit of a stored value, for a tooltip: 9.1093837139 × 10⁻³¹.
export function exactText(value: number | string): string {
  const text = String(value);
  return text.includes("e") ? powerText(Number(value), digitCount(Number(value))) : text.replace("-", "−");
}

// Six digits are enough to read; the field keeps the exact value it was given.
function shortFieldText(value: number): string {
  return String(Number(value.toPrecision(6))).replace("-", "−");
}

// A number as a field shows it. Scenes without fields keep the plain number unless JavaScript itself would write 9.1e-31.
function fieldNumberText(value: number | string, hasFields: boolean): string {
  const number = Number(value);

  if (!Number.isFinite(number)) {
    return String(value);
  }

  if (hasFields ? needsPower(number) : /\de/i.test(String(number))) {
    // A typed 5.972e24 reads back whole; more digits than that do not fit a field.
    return powerText(number, digitCount(number) === 4 ? 4 : 3);
  }

  return hasFields ? shortFieldText(number) : String(value);
}

const NUMBER_TEXT = /^([+\-−]?(?:\d+\.?\d*|\.\d+))(e[+\-−]?\d+|\s*[×x*]\s*10\s*\^?\s*[+\-−⁻]?[\d⁰¹²³⁴⁵⁶⁷⁸⁹]+)?\s*(.*)$/i;

export interface NumberParts {
  readonly mantissa: string;
  // The power of ten and the unit, as typed.
  readonly tail: string;
  readonly value: number;
  readonly unit: string;
}

// Undefined when the text does not start with a number.
export function splitNumber(text: string): NumberParts | undefined {
  const typed = text.trim();
  const match = NUMBER_TEXT.exec(typed);

  if (match === null) {
    return undefined;
  }

  const [, mantissaText = "", power = "", unit = ""] = match;
  const plain = (part: string) => part.replaceAll("−", "-").replaceAll("⁻", "-").replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (digit) => String(SUPERSCRIPTS.indexOf(digit)));
  const mantissa = plain(mantissaText);
  const exponent = plain(power).replace(/^e|^\s*[×x*]\s*10\s*\^?\s*/i, "");
  return { mantissa, tail: typed.slice(mantissaText.length), value: Number(exponent === "" ? mantissa : `${mantissa}e${exponent}`), unit };
}

// The number a field's text stands for, in SI. `unit` is the field's own unit, one of UNIT_FAMILIES; without one no unit may be typed. NaN when it is neither.
export function parseQuantity(text: string, unit?: string): number {
  const parts = splitNumber(text);

  if (parts === undefined) {
    return Number.NaN;
  }

  if (unit === undefined) {
    return parts.unit === "" ? parts.value : Number.NaN;
  }

  const symbol = parts.unit === "" ? unit : parts.unit.replace(/^[uμ](?=[mC]$)/, "µ");
  const si = familyOf(unit)?.find((candidate) => candidate.symbol === symbol)?.si;
  return si === undefined ? Number.NaN : si === 1 ? parts.value : fromUnit(parts.value, symbol);
}

function familyOf(unit: string): (typeof UNIT_FAMILIES)[number] | undefined {
  return UNIT_FAMILIES.find((family) => family.some(({ symbol }) => symbol === unit));
}

export const siUnitOf = (unit: string): string => familyOf(unit)?.[0]?.symbol ?? unit;

// A whole number of elementary charges is their exact product, as particles store it.
function fromUnit(value: number, unit: string): number {
  const si = familyOf(unit)?.find(({ symbol }) => symbol === unit)?.si ?? 1;
  return unit === "e" ? value * si : Number((value * si).toPrecision(15));
}

// Lengths: "size" follows the grid's unit, "x" and "y" also its zero, "meters" is always in metres. The others have a unit of their own.
export type FieldQuantity = "size" | "x" | "y" | "meters" | "charge" | "particleCharge" | "orbitSpeed";

const OWN_UNITS = { charge: { symbol: "µC", si: 1e-6 }, particleCharge: { symbol: "e", si: ELEMENTARY_CHARGE_COULOMBS }, orbitSpeed: { symbol: "km/s", si: 1000 } } as const;

export interface FieldValue {
  readonly text: string;
  readonly unit?: string;
  readonly zeroMeters: number;
}

export function fieldValue(value: number | string, quantity: FieldQuantity | undefined, grid: GridFrame): FieldValue {
  if (quantity === undefined) {
    return { text: fieldNumberText(value, grid.hasFields), zeroMeters: 0 };
  }

  if (quantity === "charge" || quantity === "particleCharge" || quantity === "orbitSpeed") {
    const { symbol, si } = OWN_UNITS[quantity];
    return { text: fieldNumberText(Number((Number(value) / si).toPrecision(12)), grid.hasFields), unit: symbol, zeroMeters: 0 };
  }

  const meters = Number(value);

  if (quantity === "x" || quantity === "y") {
    const zeroMeters = grid.zeroMeters[quantity];
    return { text: positionText(meters, quantity, grid), unit: positionUnit(meters, quantity, grid).symbol, zeroMeters };
  }

  const unit = quantity === "meters" ? METERS : sizeUnit(meters, grid);
  return { text: grid.hasFields ? shortFieldText(inUnit(meters, unit)) : String(inUnit(meters, unit)), unit: unit.symbol, zeroMeters: 0 };
}

// The grid's unit, or for something far outside a zoomed-in view, such as a ball seen from an atom, the distance's own.
export function positionUnit(meters: number, axis: "x" | "y", grid: GridFrame): LengthUnit {
  const distance = Math.abs(meters - grid.zeroMeters[axis]);
  return grid.hasFields && distance / grid.unit.meters >= 1e5 ? unitUpTo(distance) : grid.unit;
}

export function positionText(meters: number, axis: "x" | "y", grid: GridFrame, decimals = 3): string {
  const value = (meters - grid.zeroMeters[axis]) / positionUnit(meters, axis, grid).meters;

  if (grid.hasFields) {
    return digitsText(value, 5, decimals);
  }

  const text = value.toFixed(decimals);
  return Number(text) === 0 ? (0).toFixed(decimals) : text;
}

// A field's text as SI, for the form that saves it: exact while the field is untouched, the typed text when that is not a number.
export function fieldText(form: HTMLFormElement, name: string): string {
  const input = form.elements.namedItem(name);

  if (!(input instanceof HTMLInputElement)) {
    return "";
  }

  const { si, unit, zero } = input.dataset;

  if (si !== undefined && input.value === input.defaultValue) {
    return si;
  }

  const text = input.value.trim();
  const value = parseQuantity(text, unit) + Number(zero ?? 0);
  return Number.isNaN(value) || (unit === undefined && Number.isFinite(Number(text))) ? text : String(value);
}
