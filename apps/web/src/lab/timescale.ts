// The timescale is what one mark of the timeline stands for; one mark passes each second. This file names the scales the student can
// choose, writes times in the chosen unit, and works out how fast a scene is: which scale suits it and how long its tick should be.
import type { Body, DynamicBody, SceneDefinition, Vector2 } from "@eureka/contracts";
import { electricStrength, gravityStrength, surfaceContactGeometry } from "@eureka/engine";
import { jointBodyIds } from "./authoring.js";
import { holds, isByRegion, isParticle, isPlanet } from "./field-objects.js";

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

// Numbers longer than this many units are written in a larger unit.
const LONGEST_COUNT = 1e6;

// The unit a time is written in: the chosen scale's, unless the time is far too long for it.
export function timeUnitFor(seconds: number, timescaleSeconds: number): TimeUnit {
  const { unit } = timescaleOf(timescaleSeconds);
  return seconds < LONGEST_COUNT * unit.seconds ? unit : TIME_UNITS.filter((larger) => larger.seconds <= seconds).at(-1) ?? unit;
}

export function timeText(seconds: number, timescaleSeconds: number, decimals = 3): string {
  const unit = timeUnitFor(seconds, timescaleSeconds);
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
// A run waits at a scale that needs more ticks for one mark than this, two minutes of everyday motion. A fixed number, so every computer agrees.
const MOST_TICKS_PER_MARK = 7200;
// The engine splits a tick up to this many times by itself.
export const MOST_TICK_SPLITS = 64;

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

// A particle whose surroundings lie outside the view soon leaves it, so it is timed by this share of the view.
const WATCHED_VIEW_SHARE = 1 / 12;
// Pushed evenly from rest it goes nine times as far in three times the time, so a particle is timed by this share of the way.
const PUSHED_SHARE = 1 / 20;
// Outside a region, a charge whose circle in it would be a smaller share of it than this only bounces off its edge.
const SEEN_CIRCLE_SHARE = 1e-3;
const watchedMeters = (meters: number, viewWidthMeters: number): number => meters >= viewWidthMeters ? WATCHED_VIEW_SHARE * viewWidthMeters : meters;

// The times one charge or planet gives a moving body: crossing twice their distance, and falling in or being pushed away.
function pairTimes(body: DynamicBody, other: Body, viewWidthMeters: number): number[] {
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
  const isFar = distance >= viewWidthMeters;
  const path = isFar ? WATCHED_VIEW_SHARE * viewWidthMeters / 2 : distance;
  // One that is pushed through the view gets quicker all the way, so its first quarter of that path sets the time.
  const pushed = isFar ? path / 4 : path;
  return [2 * path / speed, strength > 0 ? Math.sqrt(2 * pushed / acceleration) : inward > 0 ? Math.sqrt(2 * Math.min(gap, pushed) / inward) : Infinity];
}

function regionTimes(body: DynamicBody, regions: NonNullable<SceneDefinition["regions"]>, viewWidthMeters: number): number[] {
  const chargePerMass = Math.abs(body.chargeCoulombs ?? 0) / body.massKilograms;
  const speed = Math.hypot(velocityOf(body).x, velocityOf(body).y);
  return chargePerMass === 0 ? [] : regions.filter((region) => isByRegion(body, region)).flatMap((region) => {
    const { widthMeters, heightMeters, electricFieldNewtonsPerCoulomb: electric, magneticFieldTeslas: magnetic } = region;
    const turnRate = chargePerMass * Math.abs(magnetic ?? 0);
    const turnsUnseen = !holds(region, body.pose.positionMeters) && speed / turnRate < SEEN_CIRCLE_SHARE * Math.min(widthMeters, heightMeters);
    return [
      watchedMeters(widthMeters, viewWidthMeters) / speed,
      Math.sqrt(2 * (isParticle(body) && magnetic === undefined ? PUSHED_SHARE : 1) * watchedMeters(Math.abs(electric?.x ?? 0) > Math.abs(electric?.y ?? 0) ? widthMeters : heightMeters, viewWidthMeters) / (chargePerMass * Math.hypot(electric?.x ?? 0, electric?.y ?? 0))),
      // A charge at rest feels no magnetic force, so it does not turn.
      speed === 0 || turnsUnseen ? Infinity : 2 * Math.PI / turnRate,
    ];
  });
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
  const watchedWidth = isParticle(body) ? viewWidthMeters : Infinity;
  // In an atom only what is in view with the particle times it, not the room around them.
  const partners = others.filter((other) => electricStrength(body, other) + gravityStrength(body, other) !== 0 && Math.hypot(other.pose.positionMeters.x - body.pose.positionMeters.x, other.pose.positionMeters.y - body.pose.positionMeters.y) < watchedWidth);
  const regions = (scene.regions ?? []).filter(({ widthMeters }) => partners.length === 0 || widthMeters < watchedWidth);
  const times = [...(partners.length === 0 ? others : partners).flatMap((other) => pairTimes(body, other, watchedWidth)), ...regionTimes(body, regions, watchedWidth)];

  // An ordinary body falls and collides at an everyday pace, however weak the fields on it are; only a planet's own gravity sets another.
  if ((!isPoint(body) && (falling || (!times.some(Number.isFinite) && !others.some((other) => gravityStrength(body, other) !== 0)))) || isInEverydayCompany(body, others, scene)) {
    return Math.min(...times, EVERYDAY_SCENE_SECONDS);
  }

  if (times.some(Number.isFinite) || others.some((other) => electricStrength(body, other) + gravityStrength(body, other) !== 0)) {
    return Math.min(...times, surfaceTime(body, others));
  }

  // A particle no field acts on crosses the scene to the nearest other object, or the view when it is alone, unless it falls through the view sooner.
  const { x, y } = body.pose.positionMeters;
  const distance = others.length === 0 ? viewWidthMeters : Math.min(...others.map((other) => Math.hypot(other.pose.positionMeters.x - x, other.pose.positionMeters.y - y)));
  const fallSeconds = Math.sqrt(2 * WATCHED_VIEW_SHARE * watchedWidth / Math.hypot(gravityX, gravityY));
  return Math.min(watchedMeters(distance, watchedWidth) / Math.hypot(velocityOf(body).x, velocityOf(body).y), fallSeconds);
}

const isMoving = (body: Body): body is DynamicBody => body.kind === "dynamic";

// The time of the quickest moving body; undefined when nothing in the scene says. A particle alone crosses the view, when its width is given.
export function sceneTime(scene: SceneDefinition, viewWidthMeters = Infinity): number | undefined {
  if (!hasFields(scene)) {
    return EVERYDAY_SCENE_SECONDS;
  }

  // Planets alone take the time of a low orbit, ready for a satellite.
  if (!scene.bodies.some(isMoving)) {
    const orbits = scene.bodies.filter(isPlanet).map((planet) => 2 * planet.shape.radiusMeters / Math.sqrt(-gravityStrength(planet, { kind: "dynamic", massKilograms: 1 }) / planet.shape.radiusMeters));
    return orbits.length === 0 ? undefined : Math.min(...orbits);
  }

  const shortest = Math.min(...scene.bodies.filter(isMoving).map((body) => bodyTime(body, scene, viewWidthMeters)));
  return shortest > 0 && Number.isFinite(shortest) ? shortest : undefined;
}

// The scale to offer beside the chosen one; undefined when the chosen one is near enough.
export function suggestTimescale(sceneSeconds: number | undefined, timescaleSeconds: number): Timescale | undefined {
  if (sceneSeconds === undefined) {
    return undefined;
  }

  // Everyday motion, quick or not, is watched as it happens.
  const suited = timescaleOf(sceneSeconds >= EVERYDAY_SECONDS.shortest && sceneSeconds <= EVERYDAY_SCENE_SECONDS ? 1 : sceneSeconds / WATCHED_SECONDS);
  return Math.abs(Math.log(suited.seconds / timescaleSeconds)) > Math.log(SUGGEST_BEYOND_RATIO) ? suited : undefined;
}

export const isTooLong = (timescaleSeconds: number, tickSeconds: number): boolean => timescaleSeconds > MOST_TICKS_PER_MARK * tickSeconds;

// The same scene with the tick its own time needs.
export function withFittingTick<T extends SceneDefinition>(scene: T, viewWidthMeters?: number): T {
  const seconds = sceneTime(scene, viewWidthMeters) ?? EVERYDAY_SCENE_SECONDS;
  const everyday = seconds >= EVERYDAY_SECONDS.shortest && seconds <= EVERYDAY_SECONDS.longest;
  const fixedTimeStepSeconds = everyday ? EVERYDAY_TICK_SECONDS : seconds / TICKS_PER_SCENE_TIME;
  return fixedTimeStepSeconds === scene.numericalProfile.fixedTimeStepSeconds ? scene : { ...scene, numericalProfile: { ...scene.numericalProfile, fixedTimeStepSeconds } };
}

// Whether a run's tick no longer serves the scene an edit leaves behind. The engine splits a tick by itself, so a smaller
// change, such as a stronger field, runs on. A tick far too long counts only when the edit made it so: two charges about to touch are
// also quick for a moment.
export function outgrowsTick(before: SceneDefinition, after: SceneDefinition, viewWidthMeters: number): boolean {
  const seconds = sceneTime(after, viewWidthMeters);
  const secondsBefore = sceneTime(before, viewWidthMeters) ?? Infinity;
  const tick = after.numericalProfile.fixedTimeStepSeconds;
  const fitting = withFittingTick(after, viewWidthMeters).numericalProfile.fixedTimeStepSeconds;
  return seconds !== undefined && (fitting > MOST_TICK_SPLITS * tick || (tick > MOST_TICK_SPLITS * fitting && secondsBefore > 2 * seconds));
}
