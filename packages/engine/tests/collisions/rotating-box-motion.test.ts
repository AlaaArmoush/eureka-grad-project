import { expect, it } from "vitest";
import type { SceneDefinition } from "@eureka/contracts";
import { createEngine } from "../../src/index.js";
import { expectNear, unwrap } from "../test-support.js";

const radiansPerDegree = Math.PI / 180;
const slowSpinDegreesPerSecond = 6;
const boxId = "rotating-box";

function makeRotationScene(
  id: string,
  spinDegreesPerSecond: number,
): SceneDefinition {
  return {
    schemaVersion: 1,
    id,
    revision: 1,
    seed: 17,
    numericalProfile: {
      fixedTimeStepSeconds: 1 / 60,
      substeps: 8,
      restitutionSpeedThresholdMetersPerSecond: 0,
      scales: { lengthMeters: 1, massKilograms: 1, timeSeconds: 1 },
    },
    environment: {
      gravityMetersPerSecondSquared: { x: 0, y: 0 },
      linearDragKilogramsPerSecond: 0,
    },
    bodies: [
      {
        id: boxId,
        kind: "dynamic",
        shape: { kind: "box", widthMeters: 2, heightMeters: 0.02 },
        massKilograms: 1,
        material: { restitution: 0 },
        pose: { positionMeters: { x: 0, y: 0 }, angleRadians: 0 },
        velocity: {
          linearMetersPerSecond: { x: 0, y: 0 },
          angularRadiansPerSecond: spinDegreesPerSecond * radiansPerDegree,
        },
      },
      {
        id: "thin-barrier",
        kind: "static",
        shape: { kind: "box", widthMeters: 4, heightMeters: 0.02 },
        material: { restitution: 0 },
        pose: { positionMeters: { x: 0, y: 0.26 }, angleRadians: 0 },
      },
    ],
    triggers: [],
  };
}
// Catch a solver that rejects safe motion, loses spin, or invents a contact.
it("advances a slowly rotating thin box without touching the barrier", () => {
  const scene = makeRotationScene(
    "slow-box-near-barrier",
    slowSpinDegreesPerSecond,
  );
  const engine = unwrap(createEngine(scene));

  try {
    unwrap(engine.advance(1));
    const snapshot = unwrap(engine.getSnapshot());
    expect(snapshot.tick).toBe(1);

    const box = snapshot.bodies.find((body) => body.id === boxId);
    if (box === undefined) {
      throw new Error("Expected the rotating box in the tick-1 snapshot.");
    }

    const position = box.pose.positionMeters;
    const velocity = box.velocity.linearMetersPerSecond;

    expectNear(box.pose.angleRadians, 0.1 * radiansPerDegree, 1.01e-8);
    expectNear(
      box.velocity.angularRadiansPerSecond,
      6 * radiansPerDegree,
      1.01e-8,
    );
    expectNear(Math.hypot(position.x, position.y), 0, 1.01e-8);
    expectNear(Math.hypot(velocity.x, velocity.y), 0, 1.01e-8);
    expect(snapshot.contacts).toEqual([]);
  } finally {
    expect(engine.dispose().ok).toBe(true);
  }
}); // Catch a solver that skips the barrier, or refuses the tick, when the box turns too far per substep.
it("follows a thin box that rotates too far per substep to its first touch", () => {
  // Require ordinary moving-box admission before checking the fast-motion run.
  const slowScene = makeRotationScene(
    "slow-box-admission-control",
    slowSpinDegreesPerSecond,
  );
  const slowEngine = unwrap(createEngine(slowScene));
  expect(slowEngine.dispose().ok).toBe(true);

  const fastScene = makeRotationScene("fast-box-near-barrier", 86_400);
  const engine = unwrap(createEngine(fastScene));
  try {
    unwrap(engine.advance(1));
    const box = unwrap(engine.copySnapshot()).bodies.find((body) => body.id === boxId)!;

    // The barrier can only push the box down, and with restitution 0 the hit takes energy: I = m(w² + h²)/12.
    const spinRadiansPerSecond = 86_400 * radiansPerDegree;
    const startingJoules = 0.5 * ((2 ** 2 + 0.02 ** 2) / 12) * spinRadiansPerSecond ** 2;
    const velocity = box.velocity.linearMetersPerSecond;
    const joules = 0.5 * (velocity.x ** 2 + velocity.y ** 2) + 0.5 * ((2 ** 2 + 0.02 ** 2) / 12) * box.velocity.angularRadiansPerSecond ** 2;
    expect(box.pose.positionMeters.y).toBeLessThan(0);
    expect(velocity.y).toBeLessThan(0);
    expect(Math.abs(box.velocity.angularRadiansPerSecond)).toBeLessThan(spinRadiansPerSecond);
    expect(joules).toBeLessThanOrEqual(startingJoules * (1 + 1e-9));
  } finally {
    expect(engine.dispose().ok).toBe(true);
  }
});
