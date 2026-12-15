import { it } from "vitest";
import { expectNear } from "../test-support.js";
import { ballMassKilograms as m, makeResonanceScene, recordBall, resonanceRestLengthMeters, tickSeconds } from "./scene-fixtures.js";

const k = 4;
const driveNewtons = 0.2;
// ωd = ω0 = √(k/m) = 2 rad/s.
const omega0 = Math.sqrt(k / m);
const seconds = 20;
const ticks = 1200;
// 0.5% of the largest swing, about 0.98 m.
const offsetToleranceMeters = 0.005;

it("grows as x = F0 t sin(ω0t)/(2mω0) when driven at ω0 from rest", () => {
  const scene = makeResonanceScene("resonance", k, driveNewtons, omega0, seconds);
  const offsets = recordBall(scene, ticks, (ball) => ball.pose.positionMeters.x - resonanceRestLengthMeters);

  // x = 0.05 t sin 2t, for example x(10 s) ≈ 0.45647 m and x(20 s) ≈ 0.74511 m.
  for (let tick = 0; tick <= ticks; tick += 30) {
    const t = tick * tickSeconds;
    expectNear(offsets[tick] ?? Number.NaN, driveNewtons * t * Math.sin(omega0 * t) / (2 * m * omega0), offsetToleranceMeters);
  }
});
