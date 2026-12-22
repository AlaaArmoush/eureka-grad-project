import { it } from "vitest";
import { expectNear } from "../test-support.js";
import { advanceTo, bodyOf, makeBall, makeScene, speedOf, withEngine } from "./scene-fixtures.js";

const massKilograms = 1e-6;
const chargeCoulombs = 1e-6;
const electricFieldY = 2;
const halfTurnTick = 240;
const tickSeconds = Math.PI / halfTurnTick;
const region = { id: "selector", centerMeters: { x: 4, y: 0 }, widthMeters: 12, heightMeters: 8, electricFieldNewtonsPerCoulomb: { x: 0, y: electricFieldY }, magneticFieldTeslas: 1 };

// At t = π: y = −2(v − 2), and the work is q·Ey·y.
it.each([
  { startSpeed: 2, finalY: 0, workJoules: 0 },
  { startSpeed: 1.5, finalY: 1, workJoules: 2e-6 },
  { startSpeed: 2.5, finalY: -1, workJoules: -2e-6 },
])("carries a charge entering at $startSpeed m/s to y = $finalY m", ({ startSpeed, finalY, workJoules }) => {
  const ball = makeBall({ id: "ball", position: { x: 0, y: 0 }, velocity: { x: startSpeed, y: 0 }, massKilograms, radiusMeters: 0.1, chargeCoulombs });
  withEngine(makeScene({ id: "velocity-selector", bodies: [ball], regions: [region], tickSeconds, substeps: 4 }), (engine) => {
    for (let tick = 1; tick <= halfTurnTick; tick += 1) {
      const body = bodyOf(advanceTo(engine, tick), "ball");
      const { x, y } = body.pose.positionMeters;
      // With q = m and Bz = 1: x = 2t + (v − 2)sin t, y = (v − 2)(cos t − 1).
      const time = tick * tickSeconds;
      const expectedX = 2 * time + (startSpeed - 2) * Math.sin(time);
      const expectedY = (startSpeed - 2) * (Math.cos(time) - 1);
      expectNear(Math.hypot(x - expectedX, y - expectedY), 0, 1e-6 + 0.005 * Math.max(Math.hypot(expectedX, expectedY), 1));
      if (startSpeed === 2) {
        expectNear(y, 0, 1e-9);
        expectNear(speedOf(body), 2, 1e-9);
      }
    }

    const snapshot = advanceTo(engine, halfTurnTick);
    const body = bodyOf(snapshot, "ball");
    const { x, y } = body.pose.positionMeters;
    expectNear(x, 2 * Math.PI, 0.005 * 2 * Math.PI);
    expectNear(y, finalY, 0.005);

    const fieldWork = snapshot.fieldWorkJoules ?? Number.NaN;
    const workTolerance = 0.005 * 2e-6;
    expectNear(fieldWork, workJoules, workTolerance);
    expectNear(fieldWork, chargeCoulombs * electricFieldY * y, workTolerance);
    expectNear(fieldWork, massKilograms * (speedOf(body) ** 2 - startSpeed ** 2) / 2, workTolerance);
  });
});
