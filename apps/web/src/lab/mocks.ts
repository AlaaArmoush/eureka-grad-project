// This file contains mock data used to test the lab display.
// It supplies a sample scene and simulation results so we can check
// how they appear on screen without running the physics engine.

import type { Diagnostic, DynamicBody, SavedDemonstration, SceneDefinition, Snapshot, Vector2 } from "@eureka/contracts";
import type { RecordedCollision } from "./collision-readings.js";

export interface LabMock {
  readonly scene: SceneDefinition;
  readonly snapshot: Snapshot;
  readonly trailSnapshots?: readonly Snapshot[];
  readonly invalidInputDiagnostic: Diagnostic;
}
const FIXED_TIME_STEP_SECONDS = 1 / 60;
const OBSERVATION_TICK = 60;

const INITIAL_SPEED_METERS_PER_SECOND = 20;
const LAUNCH_ANGLE_RADIANS = Math.PI / 6;
const INITIAL_HEIGHT_METERS = 1.75;

const INITIAL_VELOCITY_METERS_PER_SECOND = {
  x: INITIAL_SPEED_METERS_PER_SECOND * Math.cos(LAUNCH_ANGLE_RADIANS),
  y: INITIAL_SPEED_METERS_PER_SECOND * Math.sin(LAUNCH_ANGLE_RADIANS),
} as const;

const GRAVITY_METERS_PER_SECOND_SQUARED = {
  x: 0,
  y: -9.81,
} as const;

