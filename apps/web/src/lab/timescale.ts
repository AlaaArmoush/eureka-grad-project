// The timescale is what one mark of the timeline stands for; one mark passes each second. This file names the scales the student can
// choose, writes times in the chosen unit, and works out how fast a scene is: which scale suits it, how long its tick should be and
// what is too fast for a scale.
import type { Body, DynamicBody, SceneDefinition, StaticBody, Vector2 } from "@eureka/contracts";
import { electricStrength, gravityStrength, surfaceContactGeometry } from "@eureka/engine";
import { jointBodyIds } from "./authoring.js";

const SMALL_COUNTS = [1, 2, 5, 10, 20, 50, 100, 200, 500];
const CLOCK_COUNTS = [1, 2, 5, 10, 20, 30];

export const TIME_UNITS = [
  { symbol: "as", name: "Attoseconds", seconds: 1e-18, counts: SMALL_COUNTS },
  { symbol: "fs", name: "Femtoseconds", seconds: 1e-15, counts: SMALL_COUNTS },
  { symbol: "ps", name: "Picoseconds", seconds: 1e-12, counts: SMALL_COUNTS },
  { symbol: "ns", name: "Nanoseconds", seconds: 1e-9, counts: SMALL_COUNTS },
  { symbol: "µs", name: "Microseconds", seconds: 1e-6, counts: SMALL_COUNTS },
  { symbol: "ms", name: "Milliseconds", seconds: 1e-3, counts: SMALL_COUNTS },
  { symbol: "s", name: "Seconds", seconds: 1, counts: CLOCK_COUNTS },
  { symbol: "min", name: "Minutes", seconds: 60, counts: CLOCK_COUNTS },
  { symbol: "h", name: "Hours", seconds: 3600, counts: [1, 2, 5, 12] },
  { symbol: "d", name: "Days", seconds: 86400, counts: [1, 2, 5, 10, 20, 50, 100] },
  { symbol: "yr", name: "Years", seconds: 31557600, counts: [1, 2, 5, 10, 20, 50, 100] },
] as const;

export type TimeUnit = (typeof TIME_UNITS)[number];

export interface Timescale {
  readonly unit: TimeUnit;
  readonly count: number;
  readonly seconds: number;
}

export const TIMESCALES: readonly Timescale[] = TIME_UNITS.flatMap((unit) => unit.counts.map((count) => ({ unit, count, seconds: count * unit.seconds })));

// The nearest scale by ratio, as its place in the list.
export function timescaleIndex(seconds: number): number {
  const distance = (scale: Timescale): number => Math.abs(Math.log(scale.seconds / seconds));
  return TIMESCALES.reduce((best, scale, index) => distance(scale) < distance(TIMESCALES[best] as Timescale) ? index : best, 0);
}

export const timescaleOf = (seconds: number): Timescale => TIMESCALES[timescaleIndex(seconds)] as Timescale;

export const timescaleText = ({ count, unit }: Timescale): string => `${count} ${unit.symbol}`;

// A time written in the chosen scale's unit.
export function timeText(seconds: number, timescaleSeconds: number, decimals = 3): string {
  const { unit } = timescaleOf(timescaleSeconds);
  return `${(seconds / unit.seconds).toFixed(decimals)} ${unit.symbol}`;
}

// Everyday scenes keep this tick; a scene much faster or slower gets TICKS_PER_SCENE_TIME ticks in its own time.
const EVERYDAY_TICK_SECONDS = 1 / 60;
const EVERYDAY_SECONDS = { shortest: 0.1, longest: 60 };
const TICKS_PER_SCENE_TIME = 90;
// What an ordinary body no field acts on counts as.
const EVERYDAY_SCENE_SECONDS = 2;
// Closer than this share of the distance between centres, a body lies on the surface.
const RESTING_GAP_SHARE = 1e-9;
// The same for balls and boxes held by their charges, where the gap is measured as if a box were round.
const TOUCHING_GAP_SHARE = 0.1;
// Ordinary objects closer than this share of the smaller one's size touch: a box put on another stands a hair above it.
const STACKED_GAP_SHARE = 0.01;
// The suggested scale shows the scene's own time in this many seconds.
const WATCHED_SECONDS = 1.5;
const SUGGEST_BEYOND_RATIO = 30;
// What needs more ticks for one mark than this, two minutes of everyday motion, is held still. Never a measured speed, so a run is
// the same on every computer.
const MOST_TICKS_PER_MARK = 7200;

