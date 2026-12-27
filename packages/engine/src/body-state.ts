// The engine's own working copy of each body. Scene bodies are read-only public data; these records are what the
// simulation changes. They are copied at the start of every tick so a failed tick can be thrown away, and turned
// back into scene bodies when the scene is saved.
// Every record of a kind has the same fields in the same order, unused ones undefined, which keeps reading them fast.
import type { Body, Material, BoxShape, CircleShape, TrackShape, Vector2 } from "@eureka/contracts";
import { momentOfInertia } from "./mechanics.js";

interface MutableBodyBase {
  readonly id: string;
  material: Material;
  // Display only; carried so a saved scene keeps them.
  readonly color: string | undefined;
  readonly name: string | undefined;
  chargeCoulombs: number | undefined;
  // Only light sees it; carried so a saved scene keeps it.
  mirrored: true | undefined;
  pose: {
    positionMeters: { x: number; y: number };
    angleRadians: number;
  };
  velocity: {
    linearMetersPerSecond: { x: number; y: number };
    angularRadiansPerSecond: number;
  };
  // How it moved when the substep began, which tells a real hit from a resting touch.
  startVelocityX: number;
  startVelocityY: number;
  startSpin: number;
  // A hit moved it earlier in this substep, so what stops it at the end is a hit too.
  wasHit: boolean;
  // A number of its own in this tick, given when a hit first asks for it; −1 until then.
  hitPlace: number;
}

// Where a point is, as a shift from its own start, so one far from the scene's zero loses no digits; pose is their sum.
export interface PointPath {
  readonly startMeters: Vector2;
  readonly shiftMeters: { x: number; y: number };
  // What the point stuck to; the offset is in the frame of an ordinary body.
  hold?: { readonly byId: string; readonly offsetMeters: Vector2 } | undefined;
  // The fixed surface the point lies on without sticking.
  restingOnId?: string | undefined;
}

export function startPath({ x, y }: Vector2): PointPath {
  return { startMeters: { x, y }, shiftMeters: { x: 0, y: 0 } };
}

// Keep each dynamic body measurement reference with its engine-owned state.
export interface MutableDynamicBody extends MutableBodyBase {
  readonly kind: "dynamic";
  shape: BoxShape | CircleShape;
  massKilograms: number;
  // 1/m and 1/I, worked out again whenever the mass, shape or declared inertia changes (see refreshInverses).
  inverseMassPerKilogram: number;
  inverseInertia: number;
  readonly point: true | undefined;
  path: PointPath | undefined; // on every point
  declaredMomentOfInertiaKilogramMetersSquared: number | undefined;
  // Replaced as a whole, never changed in place.
  flight: {
    readonly launchTick: number;
    readonly launchPositionXMeters: number;
    readonly firstContactTimeSeconds: number | undefined;
  };
  // Time spent below the sleep speeds, and whether the body's island has gone to sleep (see sleeping.ts).
  sleepSeconds: number;
  asleep: boolean;
  // The targets this ball is inside now, so that entering one is reported once; replaced, never changed in place.
  insideTargetIds: readonly string[];
  // Only on a welded member as joints and pushes see it: the group body that takes every push on it.
  readonly weldGroup: MutableDynamicBody | undefined;
  // What a sticky hit fixed this body to: a surface, or a body that is itself held. Held bodies do not move.
  heldById: string | undefined;
}

export interface MutableStaticBody extends MutableBodyBase {
  readonly kind: "static";
  shape: BoxShape | TrackShape | CircleShape;
  // Only on a fixed circle: a planet.
  attractingMassKilograms: number | undefined;
}

export type MutableBodyState = MutableDynamicBody | MutableStaticBody;

// Whether pushes leave this body where it is: a fixed body, or one a sticky surface holds.
export function cannotMove(body: MutableBodyState): boolean {
  return body.kind === "static" || body.heldById !== undefined;
}

const IN_NO_TARGET: readonly string[] = [];

