// Shows where the light goes: follows it with the engine, and keeps the last trace while nothing that light met or could meet has changed.
// Rays are one mesh of soft-edged strips and the light between them another, both cut to the canvas first, so they stay right at any zoom
// and light that goes on for ever costs no more than light that ends.
// Over them come the marks: normals and angles, the dashed lines back to where light seems to come from, focal points and sensor numbers.
import type { Body, LightElement, OpticalElement, OpticalTrace, RayHit, SceneDefinition, TracedRay, Vector2 } from "@eureka/contracts";
import { traceOptics } from "@eureka/engine";
import { BufferImageSource, Container, Graphics, Mesh, MeshGeometry, Texture, type Text } from "pixi.js";
import { clamp } from "./art/geometry.js";
import { inksAt } from "./art/palette.js";
import { lightColors } from "./art/light-colors.js";
import { bulbRadius, lightLook } from "./art/optics.js";
import { worldToScreen, type ViewportTransform } from "./coordinates.js";
import { apart, isBetween, isSamePath, lengthOf } from "./light-paths.js";
import { sensorLight } from "./optic-objects.js";
import { clearDrawing, notebookLabel, sameValues, tintLabel, type LabelBox } from "./sketchbook.js";
import { emptyPatches, findColors, layColors, PATCH_COLUMNS, PATCH_ROWS, type ColoredRay } from "./split-light.js";

const FILL_COLOR = 0xffaa3a;
// How far a ray's glow reaches to each side.
const GLOW_PIXELS = 12;
const SPOT_PIXELS = 15;
// A light switched on crosses the canvas in this time.
const SHOOT_MILLISECONDS = 320;
// The picture the strips are cut from: on the left a ray's profile for every power, on the right the spot where one ends.
const TEXTURE_SIZE = 64;
// A lamp or beam fills what lies between its rays: with this cover for its power over this width, less where it spreads and never more
// than the most.
const FILL_COVER = .3;
const FILL_WIDTH_PIXELS = 160;
const MOST_COVER = .42;
// Light spread thinner than this is left out, so a far lamp does not veil the lab.
const LEAST_COVER = .06;
// How wide all of a lamp's or beam's light has become when it is that thin.
const SEEN_WIDTH_PIXELS = FILL_COVER * FILL_WIDTH_PIXELS / LEAST_COVER;
// Edges found for one zoom serve until it has grown by this much.
const ZOOM_STEP = 1.35;
// Rays closer than this are drawn fainter, or many together would be one bright blob.
const RAY_ROOM_PIXELS = 6;
// Closer than this two rays are drawn as one: in a sliver the GPU guesses the light between the corners wrong.
const SLIVER_PIXELS = 3;
// Its own rays, never shown: into how many sectors they part it, how many it may add to find edges, and how often it halves the gap at one.
const SECTORS = 24;
const MOST_RAYS = 1200;
const HALVINGS = 14;
// So many rays, each with its 32 hits, stay within one trace's limit.
const RAYS_PER_TRACE = 120;
const EDGE_PIXELS = .1;
// How far off a straight line between two rays a third may lie for the light between them to be even.
const BEND_PIXELS = 1;
const DASH_PIXELS = 11;
const READING_MILLISECONDS = 100;
// Leaves room for the frame of a selected sensor.
const SENSOR_GAP_PIXELS = 26;
const ARC_PIXELS = 30;
const NORMAL_PIXELS = 46;
// Two marked points closer than this would write over each other.
const MARK_ROOM_PIXELS = 64;
const FAN_ROOM_PIXELS = 170;
// Of light thrown to and fro only this many meetings with one object are marked.
const MOST_MARKS = 4;
// Lines that meet farther off than this many times their distance from each other are parallel but for rounding.
const PARALLEL = 1e7;
// Angles closer than this are written alike.
const SAME_ANGLE = .05 * Math.PI / 180;

// How large light is drawn: finer where a room is small on screen.
const lightSize = (pixelsPerMeter: number): number => clamp(pixelsPerMeter / 150, clamp(pixelsPerMeter / 70, .3, .6), 1);
// How large the marks beside an element are that reaches this far on screen; under the second number there are none.
const markSize = (reachPixels: number): number => Math.min(1, reachPixels / 24);
const LEAST_MARKS = .35;

const reachMetersOf = (object: OpticalElement | Body): number => {
  switch (object.kind) {
    case "light": return Infinity;
    case "mirror": case "sensor": return object.lengthMeters / 2;
    case "lens": return object.heightMeters / 2;
    case "glass": return (object.shape.kind === "block" ? Math.max(object.shape.widthMeters, object.shape.heightMeters) : object.shape.sideMeters) / 2;
    default: return object.shape.kind === "track" ? Infinity : reachOf(object.shape);
  }
};

export interface OpticsSwitches {
  readonly normals: boolean;
  readonly virtualRays: boolean;
}

interface Placed {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly angle: number;
  readonly shape: Body["shape"];
  readonly mirrored: boolean;
}

function lightTexture(wavelengthMeters: LightElement["wavelengthMeters"]): Texture {
  const colors = lightColors(wavelengthMeters);
  const pixels = new Uint8Array(2 * TEXTURE_SIZE * TEXTURE_SIZE * 4);
  const channel = (color: number, shift: number) => (color >> shift & 255) / 255;
  const write = (column: number, row: number, line: number, glow: number, inner: number) => {
    const at = 4 * (row * 2 * TEXTURE_SIZE + column);
    // Colour with little cover adds light to what is behind it; the line itself covers.
    [16, 8, 0].forEach((shift, index) => {
      const solid = channel(colors.body, shift) * (1 - inner) + channel(colors.core, shift) * inner;
      pixels[at + index] = Math.round(255 * Math.min(1, solid * line + channel(colors.glow, shift) * glow * (1 - line)));
    });
    pixels[at + 3] = Math.round(255 * Math.min(1, line + .35 * glow * (1 - line)));
  };

  for (let row = 0; row < TEXTURE_SIZE; row++) {
    const across = Math.abs((row + .5) / TEXTURE_SIZE * 2 - 1) * GLOW_PIXELS;

    for (let column = 0; column < TEXTURE_SIZE; column++) {
      const power = column / (TEXTURE_SIZE - 1);
      const half = .75 + .75 * power;
      const line = clamp(half + .5 - across, 0, 1) * (.1 + .9 * power);
      write(column, row, line, .62 * power * Math.exp(-((across / 4.4) ** 2)), clamp(1.1 - across, 0, 1) * power);
      const away = Math.hypot((row + .5) / TEXTURE_SIZE * 2 - 1, (column + .5) / TEXTURE_SIZE * 2 - 1);
      write(TEXTURE_SIZE + column, row, clamp((.2 - away) * 9, 0, 1), .8 * Math.max(0, 1 - away) ** 2, 1);
    }
  }

  return new Texture({ source: new BufferImageSource({ resource: pixels, width: 2 * TEXTURE_SIZE, height: TEXTURE_SIZE, format: "rgba8unorm", alphaMode: "premultiplied-alpha", scaleMode: "linear" }) });
}

// The part of a line on the canvas or just outside it, as pixels from its start; the length may be endless.
function visiblePart(x: number, y: number, dx: number, dy: number, length: number, { widthPixels, heightPixels }: ViewportTransform): readonly [number, number] | undefined {
  let [enter, leave] = [0, length];

  for (const [step, room] of [[-dx, x + GLOW_PIXELS], [dx, widthPixels + GLOW_PIXELS - x], [-dy, y + GLOW_PIXELS], [dy, heightPixels + GLOW_PIXELS - y]] as const) {
    if (step < 0) {
      enter = Math.max(enter, room / step);
    } else if (step > 0) {
      leave = Math.min(leave, room / step);
    } else if (room < 0) {
      return undefined;
    }
  }

  return enter < leave ? [enter, leave] : undefined;
}

