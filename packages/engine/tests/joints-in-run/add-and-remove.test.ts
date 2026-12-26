import type { DynamicBoxBody, SceneDefinition } from "@eureka/contracts";
import { expect, it } from "vitest";
import { createEngine, validateScene, type Engine } from "../../src/index.js";
import { advanceTo, ball as body, gravityMetersPerSecondSquared as g, ledgerOf, makeFreeBall, makeScene, makeSupport, snapshotOf } from "../energy-measurement/scene-fixtures.js";
import { expectNear, unwrap } from "../test-support.js";
import { add, sendNow } from "./scene-fixtures.js";

const smallBall = { kind: "circle", radiusMeters: 0.1 } as const;

function moving(x: number, y: number) {
  return { linearMetersPerSecond: { x, y }, angularRadiansPerSecond: 0 };
}

function start(scene: SceneDefinition): Engine {
  return unwrap(createEngine(unwrap(validateScene(scene))));
}

function editedJoules(engine: Engine): number {
  return ledgerOf(snapshotOf(engine)).editedEnergyJoules;
}

it("a ball leaves its circle along the tangent when its rope is removed", () => {
  const engine = start(makeScene("cut-rope", [makeSupport(0, 0), makeFreeBall("ball", 2, 0, { shape: smallBall, velocity: moving(0, 2) })], 0, {
    joints: [{ kind: "rope", id: "rope", bodyAId: "support", bodyBId: "ball", lengthMeters: 2 }],
  }));
  advanceTo(engine, 30);
  unwrap(sendNow(engine, { kind: "removeEntity", entityId: "rope" }));
  advanceTo(engine, 90);

  // θ = vt/L = 0.5 rad, then 1 s along the tangent at 2 m/s.
  const { x, y } = body(engine, "ball").pose.positionMeters;
  expectNear(x, 0.79631, 1e-3); // 2cosθ − 2sinθ
  expectNear(y, 2.71402, 1e-3); // 2sinθ + 2cosθ
});

it("a rope tied between separating balls gives them one speed", () => {
  const engine = start(makeScene("tied-balls", [
    makeFreeBall("light", 0, 0, { shape: smallBall }),
    makeFreeBall("heavy", 1, 0, { shape: smallBall, massKilograms: 3, velocity: moving(2, 0) }),
  ], 0));
  advanceTo(engine, 30);
  // Just taut: 1 m + 2 m/s · 0.5 s = 2 m.
  unwrap(sendNow(engine, add({ kind: "rope", id: "rope", bodyAId: "light", bodyBId: "heavy", lengthMeters: 2 })));
  advanceTo(engine, 60);

  // v = 3·2/(1 + 3)
  expectNear(body(engine, "light").velocity.linearMetersPerSecond.x, 1.5, 0.005 * 1.5);
  expectNear(body(engine, "heavy").velocity.linearMetersPerSecond.x, 1.5, 0.005 * 1.5);
  expectNear(editedJoules(engine), -1.5, 0.01); // ½·4·1.5² − ½·3·2²
});

it("a stretched spring added between balls at rest brings its energy and oscillates", () => {
  const engine = start(makeScene("added-spring", [makeFreeBall("left", 0, 0, { shape: smallBall }), makeFreeBall("right", 1.2, 0, { shape: smallBall })], 0));
  advanceTo(engine, 30);
  unwrap(sendNow(engine, add({ kind: "spring", id: "spring", bodyAId: "left", bodyBId: "right", restLengthMeters: 1, stiffnessNewtonsPerMeter: 50, dampingNewtonSecondsPerMeter: 0 })));
  advanceTo(engine, 60);

  const stretch = body(engine, "right").pose.positionMeters.x - body(engine, "left").pose.positionMeters.x - 1;
  expectNear(editedJoules(engine), 1, 0.01); // ½·50·0.2²
  expectNear(stretch, 0.05673, 1e-3); // 0.2cos(ωt), ω = √(k/μ) = 10 rad/s, μ = 0.5 kg
});

it("a pin added off the centre of a sliding box turns it about the pin", () => {
  const box: DynamicBoxBody = {
    id: "box",
    kind: "dynamic",
    shape: { kind: "box", widthMeters: 0.6, heightMeters: 0.8 },
    massKilograms: 2,
    material: { restitution: 0 },
    pose: { positionMeters: { x: 0, y: 0 }, angleRadians: 0 },
    velocity: moving(1, 0),
  };
  const engine = start(makeScene("pinned-box", [box], 0));
  advanceTo(engine, 30);
  // The centre is at x = 0.5 m, moving toward +x below the pin, so it turns counterclockwise.
  unwrap(sendNow(engine, add({ kind: "pin", id: "pin", bodyId: "box", anchorMeters: { x: 0.5, y: 0.3 } })));
  advanceTo(engine, 60);

  expectNear(body(engine, "box").velocity.angularRadiansPerSecond, 1.7308, 1e-3); // ω = mvd/I = 0.6/I, I = m(w² + h²)/12 + md²
  expectNear(editedJoules(engine), -0.4808, 0.01); // ½Iω² − ½mv²
});

it("a pulley and rope added to falling bodies make an Atwood machine", () => {
  const radiusMeters = 0.25;
  const engine = start(makeScene("added-pulley", [
    makeFreeBall("pulley", 0, 0, { shape: { kind: "circle", radiusMeters }, massKilograms: 2 }),
    makeFreeBall("light", -radiusMeters, -2, { shape: smallBall }),
    makeFreeBall("heavy", radiusMeters, -2, { shape: smallBall, massKilograms: 3 }),
  ], -g));
  // All three fall together for one tick, so the rope still fits; the pin goes where the pulley is now.
  advanceTo(engine, 1);
  unwrap(sendNow(engine, add({ kind: "pin", id: "axle", bodyId: "pulley", anchorMeters: { ...body(engine, "pulley").pose.positionMeters } })));
  unwrap(engine.enqueue({ commandVersion: 1, id: "rope-over", targetTick: 1, payload: add({
    kind: "rope", id: "rope", bodyAId: "light", bodyBId: "heavy", lengthMeters: 4 + Math.PI * radiusMeters, pulley: { bodyId: "pulley", wrap: "clockwise" },
  }) }));
  // Speed gained in 0.5 s, counted from after the joints took hold.
  advanceTo(engine, 2);
  const lightBefore = body(engine, "light").velocity.linearMetersPerSecond.y;
  const heavyBefore = body(engine, "heavy").velocity.linearMetersPerSecond.y;
  advanceTo(engine, 32);

  const acceleration = 3.924; // a = (m2 − m1)g/(m1 + m2 + M/2) = 2g/5
  expectNear((body(engine, "light").velocity.linearMetersPerSecond.y - lightBefore) / 0.5, acceleration, 0.005 * acceleration);
  expectNear((heavyBefore - body(engine, "heavy").velocity.linearMetersPerSecond.y) / 0.5, acceleration, 0.005 * acceleration);
  const rope = snapshotOf(engine).ropes?.find((candidate) => candidate.ropeId === "rope");
  expect(rope).toBeDefined();
  expectNear(rope?.tensionANewtons ?? Number.NaN, 13.734, 0.005 * 13.734); // m1(g + a)
  expectNear(rope?.tensionBNewtons ?? Number.NaN, 17.658, 0.005 * 17.658); // m2(g − a)
});
