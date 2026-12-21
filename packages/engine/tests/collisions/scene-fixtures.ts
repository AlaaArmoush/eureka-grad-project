// Type the independently authored scene and observation examples.
import type { SceneDefinition } from "@eureka/contracts";

// Make one body sticky; a contact welds when either body is sticky.
export function withStickyBody(scene: SceneDefinition, bodyId: string): SceneDefinition {
  return {
    ...scene,
    bodies: scene.bodies.map((body) => body.id === bodyId ? { ...body, material: { ...body.material, sticky: true } } : body),
  };
}

// Return fresh input data for the required sliding-box accuracy fixture.
export function makeSlidingBoxScene(withForce = true): SceneDefinition {
  return {
    schemaVersion: 1,
    id: "sliding-box",
    revision: 1,
    seed: 17,
    numericalProfile: {
      fixedTimeStepSeconds: 1 / 60,
      substeps: 1,
      restitutionSpeedThresholdMetersPerSecond: 0.01,
      scales: {
        lengthMeters: 1,
        massKilograms: 1,
        timeSeconds: 1,
      },
    },
    environment: {
      gravityMetersPerSecondSquared: { x: 0, y: -9.81 },
      linearDragKilogramsPerSecond: 0,
    },
    bodies: [
      {
        id: "sliding-block",
        kind: "dynamic",
        shape: {
          kind: "box",
          widthMeters: 1,
          heightMeters: 1,
        },
        massKilograms: 1,
        momentOfInertiaKilogramMetersSquared: 1 / 6,
        material: {
          restitution: 0,
          staticFrictionCoefficient: 0.3,
          kineticFrictionCoefficient: 0.2,
        },
        pose: {
          positionMeters: { x: 0, y: 0.5 },
          angleRadians: 0,
        },
        velocity: {
          linearMetersPerSecond: { x: 4, y: 0 },
          angularRadiansPerSecond: 0,
        },
      },
      {
        id: "floor",
        kind: "static",
        shape: {
          kind: "box",
          widthMeters: 20,
          heightMeters: 1,
        },
        material: {
          restitution: 0,
          staticFrictionCoefficient: 0.3,
          kineticFrictionCoefficient: 0.2,
        },
        pose: {
          positionMeters: { x: 0, y: -0.5 },
          angleRadians: 0,
        },
      },
    ],
    sinusoidalForces: withForce
      ? [
          {
            forceVersion: 1,
            id: "sliding-drive",
            bodyId: "sliding-block",
            amplitudeNewtons: { x: 1, y: 0 },
            angularFrequencyRadiansPerSecond: 2,
            startTimeSeconds: 0,
            endTimeSeconds: 1,
          },
        ]
      : [],
    triggers: [],
  };
}