// Only the poses are read, and a fixed body has no velocity.
const posesOf = (scene: SceneDefinition) => scene.bodies.map(({ id, pose }) => ({ id, pose, velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 } }));
const placedOf = (body: Body): Placed => ({ id: body.id, x: body.pose.positionMeters.x, y: body.pose.positionMeters.y, angle: body.pose.angleRadians, shape: body.shape, mirrored: "mirrored" in body && body.mirrored === true });
const isSame = (a: Placed, b: Placed, slackMeters: number): boolean => Math.abs(a.x - b.x) <= slackMeters && Math.abs(a.y - b.y) <= slackMeters && (a.angle === b.angle || a.shape.kind === "circle" || (a.shape.kind === "box" && Math.abs(a.angle - b.angle) * (a.shape.widthMeters + a.shape.heightMeters) <= slackMeters)) && a.shape === b.shape && a.mirrored === b.mirrored;

const reachOf = (shape: Exclude<Body["shape"], { kind: "track" }>): number => 1.001 * (shape.kind === "circle" ? shape.radiusMeters : Math.hypot(shape.widthMeters, shape.heightMeters) / 2);

// Whether a body stands in the light along a ray, or in what lies between it and the next one; only then can it change where the light goes.
function isInLight({ x, y, shape }: Placed, ray: TracedRay, next?: TracedRay): boolean {
  if (shape.kind === "track") {
    return true;
  }

  const reach = reachOf(shape);
  return ray.segments.some((segment, place) => {
    const { startMeters, direction } = segment;
    const other = next?.segments[place];
    const along = clamp((x - startMeters.x) * direction.x + (y - startMeters.y) * direction.y, 0, lengthOf(segment));
    const [nearX, nearY] = [startMeters.x + along * direction.x, startMeters.y + along * direction.y];
    const width = other === undefined ? 0 : Math.abs((nearX - other.startMeters.x) * other.direction.y - (nearY - other.startMeters.y) * other.direction.x);
    return (x - nearX) ** 2 + (y - nearY) ** 2 <= (reach + 1.5 * width) ** 2;
  });
}

interface Filled {
  readonly sectors: readonly Sector[];
  readonly runs: readonly Run[];
}

// What stands elsewhere or looks different to light than before; undefined when there are other bodies.
function movedSince(before: readonly Placed[], now: readonly Placed[], slackMeters = 0): Placed[] | undefined {
  return before.length === now.length && now.every(({ id }, index) => before[index]?.id === id)
    ? now.filter((body, index) => { const old = before[index]; return old === undefined || !isSame(old, body, slackMeters); })
    : undefined;
}

const turned = ({ x, y }: Vector2, angle: number): Vector2 => ({ x: x * Math.cos(angle) - y * Math.sin(angle), y: x * Math.sin(angle) + y * Math.cos(angle) });

// The normal on the side the light comes from: of the two directions that make the known angle with it, the one that also fits how it goes on.
function normalAt(incoming: Vector2, outgoing: Vector2, hit: Exclude<RayHit, { kind: "absorbed" }>): Vector2 {
  const back = { x: -incoming.x, y: -incoming.y };
  const side = hit.kind === "reflected" || hit.kind === "totallyReflected" ? 1 : -1;
  const [one, other] = [1, -1].map((turn) => {
    const normal = turned(back, turn * hit.incomingAngleRadians);
    const expected = turned({ x: side * normal.x, y: side * normal.y }, side * turn * hit.outgoingAngleRadians);
    return { normal, off: Math.hypot(expected.x - outgoing.x, expected.y - outgoing.y) };
  });
  return one !== undefined && other !== undefined && one.off <= other.off ? one.normal : other?.normal ?? back;
}

const samePath = (a: TracedRay, b: TracedRay | undefined, upTo: number): b is TracedRay => b !== undefined && b.lightId === a.lightId && b.segments.length > upTo + 1 && a.hits.slice(0, upTo + 1).every((hit, index) => b.hits[index]?.objectId === hit.objectId && b.hits[index]?.kind === hit.kind);

// One ray of a fill, at its place in the beam or fan from −½ to ½.
interface Sample {
  readonly place: number;
  // As far as light spread like this is seen.
  readonly ray: TracedRay;
  readonly whole: TracedRay;
}

// Rays side by side that meet the same things in the same order, with light all the way from the first to the last.
type Run = readonly Sample[];

interface Gap {
  readonly a: Sample;
  readonly b: Sample;
}

// An equal part of a lamp's or beam's rays, found again by itself when something moves in its light.
interface Sector {
  // Between two rays that go the same way, in no order.
  readonly gaps: readonly Gap[];
  readonly met: ReadonlySet<string>;
}

type Light = Extract<OpticalElement, { kind: "light" }>;

const isWhiteLaser = ({ rayCount, wavelengthMeters }: Light): boolean => rayCount === 1 && wavelengthMeters === "white";

// How far the light of one lamp or beam is seen.
interface Sight {
  // What may gather light that has spread: from there on it is followed to its end.
  readonly gathering: ReadonlySet<string>;
  readonly seenMeters: number;
  // Whether a body can stand in light that is seen.
  isNear(at: Vector2, shape: Body["shape"]): boolean;
}

function sightOf({ centerMeters: { x, y }, beamWidthMeters, spreadRadians }: Light, optics: readonly OpticalElement[], pixelsPerMeter: number): Sight {
  // Off flat mirrors and round bodies light only spreads on.
  const gathering = new Set(optics.flatMap((element) => element.kind === "lens" || element.kind === "glass" || (element.kind === "mirror" && element.radiusMeters !== undefined) ? [element.id] : []));
  const room = SEEN_WIDTH_PIXELS * ZOOM_STEP / pixelsPerMeter - beamWidthMeters;
  const seenMeters = spreadRadians > 0 ? Math.max(0, room / spreadRadians) : room > 0 ? Infinity : 0;
  return {
    gathering,
    seenMeters,
    isNear: (at, shape) => gathering.size > 0 || shape.kind === "track" || Math.hypot(at.x - x, at.y - y) <= seenMeters + beamWidthMeters + reachOf(shape),
  };
}

// A ray up to where the light around it is too thin to be seen, unless it meets something that may gather it again.
function seenPart(ray: TracedRay, seenMeters: number, gathering: ReadonlySet<string>): TracedRay {
  let left = seenMeters;

  for (const [index, segment] of ray.segments.entries()) {
    const length = lengthOf(segment);

    if (length > left) {
      const { startMeters: { x, y }, direction } = segment;
      const end = { ...segment, endMeters: { x: x + left * direction.x, y: y + left * direction.y } };
      return ray.hits.some(({ objectId }) => gathering.has(objectId)) ? ray : { ...ray, segments: [...ray.segments.slice(0, index), end], hits: ray.hits.slice(0, index), ended: "escaped" };
    }

    left -= length;
  }

  return ray;
}

