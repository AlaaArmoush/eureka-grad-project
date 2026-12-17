import { expect, it } from "vitest";
import { expectNear } from "../test-support.js";
import { ballMassKilograms as m, equilibriumHeightMeters, makeSpringScene, recordOffsets, tickSeconds, upwardCrossingTimes } from "./scene-fixtures.js";

const k = 10;
const amplitudeMeters = 0.5;
// ω0 = √(k/m) ≈ 3.16228 rad/s, T = 2π√(m/k) ≈ 1.98692 s.
const omega0 = Math.sqrt(k / m);
const period = 2 * Math.PI * Math.sqrt(m / k);
const ticks = 600;
// 0.5% of the amplitude and of the period.
const offsetToleranceMeters = 0.0025;
const periodToleranceSeconds = 0.005 * period;

function runSpring(): number[] {
  return recordOffsets(makeSpringScene("spring", k, 0, -amplitudeMeters), equilibriumHeightMeters(k), ticks);
}

it("follows y = −A cos ω0t from 0.5 m below equilibrium", () => {
  const offsets = runSpring();

  for (let tick = 0; tick <= ticks; tick += 30) {
    const t = tick * tickSeconds;
    expectNear(offsets[tick] ?? Number.NaN, -amplitudeMeters * Math.cos(omega0 * t), offsetToleranceMeters);
  }
});

it("repeats every 2π√(m/k)", () => {
  // Upward crossings at T/4 + nT: 0.4967, 2.4836, 4.4706, 6.4575, 8.4444 s.
  const crossings = upwardCrossingTimes(runSpring());

  expect(crossings).toHaveLength(5);
  const first = crossings[0] ?? Number.NaN;
  const last = crossings[crossings.length - 1] ?? Number.NaN;
  expectNear(first, period / 4, periodToleranceSeconds);
  expectNear((last - first) / (crossings.length - 1), period, periodToleranceSeconds);
});
