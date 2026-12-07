import { expect } from "vitest";
import type { DynamicBody, Material, SceneDefinition, SnapshotBody, Vector2 } from "@eureka/contracts";
import { createEngine } from "../../src/index.js";
import { unwrap } from "../test-support.js";

export const gravityMetersPerSecondSquared = 9.81;

// A static box turned counterclockwise by the angle, so its surface rises toward +x.
export function inclineDirections(angleRadians: number): { downSlope: Vector2; normal: Vector2 } {
  return {
    downSlope: { x: -Math.cos(angleRadians), y: -Math.sin(angleRadians) },
    normal: { x: -Math.sin(angleRadians), y: Math.cos(angleRadians) },
  };
}

const inclineHalfThicknessMeters = 0.5;

// 1 kg, 0.5 m square; the incline scene sets its pose.
export function makeBlock(id: string, material: Material): DynamicBody {
  return {
    id,
    kind: "dynamic",
    shape: { kind: "box", widthMeters: 0.5, heightMeters: 0.5 },
    massKilograms: 1,
    material,
    pose: { positionMeters: { x: 0, y: 0 }, angleRadians: 0 },
    velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
  };
}

// Touching the slope at its middle.
export function sliderStartMeters(angleRadians: number, sliderHalfHeightMeters: number): Vector2 {
  const { normal } = inclineDirections(angleRadians);
  const centreDistanceMeters = inclineHalfThicknessMeters + sliderHalfHeightMeters;
  return { x: normal.x * centreDistanceMeters, y: normal.y * centreDistanceMeters };
}

// The slider starts at rest; the slope has the slider's material.
export function makeInclineScene(id: string, angleRadians: number, slider: DynamicBody, sliderHalfHeightMeters: number, inclineLengthMeters = 20): SceneDefinition {

  return {
    schemaVersion: 1,
    id,
    revision: 1,
    seed: 17,
    numericalProfile: {
      fixedTimeStepSeconds: 1 / 60,
      substeps: 4,
      restitutionSpeedThresholdMetersPerSecond: 0,
      scales: { lengthMeters: 1, massKilograms: 1, timeSeconds: 1 },
    },
    environment: {
      gravityMetersPerSecondSquared: { x: 0, y: -gravityMetersPerSecondSquared },
      linearDragKilogramsPerSecond: 0,
    },
    bodies: [
      {
        ...slider,
        pose: { positionMeters: sliderStartMeters(angleRadians, sliderHalfHeightMeters), angleRadians },
        velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
      },
      {
        id: "incline",
        kind: "static",
        shape: { kind: "box", widthMeters: inclineLengthMeters, heightMeters: 2 * inclineHalfThicknessMeters },
        material: slider.material,
        pose: { positionMeters: { x: 0, y: 0 }, angleRadians },
      },
    ],
    triggers: [],
  };
}

export function runBody(scene: SceneDefinition, bodyId: string, ticks: number): SnapshotBody {
  const engine = unwrap(createEngine(scene));

  try {
    unwrap(engine.advance(ticks));
    const body = unwrap(engine.getSnapshot()).bodies.find((candidate) => candidate.id === bodyId);
    if (body === undefined) {
      throw new Error(`Expected ${bodyId} in the snapshot.`);
    }
    return body;
  } finally {
    expect(engine.dispose().ok).toBe(true);
  }
}

export function dot(a: Vector2, b: Vector2): number {
  return a.x * b.x + a.y * b.y;
}