const scene = {
  schemaVersion: 1,
  id: "handwritten-projectile",
  revision: 1,
  seed: 0,
  numericalProfile: {
    fixedTimeStepSeconds: FIXED_TIME_STEP_SECONDS,
    // Four checks per tick let a box move up to 60 m/s past the 0.5 m ground and ramp without its contacts being skipped.
    substeps: 4,
    scales: {
      lengthMeters: 1,
      massKilograms: 1,
      timeSeconds: 1,
    },
  },
  environment: {
    gravityMetersPerSecondSquared: GRAVITY_METERS_PER_SECOND_SQUARED,
    linearDragKilogramsPerSecond: 0,
  },
  bodies: [
    {
      id: "projectile",
      kind: "dynamic",
      shape: {
        kind: "circle",
        radiusMeters: 0.5,
      },
      massKilograms: 1,
      // Bouncy, so the starting run can show ramp → platform → target. Each bounce uses the smaller of the two restitutions.
      material: {
        restitution: 0.9,
      },
      pose: {
        positionMeters: {
          x: 0,
          y: INITIAL_HEIGHT_METERS,
        },
        angleRadians: 0,
      },
      velocity: {
        linearMetersPerSecond: INITIAL_VELOCITY_METERS_PER_SECOND,
        angularRadiansPerSecond: 0,
      },
    },
    {
      id: "landing-platform",
      kind: "static",
      shape: {
        kind: "box",
        widthMeters: 4,
        heightMeters: 1,
      },
      material: {
        restitution: 0.9,
      },
      // Catches the ball coming back from the ramp (ideal landing x ≈ 15.2 m at t ≈ 4.29 s).
      pose: {
        positionMeters: {
          x: 15,
          y: 3,
        },
        angleRadians: 0,
      },
    },
    {
      // As wide as the Curriculum questions' ground, so the lab treats it as the ground plane and every landing stays on it.
      id: "default-ground",
      kind: "static",
      shape: {
        kind: "box",
        widthMeters: 1200,
        heightMeters: 0.5,
      },
      // A bouncy floor: a ball bounces as much as its own restitution allows (the engine uses the smaller of the two).
      // Friction matches DEFAULT_FRICTION so placed boxes stop; the starting ball is frictionless, so its run is unchanged.
      material: {
        restitution: 0.8,
        staticFrictionCoefficient: 0.5,
        kineticFrictionCoefficient: 0.4,
      },
      pose: {
        positionMeters: {
          x: 0,
          y: -0.25,
        },
        angleRadians: 0,
      },
    },
    {
      id: "ramp",
      kind: "static",
      shape: {
        kind: "box",
        widthMeters: 6,
        heightMeters: 0.5,
      },
      material: {
        restitution: 0.7,
      },
      // A steep 50° face across the launch's path: the ball hits it near (25.1, 5.94) at t ≈ 1.45 s and bounces back up-left.
      pose: {
        positionMeters: {
          x: 25.6,
          y: 5.365,
        },
        angleRadians: (50 * Math.PI) / 180,
      },
    },
    {
      // After the target the ball falls near x ≈ 5 at t ≈ 7.2 s and strikes this box's top-right corner,
      // pushing it left to slide to a stop on the ground's friction: a hit to inspect in the Collisions tab.
      id: "box",
      kind: "dynamic",
      shape: {
        kind: "box",
        widthMeters: 1,
        heightMeters: 1,
      },
      massKilograms: 2,
      material: {
        restitution: 0.5,
        staticFrictionCoefficient: 0.5,
        kineticFrictionCoefficient: 0.4,
      },
      pose: {
        positionMeters: {
          x: 4.2,
          y: 0.5,
        },
        angleRadians: 0,
      },
      velocity: {
        linearMetersPerSecond: { x: 0, y: 0 },
        angularRadiansPerSecond: 0,
      },
    },
  ],
  triggers: [
    {
      id: "target",
      kind: "target",
      shape: {
        kind: "circle",
        radiusMeters: 0.75,
      },
      // On the rise after the platform bounce; the ball enters it at t ≈ 4.75 s and never passes it earlier.
      pose: {
        positionMeters: {
          x: 13.1,
          y: 10.1,
        },
        angleRadians: 0,
      },
    },
  ],
} as const satisfies SceneDefinition;
function createFlightSnapshot(tick: number): Snapshot {
  const simulationTimeSeconds = tick * FIXED_TIME_STEP_SECONDS;

  const projectilePositionMeters = {
    x: INITIAL_VELOCITY_METERS_PER_SECOND.x * simulationTimeSeconds,
    y:
      INITIAL_HEIGHT_METERS +
      INITIAL_VELOCITY_METERS_PER_SECOND.y * simulationTimeSeconds +
      0.5 *
      GRAVITY_METERS_PER_SECOND_SQUARED.y *
      simulationTimeSeconds *
      simulationTimeSeconds,
  };

  const projectileVelocityMetersPerSecond = {
    x: INITIAL_VELOCITY_METERS_PER_SECOND.x,
    y:
      INITIAL_VELOCITY_METERS_PER_SECOND.y +
      GRAVITY_METERS_PER_SECOND_SQUARED.y * simulationTimeSeconds,
  };

  return {
    contractVersion: 1,
    engineVersion: "mock",
    engineBuild: "independent-projectile-flight",
    tick,
    simulationTimeSeconds,
    bodies: scene.bodies.map((body) => ({
      id: body.id,
      pose:
        body.id === "projectile"
          ? {
            positionMeters: projectilePositionMeters,
            angleRadians: 0,
          }
          : {
            positionMeters: { ...body.pose.positionMeters },
            angleRadians: body.pose.angleRadians,
          },
      velocity:
        body.id === "projectile"
          ? {
            linearMetersPerSecond: projectileVelocityMetersPerSecond,
            angularRadiansPerSecond: 0,
          }
          : {
            linearMetersPerSecond: { x: 0, y: 0 },
            angularRadiansPerSecond: 0,
          },
    })),
    projectileReadouts: [
      {
        bodyId: "projectile",
        flightTimeSeconds: simulationTimeSeconds,
        horizontalDisplacementMeters: projectilePositionMeters.x,
        heightMeters: projectilePositionMeters.y,
      },
    ],
    events: [],
    diagnostics: [],
  };
}
// time from 0 - 0.1 - 0.2 ---> 1
const projectileTrailSnapshots = [0, 6, 12, 18, 24, 30, 36, 42, 48, 54, 60].map(
  createFlightSnapshot,
);

const snapshot = createFlightSnapshot(OBSERVATION_TICK);