// The light between the rays of one lamp or beam. It is followed with rays of its own: a few at first and one towards every object, then more
// only where two neighbours part or a surface bends, halving the gap until the edge is sharp on screen.
function findSectors(light: Light, sight: Sight, scene: SceneDefinition, bodies: Parameters<typeof traceOptics>[1], pixelsPerMeter: number, reachPixels: number, known: readonly (Sector | undefined)[]): Sector[] {
  const others = (scene.optics ?? []).filter(({ kind }) => kind !== "light");
  const { centerMeters: { x, y }, angleRadians, beamWidthMeters, spreadRadians } = light;
  const [cosine, sine] = [Math.cos(angleRadians), Math.sin(angleRadians)];
  const { gathering, seenMeters, isNear } = sight;
  const [slack, edge] = [BEND_PIXELS / pixelsPerMeter, EDGE_PIXELS / pixelsPerMeter];
  const reach = Math.min(reachPixels / pixelsPerMeter, gathering.size > 0 ? Infinity : seenMeters);
  // Without a pose a body is left out of the trace.
  const near = bodies.filter(({ pose: { positionMeters } }, index) => { const shape = scene.bodies[index]?.shape; return shape !== undefined && isNear(positionMeters, shape); });
  const follow = (places: readonly number[]): Sample[] => {
    const found: Sample[] = [];

    for (let from = 0; from < places.length; from += RAYS_PER_TRACE) {
      const some = places.slice(from, from + RAYS_PER_TRACE);
      const lights = some.map((place): Light => ({ kind: "light", id: light.id, centerMeters: { x: x - place * beamWidthMeters * sine, y: y + place * beamWidthMeters * cosine }, angleRadians: angleRadians + place * spreadRadians, rayCount: 1, beamWidthMeters: 0, spreadRadians: 0 }));
      const { rays } = traceOptics({ ...scene, optics: [...others, ...lights] }, near);
      rays.forEach((ray, index) => found.push({ place: some[index] ?? 0, ray: seenPart(ray, seenMeters, gathering), whole: ray }));
    }

    return found;
  };
  const isWanted = Array.from({ length: SECTORS }, (_, index) => known[index] === undefined);
  const even: (Sample | undefined)[] = Array.from({ length: SECTORS + 1 });
  follow(even.flatMap((_, index) => isWanted[index - 1] === true || isWanted[index] === true ? [index / SECTORS - .5] : [])).forEach((sample) => { even[Math.round((sample.place + .5) * SECTORS)] = sample; });
  // And towards the middle of whatever stands before what the two rays beside it meet, so nothing small is passed over.
  const towards = [...near.map(({ id, pose }) => ({ id, point: pose.positionMeters })), ...others.map(({ id, centerMeters }) => ({ id, point: centerMeters }))].flatMap(({ id, point }) => {
    const [along, across] = [(point.x - x) * cosine + (point.y - y) * sine, (point.y - y) * cosine - (point.x - x) * sine];
    const place = beamWidthMeters > 0 ? (along > 0 ? across / (beamWidthMeters + 2 * along * Math.tan(Math.min(spreadRadians, 3) / 2)) : 1) : Math.atan2(across, along) / spreadRadians;
    const before = Math.floor((place + .5) * SECTORS);
    const beside = [even[before], even[before + 1]];
    const isHidden = beside.every((sample) => { const [first] = (gathering.has(id) ? sample?.whole : sample?.ray)?.segments ?? []; return first === undefined || sample?.whole.hits[0]?.objectId === id || lengthOf(first) < Math.hypot(along, across); });
    return isWanted[before] !== true || isHidden ? [] : [place];
  });
  const first = [...even.flatMap((sample) => sample ?? []), ...follow([...new Set(towards)])].sort((a, b) => a.place - b.place);
  const gaps: Gap[] = [];
  const sectorOf = ({ a, b }: Gap) => Math.floor(((a.place + b.place) / 2 + .5) * SECTORS);
  let open = first.slice(1).map((b, index): Gap => ({ a: first[index] ?? b, b })).filter((gap) => isWanted[sectorOf(gap)] === true);
  let used = first.length;

  for (let round = 0; round < HALVINGS && open.length > 0 && used < MOST_RAYS; round++) {
    const wide = open.filter((gap) => {
      const isSame = isSamePath(gap.a.ray, gap.b.ray);
      // An edge must be found more exactly than light that only bends.
      const isNarrow = apart(gap.a.ray, gap.b.ray, reach) <= (isSame ? SLIVER_PIXELS / pixelsPerMeter : edge);

      if (isNarrow && isSame) {
        gaps.push(gap);
      }

      return !isNarrow;
    });
    const middles = follow(wide.map(({ a, b }) => (a.place + b.place) / 2));
    used += middles.length;
    open = [];

    for (const [index, gap] of wide.entries()) {
      const middle = middles[index];

      if (middle !== undefined) {
        (isBetween(gap.a.ray, middle.ray, gap.b.ray, reach, slack) ? gaps : open).push({ a: gap.a, b: middle }, { a: middle, b: gap.b });
      }
    }
  }

  const found = isWanted.map(() => ({ gaps: [] as Gap[], met: new Set<string>() }));

  for (const gap of gaps) {
    const sector = found[sectorOf(gap)];
    sector?.gaps.push(gap);
    // What stands before a lens or curved mirror matters however thin the light on it is.
    [gap.a, gap.b].forEach(({ ray, whole }) => (gathering.size > 0 ? whole : ray).hits.forEach(({ objectId }) => sector?.met.add(objectId)));
  }

  return found.map((sector, index) => known[index] ?? sector);
}

function runsOf(sectors: readonly Sector[]): Run[] {
  const runs: Sample[][] = [];

  for (const { a, b } of sectors.flatMap(({ gaps }) => gaps).sort((one, other) => one.a.place - other.a.place)) {
    const run = runs.at(-1);
    const end = run?.at(-1);

    if (end?.place === a.place && isSamePath(end.ray, a.ray)) {
      run?.push(b);
    } else {
      runs.push([a, b]);
    }
  }

  return runs;
}

// Many four-cornered pieces in one mesh, which grows when needed.
function createQuads(parent: Container, makeTexture: () => Texture) {
  let texture: Texture | undefined;
  let mesh: Mesh | undefined;
  let capacity = 0;
  let drawn = 0;

  function free(): void {
    const geometry = mesh?.geometry;
    mesh?.destroy();
    geometry?.destroy(true);
    mesh = undefined;
  }

  return {
    // Eight numbers a piece: its corners, two at its start and two at its end, and their places in the texture.
    write(positions: readonly number[], uvs: readonly number[]): void {
      const count = positions.length / 8;

      if (count === 0 && drawn === 0) {
        return;
      }

      if (mesh === undefined || count > capacity) {
        capacity = Math.max(64, 2 ** Math.ceil(Math.log2(count)));
        const indices = new Uint32Array(6 * capacity);

        for (let quad = 0; quad < capacity; quad++) {
          indices.set([4 * quad, 4 * quad + 1, 4 * quad + 2, 4 * quad + 2, 4 * quad + 1, 4 * quad + 3], 6 * quad);
        }

        free();
        texture ??= makeTexture();
        mesh = new Mesh({ geometry: new MeshGeometry({ positions: new Float32Array(8 * capacity), uvs: new Float32Array(8 * capacity), indices }), texture });
        parent.addChild(mesh);
      }

      const { geometry } = mesh;
      geometry.positions.set(positions);
      geometry.uvs.set(uvs);
      // What is left of a longer list lies in one point.
      geometry.positions.fill(0, 8 * count, 8 * Math.max(count, drawn));
      drawn = count;
      geometry.getBuffer("aPosition").update();
      geometry.getBuffer("aUV").update();
    },
    destroy(): void {
      free();
      texture?.destroy(true);
    },
  };
}

const FILL_STEPS = 256;

interface Corner {
  readonly x: number;
  readonly y: number;
  // How far along its ray, in pixels.
  readonly along: number;
  // Its light, as a place in the texture.
  readonly u: number;
}

// Which corners of two rays are the point where they cross, if they do: both have one there.
function crossing(a: readonly Corner[], b: readonly Corner[]): readonly [number, number] | undefined {
  for (let one = 1; one < a.length - 1; one++) {
    const other = b.findIndex(({ x, y }, index) => index > 0 && index < b.length - 1 && Math.abs(x - (a[one]?.x ?? 0)) + Math.abs(y - (a[one]?.y ?? 0)) < .01);

    if (other > 0) {
      return [one, other];
    }
  }

  return undefined;
}

