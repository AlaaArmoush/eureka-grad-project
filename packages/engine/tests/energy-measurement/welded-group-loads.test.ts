import { describe, it } from "vitest";
import type { DynamicCircleBody } from "@eureka/contracts";
import { createEngine } from "../../src/index.js";
import { unwrap } from "../test-support.js";
import { advanceTo, advanceToWeld, ball, expectClose, ledgerOf, makeClosingPairBodies, makeScene, pairWeldTick, snapshotOf } from "./scene-fixtures.js";

const groupMassKilograms = 2;
// I = 2(½mR² + mR²): two 1 kg balls, R = 0.5 m, centres 0.5 m from the group's centre
const groupInertia = 0.75;

describe("welded groups under loads the F7 checks leave out", () => {
  // The balls cross at (±1, ±a) m/s with their centres 1.09 m apart, so L = −1.09·a about the centre they weld around.
  // Each ball feels −b·v, so its turning adds torque −b·Σr²·ω with Σr² = 2·0.5² = 0.5 m²: ω = ω0·e^(−b·0.5·t/I).
  it("turns more slowly under linear drag, losing exactly the spin energy", () => {
    const a = 0.5;
    const [left, right] = makeClosingPairBodies(1, -1) as DynamicCircleBody[];
    const crossing = [
      { ...left!, velocity: { linearMetersPerSecond: { x: 1, y: a }, angularRadiansPerSecond: 0 } },
      { ...right!, velocity: { linearMetersPerSecond: { x: -1, y: -a }, angularRadiansPerSecond: 0 } },
    ];
    const engine = advanceToWeld(makeScene("welded-spin-drag", crossing, 0), pairWeldTick);
    const spinBefore = (-1.09 * a) / groupInertia;
    expectClose(ball(engine, "left").velocity.angularRadiansPerSecond, spinBefore, 1);

    const dragKilogramsPerSecond = 0.5;
    unwrap(engine.enqueue({
      commandVersion: 1,
      id: "drag-on",
      targetTick: pairWeldTick,
      payload: {
        kind: "setEnvironment",
        environment: { gravityMetersPerSecondSquared: { x: 0, y: 0 }, linearDragKilogramsPerSecond: dragKilogramsPerSecond },
      },
    }));
    advanceTo(engine, pairWeldTick + 180);

    const spinAfter = spinBefore * Math.exp((-dragKilogramsPerSecond * 0.5 * 3) / groupInertia);
    for (const id of ["left", "right"]) {
      const { linearMetersPerSecond, angularRadiansPerSecond } = ball(engine, id).velocity;
      expectClose(angularRadiansPerSecond, spinAfter, 1);
      // the centre of the pair never moved, so only the turning is drawn on the members
      expectClose(Math.hypot(linearMetersPerSecond.x, linearMetersPerSecond.y), 0.5 * Math.abs(spinAfter), 0.5);
    }
    const snapshot = snapshotOf(engine);
    expectClose(ledgerOf(snapshot).dragLossJoules, 0.5 * groupInertia * (spinBefore ** 2 - spinAfter ** 2), 0.2);
    expectClose(ledgerOf(snapshot).residualJoules, 0, 0.2);
  });

  // The pull is a spring of k = 8 N/m on the 2 kg group, so ω = 2 rad/s. The grabbed ball starts at x = −0.5 m
  // with the target 1 m ahead and sits at x = −0.5 + 1 − cos(2t); the pull's work is the kinetic energy ½·2·v².
  it("follows the pull of a spring at a member like one 2 kg body, work equal to its kinetic energy", () => {
    const engine = advanceToWeld(makeScene("welded-pull", makeClosingPairBodies(1, -1), 0), pairWeldTick);
    unwrap(engine.enqueue({
      commandVersion: 1,
      id: "pull",
      targetTick: pairWeldTick,
      payload: {
        kind: "setForceInteraction",
        interactionId: "pointer",
        bodyId: "left",
        localAnchorMeters: { x: 0, y: 0 },
        targetPositionMeters: { x: 0.5, y: 0 },
        stiffnessNewtonsPerMeter: 4 * groupMassKilograms,
        dampingKilogramsPerSecond: 0,
        maximumForceNewtons: 1000,
      },
    }));

    for (const seconds of [0.5, 1, 1.5]) {
      advanceTo(engine, pairWeldTick + seconds * 60);
      const speed = 2 * Math.sin(2 * seconds);
      expectClose(ball(engine, "left").pose.positionMeters.x, -0.5 + 1 - Math.cos(2 * seconds), 1);
      expectClose(ball(engine, "right").pose.positionMeters.x, 0.5 + 1 - Math.cos(2 * seconds), 1);
      for (const id of ["left", "right"]) {
        expectClose(ball(engine, id).velocity.linearMetersPerSecond.x, speed, 1);
        expectClose(ball(engine, id).velocity.angularRadiansPerSecond, 0, 1);
      }
      const snapshot = snapshotOf(engine);
      expectClose(snapshot.userInteractionWorkJoules ?? NaN, 0.5 * groupMassKilograms * speed ** 2, 4);
      expectClose(ledgerOf(snapshot).residualJoules, 0, 1);
    }
  });

  // Pair A (2 kg) leaves its weld at 2 m/s and runs into pair B at rest: p = 4 kg·m/s over 4 kg gives 1 m/s.
  // The welds lose ½·½·2² = 1 J each, the joining ½·2·2² − ½·4·1² = 2 J: 4 J in all.
  it("takes a second group and all four leave at 1 m/s", () => {
    const pairAt = (prefix: string, centreX: number, leftSpeed: number, rightSpeed: number) =>
      (makeClosingPairBodies(leftSpeed, rightSpeed) as DynamicCircleBody[]).map((body) => ({
        ...body,
        id: prefix + body.id,
        pose: { ...body.pose, positionMeters: { x: body.pose.positionMeters.x + centreX, y: 0 } },
      }));
    const engine = unwrap(createEngine(makeScene("welded-two-groups", [...pairAt("a-", -3, 3, 1), ...pairAt("b-", 0, 1, -1)], 0)));
    advanceTo(engine, 180);

    for (const id of ["a-left", "a-right", "b-left", "b-right"]) {
      expectClose(ball(engine, id).velocity.linearMetersPerSecond.x, 1, 1);
      expectClose(ball(engine, id).velocity.angularRadiansPerSecond, 0, 1);
    }
    const snapshot = snapshotOf(engine);
    expectClose(snapshot.collisionEnergyLosses?.weldLossJoules ?? NaN, 4, 4);
    expectClose(ledgerOf(snapshot).residualJoules, 0, 4);
  });
});
