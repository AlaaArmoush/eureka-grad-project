// Particles, everyday objects and planets move at paces no single clock can show, so a scene that mixes them keeps one run for each
// size. This file sorts a scene's objects by size, says what each size's run contains, and which size a view shows. It only reads
// scenes; the controller owns the runs.
import type { Body, DynamicBody, FieldRegion, SceneDefinition, StaticBody, StaticBoxBody, TargetTrigger, Vector2 } from "@eureka/contracts";
import { surfaceContactGeometry } from "@eureka/engine";
import { jointBodyIds } from "./authoring.js";
import { ROOM_REACH_METERS, hasGravity, isAlone, isByRegion, isEveryday, isParticle, isPlanet, isPoint, isSatellite, regionObject, type EditorObject } from "./field-objects.js";
import { sceneTime } from "./timescale.js";
import { trackLengthMeters } from "./tracks.js";

export type LabSize = "atom" | "room" | "planet";
export type SizeOf = ReadonlyMap<string, LabSize>;

export const SIZE_NAMES: Readonly<Record<LabSize, string>> = { atom: "Atom", room: "Room", planet: "Planet" };
const SMALL_TO_LARGE: readonly LabSize[] = ["atom", "room", "planet"];

// What the view shows, in metres.
export interface ViewFrame {
  readonly center: Vector2;
  readonly widthMeters: number;
  readonly heightMeters: number;
}

// A loose object that falls to a planet for longer than this is timed with the planet.
const LONG_FALL_SECONDS = 60;
// A particle on its own counts as this wide: half the view it is placed in.
const LONE_PARTICLE_METERS = 1e-10;
// Particles this close to each other are shown together.
const NEIGHBOUR_METERS = 4e-10;
// A narrower field region is one for particles.
const SMALLEST_ROOM_REGION_METERS = 1e-3;
// Two particles closer than this count as one thing.
const PARTNER_METERS = 1e-6;
// Another size must fit the view this many times better before it takes over, so a notch of the wheel cannot flicker between two.
const TAKEOVER_RATIO = 3;
// Something this many times wider than the view is only its background.
const BACKGROUND_RATIO = 20;
const GROUND_PLANE_WIDTH_METERS = 100;
// Narrower than this share of the view, an object is only a speck in it.
const SPECK_SHARE = 1 / 500;
// A particle in a field region is drawn until the view is this many times wider than the region.
const VIEWS_PER_REGION = 50;

const NO_GRAVITY: Vector2 = { x: 0, y: 0 };
const isMoving = (body: Body): body is DynamicBody => body.kind === "dynamic";
const distanceBetween = (a: Vector2, b: Vector2): number => Math.hypot(a.x - b.x, a.y - b.y);

// The size of what does not move by itself.
export function sizeOfFixed(object: EditorObject): LabSize {
  if (object.kind === "region") {
    const { widthMeters } = object.shape;
    return widthMeters < SMALLEST_ROOM_REGION_METERS ? "atom" : widthMeters > ROOM_REACH_METERS ? "planet" : "room";
  }

  // Light has no clock; on its own it counts as a room's.
  return isPlanet(object) ? "planet" : isParticle(object) ? "atom" : "room";
}

const sizeOfRegion = (region: FieldRegion): LabSize => sizeOfFixed(regionObject(region));
const isInside = ({ centerMeters, widthMeters, heightMeters }: FieldRegion, { x, y }: Vector2): boolean => Math.abs(x - centerMeters.x) <= widthMeters / 2 && Math.abs(y - centerMeters.y) <= heightMeters / 2;

function sizeOfBody(body: DynamicBody, scene: SceneDefinition): LabSize {
  if (isParticle(body)) {
    return "atom";
  }

  const planets = scene.bodies.filter(isPlanet);

  if (isPoint(body)) {
    return planets.length > 0 ? "planet" : "room";
  }

  const others = scene.bodies.filter((other) => other !== body && isMoving(other));

  // A charged ball with only particles around it is part of their experiment.
  if ((body.chargeCoulombs ?? 0) !== 0 && others.length > 0 && others.every(isParticle)) {
    return "atom";
  }

  const fall = planets.length === 0 || !isAlone(body, scene) ? 0 : sceneTime({ ...scene, environment: { ...scene.environment, gravityMetersPerSecondSquared: NO_GRAVITY }, regions: [], bodies: [...planets, body] }) ?? 0;
  return fall > LONG_FALL_SECONDS ? "planet" : "room";
}

