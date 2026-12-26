// What the field overlay works out from a scene: how strong the pull or push of charges and planets is at a point,
// and the lines of equal potential through the canvas. The laws are the engine's; nothing here draws or changes a run.
import type { Body, SceneDefinition, Vector2 } from "@eureka/contracts";
import { electricStrength, gravityStrength } from "@eureka/engine";
import type { ViewportTransform } from "./coordinates.js";
import { isPlanet, particleOf } from "./field-objects.js";
import { powerText } from "./length-units.js";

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

function potentialAt(sources: readonly PotentialSource[], x: number, y: number): number {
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
// Between several charges or planets, which this redraws whole on every frame of a run.
const CELL_PIXELS_SEVERAL = 14;
// Potentials worked out per redraw before the cells get coarser, so many charges stay cheap while running.
const MAXIMUM_EVALUATIONS = 60_000;

export interface PotentialGrid {
  readonly lowest: number;
  readonly highest: number;
  // For each value, short lines where the potential has it, as x, y, x, y in pixels. One with a point that `keeps` refuses is left out whole.
  // Past the canvas the potential counts as zero, so every line closes.
  contours(levels: readonly number[], keeps?: (x: number, y: number) => boolean): Map<number, number[]>;
}

// The potential over the whole canvas on small square cells.
export function potentialGrid(sources: readonly PotentialSource[], viewport: ViewportTransform): PotentialGrid {
  const { widthPixels, heightPixels, pixelsPerMeter, centerWorldMeters } = viewport;
  const cell = Math.max(sources.length > 1 ? CELL_PIXELS_SEVERAL : CELL_PIXELS, Math.sqrt(widthPixels * heightPixels * sources.length / MAXIMUM_EVALUATIONS));
  const columns = Math.ceil(widthPixels / cell) + 3;
  const rows = Math.ceil(heightPixels / cell) + 3;
  const values = new Float64Array(columns * rows);

  // Plain sums over the rows, source by source: this runs again on every frame while a charge moves.
  for (const { position, strength, radiusMeters } of sources) {
    const nearest = Math.max(radiusMeters, Number.MIN_VALUE);

    for (let row = 0; row < rows; row += 1) {
      const dy = centerWorldMeters.y - ((row - 1) * cell - heightPixels / 2) / pixelsPerMeter - position.y;

      for (let column = 0; column < columns; column += 1) {
        const dx = centerWorldMeters.x + ((column - 1) * cell - widthPixels / 2) / pixelsPerMeter - position.x;
        const index = row * columns + column;
        values[index] = (values[index] as number) + strength / Math.max(Math.sqrt(dx * dx + dy * dy), nearest);
      }
    }
  }

  let lowest = Infinity;
  let highest = -Infinity;

  for (const value of values) {
    lowest = value < lowest ? value : lowest;
    highest = value > highest ? value : highest;
  }

  for (let index = 0; index < values.length; index += 1) {
    const column = index % columns;

    if (index < columns || index >= columns * (rows - 1) || column === 0 || column === columns - 1) {
      values[index] = 0;
    }
  }

  const at = (x: number, y: number): number => potentialAt(sources, centerWorldMeters.x + (x - widthPixels / 2) / pixelsPerMeter, centerWorldMeters.y - (y - heightPixels / 2) / pixelsPerMeter);

  // Where a level crosses the side of a cell: a straight guess, corrected twice, so a ring round a charge is round.
  function cross(level: number, x1: number, y1: number, v1: number, x2: number, y2: number, v2: number, crossings: number[]): void {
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
  }

  function contours(levels: readonly number[], keeps: (x: number, y: number) => boolean = () => true): Map<number, number[]> {
    const found = new Map(levels.map((level) => [level, [] as number[]]));
    // From the lowest up, and shorter each time a line is left out.
    let wanted = [...found.keys()].sort((a, b) => a - b);
    const crossings: number[] = [];

    for (let row = 0; row + 1 < rows; row += 1) {
      for (let column = 0; column + 1 < columns; column += 1) {
        const index = row * columns + column;
        const a = values[index] as number;
        const b = values[index + 1] as number;
        const c = values[index + columns + 1] as number;
        const d = values[index + columns] as number;
        const least = Math.min(a, b, c, d);
        const most = Math.max(a, b, c, d);
        let dropped = false;

        for (let next = 0; next < wanted.length && (wanted[next] as number) <= most; next += 1) {
          const level = wanted[next] as number;

          if (level <= least) {
            continue;
          }

          const x = (column - 1) * cell;
          const y = (row - 1) * cell;
          crossings.length = 0;
          cross(level, x, y, a, x + cell, y, b, crossings);
          cross(level, x + cell, y, b, x + cell, y + cell, c, crossings);
          cross(level, x, y + cell, d, x + cell, y + cell, c, crossings);
          cross(level, x, y, a, x, y + cell, d, crossings);

          for (let point = 0; point < crossings.length; point += 2) {
            if (found.has(level) && !keeps(crossings[point] as number, crossings[point + 1] as number)) {
              found.delete(level);
              dropped = true;
            }
          }

          // Four crossings make two lines; the cell's middle says which two corners they cut off.
          if (crossings.length === 8 && at(x + cell / 2, y + cell / 2) < level !== a < level) {
            crossings.push(crossings.shift() as number, crossings.shift() as number);
          }

          found.get(level)?.push(...crossings);
        }

        if (dropped) {
          wanted = wanted.filter((level) => found.has(level));
        }
      }
    }

    return found;
  }

  return { lowest, highest, contours };
}

// The closed lines that short lines end to end make, each as x, y, x, y.
export function closedLines(segments: readonly number[]): number[][] {
  const key = (end: number) => `${segments[end]},${segments[end + 1]}`;
  // For each point, the ends of lines that are there, as the place of their x.
  const ends = new Map<string, number[]>();

  for (let end = 0; end < segments.length; end += 2) {
    const at = ends.get(key(end));

    if (at === undefined) {
      ends.set(key(end), [end]);
    } else {
      at.push(end);
    }
  }

  const taken = new Set<number>();
  const found: number[][] = [];

  for (let start = 0; start < segments.length; start += 4) {
    const line: number[] = [];

    for (let end: number | undefined = start; end !== undefined && !taken.has(end >> 2);) {
      taken.add(end >> 2);
      line.push(segments[end] as number, segments[end + 1] as number);
      // The same line's other end.
      const other: number = end % 4 === 0 ? end + 2 : end - 2;
      end = ends.get(key(other))?.find((next) => !taken.has(next >> 2));
    }

    if (line.length > 4) {
      found.push(line);
    }
  }

  return found;
}

// Four digits, or every one before the point, and a power of ten when they would not fit.
export function readingText(value: number): string {
  const size = Math.abs(value);
  return size !== 0 && (size < 1e-2 || size >= 1e5) ? powerText(value) : Number(value.toPrecision(size >= 1e4 ? 5 : 4)).toLocaleString("en-US", { maximumFractionDigits: 6 }).replace("-", "−");
}

// The closed line with two more points between every two, on the smooth curve through them all.
export function rounded(line: readonly number[]): number[] {
  const count = line.length / 2;
  const at = (index: number, axis: 0 | 1): number => line[(index + count) % count * 2 + axis] as number;
  const points: number[] = [];

  for (let index = 0; index < count; index += 1) {
    for (const t of [0, 1 / 3, 2 / 3]) {
      for (const axis of [0, 1] as const) {
        const [a, b, c, d] = [at(index - 1, axis), at(index, axis), at(index + 1, axis), at(index + 2, axis)];
        points.push(b + t / 2 * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a))));
      }
    }
  }

  return points;
}
