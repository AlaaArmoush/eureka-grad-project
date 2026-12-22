// The engine's own working copy of each body. Scene bodies are read-only public data; these records are what the
// simulation changes. They are copied at the start of every tick so a failed tick can be thrown away, and turned
// back into scene bodies when the scene is saved.
import type { Body, Material, BoxShape, CircleShape, TrackShape } from "@eureka/contracts";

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

// Keep each dynamic body measurement reference with its engine-owned state.
export interface MutableDynamicBody extends MutableBodyBase {
  readonly kind: "dynamic";
  shape: BoxShape | CircleShape;
  massKilograms: number;
  readonly point?: true;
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
}

export interface MutableStaticBody extends MutableBodyBase {
  readonly kind: "static";
  shape: BoxShape | TrackShape | CircleShape;
  // Only on a fixed circle: a planet.
  attractingMassKilograms?: number;
}

export type MutableBodyState = MutableDynamicBody | MutableStaticBody;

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
      ...("point" in body && body.point ? { point: body.point } : {}),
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
    const sharedState = {
      id: body.id,
      material: { ...body.material },
      ...(body.color === undefined ? {} : { color: body.color }),
      ...(body.chargeCoulombs === undefined ? {} : { chargeCoulombs: body.chargeCoulombs }),
      pose: {
        positionMeters: { ...body.pose.positionMeters },
        angleRadians: body.pose.angleRadians,
      },
      velocity: {
        linearMetersPerSecond: { ...body.velocity.linearMetersPerSecond },
        angularRadiansPerSecond: body.velocity.angularRadiansPerSecond,
      },
    };

    if (body.kind === "dynamic") {
      return {
        ...sharedState,
        kind: "dynamic",
        shape: { ...body.shape },
        massKilograms: body.massKilograms,
        ...(body.point ? { point: body.point } : {}),
        declaredMomentOfInertiaKilogramMetersSquared:
          body.declaredMomentOfInertiaKilogramMetersSquared,

        flight: { ...body.flight },
        sleepSeconds: body.sleepSeconds,
        asleep: body.asleep,
      };
    }

    return {
      ...sharedState,
      kind: "static",
      shape: { ...body.shape },
      ...(body.attractingMassKilograms === undefined ? {} : { attractingMassKilograms: body.attractingMassKilograms }),
    };
  });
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