// The size of every moving body. One that has a size keeps it while it moves about: only placing it by hand, tying it or a new planet sorts it again.
export function sortBySize(scene: SceneDefinition, before?: { readonly scene: SceneDefinition; readonly sizeOf: SizeOf }): SizeOf {
  const planetsBefore = new Set(before?.scene.bodies.filter(isPlanet).map(({ id }) => id));
  const newPlanet = scene.bodies.some((body) => isPlanet(body) && !planetsBefore.has(body.id));
  const jointsBefore = new Set(before?.scene.joints?.map(({ id }) => id));
  const tied = new Set(scene.joints?.filter(({ id }) => !jointsBefore.has(id)).flatMap(jointBodyIds));
  const previous = new Map(before?.scene.bodies.map((body) => [body.id, body]));
  return new Map(scene.bodies.filter(isMoving).map((body) => {
    const old = previous.get(body.id);
    const moved = old === undefined || distanceBetween(old.pose.positionMeters, body.pose.positionMeters) > 0;
    return [body.id, (newPlanet || moved || tied.has(body.id) ? undefined : before?.sizeOf.get(body.id)) ?? sizeOfBody(body, scene)];
  }));
}

// The sizes that have a run, from small to large. A planet beside a room that has its own gravity is a place of its own even before
// anything circles it.
export function sizesIn(scene: SceneDefinition, sizeOf: SizeOf): readonly LabSize[] {
  const found = new Set(scene.bodies.flatMap(({ id }) => sizeOf.get(id) ?? []));

  if (found.has("room") && hasGravity(scene) && scene.bodies.some(isPlanet)) {
    found.add("planet");
  }

  // So is a field region far smaller or larger than a room, until a particle in it brings its own clock.
  for (const region of scene.regions ?? []) {
    if (sizeOfRegion(region) !== "room" && !scene.bodies.some((body) => sizeOf.get(body.id) === "atom" && isInside(region, body.pose.positionMeters))) {
      found.add(sizeOfRegion(region));
    }
  }

  return found.size === 0 ? ["room"] : SMALL_TO_LARGE.filter((size) => found.has(size));
}

// The part of a scene that one size's run contains: its own moving bodies, everything larger standing still, nothing smaller. A room
// with its own gravity does not feel a planet as well, and meets one only as solid ground.
export function runSceneOf(scene: SceneDefinition, sizeOf: SizeOf, size: LabSize): SceneDefinition {
  const rank = SMALL_TO_LARGE.indexOf(size);
  const movers = scene.bodies.filter((body) => sizeOf.get(body.id) === size);
  const bodies = scene.bodies.flatMap((body): Body[] => {
    if (isMoving(body)) {
      const larger = SMALL_TO_LARGE.indexOf(sizeOf.get(body.id) ?? "room") > rank;
      return sizeOf.get(body.id) === size ? [body] : larger && !isSatellite(body) ? [standingStill(body)] : [];
    }

    if (isParticle(body)) {
      return size === "atom" ? [body] : [];
    }

    if (!isPlanet(body) || size === "planet" || !hasGravity(scene)) {
      return [body];
    }

    const { id, kind, shape, material, pose } = body;
    return movers.some(({ pose }) => distanceBetween(pose.positionMeters, body.pose.positionMeters) - body.shape.radiusMeters < ROOM_REACH_METERS) ? [{ id, kind, shape, material, pose }] : [];
  });
  const moverIds = new Set(movers.map(({ id }) => id));
  const ids = new Set(bodies.map(({ id }) => id));
  const joints = scene.joints?.filter((joint) => jointBodyIds(joint).some((id) => moverIds.has(id)) && jointBodyIds(joint).every((id) => ids.has(id)));
  const sinusoidalForces = scene.sinusoidalForces?.filter(({ bodyId }) => moverIds.has(bodyId));
  return {
    ...scene,
    bodies,
    ...(joints === undefined ? {} : { joints }),
    ...(sinusoidalForces === undefined ? {} : { sinusoidalForces }),
    ...(scene.regions === undefined ? {} : { regions: scene.regions.filter((region) => SMALL_TO_LARGE.indexOf(sizeOfRegion(region)) >= rank) }),
    ...(size !== "planet" ? {} : { environment: { ...scene.environment, gravityMetersPerSecondSquared: NO_GRAVITY } }),
  };
}

// The scene as one moving body's own run has it.
export function ownScene(scene: SceneDefinition, sizeOf: SizeOf, bodyId: string): SceneDefinition {
  const size = sizeOf.get(bodyId);
  return size === undefined || sizesIn(scene, sizeOf).length === 1 ? scene : runSceneOf(scene, sizeOf, size);
}

function standingStill({ id, shape, material, pose, color, chargeCoulombs }: DynamicBody): StaticBody {
  return { id, kind: "static", shape, material, pose, ...(color === undefined ? {} : { color }), ...(chargeCoulombs === undefined ? {} : { chargeCoulombs }) } as StaticBody;
}

