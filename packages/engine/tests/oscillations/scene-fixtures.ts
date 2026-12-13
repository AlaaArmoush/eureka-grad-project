import { expect } from "vitest";
import type { SceneDefinition } from "@eureka/contracts";
import { createEngine } from "../../src/index.js";
import { unwrap } from "../test-support.js";

export const gravityMetersPerSecondSquared = 9.81;
export const tickSeconds = 1 / 60;
export const ballMassKilograms = 1;

const supportCentreY = 3;
const restLengthMeters = 1;

// The ball hangs mg/k below the spring's rest length; y is measured upward from there.
export function equilibriumHeightMeters(stiffness: number): number {
  return supportCentreY - restLengthMeters - ballMassKilograms * gravityMetersPerSecondSquared / stiffness;
}

// A 1 kg ball hung on a spring from a fixed support, released from rest at startOffsetMeters above equilibrium.
export function makeSpringScene(id: string, stiffness: number, damping: number, startOffsetMeters: number): SceneDefinition {
  return {
    schemaVersion: 1,
    id,
    revision: 1,
    seed: 17,
    numericalProfile: {
      fixedTimeStepSeconds: tickSeconds,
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
        id: "support",
        kind: "static",
        shape: { kind: "box", widthMeters: 0.2, heightMeters: 0.2 },
        material: { restitution: 0 },
        pose: { positionMeters: { x: 0, y: supportCentreY }, angleRadians: 0 },
      },
      {
        id: "ball",
        kind: "dynamic",
        shape: { kind: "circle", radiusMeters: 0.1 },
        massKilograms: ballMassKilograms,
        material: { restitution: 0 },
        pose: { positionMeters: { x: 0, y: equilibriumHeightMeters(stiffness) + startOffsetMeters }, angleRadians: 0 },
        velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
      },
    ],
    triggers: [],
    joints: [{
      kind: "spring",
      id: "spring",
      bodyAId: "support",
      bodyBId: "ball",
      restLengthMeters,
      stiffnessNewtonsPerMeter: stiffness,
      dampingNewtonSecondsPerMeter: damping,
    }],
  };
}

// The ball's height above equilibrium at every tick, starting with tick 0.
export function recordOffsets(scene: SceneDefinition, equilibriumY: number, ticks: number): number[] {
  const engine = unwrap(createEngine(scene));

  try {
    const offsets: number[] = [];
    for (let tick = 0; tick <= ticks; tick += 1) {
      if (tick > 0) {
        unwrap(engine.advance(1));
      }
      const ball = unwrap(engine.getSnapshot()).bodies.find((body) => body.id === "ball");
      if (ball === undefined) {
        throw new Error("Expected the ball in the snapshot.");
      }
      offsets.push(ball.pose.positionMeters.y - equilibriumY);
    }
    return offsets;
  } finally {
    expect(engine.dispose().ok).toBe(true);
  }
}

// Times where the offset passes zero going up, interpolated linearly within the tick.
export function upwardCrossingTimes(offsets: readonly number[]): number[] {
  const times: number[] = [];
  for (let tick = 1; tick < offsets.length; tick += 1) {
    const before = offsets[tick - 1] ?? 0;
    const after = offsets[tick] ?? 0;
    if (before < 0 && after >= 0) {
      times.push((tick - 1 + -before / (after - before)) * tickSeconds);
    }
  }
  return times;
}