const NO_VELOCITY: Vector2 = { x: 0, y: 0 };
const velocityOf = (body: Body): Vector2 => body.kind === "dynamic" ? body.velocity.linearMetersPerSecond : NO_VELOCITY;
const reachOf = ({ shape }: Body): number => shape.kind === "circle" ? shape.radiusMeters : shape.kind === "box" ? Math.min(shape.widthMeters, shape.heightMeters) / 2 : 0;
const isPoint = (body: Body): boolean => body.kind === "dynamic" && body.shape.kind === "circle" && "point" in body && body.point === true;

// Neither a particle, a satellite nor a planet.
const isOrdinary = (body: Body): boolean => !isPoint(body) && !("attractingMassKilograms" in body);

function touches(a: Body, b: Body): boolean {
  const room = STACKED_GAP_SHARE * Math.min(...[a, b].map(reachOf).filter((reach) => reach > 0));
  // A box touches with a corner, or with the middle of a side.
  const isOn = ({ shape, pose: { positionMeters: { x, y }, angleRadians } }: Body, reach: number, other: Body): boolean => {
    const [cosine, sine] = [Math.cos(angleRadians) / 2, Math.sin(angleRadians) / 2];
    const corners = shape.kind !== "box" ? [] : [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([right = 0, up = 0]) => ({
      x: x + right * shape.widthMeters * cosine - up * shape.heightMeters * sine,
      y: y + right * shape.widthMeters * sine + up * shape.heightMeters * cosine,
    }));
    const clearance = (positionMeters: Vector2, radiusMeters: number): number => surfaceContactGeometry({ id: "", radiusMeters, positionMeters }, other).clearanceMeters;
    return shape.kind !== "track" && (clearance({ x, y }, reach) <= room || corners.some((corner) => clearance(corner, 0) <= room));
  };
  return isOn(a, reachOf(a), b) || isOn(b, reachOf(b), a);
}

function hasFields(scene: SceneDefinition): boolean {
  return (scene.regions ?? []).length > 0 || scene.bodies.some((body) => isPoint(body) || (body.chargeCoulombs ?? 0) !== 0 || ("attractingMassKilograms" in body && (body.attractingMassKilograms ?? 0) !== 0));
}

// The times one charge or planet gives a moving body: crossing twice their distance, and falling in or being pushed away.
function pairTimes(body: DynamicBody, other: Body): number[] {
  const strength = electricStrength(body, other) + gravityStrength(body, other);

  if (strength === 0) {
    return [];
  }

  const offset = { x: body.pose.positionMeters.x - other.pose.positionMeters.x, y: body.pose.positionMeters.y - other.pose.positionMeters.y };
  const velocity = { x: velocityOf(body).x - velocityOf(other).x, y: velocityOf(body).y - velocityOf(other).y };
  const distance = Math.hypot(offset.x, offset.y);
  const speed = Math.hypot(velocity.x, velocity.y);
  const gap = distance - reachOf(body) - reachOf(other);

  // Lying on a planet or against an opposite charge: still, or rolling along it at an everyday pace.
  const isExact = isPoint(body) || isPoint(other) || gravityStrength(body, other) !== 0;
  if (strength < 0 && gap <= (isExact ? RESTING_GAP_SHARE : TOUCHING_GAP_SHARE) * distance) {
    return speed === 0 || isPoint(body) ? [] : [EVERYDAY_SCENE_SECONDS];
  }

  const acceleration = Math.abs(strength) / distance ** 2 * (1 / body.massKilograms + (other.kind === "dynamic" ? 1 / other.massKilograms : 0));
  const sideways = (offset.x * velocity.y - offset.y * velocity.x) / distance;
  const inward = acceleration - sideways ** 2 / distance;
  return [2 * distance / speed, strength > 0 ? Math.sqrt(2 * distance / acceleration) : inward > 0 ? Math.sqrt(2 * gap / inward) : Infinity];
}

function regionTimes(body: DynamicBody, regions: NonNullable<SceneDefinition["regions"]>): number[] {
  const chargePerMass = Math.abs(body.chargeCoulombs ?? 0) / body.massKilograms;
  const speed = Math.hypot(velocityOf(body).x, velocityOf(body).y);
  return chargePerMass === 0 ? [] : regions.flatMap(({ widthMeters, electricFieldNewtonsPerCoulomb: electric, magneticFieldTeslas: magnetic }) => [
    widthMeters / speed,
    Math.sqrt(2 * widthMeters / (chargePerMass * Math.hypot(electric?.x ?? 0, electric?.y ?? 0))),
    // A charge at rest feels no magnetic force, so it does not turn.
    speed === 0 ? Infinity : 2 * Math.PI / (chargePerMass * Math.abs(magnetic ?? 0)),
  ]);
}

