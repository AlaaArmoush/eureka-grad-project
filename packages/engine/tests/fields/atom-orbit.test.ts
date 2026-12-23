import { expect, it } from "vitest";
import type { Snapshot } from "@eureka/contracts";
import { expectNear } from "../test-support.js";
import { advanceTo, atomPeriodSeconds, atomRadiusMeters, atomSpeed, bodyOf, coulombConstant, elementaryCharge, makeElectron, makeFixedProton, makeScene, withEngine } from "./scene-fixtures.js";

// Energy = −ke·e²/(2r).
const orbitEnergyJoules = -coulombConstant * elementaryCharge ** 2 / (2 * atomRadiusMeters);

const ticksPerRevolution = 4096;
const finalTick = 100 * ticksPerRevolution;
// Just over a quarter turn, so the samples fall at different phases.
const sampleTicks = ticksPerRevolution / 4 + 1;

function expectOnOrbit(snapshot: Snapshot): void {
  const { x, y } = bodyOf(snapshot, "electron").pose.positionMeters;
  expectNear(Math.hypot(x, y), atomRadiusMeters, 0.005 * atomRadiusMeters);

  const { energy } = snapshot;
  if (energy?.electricPotentialJoules === undefined) {
    throw new Error("Expected an energy ledger with electric potential energy.");
  }
  expectNear(energy.kineticJoules + energy.electricPotentialJoules, orbitEnergyJoules, 0.001 * Math.abs(orbitEnergyJoules));
}

it("keeps an electron on its circular orbit around a fixed proton for 100 revolutions", () => {
  expectNear(atomSpeed, 2.18769e6, 5);
  expectNear(atomPeriodSeconds, 1.51983e-16, 5e-22);
  expectNear(orbitEnergyJoules, -2.17987e-18, 5e-24);

  const electron = makeElectron({ x: atomRadiusMeters, y: 0 }, { x: 0, y: atomSpeed });
  const scene = makeScene({ id: "atom-orbit", bodies: [makeFixedProton({ x: 0, y: 0 }), electron], tickSeconds: atomPeriodSeconds / ticksPerRevolution });

  withEngine(scene, (engine) => {
    for (let tick = 0; tick < finalTick; tick += sampleTicks) {
      expectOnOrbit(advanceTo(engine, tick));
    }

    const end = advanceTo(engine, finalTick);
    expect(end.tick).toBe(finalTick);
    expectOnOrbit(end);
    // Whole revolutions end at the starting angle, 0 rad.
    const { x, y } = bodyOf(end, "electron").pose.positionMeters;
    expectNear(Math.atan2(y, x), 0, 0.05);
  });
}, 120_000);
