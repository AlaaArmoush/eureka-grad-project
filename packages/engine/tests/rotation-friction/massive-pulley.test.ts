import { expect, it } from "vitest";
import type { SceneDefinition } from "@eureka/contracts";
import { createEngine, validateScene } from "../../src/index.js";
import { expectNear, unwrap } from "../test-support.js";
import { dot, gravityMetersPerSecondSquared as g, inclineDirections, makeBlock, makeInclineScene, sliderStartMeters } from "./scene-fixtures.js";

const angle = 30 * (Math.PI / 180);
const m1 = 1;
const m2 = 1;
const pulleyRadiusMeters = 0.1;
const pulleyInertia = 0.005;
const kineticFriction = 0.2;
const seconds = 0.5;
const ticks = 30;

// m2g = 9.81 N > m1g(sinθ + μs cosθ) ≈ 7.03 N, so it starts moving.
// a = [m2g − m1g sinθ − μk m1g cosθ]/[m1 + m2 + Ip/Rp²] ≈ 1.2823 m/s², αp = a/Rp.
// T1 = m1a + m1g sinθ + μk m1g cosθ ≈ 7.8865 N, T2 = m2(g − a) ≈ 8.5277 N.
const acceleration = (m2 * g - m1 * g * Math.sin(angle) - kineticFriction * m1 * g * Math.cos(angle)) / (m1 + m2 + pulleyInertia / pulleyRadiusMeters ** 2);
const tensionOnSlope = m1 * acceleration + m1 * g * Math.sin(angle) + kineticFriction * m1 * g * Math.cos(angle);
const tensionHanging = m2 * (g - acceleration);

// The slope rope runs parallel to the slope, over the top of the pulley, and straight down to m2.
// Its length is the slope segment, the 120° arc from the slope tangent to the right side, and the drop.
function makePulleyScene(): SceneDefinition {
  const { downSlope, normal } = inclineDirections(angle);
  const blockStart = sliderStartMeters(angle, 0.25);
  const slopeRopeMeters = 3.5;
  const dropMeters = 1;
  const pulleyCentre = {
    x: blockStart.x - slopeRopeMeters * downSlope.x - pulleyRadiusMeters * normal.x,
    y: blockStart.y - slopeRopeMeters * downSlope.y - pulleyRadiusMeters * normal.y,
  };
  const material = { restitution: 0, staticFrictionCoefficient: 0.25, kineticFrictionCoefficient: kineticFriction };
  const scene = makeInclineScene("massive-pulley", angle, makeBlock("slope-block", material), 0.25, 4);

  return {
    ...scene,
    bodies: [
      ...scene.bodies,
      {
        id: "pulley",
        kind: "dynamic",
        shape: { kind: "circle", radiusMeters: pulleyRadiusMeters },
        massKilograms: 1,
        momentOfInertiaKilogramMetersSquared: pulleyInertia,
        material: { restitution: 0 },
        pose: { positionMeters: pulleyCentre, angleRadians: 0 },
        velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
      },
      {
        ...makeBlock("hanging-block", { restitution: 0 }),
        pose: { positionMeters: { x: pulleyCentre.x + pulleyRadiusMeters, y: pulleyCentre.y - dropMeters }, angleRadians: 0 },
      },
    ],
    joints: [
      { kind: "pin", id: "axle", bodyId: "pulley", anchorMeters: pulleyCentre },
      {
        kind: "rope",
        id: "rope",
        bodyAId: "slope-block",
        bodyBId: "hanging-block",
        lengthMeters: slopeRopeMeters + pulleyRadiusMeters * (2 * Math.PI / 3) + dropMeters,
        pulley: { bodyId: "pulley", wrap: "clockwise" },
      },
    ],
  };
}

it("drives a block up a slope with a hanging mass over a massive pulley", () => {
  const engine = unwrap(createEngine(unwrap(validateScene(makePulleyScene()))));

  try {
    unwrap(engine.advance(ticks));
    const snapshot = unwrap(engine.getSnapshot());
    const find = (id: string) => {
      const body = snapshot.bodies.find((candidate) => candidate.id === id);
      if (body === undefined) {
        throw new Error(`Expected ${id} in the snapshot.`);
      }
      return body;
    };
    const { downSlope } = inclineDirections(angle);
    const speed = acceleration * seconds;
    const rope = snapshot.ropes?.find((candidate) => candidate.ropeId === "rope");

    expectNear(-dot(find("slope-block").velocity.linearMetersPerSecond, downSlope), speed, 0.005 * speed);
    expectNear(-find("hanging-block").velocity.linearMetersPerSecond.y, speed, 0.005 * speed);
    expectNear(-find("pulley").velocity.angularRadiansPerSecond, speed / pulleyRadiusMeters, 0.005 * speed / pulleyRadiusMeters);
    expect(rope).toBeDefined();
    expectNear(rope?.tensionANewtons ?? Number.NaN, tensionOnSlope, 0.005 * tensionOnSlope);
    expectNear(rope?.tensionBNewtons ?? Number.NaN, tensionHanging, 0.005 * tensionHanging);
  } finally {
    expect(engine.dispose().ok).toBe(true);
  }
});
