// Draws white laser light: one white line while its colours travel together, and a fan from red to violet once glass has parted them.
// The light is followed colour by colour, closer where neighbours part. Each stretch of the fan is then a patch of mesh along its rays,
// and every row across it is worked out here: each colour adds its own thin line where it goes, so a narrow fan is white with coloured
// edges and a wide one is a pure spectrum, without a border between the two.
// A colour's place runs from 0 at red to 1 at violet, evenly in 1/λ², which is how glass spreads them.
import type { LightElement, SceneDefinition, SnapshotBody, TracedRay } from "@eureka/contracts";
import { traceOptics } from "@eureka/engine";
import { clamp } from "./art/geometry.js";
import { channels, spectralColor, type Rgb } from "./art/light-colors.js";
import { worldToScreen, type ViewportTransform } from "./coordinates.js";
import { apart, isBetween, isSamePath, lengthOf } from "./light-paths.js";

const [RED_METERS, VIOLET_METERS] = [700e-9, 400e-9];
export const colorAt = (place: number): number => 1 / Math.sqrt((1 - place) / RED_METERS ** 2 + place / VIOLET_METERS ** 2);

const FIRST_GAPS = 24;
const HALVINGS = 14;
const MOST_COLORS = 500;
// Neighbours no farther apart than this are not looked between.
const NEAR_PIXELS = 3;
const BEND_PIXELS = .5;
// Colours whose ways part are still drawn as one until this far from each other.
const TOGETHER_PIXELS = 1;
// A patch bends its rays into one direction, so a wide fan gets several.
const PATCH_RADIANS = .4;

// One colour of a white ray.
export interface ColoredRay {
  readonly place: number;
  readonly ray: TracedRay;
  // Whether the light goes on without a gap to the next colour.
  readonly joinsNext: boolean;
}

// Whether any glass here splits colours; without it a white ray is one line.
const splits = (scene: SceneDefinition): boolean => scene.optics?.some((element) => element.kind === "glass" && (element.dispersionMetersSquared ?? 0) > 0) === true;

export function findColors(light: LightElement, scene: SceneDefinition, bodies: readonly SnapshotBody[], pixelsPerMeter: number, reachPixels: number): ColoredRay[] {
  const others = (scene.optics ?? []).filter(({ kind }) => kind !== "light");
  const follow = (places: readonly number[]) => {
    const { rays } = traceOptics({ ...scene, optics: [...others, ...places.map((place): LightElement => ({ ...light, rayCount: 1, wavelengthMeters: colorAt(place) }))] }, bodies);
    return places.flatMap((place, index) => { const ray = rays[index]; return ray === undefined ? [] : [{ place, ray }]; });
  };
  const count = splits(scene) ? FIRST_GAPS : 1;
  const found = follow(Array.from({ length: count + 1 }, (_, index) => index / count));
  const [reach, near, bend] = [reachPixels / pixelsPerMeter, NEAR_PIXELS / pixelsPerMeter, BEND_PIXELS / pixelsPerMeter];
  const joined = new Set<number>();
  let open = found.slice(1).flatMap((b, index) => { const a = found[index]; return a === undefined ? [] : [{ a, b }]; });

  for (let round = 0; round < HALVINGS && open.length > 0 && found.length < MOST_COLORS; round++) {
    const wide = open.filter(({ a, b }) => {
      const isDone = isSamePath(a.ray, b.ray) && apart(a.ray, b.ray, reach) <= near;
      if (isDone) joined.add(a.place);
      return !isDone;
    });
    const middles = follow(wide.map(({ a, b }) => (a.place + b.place) / 2));
    found.push(...middles);
    open = wide.flatMap(({ a, b }, index) => {
      const middle = middles[index];

      if (middle === undefined) {
        return [];
      }

      if (isBetween(a.ray, middle.ray, b.ray, reach, bend)) {
        joined.add(a.place).add(middle.place);
        return [];
      }

      return [{ a, b: middle }, { a: middle, b }];
    });
  }

  return found.sort((a, b) => a.place - b.place).map((sample) => ({ ...sample, joinsNext: joined.has(sample.place) }));
}

