// What the field overlay and the probe work out from a scene: how strong the pull or push of charges and planets is at a point,
// and the lines of equal potential through the canvas. The laws are the engine's; nothing here draws or changes a run.
import type { Body, SceneDefinition, Vector2 } from "@eureka/contracts";
import { electricStrength, gravityStrength } from "@eureka/engine";
import { isPlanet, particleOf } from "./field-objects.js";
import { powerText } from "./length-units.js";

export interface ProbePin {
  readonly id: string;
  readonly pointMeters: Vector2;
}

// Pinned probes are editor state like the ruler's dimensions: never part of the scene, its commands or Undo.
export interface ProbeState {
  readonly pins: readonly ProbePin[];
  readonly selectedId: string | null;
}

export const NO_PROBES: ProbeState = { pins: [], selectedId: null };

// One charge or planet as its potential needs it: strength/r, constant inside the body.
export interface PotentialSource {
  readonly position: Vector2;
  readonly strength: number;
  readonly radiusMeters: number;
}

const UNIT_CHARGE = { kind: "dynamic", chargeCoulombs: 1 } as const;
const UNIT_MASS = { kind: "dynamic", massKilograms: 1 } as const;

const radiusOf = ({ shape }: Body): number => shape.kind === "circle" ? shape.radiusMeters : 0;

// The bodies whose field is drawn. Single particles beside a field region hardly push each other, so theirs is left out.
export function drawnSources(scene: SceneDefinition): Body[] {
  const besideRegion = (scene.regions ?? []).length > 0;
  return scene.bodies.filter((body) => isPlanet(body) || ((body.chargeCoulombs ?? 0) !== 0 && !(besideRegion && particleOf(body) !== undefined)));
}

// ke·q/r in volts.
export function electricSources(bodies: readonly Body[]): PotentialSource[] {
  return bodies.filter((body) => (body.chargeCoulombs ?? 0) !== 0).map((body) => ({ position: body.pose.positionMeters, strength: electricStrength({ kind: "static", chargeCoulombs: body.chargeCoulombs }, UNIT_CHARGE), radiusMeters: radiusOf(body) }));
}

// −G·M/r in joules per kilogram.
export function gravitySources(bodies: readonly Body[]): PotentialSource[] {
  return bodies.filter(isPlanet).map((planet) => ({ position: planet.pose.positionMeters, strength: gravityStrength(planet, UNIT_MASS), radiusMeters: planet.shape.radiusMeters }));
}

export function potentialAt(sources: readonly PotentialSource[], x: number, y: number): number {
  let total = 0;

  for (const { position, strength, radiusMeters } of sources) {
    total += strength / Math.max(Math.hypot(x - position.x, y - position.y), radiusMeters, Number.MIN_VALUE);
  }

  return total;
}

const LEVEL_RANGE = 50;

// The 1, 2, 5 row of potentials between two values, both signs, so the lines of one charge stand at even ratios. Those far below the
// largest are left out: between opposite charges they would crowd where the potential is zero.
export function contourLevels(lowest: number, highest: number): number[] {
  const largest = Math.max(Math.abs(lowest), Math.abs(highest));

  if (!Number.isFinite(largest) || largest === 0) {
    return [];
  }

  const top = Math.ceil(Math.log10(largest));
  const sizes = [0, 1, 2].flatMap((down) => [5, 2, 1].map((digit) => digit * 10 ** (top - down))).filter((size) => size > largest / LEVEL_RANGE);
  return sizes.flatMap((size) => [size, -size]).filter((level) => level > lowest && level < highest);
}

const CELL_PIXELS = 9;
// Potentials worked out per redraw before the cells get coarser, so many charges stay cheap while running.
const MAXIMUM_EVALUATIONS = 60_000;

export interface PotentialGrid {
  readonly lowest: number;
  readonly highest: number;
  // Short lines where the potential has this value, as x, y, x, y in pixels.
  contour(level: number): number[];
}

// The potential over the whole canvas on small square cells. `at` gives it at a screen point.
export function potentialGrid(at: (x: number, y: number) => number, widthPixels: number, heightPixels: number, sourceCount: number): PotentialGrid {
  const cell = Math.max(CELL_PIXELS, Math.sqrt(widthPixels * heightPixels * sourceCount / MAXIMUM_EVALUATIONS));
  const columns = Math.ceil(widthPixels / cell) + 1;
  const rows = Math.ceil(heightPixels / cell) + 1;
  const values = new Float64Array(columns * rows);
  let lowest = Infinity;
  let highest = -Infinity;

  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      const value = at(column * cell, row * cell);
      values[row * columns + column] = value;
      lowest = Math.min(lowest, value);
      highest = Math.max(highest, value);
    }
  }

  function contour(level: number): number[] {
    const lines: number[] = [];
    const crossings: number[] = [];

    // Where the level crosses one side of a cell: a straight guess, corrected twice, so a ring round a charge is round.
    const cross = (x1: number, y1: number, v1: number, x2: number, y2: number, v2: number): void => {
      if (v1 < level === v2 < level) {
        return;
      }

      let low = 0;
      let high = 1;
      let lowValue = v1 - level;
      let highValue = v2 - level;
      let share = lowValue / (lowValue - highValue);

      for (let pass = 0; pass < 2; pass += 1) {
        const value = at(x1 + (x2 - x1) * share, y1 + (y2 - y1) * share) - level;

        if (value < 0 === lowValue < 0) {
          low = share;
          lowValue = value;
        } else {
          high = share;
          highValue = value;
        }

        share = lowValue === highValue ? share : low + (high - low) * lowValue / (lowValue - highValue);
      }

      crossings.push(x1 + (x2 - x1) * share, y1 + (y2 - y1) * share);
    };

    for (let row = 0; row + 1 < rows; row += 1) {
      for (let column = 0; column + 1 < columns; column += 1) {
        const index = row * columns + column;
        const a = values[index] as number;
        const b = values[index + 1] as number;
        const c = values[index + columns + 1] as number;
        const d = values[index + columns] as number;
        const below = a < level;

        if (b < level === below && c < level === below && d < level === below) {
          continue;
        }

        const x = column * cell;
        const y = row * cell;
        crossings.length = 0;
        cross(x, y, a, x + cell, y, b);
        cross(x + cell, y, b, x + cell, y + cell, c);
        cross(x + cell, y + cell, c, x, y + cell, d);
        cross(x, y + cell, d, x, y, a);

        // Four crossings make two lines; the cell's middle says which two corners they cut off.
        if (crossings.length === 8 && at(x + cell / 2, y + cell / 2) < level !== below) {
          crossings.push(crossings.shift() as number, crossings.shift() as number);
        }

        lines.push(...crossings);
      }
    }

    return lines;
  }

  return { lowest, highest, contour };
}

// Four digits, or every one before the point, and a power of ten when they would not fit.
export function readingText(value: number): string {
  const size = Math.abs(value);
  return size !== 0 && (size < 1e-2 || size >= 1e5) ? powerText(value) : Number(value.toPrecision(size >= 1e4 ? 5 : 4)).toLocaleString("en-US", { maximumFractionDigits: 6 }).replace("-", "−");
}