function frameOf(circles: readonly { readonly center: Vector2; readonly radiusMeters: number }[]): ViewFrame {
  const [left, right, bottom, top] = [
    Math.min(...circles.map(({ center, radiusMeters }) => center.x - radiusMeters)), Math.max(...circles.map(({ center, radiusMeters }) => center.x + radiusMeters)),
    Math.min(...circles.map(({ center, radiusMeters }) => center.y - radiusMeters)), Math.max(...circles.map(({ center, radiusMeters }) => center.y + radiusMeters)),
  ];
  return { center: { x: (left + right) / 2, y: (bottom + top) / 2 }, widthMeters: right - left, heightMeters: top - bottom };
}

// One frame around several, measured from the first so that the edges of tiny ones keep their digits.
function around(frames: readonly ViewFrame[]): ViewFrame {
  const [first] = frames as readonly [ViewFrame, ...ViewFrame[]];
  const { x, y } = first.center;
  const [left, right] = [Math.min(...frames.map(({ center, widthMeters }) => center.x - x - widthMeters / 2)), Math.max(...frames.map(({ center, widthMeters }) => center.x - x + widthMeters / 2))];
  const [bottom, top] = [Math.min(...frames.map(({ center, heightMeters }) => center.y - y - heightMeters / 2)), Math.max(...frames.map(({ center, heightMeters }) => center.y - y + heightMeters / 2))];
  return { center: { x: x + (left + right) / 2, y: y + (bottom + top) / 2 }, widthMeters: right - left, heightMeters: top - bottom };
}

function reachOf({ shape }: EditorObject): number {
  return shape.kind === "circle" ? shape.radiusMeters : shape.kind === "box" ? Math.hypot(shape.widthMeters, shape.heightMeters) / 2 : trackLengthMeters(shape) / 2;
}

// The widest view a particle is drawn in: one of a room, whose own dot stands for it in a wider one, or of its larger field region.
export function widestViewMeters(particle: EditorObject, scene: SceneDefinition): number {
  const inRoom = scene.bodies.some((body) => isEveryday(body) && distanceBetween(body.pose.positionMeters, particle.pose.positionMeters) <= ROOM_REACH_METERS);
  return Math.max(ROOM_REACH_METERS, ...(inRoom ? [] : scene.regions ?? []).filter((region) => isByRegion(particle, region)).map(({ widthMeters }) => VIEWS_PER_REGION * widthMeters));
}

// Whether a view shows an object: more than a speck of it, and an edge, since one that fills the view looks like empty paper.
export function isSeen(object: EditorObject, { center, widthMeters, heightMeters }: ViewFrame, scene: SceneDefinition): boolean {
  const isLarge = isParticle(object) ? widthMeters <= widestViewMeters(object, scene) : isSatellite(object) || 2 * reachOf(object) >= SPECK_SHARE * widthMeters;
  const { x, y } = surfaceContactGeometry({ id: "", radiusMeters: 0, positionMeters: center }, object).pointMeters;
  return isLarge && Math.abs(x - center.x) <= widthMeters / 2 && Math.abs(y - center.y) <= heightMeters / 2;
}

export function isGroundPlane(body: Body): body is StaticBoxBody {
  return body.kind === "static" && body.shape.kind === "box" && body.pose.angleRadians === 0 && body.shape.widthMeters >= GROUND_PLANE_WIDTH_METERS;
}

// The everyday objects as rooms: those within reach of each other, the room with the most objects first. Long grounds are left out.
export function roomsOf(scene: SceneDefinition, sizeOf: SizeOf): readonly (readonly (Body | TargetTrigger)[])[] {
  const rooms: (Body | TargetTrigger)[][] = [];

  for (const object of [...scene.bodies.filter((body) => (sizeOf.get(body.id) ?? "room") === "room" && !isPlanet(body) && !isParticle(body) && !isGroundPlane(body)), ...scene.triggers]) {
    const near = rooms.filter((room) => room.some((other) => distanceBetween(other.pose.positionMeters, object.pose.positionMeters) <= ROOM_REACH_METERS));
    near.forEach((room) => rooms.splice(rooms.indexOf(room), 1));
    rooms.push([...near.flat(), object]);
  }

  return rooms.sort((a, b) => b.length - a.length);
}

const frameOfRegion = ({ centerMeters, widthMeters, heightMeters }: FieldRegion): ViewFrame => ({ center: centerMeters, widthMeters, heightMeters });

