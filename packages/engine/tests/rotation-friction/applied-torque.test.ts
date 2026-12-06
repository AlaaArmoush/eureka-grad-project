import { expect, it } from "vitest";
import type { SceneDefinition } from "@eureka/contracts";
import { createEngine } from "../../src/index.js";
import { expectNear, unwrap } from "../test-support.js";

// Disk: m = 2 kg, R = 0.5 m, I = mR²/2 = 0.25 kg·m². Force F = (0, 1) N at offset r = (R, 0).
// τ = rx·Fy − ry·Fx = 0.5 N·m, α = τ/I = 2 rad/s², a = F/m = (0, 0.5) m/s².
// At t = 2 s from rest: ω = αt = 4 rad/s, θ = αt²/2 = 4 rad, v = (0, 1) m/s, y = at²/2 = 1 m.
const diskId = "disk";
const ticks = 120;

const scene: SceneDefinition = {
  schemaVersion: 1,
  id: "torque-on-a-disk",
  revision: 1,
  seed: 17,
  numericalProfile: {
    fixedTimeStepSeconds: 1 / 60,
    substeps: 1,
    restitutionSpeedThresholdMetersPerSecond: 0,
    scales: { lengthMeters: 1, massKilograms: 1, timeSeconds: 1 },
  },
  environment: {
    gravityMetersPerSecondSquared: { x: 0, y: 0 },
    linearDragKilogramsPerSecond: 0,
  },
  bodies: [
    {
      id: diskId,
      kind: "dynamic",
      shape: { kind: "circle", radiusMeters: 0.5 },
      massKilograms: 2,
      momentOfInertiaKilogramMetersSquared: 0.25,
      material: { restitution: 0 },
      pose: { positionMeters: { x: 0, y: 0 }, angleRadians: 0 },
      velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
    },
  ],
  // Zero frequency holds the cosine at its amplitude: a constant force.
  sinusoidalForces: [
    {
      forceVersion: 1,
      id: "rim-force",
      bodyId: diskId,
      amplitudeNewtons: { x: 0, y: 1 },
      applicationOffsetMeters: { x: 0.5, y: 0 },
      angularFrequencyRadiansPerSecond: 0,
      startTimeSeconds: 0,
      endTimeSeconds: 10,
    },
  ],
  triggers: [],
};

it("spins and pushes a free disk with a force held at its rim", () => {
  const engine = unwrap(createEngine(scene));

  try {
    unwrap(engine.advance(ticks));
    const snapshot = unwrap(engine.getSnapshot());
    expect(snapshot.tick).toBe(ticks);

    const disk = snapshot.bodies.find((body) => body.id === diskId);
    if (disk === undefined) {
      throw new Error("Expected the disk in the 2 s snapshot.");
    }

    expectNear(disk.velocity.angularRadiansPerSecond, 4, 0.02);
    expectNear(disk.pose.angleRadians, 4, 0.02);
    expectNear(disk.velocity.linearMetersPerSecond.x, 0, 1e-6);
    expectNear(disk.velocity.linearMetersPerSecond.y, 1, 0.005);
    expectNear(disk.pose.positionMeters.x, 0, 1e-6);
    expectNear(disk.pose.positionMeters.y, 1, 0.005);
  } finally {
    expect(engine.dispose().ok).toBe(true);
  }
});
