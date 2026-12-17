import { expect, it } from "vitest";
import { expectNear } from "../test-support.js";
import { gravityMetersPerSecondSquared as g, makePendulumScene, recordAngles, upwardCrossingTimes } from "./scene-fixtures.js";

const startAngle = 5 * (Math.PI / 180);
const ticks = 600;

// T0 = 2π√(L/g): 1.41850, 2.00607, 2.83701 s. Starting at 5° lengthens them by 0.048%, inside the 0.5% tolerance.
function smallAnglePeriod(lengthMeters: number): number {
  return 2 * Math.PI * Math.sqrt(lengthMeters / g);
}

// Average of the periods between upward crossings of θ = 0 in 10 s.
function measuredPeriod(lengthMeters: number, massKilograms = 1): { period: number; crossings: number } {
  const times = upwardCrossingTimes(recordAngles(makePendulumScene("pendulum", lengthMeters, startAngle, massKilograms), ticks));
  const first = times[0] ?? Number.NaN;
  const last = times[times.length - 1] ?? Number.NaN;
  return { period: (last - first) / (times.length - 1), crossings: times.length };
}

// Upward crossings at 3T/4 + nT up to 10 s.
it.each([
  { lengthMeters: 0.5, crossings: 7 },
  { lengthMeters: 1, crossings: 5 },
  { lengthMeters: 2, crossings: 3 },
])("swings with T0 = 2π√(L/g) for L = $lengthMeters m from 5°", ({ lengthMeters, crossings }) => {
  const expected = smallAnglePeriod(lengthMeters);
  const measured = measuredPeriod(lengthMeters);

  expect(measured.crossings).toBe(crossings);
  expectNear(measured.period, expected, 0.005 * expected);
});

it("doubling the length multiplies the period by √2", () => {
  const short = measuredPeriod(0.5).period;
  const middle = measuredPeriod(1).period;
  const long = measuredPeriod(2).period;

  expectNear(middle / short, Math.SQRT2, 0.005 * Math.SQRT2);
  expectNear(long / middle, Math.SQRT2, 0.005 * Math.SQRT2);
});

it("a 3 kg bob swings with the same period as a 1 kg bob", () => {
  const light = measuredPeriod(1, 1).period;
  const heavy = measuredPeriod(1, 3).period;

  expectNear(heavy, light, 0.005 * smallAnglePeriod(1));
});
