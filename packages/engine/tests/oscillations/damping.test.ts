import { it } from "vitest";
import { expectNear } from "../test-support.js";
import { ballMassKilograms as m, equilibriumHeightMeters, makeSpringScene, recordOffsets, tickSeconds } from "./scene-fixtures.js";

const k = 10;
const c = 0.2;
const startOffsetMeters = -0.5;
// β = c/2m = 0.1 s⁻¹, ω = √(ω0² − β²) ≈ 3.16070 rad/s, B = (v0 + βy0)/ω ≈ −0.01582 m.
const beta = c / (2 * m);
const omega = Math.sqrt(k / m - beta ** 2);
const sineCoefficient = (0 + beta * startOffsetMeters) / omega;
const ticks = 600;
// 0.5% of the starting amplitude.
const offsetToleranceMeters = 0.0025;

it("decays as y = e^(−βt)(y0 cos ωt + B sin ωt) with c = 0.2 N·s/m", () => {
  const offsets = recordOffsets(makeSpringScene("damped-spring", k, c, startOffsetMeters), equilibriumHeightMeters(k), ticks);

  // Includes y(5 s) ≈ 0.30280 m and y(10 s) ≈ −0.18170 m.
  for (let tick = 0; tick <= ticks; tick += 30) {
    const t = tick * tickSeconds;
    const expected = Math.exp(-beta * t) * (startOffsetMeters * Math.cos(omega * t) + sineCoefficient * Math.sin(omega * t));
    expectNear(offsets[tick] ?? Number.NaN, expected, offsetToleranceMeters);
  }
});
