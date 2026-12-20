import { describe, it } from "vitest";
import type { Body, DynamicBoxBody } from "@eureka/contracts";
import { createEngine } from "../../src/index.js";
import { unwrap } from "../test-support.js";
import { advanceTo, ball, expectChannels, expectClose, gravityMetersPerSecondSquared as g, makeScene, snapshotOf } from "./scene-fixtures.js";

// Two 10 m platforms laid end to end, tops at y = 0, meeting at x = 0, and a 1 kg, 1×1 m box starting at x = −1 (its front
// edge 0.5 m before the join). The second platform's top is raised by riseMeters.
function makeJoinScene(speed: number, friction: number, riseMeters = 0) {
  const material = { restitution: 0, staticFrictionCoefficient: friction, kineticFrictionCoefficient: friction };
  const platform = (id: string, x: number, top: number): Body => ({ id, kind: "static", shape: { kind: "box", widthMeters: 10, heightMeters: 1 + top }, material, pose: { positionMeters: { x, y: top - (1 + top) / 2 }, angleRadians: 0 } });
  const box: DynamicBoxBody = {
    id: "box",
    kind: "dynamic",
    shape: { kind: "box", widthMeters: 1, heightMeters: 1 },
    massKilograms: 1,
    material,
    pose: { positionMeters: { x: -1, y: 0.5 }, angleRadians: 0 },
    velocity: { linearMetersPerSecond: { x: speed, y: 0 }, angularRadiansPerSecond: 0 },
  };
  return makeScene("platform-join", [platform("platform-1", -5, 0), platform("platform-2", 5, riseMeters), box], -g);
}

describe("a box sliding over the join of two level platforms", () => {
  // No friction: nothing acts along x, so the box keeps its speed and covers v·t. E(0) = ½mv² + mg·0.5.
  it.each([
    [4, 1, 3],
    [1, 4, 3],
  ])("keeps its speed at %f m/s: after %f s it is at x = %f m", (speed, seconds, expectedX) => {
    const engine = unwrap(createEngine(makeJoinScene(speed, 0)));
    advanceTo(engine, seconds * 60);

    expectClose(ball(engine, "box").pose.positionMeters.x, expectedX, 4);
    expectClose(ball(engine, "box").velocity.linearMetersPerSecond.x, speed, speed);
    expectChannels(snapshotOf(engine), {}, 0.5 * speed ** 2 + g * 0.5);
  });

  // μk = 0.4: it stops after v²/(2μk·g) = 2.039 m, at x = 1.039 m, and all of ½mv² = 8 J goes to friction. At 2 s it has
  // been still for 1 s (it stops at v/(μk·g) = 1.019 s).
  it("with friction stops after v²/2μg and loses its energy to friction only", () => {
    const engine = unwrap(createEngine(makeJoinScene(4, 0.4)));
    advanceTo(engine, 120);

    expectClose(ball(engine, "box").pose.positionMeters.x, -1 + 4 ** 2 / (2 * 0.4 * g), 2);
    expectChannels(snapshotOf(engine), { friction: 0.5 * 4 ** 2 }, 0.5 * 4 ** 2 + g * 0.5);
  });

  // A platform 2 m high is a wall, not a join: the box stops with its front edge on the wall, at x = −0.5 m. (A step of
  // a few centimetres is not a wall either: the box tips over it, which has no simple formula.)
  it("still stops against a wall 2 m high", () => {
    const engine = unwrap(createEngine(makeJoinScene(4, 0, 2)));
    advanceTo(engine, 60);

    expectClose(ball(engine, "box").pose.positionMeters.x, -0.5, 1);
    expectClose(ball(engine, "box").velocity.linearMetersPerSecond.x, 0, 4);
  });
});
