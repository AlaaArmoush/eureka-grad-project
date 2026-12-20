import { describe, it } from "vitest";
import type { Snapshot, SnapshotBody } from "@eureka/contracts";
import type { Engine } from "../../src/index.js";
import { unwrap } from "../test-support.js";
import {
  advanceToWeld,
  expectClose,
  gravityMetersPerSecondSquared as g,
  makeClosingPairBodies,
  makeHangingPairScene,
  makePush,
  makeScene,
  makeSpringPairScene,
  makeThirdBallScene,
  pairWeldTick,
  tickSeconds,
} from "./scene-fixtures.js";

const groupMassKilograms = 2;
// I = 2(½mR² + mR²): two 1 kg balls, R = 0.5 m, centres 0.5 m from the group's centre
const groupInertia = 0.75;

function snapshotOf(engine: Engine): Snapshot {
  return unwrap(engine.getSnapshot());
}

function ball(engine: Engine, id: string): SnapshotBody {
  const found = snapshotOf(engine).bodies.find((body) => body.id === id);
  if (found === undefined) {
    throw new Error(`No body ${id} in the snapshot.`);
  }
  return found;
}

function advanceTo(engine: Engine, tick: number): void {
  unwrap(engine.advance(tick - snapshotOf(engine).tick));
}

describe("a welded pair of 1 kg balls", () => {
  // Drag b = 0.5 kg/s per ball acts as 1 kg/s on 2 kg: v = v0·e^(−2b·t/m), 0.7358 m/s after 2 s from 2 m/s.
  it("slows under linear drag like one 2 kg body", () => {
    const engine = advanceToWeld(makeScene("welded-drag", makeClosingPairBodies(3, 1), 0), pairWeldTick);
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
    advanceTo(engine, pairWeldTick + 120);

    const expectedSpeed = 2 * Math.exp(-2 * dragKilogramsPerSecond * 2 / groupMassKilograms);
    for (const id of ["left", "right"]) {
      const { linearMetersPerSecond, angularRadiansPerSecond } = ball(engine, id).velocity;
      expectClose(linearMetersPerSecond.x, expectedSpeed, 2);
      expectClose(linearMetersPerSecond.y, 0, 2);
      expectClose(angularRadiansPerSecond, 0, 2);
    }
  });

  // F = 4 N on 2 kg from rest for 1 s: a = 2 m/s², v = 2 m/s, d = ½at² = 1 m.
  it("accelerates under a push along its line as 2 kg", () => {
    const push = makePush("left", { x: 4, y: 0 }, pairWeldTick * tickSeconds, 1);
    const engine = advanceToWeld(makeScene("welded-push", makeClosingPairBodies(1, -1), 0, { sinusoidalForces: [push] }), pairWeldTick);
    advanceTo(engine, pairWeldTick + 60);

    // The pair welded at rest centred on the origin, balls at x = ∓0.5 m.
    expectClose(ball(engine, "left").pose.positionMeters.x, -0.5 + 1, 1);
    expectClose(ball(engine, "right").pose.positionMeters.x, 0.5 + 1, 1);
    for (const id of ["left", "right"]) {
      const { linearMetersPerSecond, angularRadiansPerSecond } = ball(engine, id).velocity;
      expectClose(linearMetersPerSecond.x, 2, 2);
      expectClose(linearMetersPerSecond.y, 0, 2);
      expectClose(angularRadiansPerSecond, 0, 1);
    }
  });

  // One tick of 4 N across the line on the right ball: J = 4/60 = 1/15 N·s.
  // v = J/m = 0.03333 m/s, ω = (0.5 m)·J/I = 0.04444 rad/s.
  it("both moves and turns under a push across its line", () => {
    const push = makePush("right", { x: 0, y: 4 }, 3 * tickSeconds, tickSeconds);
    const engine = advanceToWeld(makeScene("welded-push-across", makeClosingPairBodies(1, -1), 0, { sinusoidalForces: [push] }), pairWeldTick);
    advanceTo(engine, pairWeldTick + 1);

    const impulse = 4 * tickSeconds;
    const left = ball(engine, "left").velocity;
    const right = ball(engine, "right").velocity;
    expectClose((left.linearMetersPerSecond.y + right.linearMetersPerSecond.y) / 2, impulse / groupMassKilograms, 0.03);
    expectClose(left.angularRadiansPerSecond, 0.5 * impulse / groupInertia, 0.04);
    expectClose(right.angularRadiansPerSecond, 0.5 * impulse / groupInertia, 0.04);
  });

  // k = 4 N/m on 2 kg: ω = √(k/2m), T = 2π√(2m/k) = 4.4429 s. The spring is at its rest length when the 2 m/s hit
  // leaves the pair moving at −1 m/s, so the right ball sits at x = 1 − sin(ωτ)/ω and moves at −cos(ωτ).
  it("oscillates on a spring with the period of 2 kg", () => {
    const engine = advanceToWeld(makeSpringPairScene(), 17);
    const omega = Math.sqrt(4 / groupMassKilograms);
    for (const tick of [150, 283]) {
      advanceTo(engine, tick);
      const phase = omega * (tick * tickSeconds - 0.27);
      const right = ball(engine, "right");
      expectClose(right.pose.positionMeters.x, 1 - Math.sin(phase) / omega, 1 / omega);
      expectClose(right.velocity.linearMetersPerSecond.x, -Math.cos(phase), 1);
    }
  });

  // Hanging at rest from a rod or rope the group weighs 2mg = 19.62 N.
  it.each([
    ["rod", (snapshot: Snapshot) => snapshot.rods?.[0]?.tensionNewtons],
    ["rope", (snapshot: Snapshot) => snapshot.ropes?.[0]?.tensionANewtons],
  ] as const)("hangs from a %s holding twice one ball's weight", (joint, tension) => {
    const engine = advanceToWeld(makeHangingPairScene(joint), 6);
    // A rope goes slack for 2·0.069/g = 0.014 s as the hit lifts the pair 0.24 mm, so one second on it has settled.
    advanceTo(engine, 6 + 60);

    expectClose(tension(snapshotOf(engine)) ?? NaN, groupMassKilograms * g, 20);
    expectClose(ball(engine, "upper").pose.positionMeters.y, 1, 1);
    expectClose(ball(engine, "lower").pose.positionMeters.y, 0, 1);
  });

  // A 3 m/s ball into the resting pair along its line: p = 3 kg·m/s over 3 kg gives 1 m/s,
  // and the hit loses ½·1·3² − ½·3·1² = 3 J on top of the 1 J of the pair's own weld.
  it("takes a third sticky ball and all three leave at 1 m/s", () => {
    const engine = advanceToWeld(makeThirdBallScene(), pairWeldTick);
    advanceTo(engine, 120);

    for (const id of ["left", "right", "third"]) {
      expectClose(ball(engine, id).velocity.linearMetersPerSecond.x, 1, 1);
    }
    expectClose(snapshotOf(engine).collisionEnergyLosses?.weldLossJoules ?? NaN, 1 + 3, 4);
  });
});
