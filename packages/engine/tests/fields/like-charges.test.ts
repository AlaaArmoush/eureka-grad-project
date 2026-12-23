import { it } from "vitest";
import type { Snapshot } from "@eureka/contracts";
import { expectNear } from "../test-support.js";
import { advanceTo, bodyOf, coulombConstant, makeBall, makeScene, withEngine } from "./scene-fixtures.js";

const massKilograms = 1;
const chargeCoulombs = 1e-6;
const tickSeconds = 1 / 60;

// 1 m apart: each accelerates at k = ke·q²/m and the pair holds ke·q².
const startAcceleration = coulombConstant * chargeCoulombs ** 2 / massKilograms;
const startEnergyJoules = coulombConstant * chargeCoulombs ** 2;
// The gap s opens at ṡ = √(4k(1 − 1/s)), so t = ∫ds/ṡ = (√(s(s − 1)) + ln(√s + √(s − 1)))/√(4k), here at s = 2. Each ball moves at ṡ/2.
const doubledSeconds = (Math.sqrt(2) + Math.log(Math.sqrt(2) + 1)) / Math.sqrt(4 * startAcceleration);
const doubledSpeed = Math.sqrt(startEnergyJoules / (2 * massKilograms));

// Rounding of 0.07 kg·m/s is about 1e-17 per substep, over some 3000 substeps.
const momentumBound = 1e-12;

function gapOf(snapshot: Snapshot): number {
  return bodyOf(snapshot, "right").pose.positionMeters.x - bodyOf(snapshot, "left").pose.positionMeters.x;
}

function velocitiesOf(snapshot: Snapshot) {
  return { left: bodyOf(snapshot, "left").velocity.linearMetersPerSecond, right: bodyOf(snapshot, "right").velocity.linearMetersPerSecond };
}

function expectConserved(snapshot: Snapshot): void {
  const { left, right } = velocitiesOf(snapshot);
  expectNear(massKilograms * (left.x + right.x), 0, momentumBound);
  expectNear(massKilograms * (left.y + right.y), 0, momentumBound);
  expectNear(snapshot.energy?.residualJoules ?? Number.NaN, 0, 0.001 * startEnergyJoules);
}

it("pushes two like charges apart with equal and opposite motion", () => {
  expectNear(startAcceleration, 8.98755e-3, 5e-9);
  expectNear(doubledSeconds, 12.107, 5e-4);
  expectNear(doubledSpeed, 0.067036, 5e-7);

  const bodies = [
    makeBall({ id: "left", position: { x: -0.5, y: 0 }, massKilograms, radiusMeters: 0.1, chargeCoulombs }),
    makeBall({ id: "right", position: { x: 0.5, y: 0 }, massKilograms, radiusMeters: 0.1, chargeCoulombs }),
  ];

  withEngine(makeScene({ id: "like-charges", bodies, tickSeconds, substeps: 4 }), (engine) => {
    const start = advanceTo(engine, 0);
    expectNear(start.energy?.electricPotentialJoules ?? Number.NaN, startEnergyJoules, 0.005 * startEnergyJoules);
    expectConserved(start);

    let before = start;
    let after = advanceTo(engine, 1);
    const first = velocitiesOf(after);
    expectNear(first.left.x / tickSeconds, -startAcceleration, 0.005 * startAcceleration);
    expectNear(first.right.x / tickSeconds, startAcceleration, 0.005 * startAcceleration);
    expectConserved(after);

    const lastTick = Math.ceil(1.01 * doubledSeconds / tickSeconds);
    while (gapOf(after) < 2 && after.tick < lastTick) {
      before = after;
      after = advanceTo(engine, after.tick + 1);
      expectConserved(after);
    }

    const crossing = (2 - gapOf(before)) / (gapOf(after) - gapOf(before));
    expectNear(before.simulationTimeSeconds + crossing * tickSeconds, doubledSeconds, 0.005 * doubledSeconds);
    // The speed changes by under 0.1% within the crossing tick.
    const doubled = velocitiesOf(after);
    expectNear(doubled.left.x, -doubledSpeed, 0.005 * doubledSpeed);
    expectNear(doubled.right.x, doubledSpeed, 0.005 * doubledSpeed);
    expectNear(doubled.left.y, 0, 1e-6 * doubledSpeed);
    expectNear(doubled.right.y, 0, 1e-6 * doubledSpeed);
  });
});
