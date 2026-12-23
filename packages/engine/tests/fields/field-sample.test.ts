import { expect, it } from "vitest";
import type { Vector2 } from "@eureka/contracts";
import { sampleField } from "../../src/index.js";
import { expectNear, unwrap } from "../test-support.js";
import { coulombConstant, makeBall, makeFixedCharge, makeScene, withEngine } from "./scene-fixtures.js";

const chargeCoulombs = 1e-6;
const strength = coulombConstant * chargeCoulombs;

const scene = makeScene({
  id: "two-charges",
  bodies: [
    makeFixedCharge("fixed-charge", { x: -0.5, y: 0 }, 0.1, chargeCoulombs),
    makeBall({ id: "ball", position: { x: 0.5, y: 0 }, massKilograms: 1, radiusMeters: 0.1, chargeCoulombs }),
  ],
  tickSeconds: 1 / 60,
});

const sampleAt = (point: Vector2) => withEngine(scene, (engine) => sampleField(scene, unwrap(engine.getSnapshot()).bodies, point));

// E = Σ ke·q·r/|r|³ and V = Σ ke·q/|r|, each within 1e-6 of its scale.
it.each([
  // One charge alone makes ke·q/0.5² = 35,950 N/C here; the two cancel. V = 2·ke·q/0.5 = 35,950 V.
  { name: "midway between the charges", point: { x: 0, y: 0 }, field: { x: 0, y: 0 }, fieldScale: strength / 0.5 ** 2, potential: 2 * strength / 0.5 },
  // Both charges are √0.5 m away: Ey = 2·ke·q·0.5/√0.5³ = 25,421 N/C, V = 2·ke·q/√0.5 = 25,421 V.
  { name: "above the midpoint", point: { x: 0, y: 0.5 }, field: { x: 0, y: 2 * strength * 0.5 / Math.SQRT1_2 ** 3 }, fieldScale: 2 * strength * 0.5 / Math.SQRT1_2 ** 3, potential: 2 * strength / Math.SQRT1_2 },
  // The charges are 2 m and 1 m away: Ex = ke·q·(1/4 + 1) = 11,234 N/C, V = ke·q·(1/2 + 1) = 13,481 V.
  { name: "beyond one charge on their line", point: { x: 1.5, y: 0 }, field: { x: 1.25 * strength, y: 0 }, fieldScale: 1.25 * strength, potential: 1.5 * strength },
])("adds the field and potential of two charges $name", ({ point, field, fieldScale, potential }) => {
  const sample = sampleAt(point);

  if (sample.kind !== "field") {
    throw new Error(`Expected a field, not the inside of "${sample.bodyId}".`);
  }
  const electric = sample.electricFieldNewtonsPerCoulomb;
  expectNear(Math.hypot(electric.x - field.x, electric.y - field.y), 0, 1e-6 * fieldScale);
  expectNear(sample.electricPotentialVolts, potential, 1e-6 * potential);
  expectNear(sample.gravityMetersPerSecondSquared.x, 0, 0);
  expectNear(sample.gravityMetersPerSecondSquared.y, 0, 0);
  expectNear(sample.magneticFieldTeslas, 0, 0);
});

it.each([
  { bodyId: "fixed-charge", point: { x: -0.5, y: 0.05 } },
  { bodyId: "ball", point: { x: 0.5, y: 0.05 } },
])("reports a point inside $bodyId without a value", ({ bodyId, point }) => {
  expect(sampleAt(point)).toEqual({ kind: "inside", bodyId });
});
