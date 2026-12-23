import { it } from "vitest";
import { expectNear } from "../test-support.js";
import { advanceTo, bodyOf, earthGM, earthRadiusMeters, makeBall, makeEarth, makeScene, withEngine } from "./scene-fixtures.js";

it("drops a ball on Earth at g = GM/R² and lets it rebound to a quarter of the height", () => {
  const massKilograms = 1;
  const radiusMeters = 0.1;
  const dropMeters = 2;
  const restitution = 0.5;
  const tickSeconds = 1 / 60;
  // 9.8203 m/s²
  const gravity = earthGM / earthRadiusMeters ** 2;
  const scene = makeScene({
    id: "ball-on-earth",
    bodies: [
      makeEarth({ restitution }),
      makeBall({ id: "ball", position: { x: 0, y: earthRadiusMeters + radiusMeters + dropMeters }, massKilograms, radiusMeters, restitution }),
    ],
    tickSeconds,
    substeps: 4,
  });

  withEngine(scene, (engine) => {
    let landingSeconds: number | undefined;
    let reboundMeters = 0;
    let snapshot = advanceTo(engine, 1);
    expectNear(bodyOf(snapshot, "ball").velocity.linearMetersPerSecond.y / tickSeconds, -gravity, 0.005 * gravity);

    // One second: past the top of the rebound at 0.957 s, before the second landing at 1.276 s.
    while (snapshot.tick < 60) {
      snapshot = advanceTo(engine, snapshot.tick + 1);
      landingSeconds ??= snapshot.events.find((event) => event.kind === "groundContact" && event.bodyId === "ball" && event.surfaceBodyId === "earth")?.timeSeconds;
      if (landingSeconds !== undefined) {
        reboundMeters = Math.max(reboundMeters, bodyOf(snapshot, "ball").pose.positionMeters.y - earthRadiusMeters - radiusMeters);
      }
    }

    // t = √(2h/g) = 0.63822 s
    const expectedLanding = Math.sqrt(2 * dropMeters / gravity);
    expectNear(landingSeconds ?? Number.NaN, expectedLanding, 0.005 * expectedLanding);
    // (1 − e²)·m·g·h = 0.75·m·g·h = 14.730 J
    const expectedLoss = (1 - restitution ** 2) * massKilograms * gravity * dropMeters;
    expectNear(snapshot.collisionEnergyLosses?.restitutionLossJoules ?? Number.NaN, expectedLoss, 0.005 * expectedLoss);
    // e²·h = 0.5 m
    const expectedRebound = restitution ** 2 * dropMeters;
    expectNear(reboundMeters, expectedRebound, 0.005 * expectedRebound);
  });
});