export const PATCH_COLUMNS = 256;
export const PATCH_ROWS = 1024;
const STRIPS = 10;
const LINE_PIXELS = 1.5;
const GLOW_PIXELS = 4.4;
const GLOW_REACH_PIXELS = 12;
const SPOT_PIXELS = 15;
const FINEST_PIXELS = .1;

export interface Patches {
  readonly positions: number[];
  readonly uvs: number[];
  readonly pixels: Uint8Array;
  rows: number;
}

export const emptyPatches = (): Patches => ({ positions: [], uvs: [], pixels: new Uint8Array(PATCH_COLUMNS * PATCH_ROWS * 4), rows: 0 });

const COLOR_STEPS = 256;
const spectrum: readonly Rgb[] = Array.from({ length: COLOR_STEPS + 1 }, (_, step) => channels(spectralColor(colorAt(step / COLOR_STEPS))));
// What turns all colours together into white.
const [redShare, greenShare, blueShare] = [0, 1, 2].map((channel) => COLOR_STEPS / spectrum.reduce((sum, color) => sum + (color[channel] ?? 0), 0)) as [number, number, number];

// How bright light is that has spread over so many pixels, against the line it was. Less dim than it would be, or a wide fan could not be seen.
const brightness = (width: number): number => (1 + width / (2 * LINE_PIXELS)) ** -.06;
// How far it still counts as white light, and as a line that glows.
const whiteness = (width: number): number => 1 / (1 + (width / 7) ** 2);

// One colour of a stretch in pixels: where it starts and ends, seen from the stretch's own start, along its middle ray and across.
interface Strand {
  readonly place: number;
  readonly joinsNext: boolean;
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
  readonly length: number;
}

// Whether two neighbours have come the same way as far as this stretch, and with `toItsEnd` also through it.
function areTogether(a: ColoredRay, b: ColoredRay, stretch: number, reach: number, slack: number, toItsEnd: boolean): boolean {
  if (a.joinsNext) {
    return true;
  }

  const [one, other] = [a.ray.segments[stretch], b.ray.segments[stretch]];

  if (one === undefined || other === undefined || !a.ray.hits.slice(0, stretch).every(({ objectId, kind }, index) => b.ray.hits[index]?.objectId === objectId && b.ray.hits[index]?.kind === kind)) {
    return false;
  }

  const [endA, endB] = [one.endMeters, other.endMeters];
  return Math.hypot(one.startMeters.x - other.startMeters.x, one.startMeters.y - other.startMeters.y) <= slack
    && reach * Math.hypot(one.direction.x - other.direction.x, one.direction.y - other.direction.y) <= slack
    && (!toItsEnd || (endA === undefined || endB === undefined ? endA === endB : Math.hypot(endA.x - endB.x, endA.y - endB.y) <= slack));
}

