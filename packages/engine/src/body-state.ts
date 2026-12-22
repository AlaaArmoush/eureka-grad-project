// The engine's own working copy of each body. Scene bodies are read-only public data; these records are what the
// simulation changes. They are copied at the start of every tick so a failed tick can be thrown away, and turned
// back into scene bodies when the scene is saved.
import type { Body, Material, BoxShape, CircleShape, TrackShape } from "@eureka/contracts";

interface MutableBodyBase {
  readonly id: string;
  material: Material;
  // Display only; carried so a saved scene keeps it.
  readonly color?: string;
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
  shape: BoxShape | TrackShape;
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

  if (body.shape.kind === "circle") {
    throw new Error("Fixed circles are refused by validation until they are built.");
  }

  return {
    ...sharedState,
    kind: "static",
    shape: { ...body.shape },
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
      pose,
      velocity: {
        linearMetersPerSecond: { ...body.velocity.linearMetersPerSecond },
        angularRadiansPerSecond: body.velocity.angularRadiansPerSecond,
      },
    };

    // Checking the shape tag lets TypeScript match a circle body or a box body exactly.
    if (body.shape.kind === "circle") {
      return { ...movingBody, shape: { ...body.shape } };
    }

    return { ...movingBody, shape: { ...body.shape } };
  }
  const fixedBody = {
    id: body.id,
    kind: "static" as const,
    material: { ...body.material },
    ...(body.color === undefined ? {} : { color: body.color }),
    pose,
  };
  if (body.shape.kind === "track") {
    return { ...fixedBody, shape: { ...body.shape } };
  }

  return { ...fixedBody, shape: { ...body.shape } };
}
