import { expect, it } from "vitest";
import { expectNear } from "../test-support.js";
import { ballMassKilograms as m, equilibriumHeightMeters, makeSpringScene, recordBall, tickSeconds } from "./scene-fixtures.js";

const k = 10;
const amplitudeMeters = 0.5;
// Eref = ½kA² = 1.25 J; 100 periods of T = 2π√(m/k) last 198.69 s.
const referenceJoules = 0.5 * k * amplitudeMeters ** 2;
const ticks = Math.ceil(100 * 2 * Math.PI * Math.sqrt(m / k) / tickSeconds);

it("an undamped spring keeps ½mv² + ½ky² within 1e-3 Eref over 100 periods", () => {
  const equilibriumY = equilibriumHeightMeters(k);
  const energies = recordBall(makeSpringScene("spring-energy", k, 0, -amplitudeMeters), ticks, (ball) => {
    const { x: vx, y: vy } = ball.velocity.linearMetersPerSecond;
    const y = ball.pose.positionMeters.y - equilibriumY;
    return 0.5 * m * (vx ** 2 + vy ** 2) + 0.5 * k * y ** 2;
  });

  expect(energies).toHaveLength(ticks + 1);
  for (const energy of energies) {
    expectNear(energy, referenceJoules, 1e-3 * referenceJoules);
  }
}, 30_000);
