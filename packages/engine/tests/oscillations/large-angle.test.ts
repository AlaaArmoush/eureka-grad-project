import { expect, it } from "vitest";
import { expectNear } from "../test-support.js";
import { gravityMetersPerSecondSquared as g, makePendulumScene, recordAngles, upwardCrossingTimes } from "./scene-fixtures.js";

const lengthMeters = 1;
const startAngle = 60 * (Math.PI / 180);
const ticks = 600;

// K(k) = ∫₀^(π/2) dφ / √(1 − k² sin²φ) by the midpoint rule; K(0.5) ≈ 1.685750.
function completeEllipticK(k: number): number {
  const steps = 10000;
  const width = Math.PI / 2 / steps;
  let sum = 0;
  for (let step = 0; step < steps; step += 1) {
    const phi = (step + 0.5) * width;
    sum += 1 / Math.sqrt(1 - k ** 2 * Math.sin(phi) ** 2);
  }
  return sum * width;
}

// T = 4√(L/g)·K(sin(θ0/2)) ≈ 2.15287 s, 7.3% above T0 = 2π√(L/g) ≈ 2.00607 s.
const expectedPeriod = 4 * Math.sqrt(lengthMeters / g) * completeEllipticK(Math.sin(startAngle / 2));
const smallAnglePeriod = 2 * Math.PI * Math.sqrt(lengthMeters / g);

it("swings from 60° with T = 4√(L/g)·K(sin 30°), longer than T0", () => {
  // Upward crossings of θ = 0 at 3T/4 + nT: 1.615, 3.768, 5.920, 8.073 s.
  const times = upwardCrossingTimes(recordAngles(makePendulumScene("large-angle", lengthMeters, startAngle), ticks));

  expect(times).toHaveLength(4);
  const first = times[0] ?? Number.NaN;
  const last = times[times.length - 1] ?? Number.NaN;
  const period = (last - first) / (times.length - 1);
  expectNear(period, expectedPeriod, 0.005 * expectedPeriod);
  expect(period).toBeGreaterThan(smallAnglePeriod);
});