// Tied, driven, or touching another ordinary object, a body swings, slides or falls over at an everyday pace whatever pulls it.
function isInEverydayCompany(body: DynamicBody, others: readonly Body[], scene: SceneDefinition): boolean {
  return (scene.joints ?? []).some((joint) => jointBodyIds(joint).includes(body.id)) ||
    (scene.sinusoidalForces ?? []).some(({ bodyId }) => bodyId === body.id) ||
    (isOrdinary(body) && others.some((other) => isOrdinary(other) && touches(body, other)));
}

// The time in which an ordinary body that a planet pulls would reach the nearest fixed surface, everyday at the quickest.
function surfaceTime(body: DynamicBody, others: readonly Body[]): number {
  const { x, y } = body.pose.positionMeters;
  const distanceTo = ({ pose: { positionMeters } }: Body): number => Math.hypot(positionMeters.x - x, positionMeters.y - y);
  const pull = Math.max(0, ...others.map((other) => -gravityStrength(body, other) / distanceTo(other) ** 2 / body.massKilograms));
  const speed = Math.hypot(velocityOf(body).x, velocityOf(body).y);
  const distance = isOrdinary(body) ? Math.min(...others.filter((other) => other.kind === "static" && isOrdinary(other)).map(distanceTo)) : Infinity;
  return pull === 0 ? Infinity : Math.max(EVERYDAY_SCENE_SECONDS, Math.min(distance / speed, Math.sqrt(2 * distance / pull)));
}

// How long one moving body takes to do something worth watching; Infinity when nothing in the scene says.
function bodyTime(body: DynamicBody, scene: SceneDefinition, viewWidthMeters: number): number {
  const { x: gravityX, y: gravityY } = scene.environment.gravityMetersPerSecondSquared;
  const falling = gravityX !== 0 || gravityY !== 0;
  const others = scene.bodies.filter((other) => other !== body);
  const times = [...others.flatMap((other) => pairTimes(body, other)), ...regionTimes(body, scene.regions ?? [])];

  // An ordinary body falls and collides at an everyday pace, however weak the fields on it are; only a planet's own gravity sets another.
  if ((!isPoint(body) && (falling || (!times.some(Number.isFinite) && !others.some((other) => gravityStrength(body, other) !== 0)))) || isInEverydayCompany(body, others, scene)) {
    return Math.min(...times, EVERYDAY_SCENE_SECONDS);
  }

  if (times.length > 0 || others.some((other) => electricStrength(body, other) + gravityStrength(body, other) !== 0)) {
    return Math.min(...times, surfaceTime(body, others));
  }

  // A particle nothing acts on crosses the scene to the nearest other object, or the view when it is alone.
  const { x, y } = body.pose.positionMeters;
  const distance = others.length === 0 ? viewWidthMeters : Math.min(...others.map((other) => Math.hypot(other.pose.positionMeters.x - x, other.pose.positionMeters.y - y)));
  return distance / Math.hypot(velocityOf(body).x, velocityOf(body).y);
}

const isMoving = (body: Body): body is DynamicBody => body.kind === "dynamic";

// The time of the quickest moving body; undefined when nothing in the scene says. A particle alone crosses the view, when its width is given.
export function sceneTime(scene: SceneDefinition, viewWidthMeters = Infinity): number | undefined {
  if (!hasFields(scene)) {
    return EVERYDAY_SCENE_SECONDS;
  }

  const shortest = Math.min(...scene.bodies.filter(isMoving).map((body) => bodyTime(body, scene, viewWidthMeters)));
  return shortest > 0 && Number.isFinite(shortest) ? shortest : undefined;
}

function fittingTickSeconds(seconds: number): number {
  return seconds >= EVERYDAY_SECONDS.shortest && seconds <= EVERYDAY_SECONDS.longest ? EVERYDAY_TICK_SECONDS : seconds / TICKS_PER_SCENE_TIME;
}

// The moving bodies in groups that are tied together or touch.
function connectedGroups(scene: SceneDefinition): ReadonlySet<readonly DynamicBody[]> {
  const moving = scene.bodies.filter(isMoving);
  const groupOf = new Map<string, readonly DynamicBody[]>(moving.map((body) => [body.id, [body]]));
  const connect = (ids: readonly string[]): void => {
    const group = [...new Set(ids.flatMap((id) => groupOf.get(id) ?? []))];
    group.forEach(({ id }) => groupOf.set(id, group));
  };
  scene.joints?.forEach((joint) => connect(jointBodyIds(joint)));
  moving.forEach((body, index) => moving.slice(index + 1).filter((other) => isOrdinary(body) && isOrdinary(other) && touches(body, other)).forEach((other) => connect([body.id, other.id])));
  return new Set(groupOf.values());
}