// Lays one white ray's light as far as it has shot out, in pixels along it.
export function layColors(colors: readonly ColoredRay[], viewport: ViewportTransform, shot: number, size: number, into: Patches): void {
  const { pixelsPerMeter: scale, widthPixels, heightPixels } = viewport;
  const reach = Math.hypot(widthPixels, heightPixels);
  const [reachMeters, slack] = [reach / scale, TOGETHER_PIXELS / scale];
  const done = colors.map(() => 0);

  for (let stretch = 0; colors.some(({ ray }) => ray.segments.length > stretch); stretch++) {
    const strands = colors.map(({ place, joinsNext, ray }): Strand | undefined => {
      const segment = ray.segments[stretch];

      if (segment === undefined) {
        return undefined;
      }

      const { x, y } = worldToScreen(segment.startMeters, viewport);
      return { place, joinsNext, x, y, dx: segment.direction.x, dy: -segment.direction.y, length: lengthOf(segment) * scale };
    });
    const [comes, stays] = [false, true].map((toItsEnd) => colors.map((color, index) => { const next = colors[index + 1]; return next !== undefined && strands[index] !== undefined && strands[index + 1] !== undefined && areTogether(color, next, stretch, reachMeters, slack, toItsEnd); }));

    for (let first = 0; first < colors.length; first++) {
      const start = strands[first];

      if (start === undefined) {
        continue;
      }

      let last = first;

      while (stays?.[last] === true && Math.abs(turnBetween(start, strands[last + 1])) < PATCH_RADIANS) {
        last += 1;
      }

      let [low, high] = [first, last];
      while (comes?.[low - 1] === true) low -= 1;
      while (comes?.[high] === true) high += 1;
      const ray = colors[first]?.ray;
      const isAlone = first === last && (low < first || high > last);

      if (ray !== undefined && !isAlone) {
        const ends = ray.segments.length === stretch + 1 ? ray.ended : "goesOn";
        layPatch(strands.slice(low, high + 1).flatMap((strand) => strand ?? []), first - low, last - low, ray.segments[stretch]?.power ?? 1, ends, shot - (done[first] ?? 0));
      }

      // A fan cut only for its width goes on from the same colour.
      first = stays?.[last] === true && last > first ? last - 1 : last;
    }

    strands.forEach((strand, index) => { done[index] = (done[index] ?? 0) + (strand?.length ?? 0); });
  }

  // The colours from `first` to `last` as one patch. The others came with them, and are there to shine across its sides.
  function layPatch(all: readonly Strand[], first: number, last: number, power: number, ends: TracedRay["ended"] | "goesOn", shotLeft: number): void {
    const [from, to, middle] = [all[first], all[last], all[Math.round((first + last) / 2)]];

    if (from === undefined || to === undefined || middle === undefined) {
      return;
    }

    const { x, y, dx, dy } = middle;
    const far = Math.max(0, (widthPixels / 2 - x) * dx + (heightPixels / 2 - y) * dy) + 2 * reach;
    const whole = Math.min(middle.length, far);
    const nearest = (widthPixels / 2 - x) * dx + (heightPixels / 2 - y) * dy;
    const [begin, end] = [clamp(nearest - reach, 0, whole) / (whole || 1), Math.min(whole, Math.max(0, nearest + reach), shotLeft) / (whole || 1)];

    if (end <= begin) {
      return;
    }

    // As far across from the middle ray as each colour is where that ray has come `along` pixels.
    const lines = all.map((strand) => {
      const facing = Math.max(.05, strand.dx * dx + strand.dy * dy);
      const back = (strand.x - x) * dx + (strand.y - y) * dy;
      const slope = (strand.dy * dx - strand.dx * dy) / facing;
      return { slope, off: (strand.y - y) * dx - (strand.x - x) * dy - slope * back, until: back + strand.length * facing };
    });
    const pointOf = (strand: Strand, share: number) => { const along = share * Math.min(strand.length, far); return { x: strand.x + along * strand.dx, y: strand.y + along * strand.dy }; };
    const widthAt = (share: number) => { const [a, b] = [pointOf(from, share), pointOf(to, share)]; return (b.y - a.y) * dx - (b.x - a.x) * dy; };
    const stops = [begin, end];
    const [widthStart, widthEnd] = [widthAt(0), widthAt(1)];
    const crossing = widthStart / (widthStart - widthEnd);

    if (widthStart * widthEnd < 0) {
      stops.push(crossing);
    }

    // Where the light beside the patch ends.
    for (const [beside, edge] of [[lines[first - 1], from], [lines[last + 1], to]] as const) {
      const [start, length] = [(edge.x - x) * dx + (edge.y - y) * dy, Math.min(edge.length, far) * (edge.dx * dx + edge.dy * dy)];

      if (beside !== undefined && beside.until - start < length) {
        stops.push((beside.until - .2 - start) / length, (beside.until + .2 - start) / length);
      }
    }

    const places = stops.filter((stop) => stop >= begin && stop <= end).sort((a, b) => a - b);
    const shares = [begin];

    for (const [index, next] of places.entries()) {
      const previous = places[index - 1] ?? begin;
      const [a, b] = [Math.abs(widthAt(previous)) + 3, Math.abs(widthAt(next)) + 3];
      const count = clamp(Math.ceil(5 * Math.abs(Math.log2(b / a))), 1, 40);

      for (let step = 1; step <= count && next > previous; step++) {
        shares.push(step === count ? next : previous + (next - previous) * (a * (b / a) ** (step / count) - a) / (b - a));
      }
    }

    const isSpot = (ends === "absorbed" || ends === "sensor") && end === 1;
    const spotRows = isSpot ? 9 : 0;

    if (into.rows + shares.length + spotRows > PATCH_ROWS) {
      return;
    }

    const firstRow = into.rows;
    shares.forEach((share) => { layRow(share, 0, false); });
    addQuads(firstRow);

    if (isSpot) {
      const spotRow = into.rows;
      for (let row = 0; row < spotRows; row++) layRow(1, (2 * row / (spotRows - 1) - 1) * size * SPOT_PIXELS, true);
      addQuads(spotRow);
    }

    function layRow(share: number, beyond: number, inSpot: boolean): void {
      const own = all.slice(first, last + 1).map((strand) => { const point = pointOf(strand, share); return { point, across: (point.y - y) * dx - (point.x - x) * dy }; });
      const edges = [own[0], own.at(-1)] as const;
      const alongAt = (point: { readonly x: number; readonly y: number } | undefined) => point === undefined ? 0 : (point.x - x) * dx + (point.y - y) * dy;
      const alongs = [alongAt(edges[0]?.point), alongAt(edges[1]?.point)] as const;
      const across = lines.map(({ slope, off, until }, index): number | undefined => {
        if (index >= first && index <= last) {
          return own[index - first]?.across;
        }

        const along = index < first ? alongs[0] : alongs[1];
        return along <= until ? off + slope * along : undefined;
      });
      const [sideA, sideB] = [edges[0]?.across ?? 0, edges[1]?.across ?? 0];
      const isTurned = sideB < sideA - .01;
      // Light that is still beside the patch draws its own side.
      const open = [across[first - 1] === undefined, across[last + 1] === undefined] as const;
      const [lowOpen, highOpen] = isTurned ? [open[1], open[0]] : open;
      const width = Math.abs(sideB - sideA);
      const margin = size * (inSpot ? SPOT_PIXELS : 2.5 + (GLOW_REACH_PIXELS - 2.5) * Math.min(1, 6 * whiteness(width)));
      const view = (heightPixels / 2 - y) * dx - (widthPixels / 2 - x) * dy;
      const [lowest, highest] = [view - reach / 2 - 20, view + reach / 2 + 20];
      const lowSide = clamp(Math.min(sideA, sideB) - (lowOpen ? margin : 0), lowest, highest);
      const highSide = clamp(Math.max(sideA, sideB) + (highOpen ? margin : 0), lowest, highest);
      paintRow(across, lowSide, highSide, inSpot ? beyond : undefined);
      const sorted = own.sort((a, b) => a.across - b.across);
      const [outerLow, outerHigh] = [sorted[0], sorted.at(-1)];
      let at = 0;

      for (let strip = 0; strip <= STRIPS; strip++) {
        const wanted = lowSide + (highSide - lowSide) * strip / STRIPS;
        while (at < sorted.length - 2 && (sorted[at + 1]?.across ?? 0) < wanted) at += 1;
        const [a, b] = [sorted[at], sorted[at + 1]];
        const nearEdge = wanted <= (outerLow?.across ?? 0) ? outerLow : wanted >= (outerHigh?.across ?? 0) ? outerHigh : undefined;
        const part = a === undefined || b === undefined || b.across === a.across ? 0 : (wanted - a.across) / (b.across - a.across);
        const point = nearEdge?.point ?? (a === undefined || b === undefined ? { x, y } : { x: a.point.x + part * (b.point.x - a.point.x), y: a.point.y + part * (b.point.y - a.point.y) });
        const outward = nearEdge === undefined ? 0 : wanted - nearEdge.across;
        corners.push(point.x - outward * dy + beyond * dx, point.y + outward * dx + beyond * dy);
      }
    }

    // Each colour as a line of its own; `beyond` is set in the spot where light lands, and is how far this row is from the surface.
    function paintRow(across: readonly (number | undefined)[], lowSide: number, highSide: number, beyond: number | undefined): void {
      // The row is worked out in steps of its own, no finer than can be seen.
      const texel = (highSide - lowSide) / (PATCH_COLUMNS - 1);
      const grain = Math.max(texel, FINEST_PIXELS);
      const count = Math.ceil((highSide - lowSide) / grain) + 1;
      const half = size * (beyond === undefined ? .75 + .75 * power : SPOT_PIXELS * (.35 + .65 * power));
      const widest = Math.max(half + .5, grain);
      const strength = .1 + .9 * power;
      // Steps to each side that one colour's line reaches.
      const pad = Math.ceil(widest / grain);
      const bins = count + 2 * pad;
      found.fill(0, 0, 4 * bins);
      sums.fill(0);
      let [glowRed, glowGreen, glowBlue, glowAt, glowMass] = [0, 0, 0, 0, 0];

      for (let index = 0; index < all.length - 1; index++) {
        const [strand, following, here, next] = [all[index], all[index + 1], across[index], across[index + 1]];

        if (strand === undefined || following === undefined || here === undefined || next === undefined) {
          continue;
        }

        const mass = following.place - strand.place;
        // How wide all colours would be if they were spread like these two.
        const width = Math.abs(next - here) / mass;
        const white = whiteness(width / size);

        // Too far off to shine into this row.
        if (white < .02 && (Math.max(here, next) < lowSide - widest || Math.min(here, next) > highSide + widest)) {
          continue;
        }

        const line = brightness(width / size) * (1 + width / (2 * half)) / (beyond === undefined ? 1 : 1 + width / 60);
        const solid = beyond === undefined ? .7 + .3 * white : .4;
        const steps = Math.max(1, Math.ceil(mass * FIRST_GAPS - .01), Math.min(2 * PATCH_COLUMNS, Math.ceil(4 * Math.abs(next - here) / widest)));

        for (let step = 0; step < steps; step++) {
          const part = (step + .5) / steps;
          const color = spectrum[Math.round((strand.place + part * mass) * COLOR_STEPS)] ?? [1, 1, 1];
          const at = here + part * (next - here);
          const share = mass / steps;
          const red = share * color[0] * (1 + white * (redShare - 1));
          const green = share * color[1] * (1 + white * (greenShare - 1));
          const blue = share * color[2] * (1 + white * (blueShare - 1));
          glowRed += white * red;
          glowGreen += white * green;
          glowBlue += white * blue;
          glowAt += white * share * at;
          glowMass += white * share;
          const bin = (at - lowSide) / grain + pad;
          const low = Math.floor(bin);

          // Shared between the two nearest steps.
          for (let place = low; place <= low + 1; place++) {
            if (place >= 0 && place < bins) {
              const amount = line * (1 - Math.abs(bin - place));
              found[4 * place] = (found[4 * place] ?? 0) + amount * red;
              found[4 * place + 1] = (found[4 * place + 1] ?? 0) + amount * green;
              found[4 * place + 2] = (found[4 * place + 2] ?? 0) + amount * blue;
              found[4 * place + 3] = (found[4 * place + 3] ?? 0) + amount * share * solid;
            }
          }
        }
      }

      // Every colour's light, spread to the width of a line.
      const profile = Array.from({ length: 2 * pad + 1 }, (_, index) => {
        const away = Math.abs(index - pad) * grain;
        return strength * (beyond === undefined ? clamp(widest - away, 0, 1) * Math.min(1, (half + .5) / widest) : spot(Math.hypot(away, beyond) / half));
      });

      for (let bin = 0; bin < bins; bin++) {
        const cover = found[4 * bin + 3] ?? 0;

        if (cover === 0) {
          continue;
        }

        const [red, green, blue] = [found[4 * bin] ?? 0, found[4 * bin + 1] ?? 0, found[4 * bin + 2] ?? 0];

        for (let place = Math.max(0, bin - 2 * pad); place <= Math.min(count - 1, bin); place++) {
          const amount = profile[bin - place] ?? 0;
          sums[4 * place] = (sums[4 * place] ?? 0) + amount * red;
          sums[4 * place + 1] = (sums[4 * place + 1] ?? 0) + amount * green;
          sums[4 * place + 2] = (sums[4 * place + 2] ?? 0) + amount * blue;
          sums[4 * place + 3] = (sums[4 * place + 3] ?? 0) + amount * cover;
        }
      }

      const row = 4 * PATCH_COLUMNS * into.rows;
      const glowMiddle = glowMass === 0 ? 0 : glowAt / glowMass;

      for (let column = 0; column < PATCH_COLUMNS; column++) {
        const step = Math.min(count - 1, column * texel / grain);
        const low = 4 * Math.floor(step);
        const part = step - low / 4;
        const read = (channel: number) => (sums[low + channel] ?? 0) * (1 - part) + (sums[low + 4 + channel] ?? 0) * part;
        const cover = Math.min(1, read(3));
        const away = (lowSide + column * texel - glowMiddle) / size;
        const glow = beyond !== undefined || glowMass < .001 ? 0 : .5 * power * Math.exp(-((away / GLOW_PIXELS) ** 2)) * (1 - cover);
        const place = row + 4 * column;
        into.pixels[place] = 255 * Math.min(1, read(0) + glowRed * glow) + .5;
        into.pixels[place + 1] = 255 * Math.min(1, read(1) + glowGreen * glow) + .5;
        into.pixels[place + 2] = 255 * Math.min(1, read(2) + glowBlue * glow) + .5;
        into.pixels[place + 3] = 255 * Math.min(1, cover + .35 * glow * glowMass) + .5;
      }

      into.rows += 1;
    }

    function addQuads(from: number): void {
      const at = (row: number, strip: number) => 2 * ((row - from) * (STRIPS + 1) + strip);
      const acrossTexture = (strip: number) => (.5 + strip / STRIPS * (PATCH_COLUMNS - 1)) / PATCH_COLUMNS;

      for (let row = from; row < into.rows - 1; row++) {
        for (let strip = 0; strip < STRIPS; strip++) {
          for (const [r, s] of [[row, strip], [row, strip + 1], [row + 1, strip], [row + 1, strip + 1]] as const) {
            into.positions.push(corners[at(r, s)] ?? 0, corners[at(r, s) + 1] ?? 0);
            into.uvs.push(acrossTexture(s), (r + .5) / PATCH_ROWS);
          }
        }
      }

      corners.length = 0;
    }
  }
}

const corners: number[] = [];
// A row's steps, with room for lines beyond both its sides.
const found = new Float64Array(4 * (PATCH_COLUMNS + 2 + 2 * Math.ceil((SPOT_PIXELS + 1) / FINEST_PIXELS)));
const sums = new Float64Array(4 * (PATCH_COLUMNS + 2));

// The glow round the point where light lands, with a bright middle.
const spot = (away: number): number => Math.min(1, .8 * Math.max(0, 1 - away) ** 2 + clamp((.2 - away) * 9, 0, 1));

const turnBetween = (a: Strand, b: Strand | undefined): number => b === undefined ? Infinity : Math.atan2(a.dx * b.dy - a.dy * b.dx, a.dx * b.dx + a.dy * b.dy);
