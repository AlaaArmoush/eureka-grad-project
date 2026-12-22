import { it } from "vitest";
import { expectNear } from "../test-support.js";
import { advanceTo, atomPeriodSeconds, atomRadiusMeters, atomSpeed, bodyOf, coulombConstant, elementaryCharge, makeBall, makeElectron, makeFixedProton, makeScene, withEngine } from "./scene-fixtures.js";

it("keeps an atom's orbit for 100 revolutions beside a ball resting on the ground", () => {
  const ticksPerRevolution = 4096;
  const lastTick = 100 * ticksPerRevolution;
  const proton = { x: 10, y: 5 };
  const restingBall = { x: 8, y: 0.1 };
  const scene = makeScene({
    id: "atom-in-room",
    bodies: [
      makeFixedProton(proton),
      makeElectron({ x: proton.x + atomRadiusMeters, y: proton.y }, { x: 0, y: atomSpeed }),
      { id: "ground", kind: "static", shape: { kind: "box", widthMeters: 40, heightMeters: 1 }, material: { restitution: 0 }, pose: { positionMeters: { x: 0, y: -0.5 }, angleRadians: 0 } },
      makeBall({ id: "ball", position: restingBall, massKilograms: 1, radiusMeters: 0.1 }),
    ],
    tickSeconds: atomPeriodSeconds / ticksPerRevolution,
    gravityY: -9.81,
  });
  // −ke·e²/(2r) = −2.17987e-18 J; the ball is at rest and uncharged, so it adds nothing.
  const expectedEnergy = -coulombConstant * elementaryCharge ** 2 / (2 * atomRadiusMeters);

  withEngine(scene, (engine) => {
    // Every 5/8 of a revolution, so the samples visit eight directions and end on the last tick.
    for (let tick = 2560; tick <= lastTick; tick += 2560) {
      const snapshot = advanceTo(engine, tick);
      const electron = bodyOf(snapshot, "electron").pose.positionMeters;
      const offset = { x: electron.x - proton.x, y: electron.y - proton.y };
      expectNear(Math.hypot(offset.x, offset.y), atomRadiusMeters, 0.005 * atomRadiusMeters);

      // θ = 2πt/T; the lag is the angle from there to the electron.
      const angle = 2 * Math.PI * (tick % ticksPerRevolution) / ticksPerRevolution;
      const along = offset.x * Math.cos(angle) + offset.y * Math.sin(angle);
      const across = offset.y * Math.cos(angle) - offset.x * Math.sin(angle);
      expectNear(Math.atan2(across, along), 0, 0.05);

      const energy = snapshot.energy;
      expectNear((energy?.kineticJoules ?? Number.NaN) + (energy?.electricPotentialJoules ?? Number.NaN), expectedEnergy, 0.001 * Math.abs(expectedEnergy));

      const ball = bodyOf(snapshot, "ball").pose.positionMeters;
      expectNear(Math.hypot(ball.x - restingBall.x, ball.y - restingBall.y), 0, 1e-9);
    }
  });
}, 120_000);
