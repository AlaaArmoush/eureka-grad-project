import { describe, it } from "vitest";
import type { DynamicBoxBody } from "@eureka/contracts";
import { createEngine } from "../../src/index.js";
import { expectNear, unwrap } from "../test-support.js";
import { makeBlock, makeInclineScene } from "../rotation-friction/scene-fixtures.js";
import { advanceTo, ball, expectClose, gravityMetersPerSecondSquared as g, makeGround, makeScene, snapshotOf, tickSeconds } from "./scene-fixtures.js";

describe("a box at rest", () => {
  // Friction does no work without sliding. A block on a 20° slope with μs = 0.5 > tan 20° = 0.364 stays put: after 10 s it has
  // moved 0 and lost 0 J to friction. 1e-5 m is ten times the 1e-6 m penetration the solver allows, and 6,500 times below
  // the 65 mm it creeps today; 1e-6 J is 4e-7 of the 2.3 J it loses today.
  it("held by static friction on a slope does not creep", () => {
    const friction = { restitution: 0, staticFrictionCoefficient: 0.5, kineticFrictionCoefficient: 0.4 };
    const engine = unwrap(createEngine(makeInclineScene("held-on-slope", 20 * Math.PI / 180, makeBlock("block", friction), 0.25)));
    const start = ball(engine, "block").pose.positionMeters;
    advanceTo(engine, 600);

    const end = ball(engine, "block").pose.positionMeters;
    expectNear(Math.hypot(end.x - start.x, end.y - start.y), 0, 1e-5);
    expectNear(snapshotOf(engine).collisionEnergyLosses?.frictionLossJoules ?? NaN, 0, 1e-6);
  });

  // A 1 kg block with e = 0.5 resting on level ground does not bounce: it has v = 0, and over a tick its contacts push with
  // N·Δt = mg·Δt. 1e-6 m/s is 2e-5 of the 0.041 m/s a substep of gravity adds.
  it("with e = 0.5 stays still and the floor carries exactly its weight", () => {
    const material = { restitution: 0.5, staticFrictionCoefficient: 0.5, kineticFrictionCoefficient: 0.4 };
    const block: DynamicBoxBody = {
      id: "block",
      kind: "dynamic",
      shape: { kind: "box", widthMeters: 1, heightMeters: 1 },
      massKilograms: 1,
      material,
      pose: { positionMeters: { x: 0, y: 0.5 }, angleRadians: 0 },
      velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
    };
    const engine = unwrap(createEngine(makeScene("resting-block", [makeGround(material), block], -g)));
    advanceTo(engine, 120);

    const { x, y } = ball(engine, "block").velocity.linearMetersPerSecond;
    expectNear(Math.hypot(x, y), 0, 1e-6);
    const pushes = (snapshotOf(engine).contacts ?? []).reduce((total, contact) => total + contact.normalImpulseNewtonSeconds, 0);
    expectClose(pushes, 1 * g * tickSeconds, 1 * g * tickSeconds);
  });
});
