import { expect } from "vitest";
import type { Joint, SceneDefinition, SnapshotBody, Vector2 } from "@eureka/contracts";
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
  return makeHangingScene(id, { x: 0, y: equilibriumHeightMeters(stiffness) + startOffsetMeters }, ballMassKilograms, {
    kind: "spring",
    id: "spring",
    bodyAId: "support",
    bodyBId: "ball",
    restLengthMeters,
    stiffnessNewtonsPerMeter: stiffness,
    dampingNewtonSecondsPerMeter: damping,
  });
}

// A ball on a rod of length L from the support's centre, released from rest at angle θ0 from vertical.
export function makePendulumScene(id: string, lengthMeters: number, startAngleRadians: number, massKilograms = ballMassKilograms): SceneDefinition {
  const start = { x: lengthMeters * Math.sin(startAngleRadians), y: supportCentreY - lengthMeters * Math.cos(startAngleRadians) };
  return makeHangingScene(id, start, massKilograms, { kind: "rod", id: "rod", bodyAId: "support", bodyBId: "ball", lengthMeters });
}

// Zero gravity: a ball at rest at the end of a horizontal 3 m spring, driven along it by F0 cos(ωd t).
// 3 m keeps the growing swing clear of the support.
export const resonanceRestLengthMeters = 3;

export function makeResonanceScene(id: string, stiffness: number, driveNewtons: number, driveRadiansPerSecond: number, driveSeconds: number): SceneDefinition {
  const scene = makeHangingScene(id, { x: resonanceRestLengthMeters, y: supportCentreY }, ballMassKilograms, {
    kind: "spring",
    id: "spring",
    bodyAId: "support",
    bodyBId: "ball",
    restLengthMeters: resonanceRestLengthMeters,
    stiffnessNewtonsPerMeter: stiffness,
    dampingNewtonSecondsPerMeter: 0,
  });

  return {
    ...scene,
    environment: { ...scene.environment, gravityMetersPerSecondSquared: { x: 0, y: 0 } },
    sinusoidalForces: [{
      forceVersion: 1,
      id: "drive",
      bodyId: "ball",
      amplitudeNewtons: { x: driveNewtons, y: 0 },
      angularFrequencyRadiansPerSecond: driveRadiansPerSecond,
      startTimeSeconds: 0,
      endTimeSeconds: driveSeconds,
    }],
  };
}

function makeHangingScene(id: string, ballStartMeters: Vector2, massKilograms: number, joint: Joint): SceneDefinition {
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
        massKilograms,
        material: { restitution: 0 },
        pose: { positionMeters: ballStartMeters, angleRadians: 0 },
        velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
      },
    ],
    triggers: [],
    joints: [joint],
  };
}

// The ball's height above equilibrium at every tick, starting with tick 0.
export function recordOffsets(scene: SceneDefinition, equilibriumY: number, ticks: number): number[] {
  return recordBall(scene, ticks, (ball) => ball.pose.positionMeters.y - equilibriumY);
}

// The pendulum angle θ from vertical at every tick, positive toward +x.
export function recordAngles(scene: SceneDefinition, ticks: number): number[] {
  return recordBall(scene, ticks, (ball) => Math.atan2(ball.pose.positionMeters.x, supportCentreY - ball.pose.positionMeters.y));
}

// One measurement of the ball at every tick, starting with tick 0.
export function recordBall(scene: SceneDefinition, ticks: number, measure: (ball: SnapshotBody) => number): number[] {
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
      offsets.push(measure(ball));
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