// The light of a fill, from none to the most.
function fillTexture(): Texture {
  const pixels = new Uint8Array(FILL_STEPS * 4);

  for (let step = 0; step < FILL_STEPS; step++) {
    const cover = MOST_COVER * step / (FILL_STEPS - 1);
    [16, 8, 0].forEach((shift, index) => { pixels[4 * step + index] = Math.round(cover * (FILL_COLOR >> shift & 255)); });
    // It adds more light than it covers, so what lies in it stays clear.
    pixels[4 * step + 3] = Math.round(255 * cover * .55);
  }

  return new Texture({ source: new BufferImageSource({ resource: pixels, width: FILL_STEPS, height: 1, format: "rgba8unorm", alphaMode: "premultiplied-alpha", scaleMode: "linear" }) });
}

export function createOpticsLayer() {
  const rays = new Container({ label: "rays", eventMode: "none" });
  const marks = new Container({ label: "light-marks", eventMode: "none" });
  const lines = new Graphics();
  marks.addChild(lines);
  const labels: Text[] = [];
  let usedLabels = 0;
  let boxes: LabelBox[] = [];
  const fills = new Container({ eventMode: "none" });
  const strokes = new Container({ eventMode: "none" });
  rays.addChild(fills, strokes);
  const fillQuads = createQuads(fills, fillTexture);
  // One mesh for the rays of each colour that shines.
  const rayQuads = new Map<LightElement["wavelengthMeters"], ReturnType<typeof createQuads>>();
  // White laser light, whose colours are drawn by themselves.
  const patches = emptyPatches();
  const patchSource = new BufferImageSource({ resource: patches.pixels, width: PATCH_COLUMNS, height: PATCH_ROWS, format: "rgba8unorm", alphaMode: "premultiplied-alpha", scaleMode: "linear" });
  const patchQuads = createQuads(strokes, () => new Texture({ source: patchSource }));
  let whites: { readonly optics: SceneDefinition["optics"]; readonly bodies: readonly Placed[]; readonly scale: number; readonly reach: number; readonly lights: ReadonlyMap<string, readonly ColoredRay[]> } | undefined;
  // The light between the rays of each lamp and beam, and what it was last found for.
  let filled: { readonly optics: SceneDefinition["optics"]; readonly bodies: readonly Placed[]; readonly scale: number; readonly reach: number; readonly lights: ReadonlyMap<string, Filled> } | undefined;
  let trace: OpticalTrace | undefined;
  let traced: { readonly optics: SceneDefinition["optics"]; bodies: readonly Placed[]; readonly met: ReadonlySet<string> } | undefined;
  // When each light that shines was switched on; missing while it has crossed the canvas.
  const shooting = new Map<string, number>();
  let lit: ReadonlySet<string> | undefined;
  let drawnFor: readonly unknown[] = [];
  // The pieces of each light's fill, and the light and view they were laid for.
  let laid = new Map<string, { readonly of: readonly unknown[]; readonly positions: number[]; readonly uvs: number[] }>();
  // The light on each sensor, and what it was measured in.
  let measured: { readonly of: readonly unknown[]; readonly at: number; readonly light: ReadonlyMap<string, number> } | undefined;

  function follow(scene: SceneDefinition): void {
    const bodies = scene.bodies.map(placedOf);
    const last = traced;
    const moved = last?.optics === scene.optics && last !== undefined ? movedSince(last.bodies, bodies) : undefined;

    if (trace !== undefined && last !== undefined && moved?.every((body) => !last.met.has(body.id) && trace?.rays.some((ray) => isInLight(body, ray)) !== true) === true) {
      last.bodies = bodies;
      return;
    }

    trace = traceOptics(scene, posesOf(scene));
    traced = { optics: scene.optics, bodies, met: new Set(trace.rays.flatMap(({ hits }) => hits.map(({ objectId }) => objectId))) };
  }

  function noticeSwitches(optics: readonly OpticalElement[]): void {
    const now = new Set(optics.flatMap((element) => element.kind === "light" && element.off !== true ? [element.id] : []));

    if (lit !== undefined && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      now.forEach((id) => { if (lit?.has(id) !== true) shooting.set(id, performance.now()); });
    }

    shooting.forEach((_, id) => { if (!now.has(id)) shooting.delete(id); });
    lit = now;
  }

  // Strips are collected first, as start, end, half width and place in the texture: a mesh of the right size is made after.
  type Strip = readonly [x0: number, y0: number, x1: number, y1: number, half: number, u0: number, u1: number];

  function writeStrips(strips: readonly Strip[], quads: ReturnType<typeof createQuads>): void {
    const positions: number[] = [];
    const uvs: number[] = [];

    for (const [x0, y0, x1, y1, half, u0, u1] of strips) {
      const length = Math.hypot(x1 - x0, y1 - y0) || 1;
      const [sideX, sideY] = [-(y1 - y0) / length * half, (x1 - x0) / length * half];
      positions.push(x0 + sideX, y0 + sideY, x0 - sideX, y0 - sideY, x1 + sideX, y1 + sideY, x1 - sideX, y1 - sideY);
      uvs.push(u0, 0, u0, 1, u1, 0, u1, 1);
    }

    quads.write(positions, uvs);
  }

  // Finds the light between the rays again, but only of the lamps in whose light something has moved.
  function fill(scene: SceneDefinition, bodies: readonly Placed[], { pixelsPerMeter, widthPixels, heightPixels }: ViewportTransform): ReadonlyMap<string, Filled> {
    const scale = ZOOM_STEP ** Math.ceil(Math.log(pixelsPerMeter) / Math.log(ZOOM_STEP));
    const reach = Math.hypot(widthPixels, heightPixels);
    const last = filled;
    const moved = last !== undefined && last.optics === scene.optics && last.scale === scale && last.reach === reach ? movedSince(last.bodies, bodies, .1 / scale) : undefined;

    if (last !== undefined && moved?.length === 0) {
      return last.lights;
    }

    const poses = posesOf(scene);
    const lights = (scene.optics ?? []).flatMap((element) => {
      if (element.kind !== "light" || element.off === true || lightLook(element) === "laser") {
        return [];
      }

      const before = last?.lights.get(element.id);
      const sight = sightOf(element, scene.optics ?? [], scale);
      const inSight = moved?.filter((body) => sight.isNear(body, body.shape));
      const known = (before?.sectors ?? []).map((sector) => inSight?.every((body) => !sector.met.has(body.id) && !sector.gaps.some(({ a, b }) => isInLight(body, a.ray, b.ray))) === true ? sector : undefined);

      if (before !== undefined && known.every((sector) => sector !== undefined)) {
        return [[element.id, before] as const];
      }

      const sectors = findSectors(element, sight, scene, poses, scale, reach, known);
      return [[element.id, { sectors, runs: runsOf(sectors) }] as const];
    });
    const isSameLight = last !== undefined && moved !== undefined && lights.every(([id, light]) => last.lights.get(id) === light);
    // What has moved too little to matter is still compared with where it stood.
    const placed = moved === undefined || last === undefined ? bodies : bodies.map((body, index) => moved.includes(body) ? body : last.bodies[index] ?? body);
    filled = { optics: scene.optics, bodies: placed, scale, reach, lights: isSameLight ? last.lights : new Map(lights) };
    return filled.lights;
  }

  // Follows the colours of white lasers again, but only of those in whose light something has moved.
  function part(scene: SceneDefinition, bodies: readonly Placed[], { pixelsPerMeter, widthPixels, heightPixels }: ViewportTransform): ReadonlyMap<string, readonly ColoredRay[]> {
    const scale = ZOOM_STEP ** Math.ceil(Math.log(pixelsPerMeter) / Math.log(ZOOM_STEP));
    const reach = Math.hypot(widthPixels, heightPixels);
    const last = whites;
    const moved = last !== undefined && last.optics === scene.optics && last.scale === scale && last.reach === reach ? movedSince(last.bodies, bodies) : undefined;

    if (last !== undefined && moved?.length === 0) {
      return last.lights;
    }

    const lights = (scene.optics ?? []).flatMap((element) => {
      if (element.kind !== "light" || !isWhiteLaser(element) || element.off === true) {
        return [];
      }

      const known = last?.lights.get(element.id);
      const isKnown = known !== undefined && moved?.every((body) => !known.some(({ ray }, index) => ray.hits.some(({ objectId }) => objectId === body.id) || isInLight(body, ray, known[index + 1]?.ray))) === true;
      return [[element.id, isKnown ? known : findColors(element, scene, posesOf(scene), scale, reach)] as const];
    });
    const isSameLight = last !== undefined && moved !== undefined && lights.every(([id, light]) => last.lights.get(id) === light);
    whites = { optics: scene.optics, bodies, scale, reach, lights: isSameLight ? last.lights : new Map(lights) };
    return whites.lights;
  }

  // One ray of a run as corners along it, close together where the light changes fast. They depend on the ray and its two neighbours only,
  // so the light on both its sides meets in the same corners, without a seam.
  function layCorners(run: Run, index: number, place: number, done: number, shot: number, bulb: number, viewport: ViewportTransform): Corner[] {
    const segment = run[index]?.ray.segments[place];

    if (segment === undefined) {
      return [];
    }

    const { pixelsPerMeter: scale, widthPixels, heightPixels } = viewport;
    const reach = Math.hypot(widthPixels, heightPixels);
    const { x, y } = worldToScreen(segment.startMeters, viewport);
    const [dx, dy] = [segment.direction.x, -segment.direction.y];
    // Nothing farther along it than this from the middle of the canvas is seen.
    const nearest = (widthPixels / 2 - x) * dx + (heightPixels / 2 - y) * dy;
    const end = Math.min(lengthOf(segment) * scale, shot - done);
    const high = Math.min(end, Math.max(0, nearest + reach));
    const low = Math.min(high, Math.max(place === 0 ? bulb : 0, nearest - reach));
    const sides = [index - 1, index + 1].flatMap((beside) => {
      const [other, own] = [run[beside], run[index]];
      const line = other?.ray.segments[place];

      if (other === undefined || own === undefined || line === undefined) {
        return [];
      }

      const start = worldToScreen(line.startMeters, viewport);
      const [ox, oy] = [line.direction.x, -line.direction.y];
      // How far this ray is from that one at its start, and how that grows along it.
      return [{ from: (x - start.x) * oy - (y - start.y) * ox, turn: dx * oy - dy * ox, share: Math.abs(other.place - own.place) * segment.power }];
    });
    const share = sides.reduce((sum, side) => sum + side.share, 0);
    const width = (along: number) => Math.max(.25, sides.reduce((sum, { from, turn }) => sum + Math.abs(from + along * turn), 0));
    const corner = (along: number): Corner => {
      const cover = FILL_COVER * share * FILL_WIDTH_PIXELS / width(along) - LEAST_COVER;
      return { x: x + along * dx, y: y + along * dy, along, u: (.5 + clamp(cover / MOST_COVER, 0, 1) * (FILL_STEPS - 1)) / FILL_STEPS };
    };
    const crossings = sides.map(({ from, turn }) => -from / turn).filter((along) => along > low && along < high).sort((a, b) => a - b);
    const corners = [corner(low)];
    let last = low;

    for (const next of [...crossings, high]) {
      const [from, to] = [width(last), width(next)];
      // Brightness falls with the width, so it is measured again each time the width has grown by the same share.
      const count = clamp(Math.ceil(2 * Math.abs(Math.log2(to / from))), 1, 14);

      for (let step = 1; step <= count; step++) {
        corners.push(corner(step === count ? next : last + (next - last) * from * ((to / from) ** (step / count) - 1) / (to - from)));
      }

      last = next;
    }

    return corners;
  }

  // The light between two rays, corner by corner along both.
  function join(a: readonly Corner[], b: readonly Corner[], positions: number[], uvs: number[]): void {
    let [placeA, placeB] = [0, 0];
    const share = (corners: readonly Corner[], place: number) => {
      const [first, last, at] = [corners[0]?.along ?? 0, corners.at(-1)?.along ?? 0, corners[place]?.along];
      return at === undefined ? Infinity : last === first ? 1 : (at - first) / (last - first);
    };

    while (placeA < a.length - 1 || placeB < b.length - 1) {
      const [fromA, fromB] = [a[placeA], b[placeB]];
      const [nextA, nextB] = [share(a, placeA + 1), share(b, placeB + 1)];
      placeA += nextA <= nextB + 1e-3 ? 1 : 0;
      placeB += nextB <= nextA + 1e-3 ? 1 : 0;
      const [toA, toB] = [a[placeA], b[placeB]];

      if (fromA === undefined || fromB === undefined || toA === undefined || toB === undefined) {
        return;
      }

      if (fromA.u > 1 / FILL_STEPS || fromB.u > 1 / FILL_STEPS || toA.u > 1 / FILL_STEPS || toB.u > 1 / FILL_STEPS) {
        positions.push(fromA.x, fromA.y, fromB.x, fromB.y, toA.x, toA.y, toB.x, toB.y);
        uvs.push(fromA.u, .5, fromB.u, .5, toA.u, .5, toB.u, .5);
      }
    }
  }

  // The rays of a run that are far enough apart on this stretch to be drawn, and always its first and last.
  function spread(run: Run, place: number, reachMeters: number, slackMeters: number): number[] {
    const ends = run.flatMap(({ ray }) => ray.segments[place] ?? []).map((segment) => {
      const { startMeters: { x, y }, direction } = segment;
      const length = Math.min(lengthOf(segment), reachMeters);
      return [x, y, x + length * direction.x, y + length * direction.y] as const;
    });
    const isApart = (one = 0, other = 0) => {
      const [a, b] = [ends[one] ?? [0, 0, 0, 0], ends[other] ?? [0, 0, 0, 0]];
      return Math.max(Math.hypot(a[0] - b[0], a[1] - b[1]), Math.hypot(a[2] - b[2], a[3] - b[3])) >= slackMeters;
    };
    const kept = [0];

    for (let index = 1; index < run.length - 1; index++) {
      if (isApart(kept.at(-1), index) && isApart(index, run.length - 1)) {
        kept.push(index);
      }
    }

    return [...kept, run.length - 1];
  }

  // As bright as its power over its width. Where two neighbours cross, the light between them is two triangles.
  function drawFill(lights: ReadonlyMap<string, Filled>, viewport: ViewportTransform, lamps: ReadonlyMap<string, LightElement>): void {
    const { widthPixels, heightPixels, pixelsPerMeter, centerWorldMeters } = viewport;
    const before = laid;
    laid = new Map();

    for (const [lightId, { runs }] of lights) {
      const of = [runs, widthPixels, heightPixels, pixelsPerMeter, centerWorldMeters.x, centerWorldMeters.y, shooting.has(lightId)];
      const last = before.get(lightId);

      if (last !== undefined && !shooting.has(lightId) && sameValues(of, last.of)) {
        laid.set(lightId, last);
        continue;
      }

      const [positions, uvs]: [number[], number[]] = [[], []];
      laid.set(lightId, { of, positions, uvs });
      const shot = shootReach(lightId, viewport);
      const lamp = lamps.get(lightId);
      const bulb = lamp === undefined ? 0 : .9 * bulbRadius(lamp, viewport.pixelsPerMeter);

      for (const run of runs) {
        const done = run.map(() => 0);

        for (let place = 0; place < (run[0]?.ray.segments.length ?? 0); place++) {
          const kept = spread(run, place, Math.hypot(viewport.widthPixels, viewport.heightPixels) / viewport.pixelsPerMeter, SLIVER_PIXELS / viewport.pixelsPerMeter);
          const drawn = kept.flatMap((index) => run[index] ?? []);
          const lines = kept.map((from, index) => layCorners(drawn, index, place, done[from] ?? 0, shot, bulb, viewport));

          for (let index = 1; index < lines.length; index++) {
            const [a, b] = [lines[index - 1] ?? [], lines[index] ?? []];
            const [crossA, crossB] = crossing(a, b) ?? [0, 0];
            join(a.slice(0, crossA + 1), b.slice(0, crossB + 1), positions, uvs);
            join(a.slice(crossA), b.slice(crossB), positions, uvs);
          }

          run.forEach(({ ray }, index) => { const segment = ray.segments[place]; done[index] = (done[index] ?? 0) + (segment === undefined ? 0 : lengthOf(segment) * viewport.pixelsPerMeter); });
        }
      }
    }

    const parts = [...laid.values()];

    if (parts.length !== before.size || parts.some((part) => ![...before.values()].includes(part))) {
      fillQuads.write(parts.flatMap(({ positions }) => positions), parts.flatMap(({ uvs }) => uvs));
    }
  }

  // How far each light has got, in pixels along its rays.
  function shootReach(lightId: string, viewport: ViewportTransform): number {
    const since = shooting.get(lightId);

    if (since === undefined) {
      return Infinity;
    }

    const share = (performance.now() - since) / SHOOT_MILLISECONDS;

    // By then a ray sent to and fro has crossed the canvas several times too.
    if (share >= 2.5) {
      shooting.delete(lightId);
      return Infinity;
    }

    return Math.hypot(viewport.widthPixels, viewport.heightPixels) * share ** 1.6;
  }

  function drawColors(viewport: ViewportTransform, colors: ReadonlyMap<string, readonly ColoredRay[]>): void {
    patches.positions.length = 0;
    patches.uvs.length = 0;
    patches.rows = 0;
    colors.forEach((light, id) => { layColors(light, viewport, shootReach(id, viewport), lightSize(viewport.pixelsPerMeter), patches); });

    if (patches.rows > 0) {
      patchSource.update();
    }

    patchQuads.write(patches.positions, patches.uvs);
  }

  function drawRays({ rays: all }: OpticalTrace, viewport: ViewportTransform, lights: ReadonlyMap<string, Light>, lamps: ReadonlyMap<string, LightElement>): void {
    const strips = new Map<LightElement["wavelengthMeters"], Strip[]>([...rayQuads.keys()].map((color) => [color, []]));
    const reaches = new Map([...lights.keys()].map((id) => [id, shootReach(id, viewport)]));
    const scale = viewport.pixelsPerMeter;
    const place = (power: number) => (.5 + power * (TEXTURE_SIZE - 1)) / (2 * TEXTURE_SIZE);

    for (const { lightId, segments, ended } of all) {
      const light = lights.get(lightId);

      if (light === undefined || isWhiteLaser(light)) {
        continue;
      }

      const { rayCount: count, beamWidthMeters, spreadRadians, wavelengthMeters } = light;
      const own = strips.get(wavelengthMeters) ?? [];
      strips.set(wavelengthMeters, own);
      const reach = reaches.get(lightId) ?? Infinity;
      // Rays side by side are drawn finer, so they stay apart, and all of them where a room is small on screen.
      const size = (count > 1 ? .62 : 1) * lightSize(scale);
      // How strong a ray is for the room it has so far along its way, and from where on it has enough.
      const needed = (count - 1) * RAY_ROOM_PIXELS;
      const shareAt = (along: number) => count === 1 ? 1 : clamp((beamWidthMeters * scale + spreadRadians * along) / needed, .15, 1);
      const roomy = spreadRadians > 0 ? (needed - beamWidthMeters * scale) / spreadRadians : 0;
      let done = 0;

      for (const [index, segment] of segments.entries()) {
        const whole = lengthOf(segment) * scale;
        const length = Math.min(whole, reach - done);

        if (length <= 0) {
          break;
        }

        const { x, y } = worldToScreen(segment.startMeters, viewport);
        const [dx, dy] = [segment.direction.x, -segment.direction.y];
        const power = clamp(segment.power * count, 0, 1) * (count > 1 ? .8 : 1);
        const part = visiblePart(x, y, dx, dy, length, viewport);
        const isLast = index === segments.length - 1;

        if (part !== undefined) {
          const [enter, to] = part;
          // Within a bulb there is only its glow, or the rays would hide it.
          const lamp = index === 0 ? lamps.get(lightId) : undefined;
          const from = lamp === undefined ? enter : Math.min(Math.max(enter, .9 * bulbRadius(lamp, scale)), to);
          const before = done;
          const strip = (a: number, b: number, strength: number) => own.push([x + a * dx, y + a * dy, x + b * dx, y + b * dy, size * GLOW_PIXELS, place(strength * shareAt(before + a)), place(strength * shareAt(before + b))]);

          if (isLast && ended === "cutOff") {
            // Light that is followed no further breaks up on its way.
            const step = Math.min(DASH_PIXELS * 1.8, (to - from) / 5);

            for (let at = from; at < to && step > 0; at += step) {
              strip(at, Math.min(to, at + step * .55), power * (1 - .85 * (at - from) / (to - from)));
            }
          } else {
            const middle = clamp(roomy - done, from, to);
            if (middle > from) strip(from, middle, power);
            if (to > middle) strip(middle, to, power);
          }

          if (isLast && (ended === "absorbed" || ended === "sensor") && length === whole && to === whole) {
            const spot = size * SPOT_PIXELS * (.35 + .65 * power);
            own.push([x + (whole - spot) * dx, y + (whole - spot) * dy, x + (whole + spot) * dx, y + (whole + spot) * dy, spot, .5 + 1 / (4 * TEXTURE_SIZE), 1 - 1 / (4 * TEXTURE_SIZE)]);
          }
        }

        done += whole;
      }
    }

    strips.forEach((own, color) => {
      const quads = rayQuads.get(color) ?? createQuads(strokes, () => lightTexture(color));
      rayQuads.set(color, quads);
      writeStrips(own, quads);
    });
  }

  function write(text: string, x: number, y: number, viewport: ViewportTransform, size = 15): Text {
    let label = labels[usedLabels];

    if (label === undefined) {
      label = notebookLabel("");
      label.anchor.set(.5);
      labels.push(label);
      marks.addChild(label);
    }

    usedLabels += 1;
    const inks = inksAt(viewport.pixelsPerMeter);

    if (label.style.fontSize !== size) {
      label.style.fontSize = size;
    }

    label.text = text;
    tintLabel(label, inks.ink, inks.halo);
    label.position.set(x, y);
    label.visible = true;
    return label;
  }

  function drop(label: Text): void {
    label.visible = false;
    usedLabels -= 1;
  }

  const boxOf = (label: Text): LabelBox => ({ x: label.x - label.width / 2, y: label.y - label.height / 2 + 2, width: label.width, height: label.height - 4 });
  const isFree = (box: LabelBox) => boxes.every((other) => box.x + box.width < other.x || other.x + other.width < box.x || box.y + box.height < other.y || other.y + other.height < box.y);

  function dash(x: number, y: number, dx: number, dy: number, length: number, viewport: ViewportTransform, on = 7, off = 6): void {
    const [from, to] = visiblePart(x, y, dx, dy, length, viewport) ?? [0, 0];

    for (let at = from - from % (on + off); at < to; at += on + off) {
      const [a, b] = [Math.max(at, from), Math.min(at + on, to)];

      if (a < b) {
        lines.moveTo(x + a * dx, y + a * dy).lineTo(x + b * dx, y + b * dy);
      }
    }
  }

  // Measured again when the light has changed, but no more often than the numbers beside the arrows; whether that is still to come.
  function measureSensors(scene: SceneDefinition, of: readonly unknown[]): boolean {
    if (sameValues(of, measured?.of ?? [])) {
      return false;
    }

    if (measured !== undefined && performance.now() - measured.at < READING_MILLISECONDS) {
      return true;
    }

    measured = { of, at: performance.now(), light: sensorLight(scene, posesOf(scene)) };
    return false;
  }

  // The light on each sensor, written past its lower end: the rotate handle stands at the other.
  function drawSensors(light: ReadonlyMap<string, number>, optics: readonly OpticalElement[], viewport: ViewportTransform): void {
    for (const element of optics) {
      const power = light.get(element.id);
      const half = element.kind === "sensor" ? element.lengthMeters * viewport.pixelsPerMeter / 2 : 0;

      const size = markSize(half);

      if (power === undefined || size < LEAST_MARKS) {
        continue;
      }

      const { x, y } = worldToScreen(element.centerMeters, viewport);
      const side = Math.cos(element.angleRadians) < -1e-9 ? -1 : 1;
      const [dx, dy] = [side * Math.sin(element.angleRadians), side * Math.cos(element.angleRadians)];
      const label = write(`${Math.round(100 * power)} %`, 0, 0, viewport, Math.round(clamp(17 * size, 11, 17)));
      const away = half + SENSOR_GAP_PIXELS * size + Math.abs(dx) * label.width / 2 + Math.abs(dy) * label.height / 2;
      label.position.set(x + dx * away, y + dy * away);
      boxes.push(boxOf(label));
    }
  }

  function drawFocalPoints(element: OpticalElement | undefined, viewport: ViewportTransform): void {
    const distances = element?.kind === "lens" ? [element.focalLengthMeters, -element.focalLengthMeters] : element?.kind === "mirror" && element.radiusMeters !== undefined ? [element.radiusMeters / 2] : [];

    if (element === undefined || distances.length === 0) {
      return;
    }

    const inks = inksAt(viewport.pixelsPerMeter);
    const size = markSize(reachMetersOf(element) * viewport.pixelsPerMeter);
    const { x, y } = worldToScreen(element.centerMeters, viewport);
    const [dx, dy] = [Math.cos(element.angleRadians), -Math.sin(element.angleRadians)];

    for (const distance of distances) {
      const [away, side] = [Math.abs(distance) * viewport.pixelsPerMeter, Math.sign(distance)];
      dash(x, y, side * dx, side * dy, away + 26 * size, viewport, 3, 6);
      lines.stroke({ color: inks.muted, width: 1.4, alpha: .8 });
      const [fx, fy] = [x + side * away * dx, y + side * away * dy];

      if (size < LEAST_MARKS || away < 8 || visiblePart(fx, fy, 1, 0, 1, viewport) === undefined) {
        continue;
      }

      lines.circle(fx, fy, 6.4 * size).fill(inks.halo).circle(fx, fy, 4.6 * size).fill(inks.ink);
      // Beside the axis, on its lower side.
      const [sideX, sideY] = dx >= 0 ? [-dy, dx] : [dy, -dx];
      boxes.push(boxOf(write("F", fx + (8 + 12 * size) * sideX, fy + (8 + 12 * size) * sideY, viewport, Math.round(clamp(17 * size, 11, 17)))));
    }
  }

  // For the marks a white ray is one ray as far as its colours go together, and up to the end of the stretch on which they part.
  function markedRays({ rays: all }: OpticalTrace, lights: ReadonlyMap<string, Light>): { readonly rays: readonly TracedRay[]; readonly parting: ReadonlyMap<string, number> } {
    const parting = new Map<string, number>();
    const marked = all.flatMap((ray, index) => {
      const light = lights.get(ray.lightId);

      if (light === undefined || !isWhiteLaser(light)) {
        return [ray];
      }

      if (all[index - 1]?.lightId === ray.lightId) {
        return [];
      }

      const violet = all.filter(({ lightId }) => lightId === ray.lightId).at(-1);
      const parts = ray.hits.findIndex((hit, place) => { const other = violet?.hits[place]; return other === undefined || other.kind !== hit.kind || (hit.kind !== "absorbed" && other.kind !== "absorbed" && Math.abs(hit.outgoingAngleRadians - other.outgoingAngleRadians) > SAME_ANGLE); });

      if (parts < 0) {
        return [ray];
      }

      parting.set(ray.lightId, parts);
      return [{ ...ray, segments: ray.segments.slice(0, parts + 2), hits: ray.hits.slice(0, parts + 1) }];
    });
    return { rays: marked, parting };
  }

  // How far behind a hit the light that leaves it seems to start, in metres; undefined where it gathers or comes from no one place.
  function virtualMeters(all: readonly TracedRay[], index: number, hitIndex: number, count: number, objects: ReadonlyMap<string, OpticalElement | Body>): number | undefined {
    const ray = all[index];
    const hit = ray?.hits[hitIndex];
    const out = ray?.segments[hitIndex + 1];

    if (ray === undefined || hit === undefined || out === undefined || (hit.kind !== "reflected" && hit.kind !== "focused")) {
      return undefined;
    }

    const object = objects.get(hit.objectId);
    const isFlat = object !== undefined && (object.kind === "mirror" ? object.radiusMeters === undefined : "shape" in object && object.kind !== "glass" && object.shape.kind === "box");
    const travelled = () => isFlat ? ray.segments.slice(0, hitIndex + 1).reduce((sum, segment) => sum + lengthOf(segment), 0) : undefined;

    if (count === 1) {
      // A single ray is a very thin parallel beam.
      const cosine = Math.cos(hit.kind === "focused" ? hit.outgoingAngleRadians : hit.incomingAngleRadians);

      if (object?.kind === "lens") {
        return object.focalLengthMeters < 0 ? -object.focalLengthMeters / cosine : undefined;
      }

      if (object?.kind === "mirror" && object.radiusMeters !== undefined) {
        const { direction } = ray.segments[hitIndex] ?? out;
        const isHollow = direction.x * Math.cos(object.angleRadians) + direction.y * Math.sin(object.angleRadians) < 0;
        return isHollow ? undefined : object.radiusMeters * cosine / 2;
      }

      return object !== undefined && "shape" in object && object.shape.kind === "circle" ? object.shape.radiusMeters * cosine / 2 : travelled();
    }

    // Where this ray's line meets its neighbour's, the one nearer the middle first.
    const first = all.findIndex(({ lightId }) => lightId === ray.lightId);
    const inner = index - first < (count - 1) / 2 ? 1 : -1;
    const neighbour = [all[index + inner], all[index - inner]].find((other) => samePath(ray, other, hitIndex))?.segments[hitIndex + 1];

    if (neighbour === undefined) {
      return travelled();
    }

    const [gapX, gapY] = [neighbour.startMeters.x - out.startMeters.x, neighbour.startMeters.y - out.startMeters.y];
    const turn = out.direction.x * neighbour.direction.y - out.direction.y * neighbour.direction.x;
    const along = (gapX * neighbour.direction.y - gapY * neighbour.direction.x) / turn;
    return !Number.isFinite(along) || Math.abs(along) > PARALLEL * Math.hypot(gapX, gapY) ? travelled() : along < 0 ? -along : undefined;
  }

  function drawVirtualRays(all: readonly TracedRay[], counts: ReadonlyMap<string, number>, objects: ReadonlyMap<string, OpticalElement | Body>, viewport: ViewportTransform): void {
    // First a dark edge, so they also read over a bright lamp.
    for (const [color, width, alpha] of [[inksAt(viewport.pixelsPerMeter).halo, 4.4, .7], [0xffe9a3, 1.7, .9]] as const) {
      for (const [index, ray] of all.entries()) {
        const count = counts.get(ray.lightId) ?? 1;
        // Of many rays only where they come from in the end.
        const last = ray.hits.reduce((found, { kind }, place) => (kind === "reflected" || kind === "focused") && ray.segments[place + 1] !== undefined ? place : found, -1);

        for (let place = count === 1 ? 0 : Math.max(0, last); place <= (count === 1 ? Math.min(last, MOST_MARKS - 1) : last); place++) {
          const meters = virtualMeters(all, index, place, count, objects);
          const out = ray.segments[place + 1];

          if (meters !== undefined && out !== undefined) {
            const { x, y } = worldToScreen(out.startMeters, viewport);
            dash(x, y, -out.direction.x, out.direction.y, meters * viewport.pixelsPerMeter, viewport);
          }
        }
      }

      lines.stroke({ color, width, alpha });
    }
  }

  function drawAngles(all: readonly TracedRay[], objects: ReadonlyMap<string, OpticalElement | Body>, parting: ReadonlyMap<string, number>, counts: ReadonlyMap<string, number>, selectedId: string | null, viewport: ViewportTransform): void {
    const inks = inksAt(viewport.pixelsPerMeter);
    const marked: Vector2[] = [];
    // The middle rays of a fan first, so what is left out is at its edges.
    const seen = new Map<string, number>();
    const ordered = all.map((ray) => {
      const place = seen.get(ray.lightId) ?? 0;
      const count = counts.get(ray.lightId) ?? 1;
      seen.set(ray.lightId, place + 1);
      return { ray, count, off: Math.abs(place - Math.floor((count - 1) / 2)) };
    }).sort((a, b) => a.off - b.off);

    for (const { ray, count } of ordered) {
      for (const [index, hit] of ray.hits.entries()) {
        const [before, after] = [ray.segments[index], ray.segments[index + 1]];

        if (before === undefined || after === undefined || hit.kind === "absorbed" || hit.kind === "focused" || (count > 1 && hit.objectId !== selectedId) || ray.hits.slice(0, index).filter(({ objectId }) => objectId === hit.objectId).length >= MOST_MARKS) {
          continue;
        }

        const { x, y } = worldToScreen(hit.pointMeters, viewport);
        const room = count > 1 ? FAN_ROOM_PIXELS : MARK_ROOM_PIXELS;
        const object = objects.get(hit.objectId);
        const size = object === undefined ? 1 : markSize(reachMetersOf(object) * viewport.pixelsPerMeter);

        if (size < LEAST_MARKS || visiblePart(x, y, 1, 0, 1, viewport) === undefined || marked.some((other) => Math.hypot(other.x - x, other.y - y) < room)) {
          continue;
        }

        marked.push({ x, y });
        const normal = normalAt(before.direction, after.direction, hit);
        const up = Math.atan2(-normal.y, normal.x);
        dash(x + size * NORMAL_PIXELS * Math.cos(up), y + size * NORMAL_PIXELS * Math.sin(up), -Math.cos(up), -Math.sin(up), 2 * size * NORMAL_PIXELS, viewport, 6, 4.6);
        lines.stroke({ color: inks.ink, width: 1.6 });
        const passes = hit.kind === "refracted";
        const angles = [
          { from: up, to: Math.atan2(before.direction.y, -before.direction.x), size: hit.incomingAngleRadians },
          { from: passes ? up + Math.PI : up, to: Math.atan2(-after.direction.y, after.direction.x), size: hit.outgoingAngleRadians },
        ];

        for (const [place, { from, to, size: turn }] of angles.entries()) {
          // Each colour leaves at an angle of its own.
          if (place === 1 && parting.get(ray.lightId) === index) {
            continue;
          }

          // Straight back along the normal both angles are the same nothing.
          if (place === 1 && !passes && turn <= .001) {
            continue;
          }

          const way = Math.sin(to - from) < 0 ? -1 : 1;

          if (turn > .01) {
            const radius = size * ARC_PIXELS;
            lines.moveTo(x + radius * Math.cos(from), y + radius * Math.sin(from)).arc(x, y, radius, from, from + way * turn, way < 0);
            lines.stroke({ color: inks.ink, width: 2 });
          }

          const label = write(`${(turn * 180 / Math.PI).toFixed(1)}°`, 0, 0, viewport, Math.round(clamp(15 * size, 11, 15)));
          // Inside the angle where it fits, else further out, else past the ray.
          const spots = ([[turn / 2, 54], [turn / 2, 72], [turn + .5, 50], [turn + .9, 54], [turn / 2, 94]] as const).map(([at, away]) => [at, 16 + size * (away - 16)] as const);
          const fits = spots.some(([at, away]) => {
            label.position.set(x + away * Math.cos(from + way * at), y + away * Math.sin(from + way * at));
            // A narrow angle's number would lie on the ray and the normal.
            return (at > turn || away * Math.sin(turn / 2) > 13 || away > 16 + 74 * size) && isFree(boxOf(label));
          });

          if (fits) {
            boxes.push(boxOf(label));
          } else {
            drop(label);
          }
        }
      }
    }
  }

  // Returns whether a light is still shooting out, so another frame is needed.
  function redraw(scene: SceneDefinition, viewport: ViewportTransform, selectedId: string | null, { normals, virtualRays }: OpticsSwitches): boolean {
    const optics = scene.optics ?? [];

    if (optics.length === 0 && trace === undefined) {
      lit = new Set();
      return false;
    }

    follow(scene);
    noticeSwitches(optics);

    if (trace === undefined) {
      return false;
    }

    const isShooting = shooting.size > 0;
    const lights = fill(scene, traced?.bodies ?? [], viewport);
    const colors = part(scene, traced?.bodies ?? [], viewport);
    const isDue = measureSensors(scene, [trace, lights, colors]);
    const { widthPixels, heightPixels, pixelsPerMeter, centerWorldMeters: { x, y } } = viewport;
    const inputs = [trace, widthPixels, heightPixels, pixelsPerMeter, x, y, selectedId, normals, virtualRays, isShooting, lights, colors, measured?.light];

    if (!isShooting && sameValues(inputs, drawnFor)) {
      return isDue;
    }

    const shining = new Map(optics.flatMap((element) => element.kind === "light" && element.off !== true ? [[element.id, element]] : []));
    const counts = new Map([...shining].map(([id, { rayCount }]) => [id, rayCount]));
    const lamps = new Map(optics.flatMap((element) => element.kind === "light" && lightLook(element) === "lamp" ? [[element.id, element]] : []));
    drawFill(lights, viewport, lamps);
    drawRays(trace, viewport, shining, lamps);
    drawColors(viewport, colors);

    if (sameValues(inputs, drawnFor)) {
      return true;
    }

    drawnFor = inputs;
    clearDrawing(lines);
    usedLabels = 0;
    boxes = [];
    drawSensors(measured?.light ?? new Map(), optics, viewport);
    drawFocalPoints(optics.find(({ id }) => id === selectedId), viewport);

    // They belong to light that has arrived.
    if (!isShooting) {
      const objects = new Map<string, OpticalElement | Body>([...optics, ...scene.bodies].map((object) => [object.id, object]));
      const { rays: marked, parting } = markedRays(trace, shining);
      if (virtualRays) drawVirtualRays(marked, counts, objects, viewport);
      if (normals) drawAngles(marked, objects, parting, counts, selectedId, viewport);
    }

    for (const label of labels.slice(usedLabels)) {
      label.visible = false;
    }

    return isShooting || isDue;
  }

  function destroy(): void {
    fillQuads.destroy();
    rayQuads.forEach((quads) => { quads.destroy(); });
    patchQuads.destroy();
    patchSource.destroy();
    rays.destroy({ children: true });
    marks.destroy({ children: true, context: true, style: true });
  }

  return { rays, marks, redraw, trace: () => trace, destroy };
}