// A new moving body's record; whatever a run adds to it starts empty.
export function createDynamicRecord(body: Pick<MutableDynamicBody, "id" | "material" | "shape" | "massKilograms" | "declaredMomentOfInertiaKilogramMetersSquared"> & { readonly color?: string | undefined; readonly name?: string | undefined; readonly chargeCoulombs?: number | undefined; readonly mirrored?: true | undefined; readonly point?: true | undefined; readonly launchTick: number }, position: Vector2, angleRadians: number, velocity: Vector2, spin: number): MutableDynamicBody {
  const record: MutableDynamicBody = {
    id: body.id,
    kind: "dynamic",
    material: body.material,
    color: body.color,
    name: body.name,
    chargeCoulombs: body.chargeCoulombs,
    mirrored: body.mirrored,
    pose: { positionMeters: { x: position.x, y: position.y }, angleRadians },
    velocity: { linearMetersPerSecond: { x: velocity.x, y: velocity.y }, angularRadiansPerSecond: spin },
    startVelocityX: 0,
    startVelocityY: 0,
    startSpin: 0,
    wasHit: false,
    hitPlace: -1,
    shape: body.shape,
    massKilograms: body.massKilograms,
    inverseMassPerKilogram: 0,
    inverseInertia: 0,
    point: body.point,
    path: body.point ? startPath(position) : undefined,
    declaredMomentOfInertiaKilogramMetersSquared: body.declaredMomentOfInertiaKilogramMetersSquared,
    flight: { launchTick: body.launchTick, launchPositionXMeters: position.x, firstContactTimeSeconds: undefined },
    sleepSeconds: 0,
    asleep: false,
    insideTargetIds: IN_NO_TARGET,
    weldGroup: undefined,
    heldById: undefined,
  };
  refreshInverses(record);
  return record;
}

// Call after changing what a body's 1/m or 1/I depends on.
export function refreshInverses(body: MutableDynamicBody): void {
  body.inverseMassPerKilogram = 1 / body.massKilograms;
  body.inverseInertia = 1 / momentOfInertia(body.massKilograms, body.shape, body.declaredMomentOfInertiaKilogramMetersSquared);
}

// Create engine-owned body data without retaining scene references.
export function createMutableBody(body: Body, launchTick = 0): MutableBodyState {
  const { id, material, color, name, chargeCoulombs, pose } = body;
  const mirrored = "mirrored" in body ? body.mirrored : undefined;
  if (body.kind === "dynamic") {
    const { shape, massKilograms, momentOfInertiaKilogramMetersSquared, velocity } = body;
    const point = "point" in body && body.point ? body.point : undefined;
    return createDynamicRecord({ id, material: { ...material }, color, name, chargeCoulombs, mirrored, shape: { ...shape }, massKilograms, declaredMomentOfInertiaKilogramMetersSquared: momentOfInertiaKilogramMetersSquared, point, launchTick }, pose.positionMeters, pose.angleRadians, velocity.linearMetersPerSecond, velocity.angularRadiansPerSecond);
  }

  return {
    id,
    kind: "static",
    material: { ...material },
    color,
    name,
    chargeCoulombs,
    mirrored,
    pose: { positionMeters: { ...pose.positionMeters }, angleRadians: pose.angleRadians },
    velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
    startVelocityX: 0,
    startVelocityY: 0,
    startSpin: 0,
    wasHit: false,
    hitPlace: -1,
    shape: { ...body.shape },
    attractingMassKilograms: "attractingMassKilograms" in body ? body.attractingMassKilograms : undefined,
  };
}

// Copy a body so a tick can change it freely and throw it away if something fails. Material, shape and flight are only
// ever replaced, never changed in place, so the copy shares them.
export function copyDynamicBody(body: MutableDynamicBody): MutableDynamicBody {
  const { pose, velocity, path } = body;
  return {
    id: body.id,
    kind: "dynamic",
    material: body.material,
    color: body.color,
    name: body.name,
    chargeCoulombs: body.chargeCoulombs,
    mirrored: body.mirrored,
    pose: { positionMeters: { x: pose.positionMeters.x, y: pose.positionMeters.y }, angleRadians: pose.angleRadians },
    velocity: { linearMetersPerSecond: { x: velocity.linearMetersPerSecond.x, y: velocity.linearMetersPerSecond.y }, angularRadiansPerSecond: velocity.angularRadiansPerSecond },
    startVelocityX: body.startVelocityX,
    startVelocityY: body.startVelocityY,
    startSpin: body.startSpin,
    wasHit: false,
    hitPlace: -1,
    shape: body.shape,
    massKilograms: body.massKilograms,
    inverseMassPerKilogram: body.inverseMassPerKilogram,
    inverseInertia: body.inverseInertia,
    point: body.point,
    path: path === undefined ? undefined : { ...path, shiftMeters: { ...path.shiftMeters } },
    declaredMomentOfInertiaKilogramMetersSquared: body.declaredMomentOfInertiaKilogramMetersSquared,
    flight: body.flight,
    sleepSeconds: body.sleepSeconds,
    asleep: body.asleep,
    insideTargetIds: body.insideTargetIds,
    weldGroup: undefined,
    heldById: body.heldById,
  };
}