// A particle with what it goes round, or with the region it is in.
function particleFrame(body: Body, particles: readonly Body[], scene: SceneDefinition): ViewFrame {
  const at = body.pose.positionMeters;
  const partner = particles.filter((other) => other !== body).sort((a, b) => distanceBetween(at, a.pose.positionMeters) - distanceBetween(at, b.pose.positionMeters))[0];
  const apart = partner === undefined ? Infinity : distanceBetween(at, partner.pose.positionMeters);
  const region = scene.regions?.find((candidate) => isInside(candidate, at));

  if (partner !== undefined && apart <= PARTNER_METERS && (region === undefined || sizeOfRegion(region) !== "atom")) {
    // Around the heavier of the two, which hardly moves.
    const massOf = (other: Body): number => isMoving(other) ? other.massKilograms : Infinity;
    return { center: (massOf(partner) < massOf(body) ? body : partner).pose.positionMeters, widthMeters: 2 * apart, heightMeters: 2 * apart };
  }

  // The width is not worked out from edges: millions of metres from zero they round to one point.
  return region === undefined ? { center: at, widthMeters: LONE_PARTICLE_METERS, heightMeters: LONE_PARTICLE_METERS } : frameOfRegion(region);
}

// The particles within reach of one, and of each other.
function neighboursOf(body: Body, particles: readonly Body[]): readonly Body[] {
  const found = [body];

  for (const { pose } of found) {
    found.push(...particles.filter((other) => !found.includes(other) && distanceBetween(pose.positionMeters, other.pose.positionMeters) <= NEIGHBOUR_METERS));
  }

  return found;
}

// Where the things of one size are: each room as a whole, the planets with every full orbit, or the particles beside each other.
export function groupsOf(scene: SceneDefinition, sizeOf: SizeOf, size: LabSize): readonly ViewFrame[] {
  const movers = scene.bodies.filter((body) => sizeOf.get(body.id) === size);

  if (size === "atom") {
    const particles = scene.bodies.filter((body) => isParticle(body) || sizeOf.get(body.id) === "atom");
    const emptyRegions = (scene.regions ?? []).filter((region) => sizeOfRegion(region) === "atom" && !movers.some((body) => isInside(region, body.pose.positionMeters)));
    return [...movers.map((body) => around(neighboursOf(body, particles).map((other) => particleFrame(other, particles, scene)))), ...emptyRegions.map(frameOfRegion)];
  }

  if (size === "room") {
    return roomsOf(scene, sizeOf).map((room) => frameOf(room.map((object) => ({ center: object.pose.positionMeters, radiusMeters: reachOf(object) }))));
  }

  const planets = scene.bodies.filter(isPlanet);
  const circles = [...planets, ...movers].map((body) => {
    const at = body.pose.positionMeters;
    const centre = isSatellite(body) ? [...planets].sort((a, b) => distanceBetween(at, a.pose.positionMeters) - distanceBetween(at, b.pose.positionMeters))[0] : undefined;
    return centre === undefined ? { center: at, radiusMeters: reachOf(body) } : { center: centre.pose.positionMeters, radiusMeters: distanceBetween(at, centre.pose.positionMeters) };
  });
  const frames = [...(circles.length === 0 ? [] : [frameOf(circles)]), ...(scene.regions ?? []).filter((region) => sizeOfRegion(region) === "planet").map(frameOfRegion)];
  return frames.length === 0 ? [] : [around(frames)];
}

// The size whose things fit the view best; the present one unless another is clearly better or it is out of sight.
export function sizeInView(scene: SceneDefinition, sizeOf: SizeOf, present: LabSize, view: ViewFrame): LabSize {
  const sizes = sizesIn(scene, sizeOf);
  const particles = scene.bodies.filter((body) => sizeOf.get(body.id) === "atom");
  // A particle also fits a view of its own, and one of the field region it may be on its way into.
  const alone = particles.flatMap((body) => {
    const frame = { center: body.pose.positionMeters, widthMeters: LONE_PARTICLE_METERS, heightMeters: LONE_PARTICLE_METERS };
    return [frame, ...(scene.regions ?? []).filter((region) => isByRegion(body, region)).map((region) => around([frameOfRegion(region), frame]))];
  });
  const misfit = (size: LabSize): number => Math.min(...[...groupsOf(scene, sizeOf, size), ...(size === "atom" ? alone : [])].filter(({ center, widthMeters, heightMeters }) =>
    widthMeters <= BACKGROUND_RATIO * view.widthMeters && Math.abs(center.x - view.center.x) <= (widthMeters + view.widthMeters) / 2 && Math.abs(center.y - view.center.y) <= (heightMeters + view.heightMeters) / 2,
  ).map(({ widthMeters }) => Math.abs(Math.log(widthMeters / view.widthMeters))));
  const now = sizes.includes(present) ? present : sizes[0] ?? "room";
  const best = sizes.reduce((nearest, size) => misfit(size) < misfit(nearest) ? size : nearest, now);
  return misfit(now) - misfit(best) > Math.log(TAKEOVER_RATIO) ? best : now;
}
