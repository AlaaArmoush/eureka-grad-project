import { it } from "vitest";
import { expectNear } from "../test-support.js";
import { advanceTo, bodyOf, earthGM, earthRadiusMeters, makeEarth, makePoint, makeScene, speedOf, withEngine } from "./scene-fixtures.js";

const massKilograms = 1000;
const startRadiusMeters = 7e6;
const tickSeconds = 1 / 60;

// Fall from rest at r0 to R: t = √(r0³/2GM)·(acos√x + √(x(1 − x))) with x = R/r0, v = √(2GM(1/R − 1/r0)), all of GMm(1/R − 1/r0) lost.
const radiusRatio = earthRadiusMeters / startRadiusMeters;
const fallSeconds = Math.sqrt(startRadiusMeters ** 3 / (2 * earthGM)) * (Math.acos(Math.sqrt(radiusRatio)) + Math.sqrt(radiusRatio * (1 - radiusRatio)));
const energyPerKilogram = earthGM * (1 / earthRadiusMeters - 1 / startRadiusMeters);
const touchSpeed = Math.sqrt(2 * energyPerKilogram);
const lossJoules = massKilograms * energyPerKilogram;

// One tick of falling already gives 0.1 m/s, so anything slower is at rest.
const restSpeed = 1e-6;

it("lands a falling point on a sticky planet, where it stays", () => {
  expectNear(fallSeconds, 387.28, 0.005);
  expectNear(touchSpeed, 3353.2, 0.05);
  expectNear(lossJoules, 5.622e9, 5e5);

  const lander = makePoint({ id: "lander", position: { x: startRadiusMeters, y: 0 }, massKilograms, radiusMeters: 1 });
  const scene = makeScene({ id: "landing", bodies: [makeEarth({ restitution: 0, sticky: true }), lander], tickSeconds });

  withEngine(scene, (engine) => {
    const lastTick = Math.ceil(1.01 * fallSeconds / tickSeconds);
    let before = advanceTo(engine, 1);
    let landed = advanceTo(engine, 2);
    while (speedOf(bodyOf(landed, "lander")) > restSpeed && landed.tick < lastTick) {
      before = landed;
      landed = advanceTo(engine, landed.tick + 1);
    }

    expectNear(landed.simulationTimeSeconds, fallSeconds, 0.005 * fallSeconds);
    // The last snapshot in flight is at most one tick of g, 0.16 m/s, slower than the touch.
    const { x: velocityX, y: velocityY } = bodyOf(before, "lander").velocity.linearMetersPerSecond;
    expectNear(velocityX, -touchSpeed, 0.005 * touchSpeed);
    expectNear(velocityY, 0, 1e-6 * touchSpeed);

    const landingPosition = bodyOf(landed, "lander").pose.positionMeters;
    // On the surface, to within the lander's 1 m radius and as much again for contact tolerance.
    expectNear(landingPosition.x, earthRadiusMeters, 2);
    for (let tick = landed.tick; tick <= landed.tick + 120; tick += 1) {
      const snapshot = advanceTo(engine, tick);
      const { pose, velocity } = bodyOf(snapshot, "lander");
      expectNear(pose.positionMeters.x, landingPosition.x, 1e-6);
      expectNear(pose.positionMeters.y, landingPosition.y, 1e-6);
      expectNear(velocity.linearMetersPerSecond.x, 0, restSpeed);
      expectNear(velocity.linearMetersPerSecond.y, 0, restSpeed);
      expectNear(snapshot.collisionEnergyLosses?.weldLossJoules ?? Number.NaN, lossJoules, 0.005 * lossJoules);
    }
  });
}, 120_000);