export function copyStaticBody(body: MutableStaticBody): MutableStaticBody {
  const { pose, velocity } = body;
  return {
    id: body.id,
    kind: "static",
    material: body.material,
    color: body.color,
    name: body.name,
    chargeCoulombs: body.chargeCoulombs,
    mirrored: body.mirrored,
    pose: { positionMeters: { ...pose.positionMeters }, angleRadians: pose.angleRadians },
    velocity: { linearMetersPerSecond: { ...velocity.linearMetersPerSecond }, angularRadiansPerSecond: velocity.angularRadiansPerSecond },
    startVelocityX: 0,
    startVelocityY: 0,
    startSpin: 0,
    wasHit: false,
    hitPlace: -1,
    shape: body.shape,
    attractingMassKilograms: body.attractingMassKilograms,
  };
}

// Note how a body moves as a substep begins, or as it changes so much inside one that it counts as beginning again.
export function noteStartVelocity(body: MutableBodyState): void {
  const { linearMetersPerSecond, angularRadiansPerSecond } = body.velocity;
  body.startVelocityX = linearMetersPerSecond.x;
  body.startVelocityY = linearMetersPerSecond.y;
  body.startSpin = angularRadiansPerSecond;
}

export function startSubstep(body: MutableBodyState): void {
  noteStartVelocity(body);
  body.wasHit = false;
}

// The way from one centre to another, keeping the digits of points that are close together far from zero.
export function separationMeters(from: MutableBodyState, to: MutableBodyState): Vector2 {
  const pathOf = (body: MutableBodyState) => (body.kind === "dynamic" ? body.path : undefined) ?? { startMeters: body.pose.positionMeters, shiftMeters: { x: 0, y: 0 } };
  const [a, b] = [pathOf(from), pathOf(to)];
  return { x: b.startMeters.x - a.startMeters.x + (b.shiftMeters.x - a.shiftMeters.x), y: b.startMeters.y - a.startMeters.y + (b.shiftMeters.y - a.shiftMeters.y) };
}

// Points held by a body, or resting on it, go free when it is edited, launched or removed, and so does the point itself.
export function releasePoints(bodies: readonly MutableBodyState[], id: string): void {
  for (const body of bodies) {
    if (body.kind === "dynamic" && body.path !== undefined && (body.id === id || body.path.hold?.byId === id || body.path.restingOnId === id)) {
      body.path.hold = undefined;
      body.path.restingOnId = undefined;
    }
  }
}

// Describe engine-owned state as a portable scene body.
export function describeBody(body: MutableBodyState): Body {
  const pose = {
    positionMeters: { ...body.pose.positionMeters },
    angleRadians: body.pose.angleRadians,
  };
  const mirrored = body.mirrored === undefined ? {} : { mirrored: body.mirrored };

  if (body.kind === "dynamic") {
    // Everything except the shape is the same for moving circles and boxes.
    const movingBody = {
      id: body.id,
      kind: "dynamic" as const,
      massKilograms: body.massKilograms,
      ...(body.declaredMomentOfInertiaKilogramMetersSquared === undefined
        ? {}
        : {
            momentOfInertiaKilogramMetersSquared:
              body.declaredMomentOfInertiaKilogramMetersSquared,
          }),
      material: { ...body.material },
      ...(body.color === undefined ? {} : { color: body.color }),
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.chargeCoulombs === undefined ? {} : { chargeCoulombs: body.chargeCoulombs }),
      pose,
      velocity: {
        linearMetersPerSecond: { ...body.velocity.linearMetersPerSecond },
        angularRadiansPerSecond: body.velocity.angularRadiansPerSecond,
      },
      ...mirrored,
    };

    // Checking the shape tag lets TypeScript match a circle body or a box body exactly.
    if (body.shape.kind === "circle") {
      return { ...movingBody, shape: { ...body.shape }, ...(body.point ? { point: body.point } : {}) };
    }

    return { ...movingBody, shape: { ...body.shape } };
  }
  const fixedBody = {
    id: body.id,
    kind: "static" as const,
    material: { ...body.material },
    ...(body.color === undefined ? {} : { color: body.color }),
    ...(body.name === undefined ? {} : { name: body.name }),
    ...(body.chargeCoulombs === undefined ? {} : { chargeCoulombs: body.chargeCoulombs }),
    pose,
  };
  if (body.shape.kind === "track") {
    return { ...fixedBody, shape: { ...body.shape } };
  }
  if (body.shape.kind === "circle") {
    return { ...fixedBody, ...mirrored, shape: { ...body.shape }, ...(body.attractingMassKilograms === undefined ? {} : { attractingMassKilograms: body.attractingMassKilograms }) };
  }

  return { ...fixedBody, ...mirrored, shape: { ...body.shape } };
}