// The scene as the engine runs it: what is held is a fixed body without its joints and drives. A held particle or satellite is left out,
// or it would stop a ball like a nail.
export function withHeld(scene: SceneDefinition, heldIds: ReadonlySet<string>): SceneDefinition {
  if (heldIds.size === 0) {
    return scene;
  }

  const fixed = ({ id, shape, material, pose, color, chargeCoulombs }: DynamicBody): StaticBody =>
    ({ id, kind: "static", shape, material, pose, ...(color === undefined ? {} : { color }), ...(chargeCoulombs === undefined ? {} : { chargeCoulombs }) }) as StaticBody;
  return {
    ...scene,
    bodies: scene.bodies.flatMap((body) => !isMoving(body) || !heldIds.has(body.id) ? [body] : isPoint(body) ? [] : [fixed(body)]),
    ...(scene.joints === undefined ? {} : { joints: scene.joints.filter((joint) => !jointBodyIds(joint).some((id) => heldIds.has(id))) }),
    ...(scene.sinusoidalForces === undefined ? {} : { sinusoidalForces: scene.sinusoidalForces.filter(({ bodyId }) => !heldIds.has(bodyId)) }),
  };
}

// The bodies a scale is too long for; undefined when they are all that moves.
export function tooFastFor(scene: SceneDefinition, timescaleSeconds: number): ReadonlySet<string> | undefined {
  const heldIds = new Set<string>();

  // Again until nothing changes: a held group can be the fixed surface that quickens a body beside it.
  for (;;) {
    const rest = withHeld(scene, heldIds);
    // A particle alone has no time of its own, so the view never decides.
    const times = new Map(rest.bodies.filter(isMoving).map((body) => [body.id, bodyTime(body, rest, Infinity)]));
    const fastIds = new Set([...times].filter(([, seconds]) => timescaleSeconds > MOST_TICKS_PER_MARK * fittingTickSeconds(seconds)).map(([id]) => id));

    if (fastIds.size === 0) {
      return heldIds.size === 0 || [...times.values()].some(Number.isFinite) ? heldIds : undefined;
    }

    [...connectedGroups(rest)].filter((group) => group.some(({ id }) => fastIds.has(id))).flat().forEach(({ id }) => heldIds.add(id));
  }
}

// The time a scale should suit: that of what runs at the chosen one, or of the slowest body when all of them are too fast for it.
export function watchedTime(scene: SceneDefinition, timescaleSeconds: number, viewWidthMeters?: number): number | undefined {
  const heldIds = tooFastFor(scene, timescaleSeconds);
  return heldIds === undefined
    ? Math.max(...scene.bodies.filter(isMoving).map((body) => bodyTime(body, scene, Infinity)).filter(Number.isFinite))
    : sceneTime(withHeld(scene, heldIds), viewWidthMeters);
}

export const suitedTimescale = (sceneSeconds: number): Timescale => timescaleOf(sceneSeconds / WATCHED_SECONDS);

// The scale to offer beside the chosen one; undefined when the chosen one is near enough.
export function suggestTimescale(sceneSeconds: number | undefined, timescaleSeconds: number): Timescale | undefined {
  if (sceneSeconds === undefined) {
    return undefined;
  }

  const suited = suitedTimescale(sceneSeconds);
  return Math.abs(Math.log(suited.seconds / timescaleSeconds)) > Math.log(SUGGEST_BEYOND_RATIO) ? suited : undefined;
}

// The same scene with the tick its own time needs.
export function withFittingTick<T extends SceneDefinition>(scene: T, viewWidthMeters?: number): T {
  const fixedTimeStepSeconds = fittingTickSeconds(sceneTime(scene, viewWidthMeters) ?? EVERYDAY_SCENE_SECONDS);
  return fixedTimeStepSeconds === scene.numericalProfile.fixedTimeStepSeconds ? scene : { ...scene, numericalProfile: { ...scene.numericalProfile, fixedTimeStepSeconds } };
}

// Whether a run's tick no longer serves the scene an edit leaves behind. The engine splits a tick up to 64 times by itself, so a smaller
// change, such as a stronger field, runs on. A tick far too long counts only when the edit made it so: two charges about to touch are
// also quick for a moment.
export function outgrowsTick(before: SceneDefinition, after: SceneDefinition, viewWidthMeters: number): boolean {
  const seconds = sceneTime(after, viewWidthMeters);
  const secondsBefore = sceneTime(before, viewWidthMeters) ?? Infinity;
  const tick = after.numericalProfile.fixedTimeStepSeconds;
  const fitting = withFittingTick(after, viewWidthMeters).numericalProfile.fixedTimeStepSeconds;
  return seconds !== undefined && (fitting > 64 * tick || (tick > 64 * fitting && secondsBefore > 2 * seconds));
}
