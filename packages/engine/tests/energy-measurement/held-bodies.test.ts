import { describe, it } from "vitest";
import type { Snapshot, Velocity } from "@eureka/contracts";
import { createEngine } from "../../src/index.js";
import { unwrap } from "../test-support.js";
import { advanceTo, expectChannels, expectClose, makeHeldBobScene, snapshotOf } from "./scene-fixtures.js";

function velocityAfter(snapshot: Snapshot, bodyId: string): Velocity {
  for (const contact of snapshot.contacts ?? []) {
    if (contact.bodyAId === bodyId) {
      return contact.bodyAVelocityAfter;
    }
    if (contact.bodyBId === bodyId) {
      return contact.bodyBVelocityAfter;
    }
  }
  throw new Error(`No contact record for ${bodyId} at tick ${snapshot.tick}.`);
}

function expectVelocity(velocity: Velocity, x: number, y: number): void {
  expectClose(velocity.linearMetersPerSecond.x, x, 4);
  expectClose(velocity.linearMetersPerSecond.y, y, 4);
}

// A ball held 2 m below its support (1 kg, R = 0.25 m, zero gravity, e = 1) is hit by an equal ball moving at 3√2 m/s along
// the exact 45° normal n = (±1, −sign)/√2. The joint lets the held ball move only sideways (u, 0). An impulse J along n gives
// u = J/√2; the held ball's normal speed is J/2, the striker's is 3√2 − J, and e = 1 needs J/2 − (3√2 − J) = 3√2, so J = 4√2:
// the held ball leaves at (4, 0), the striker at (−1, ∓1), and K = 8 + 1 = 9 J is the 9 J it came with.
describe("a hit on a ball held by a joint", () => {
  it.each([
    ["rod", 3, -1],
    ["rope", -3, 1],
  ] as const)("from the side a %s pushes back, the held ball leaves sideways", (joint, strikerVelocityY, strikerAfterY) => {
    const engine = unwrap(createEngine(makeHeldBobScene(joint, strikerVelocityY)));
    advanceTo(engine, 7);

    const hit = snapshotOf(engine);
    expectVelocity(velocityAfter(hit, "bob"), 4, 0);
    expectVelocity(velocityAfter(hit, "striker"), -1, strikerAfterY);

    advanceTo(engine, 12);
    expectChannels(snapshotOf(engine), {}, 9);
  });
});
