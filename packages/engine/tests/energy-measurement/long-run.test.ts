import { expect, it } from "vitest";
import { createEngine } from "../../src/index.js";
import { expectNear, unwrap } from "../test-support.js";
import { ledgerOf, makeAnchoredSpringScene, snapshotOf, tickSeconds } from "./scene-fixtures.js";

const stiffness = 4;
const amplitudeMeters = 0.5;
// Eref = ½kA² = 0.5 J; 100 periods of T = 2π√(m/k) = π s last 314.16 s.
const referenceJoules = 0.5 * stiffness * amplitudeMeters ** 2;
const ticks = Math.ceil(100 * 2 * Math.PI * Math.sqrt(1 / stiffness) / tickSeconds);

it("an undamped spring keeps K + Us and the residual within 1e-3 Eref over 100 periods", () => {
  const engine = unwrap(createEngine(makeAnchoredSpringScene("long-run", 2, stiffness, 0, amplitudeMeters)));

  expect(ticks).toBe(18850);
  for (let tick = 0; tick <= ticks; tick += 1) {
    const ledger = ledgerOf(snapshotOf(engine));
    expectNear(ledger.kineticJoules + ledger.springPotentialJoules, referenceJoules, 1e-3 * referenceJoules);
    expectNear(ledger.residualJoules, 0, 1e-3 * referenceJoules);
    unwrap(engine.advance(1));
  }
}, 60_000);