const invalidInputDiagnostic = {
  code: "NONFINITE_NUMBER",
  path: "bodies[0].massKilograms",
  message: "Mass must be finite.",
  entityId: "projectile",
} as const satisfies Diagnostic;

export const PROJECTILE_LAB_MOCK = {
  scene,
  snapshot,
  trailSnapshots: projectileTrailSnapshots,
  invalidInputDiagnostic,
} as const satisfies LabMock;

const halfBounceMaterial = { restitution: 0.5 } as const;

export const HEAD_ON_COLLISION_MOCK = {
  bodies: [
    {
      id: "receiver",
      kind: "dynamic",
      shape: { kind: "circle", radiusMeters: 0.5 },
      massKilograms: 1,
      material: halfBounceMaterial,
      pose: { positionMeters: { x: 3, y: 0 }, angleRadians: 0 },
      velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
    },
    {
      id: "striker",
      kind: "dynamic",
      shape: { kind: "circle", radiusMeters: 0.5 },
      massKilograms: 2,
      material: halfBounceMaterial,
      pose: { positionMeters: { x: 2, y: 0 }, angleRadians: 0 },
      velocity: { linearMetersPerSecond: { x: 4, y: 0 }, angularRadiansPerSecond: 0 },
    },
  ],
  contact: {
    id: "head-on-half-bounce",
    tick: 30,
    timeSeconds: 0.5,
    bodyAId: "receiver",
    bodyBId: "striker",
    // The balls touch halfway between their centres; the normal points from the receiver to the striker.
    pointMeters: { x: 2.5, y: 0 },
    normal: { x: -1, y: 0 },
    normalImpulseNewtonSeconds: 4,
    tangentImpulseNewtonSeconds: 0,
    bodyAVelocityBefore: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
    bodyBVelocityBefore: { linearMetersPerSecond: { x: 4, y: 0 }, angularRadiansPerSecond: 0 },
    bodyAVelocityAfter: { linearMetersPerSecond: { x: 4, y: 0 }, angularRadiansPerSecond: 0 },
    bodyBVelocityAfter: { linearMetersPerSecond: { x: 2, y: 0 }, angularRadiansPerSecond: 0 },
  },
  losses: { restitutionLossJoules: 4, frictionLossJoules: 0, weldLossJoules: 0 },
  stepSeconds: FIXED_TIME_STEP_SECONDS,
} as const satisfies RecordedCollision;

export const HEAD_ON_DEMONSTRATION_SAMPLE = {
  schemaVersion: 1,
  id: "head-on-sample",
  revision: 1,
  topic: "collisions",
  order: 1,
  title: "Head-on bounce",
  question: "Where does the kinetic energy go?",
  summary: "A 2 kg ball at 4 m/s hits a resting 1 kg ball.",
  prediction: { prompt: "Is total momentum the same after the hit?", choices: ["Yes", "No"], answerIndex: 0, reason: "No outside force acts along the line of the hit." },
  scenarioReference: "S02-01",
  primary: { key: "bounce", label: "Bounciness e", options: [{ value: "0.5", label: "0.5" }, { value: "1", label: "1" }] },
  reference: "0.5",
  comparison: "1",
  shared: [],
  sharedDefaults: {},
  overlays: { trail: true, velocity: true, components: false, prediction: false, events: true, grid: true, labels: false },
  scene: {
    schemaVersion: 1,
    id: "head-on-sample-e{bounce}",
    revision: 1,
    seed: 1,
    numericalProfile: { fixedTimeStepSeconds: FIXED_TIME_STEP_SECONDS, substeps: 1, scales: { lengthMeters: 1, massKilograms: 1, timeSeconds: 1 } },
    environment: { gravityMetersPerSecondSquared: { x: 0, y: 0 }, linearDragKilogramsPerSecond: 0 },
    bodies: [
      { kind: "dynamic", id: "striker", shape: { kind: "circle", radiusMeters: 0.5 }, massKilograms: 2, material: { restitution: 0 }, pose: { positionMeters: { x: 1, y: 0 }, angleRadians: 0 }, velocity: { linearMetersPerSecond: { x: 4, y: 0 }, angularRadiansPerSecond: 0 } },
      { kind: "dynamic", id: "receiver", shape: { kind: "circle", radiusMeters: 0.5 }, massKilograms: 1, material: { restitution: 0 }, pose: { positionMeters: { x: 3, y: 0 }, angleRadians: 0 }, velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 } },
    ],
    triggers: [],
  },
  bindings: [
    { setting: "bounce", path: "bodies.0.material.restitution", scale: 1, offset: 0 },
    { setting: "bounce", path: "bodies.1.material.restitution", scale: 1, offset: 0 },
  ],
  framing: { flight: { kind: "fixed", widthMeters: 8, heightMeters: 1 }, marginsMeters: { left: 1, right: 1, bottom: 1, top: 1 }, pixelsPerMeter: 40 },
} as const satisfies SavedDemonstration;

