import { it } from "vitest";
import { createEngine } from "../../src/index.js";
import { unwrap } from "../test-support.js";
import { advanceTo, ball, expectChannels, expectClose, ledgerOf, makeFreeBall, makePush, makeScene, snapshotOf } from "./scene-fixtures.js";

// A 2 kg ball from rest, F = 4 N for 1 s in zero gravity: d = Ft²/2m = 1 m, v = Ft/m = 2 m/s, W = Fd = ΔK = 4 J.
// Its mass is then edited to 4 kg at that speed: K = ½mv² goes from 4 to 8 J, so 4 J is added by the edit. E(0) = 0, so the scale is 4 J.
it("a push adds its work as kinetic energy, and a mass edit adds its own energy", () => {
  const scene = makeScene("work", [makeFreeBall("ball", 0, 0, { massKilograms: 2 })], 0, { sinusoidalForces: [makePush("ball", { x: 4, y: 0 }, 0, 1)] });
  const engine = unwrap(createEngine(scene));
  advanceTo(engine, 60);

  expectClose(ball(engine, "ball").pose.positionMeters.x, 1, 1);
  expectClose(ball(engine, "ball").velocity.linearMetersPerSecond.x, 2, 2);
  expectClose(ledgerOf(snapshotOf(engine)).kineticJoules, 4, 4);
  expectChannels(snapshotOf(engine), { driveWork: 4 }, 4);

  unwrap(engine.enqueue({ commandVersion: 1, id: "heavier", targetTick: 60, payload: { kind: "editBody", bodyId: "ball", changes: { massKilograms: 4 } } }));
  advanceTo(engine, 61);

  expectClose(ball(engine, "ball").velocity.linearMetersPerSecond.x, 2, 2);
  expectClose(ledgerOf(snapshotOf(engine)).kineticJoules, 8, 8);
  expectChannels(snapshotOf(engine), { driveWork: 4, edit: 4 }, 4);
});
