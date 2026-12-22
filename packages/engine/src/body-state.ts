// The engine's own working copy of each body. Scene bodies are read-only public data; these records are what the
// simulation changes. They are copied at the start of every tick so a failed tick can be thrown away, and turned
// back into scene bodies when the scene is saved.
import type { Body, Material, BoxShape, CircleShape, TrackShape, Vector2 } from "@eureka/contracts";

interface MutableBodyBase {
  readonly id: string;
  material: Material;
  // Display only; carried so a saved scene keeps it.
  readonly color?: string;
  chargeCoulombs?: number;
  pose: {
    positionMeters: { x: number; y: number };
    angleRadians: number;
  };
  velocity: {
    linearMetersPerSecond: { x: number; y: number };
    angularRadiansPerSecond: number;
  };
}

// Where a point is, as a shift from its own start, so one far from the scene's zero loses no digits; pose is their sum.
export interface PointPath {
  readonly startMeters: Vector2;
  readonly shiftMeters: { x: number; y: number };
  // What the point stuck to; the offset is in the frame of an ordinary body.
  hold?: { readonly byId: string; readonly offsetMeters: Vector2 };
  // The fixed surface the point lies on without sticking.
  restingOnId?: string;
}

export function startPath({ x, y }: Vector2): PointPath {
  return { startMeters: { x, y }, shiftMeters: { x: 0, y: 0 } };
}

// Keep each dynamic body measurement reference with its engine-owned state.
export interface MutableDynamicBody extends MutableBodyBase {
  readonly kind: "dynamic";
  shape: BoxShape | CircleShape;
  massKilograms: number;
  readonly point?: true;
  path?: PointPath; // on every point
  declaredMomentOfInertiaKilogramMetersSquared: number | undefined;
  flight: {
    readonly launchTick: number;
    readonly launchPositionXMeters: number;
    readonly firstContactTimeSeconds: number | undefined;
  };
  // Time spent below the sleep speeds, and whether the body's island has gone to sleep (see sleeping.ts).
  sleepSeconds: number;
  asleep: boolean;
  // Only on a welded member as joints and pushes see it: the group body that takes every push on it.
  readonly weldGroup?: MutableDynamicBody;
  // What a sticky hit fixed this body to: a surface, or a body that is itself held. Held bodies do not move.
  heldById?: string;
}

export interface MutableStaticBody extends MutableBodyBase {
  readonly kind: "static";
  shape: BoxShape | TrackShape | CircleShape;
  // Only on a fixed circle: a planet.
  attractingMassKilograms?: number;
}

export type MutableBodyState = MutableDynamicBody | MutableStaticBody;

// Whether pushes leave this body where it is: a fixed body, or one a sticky surface holds.
export function cannotMove(body: MutableBodyState): boolean {
  return body.kind === "static" || body.heldById !== undefined;
}

// Create engine-owned body data without retaining scene references.
export function createMutableBody(
  body: Body,
  launchTick = 0,
): MutableBodyState {
  const sharedState = {
    id: body.id,
    material: { ...body.material },
    ...(body.color === undefined ? {} : { color: body.color }),
    ...(body.chargeCoulombs === undefined ? {} : { chargeCoulombs: body.chargeCoulombs }),
    pose: {
      positionMeters: { ...body.pose.positionMeters },
      angleRadians: body.pose.angleRadians,
    },
  };

  if (body.kind === "dynamic") {
    return {
      ...sharedState,
      kind: "dynamic",
      shape: { ...body.shape },
      massKilograms: body.massKilograms,
      ...("point" in body && body.point ? { point: body.point, path: startPath(body.pose.positionMeters) } : {}),
      declaredMomentOfInertiaKilogramMetersSquared:
        body.momentOfInertiaKilogramMetersSquared,
      flight: {
        launchTick,
        launchPositionXMeters: body.pose.positionMeters.x,
        firstContactTimeSeconds: undefined,
      },
      sleepSeconds: 0,
      asleep: false,
      velocity: {
        linearMetersPerSecond: { ...body.velocity.linearMetersPerSecond },
        angularRadiansPerSecond: body.velocity.angularRadiansPerSecond,
      },
    };
  }

  return {
    ...sharedState,
    kind: "static",
    shape: { ...body.shape },
    ...("attractingMassKilograms" in body && body.attractingMassKilograms !== undefined ? { attractingMassKilograms: body.attractingMassKilograms } : {}),
    velocity: {
      linearMetersPerSecond: { x: 0, y: 0 },
      angularRadiansPerSecond: 0,
    },
  };
}

// Copy each body so a tick can change it freely and throw it away if something fails.
export function cloneBodies(
  bodies: readonly MutableBodyState[],
): MutableBodyState[] {
  return bodies.map((body) => {
    const material = { ...body.material };
    const pose = { positionMeters: { ...body.pose.positionMeters }, angleRadians: body.pose.angleRadians };
    const velocity = { linearMetersPerSecond: { ...body.velocity.linearMetersPerSecond }, angularRadiansPerSecond: body.velocity.angularRadiansPerSecond };
    if (body.kind === "static") {
      return { ...body, material, pose, velocity, shape: { ...body.shape } };
    }
    const copy: MutableDynamicBody = { ...body, material, pose, velocity, shape: { ...body.shape }, flight: { ...body.flight } };
    if (body.path !== undefined) {
      copy.path = { ...body.path, shiftMeters: { ...body.path.shiftMeters } };
    }
    return copy;
  });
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
      delete body.path.hold;
      delete body.path.restingOnId;
    }
  }
}

// Describe engine-owned state as a portable scene body.
export function describeBody(body: MutableBodyState): Body {
  const pose = {
    positionMeters: { ...body.pose.positionMeters },
    angleRadians: body.pose.angleRadians,
  };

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
      ...(body.chargeCoulombs === undefined ? {} : { chargeCoulombs: body.chargeCoulombs }),
      pose,
      velocity: {
        linearMetersPerSecond: { ...body.velocity.linearMetersPerSecond },
        angularRadiansPerSecond: body.velocity.angularRadiansPerSecond,
      },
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
    ...(body.chargeCoulombs === undefined ? {} : { chargeCoulombs: body.chargeCoulombs }),
    pose,
  };
  if (body.shape.kind === "track") {
    return { ...fixedBody, shape: { ...body.shape } };
  }
  if (body.shape.kind === "circle") {
    return { ...fixedBody, shape: { ...body.shape }, ...(body.attractingMassKilograms === undefined ? {} : { attractingMassKilograms: body.attractingMassKilograms }) };
  }

  return { ...fixedBody, shape: { ...body.shape } };
}