// One labelled force arrow on a body, in world axes (x right, y up).
export interface FreeBodyForce {
  readonly kind: "gravity" | "normal" | "friction" | "tension";
  readonly forceNewtons: Vector2;
}

// The forces on one body and its Inspector readouts, until the engine reports them (T03-I).
export interface FreeBodySample {
  readonly forces: readonly FreeBodyForce[];
  readonly tensionNewtons: number;
  readonly frictionNewtons: number;
  readonly angularAccelerationRadiansPerSecondSquared: number;
}

// A 1 kg block sliding down a 30° slope that rises to the right, μk = 0.2, g = 9.81 m/s².
// N = mg cos θ ≈ 8.50 N, f = μk N ≈ 1.70 N up the slope, a = g(sin θ − μk cos θ) ≈ 3.20 m/s².
// No rope, so the tension is 0; the block slides without turning, so α = 0.
const BLOCK_MASS_KILOGRAMS = 1;
const SLOPE_ANGLE_RADIANS = Math.PI / 6;
const BLOCK_KINETIC_FRICTION = 0.2;
const BLOCK_WEIGHT_NEWTONS = BLOCK_MASS_KILOGRAMS * 9.81;
const BLOCK_NORMAL_NEWTONS = BLOCK_WEIGHT_NEWTONS * Math.cos(SLOPE_ANGLE_RADIANS);
const BLOCK_FRICTION_NEWTONS = BLOCK_KINETIC_FRICTION * BLOCK_NORMAL_NEWTONS;

// The sample describes a 1 kg box turned 30° to lie on that slope; any other body has no sample forces yet.
export function freeBodySampleApplies(body: DynamicBody): boolean {
  const turnedDegrees = (((body.pose.angleRadians * 180) / Math.PI) % 360 + 360) % 360;
  return body.shape.kind === "box" && body.massKilograms === BLOCK_MASS_KILOGRAMS && Math.abs(turnedDegrees - 30) < 0.5;
}

export const INCLINE_BLOCK_FREE_BODY = {
  forces: [
    { kind: "gravity", forceNewtons: { x: 0, y: -BLOCK_WEIGHT_NEWTONS } },
    // Out of the slope surface.
    { kind: "normal", forceNewtons: { x: -BLOCK_NORMAL_NEWTONS * Math.sin(SLOPE_ANGLE_RADIANS), y: BLOCK_NORMAL_NEWTONS * Math.cos(SLOPE_ANGLE_RADIANS) } },
    // Up the slope, against the sliding.
    { kind: "friction", forceNewtons: { x: BLOCK_FRICTION_NEWTONS * Math.cos(SLOPE_ANGLE_RADIANS), y: BLOCK_FRICTION_NEWTONS * Math.sin(SLOPE_ANGLE_RADIANS) } },
    { kind: "tension", forceNewtons: { x: 0, y: 0 } },
  ],
  tensionNewtons: 0,
  frictionNewtons: BLOCK_FRICTION_NEWTONS,
  angularAccelerationRadiansPerSecondSquared: 0,
} as const satisfies FreeBodySample;
