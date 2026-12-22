import { expect, it } from "vitest";
import type { Snapshot } from "@eureka/contracts";
import { expectNear } from "../test-support.js";
import { advanceTo, bodyOf, earthGM, makeEarth, makePoint, makeScene, withEngine } from "./scene-fixtures.js";

const massKilograms = 1000;
const orbitRadiusMeters = 7e6;
// v = √(GM/r), T = 2π√(r³/GM), energy = −GMm/(2r).
const orbitSpeed = Math.sqrt(earthGM / orbitRadiusMeters);
const periodSeconds = 2 * Math.PI * Math.sqrt(orbitRadiusMeters ** 3 / earthGM);
const orbitEnergyJoules = -earthGM * massKilograms / (2 * orbitRadiusMeters);

const ticksPerRevolution = 4096;
const finalTick = 100 * ticksPerRevolution;
// Just over a quarter turn, so the samples fall at different phases.
const sampleTicks = ticksPerRevolution / 4 + 1;

function expectOnOrbit(snapshot: Snapshot): void {
  const { x, y } = bodyOf(snapshot, "satellite").pose.positionMeters;
  expectNear(Math.hypot(x, y), orbitRadiusMeters, 0.005 * orbitRadiusMeters);

  const { energy } = snapshot;
  if (energy === undefined) {
    throw new Error("Expected an energy ledger.");
  }
  expectNear(energy.kineticJoules + energy.gravitationalPotentialJoules, orbitEnergyJoules, 0.001 * Math.abs(orbitEnergyJoules));
}

it("keeps a satellite on its circular orbit for 100 revolutions", () => {
  expectNear(orbitSpeed, 7546.05, 0.005);
  expectNear(periodSeconds, 5828.5, 0.05);

  const satellite = makePoint({ id: "satellite", position: { x: orbitRadiusMeters, y: 0 }, velocity: { x: 0, y: orbitSpeed }, massKilograms, radiusMeters: 1 });
  const scene = makeScene({ id: "satellite-orbit", bodies: [makeEarth({ restitution: 0 }), satellite], tickSeconds: periodSeconds / ticksPerRevolution });

  withEngine(scene, (engine) => {
    for (let tick = 0; tick < finalTick; tick += sampleTicks) {
      expectOnOrbit(advanceTo(engine, tick));
    }

    const end = advanceTo(engine, finalTick);
    expect(end.tick).toBe(finalTick);
    expectOnOrbit(end);
    // Whole revolutions end at the starting angle, 0 rad.
    const { x, y } = bodyOf(end, "satellite").pose.positionMeters;
    expectNear(Math.atan2(y, x), 0, 0.05);
  });
}, 120_000);
