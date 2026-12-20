import { it } from "vitest";
import type { Body, DynamicBoxBody } from "@eureka/contracts";
import { createEngine, type Engine } from "../../src/index.js";
import { expectNear, unwrap } from "../test-support.js";
import { inclineDirections, makeBlock, makeInclineScene, sliderStartMeters } from "../rotation-friction/scene-fixtures.js";
import { advanceTo, expectClose, gravityMetersPerSecondSquared as g, ledgerOf, makeGround, makeScene, snapshotOf } from "./scene-fixtures.js";

function displacementOf(engine: Engine, bodyId: string, start: { x: number; y: number }): number {
  const found = snapshotOf(engine).bodies.find((body) => body.id === bodyId);
  if (found === undefined) {
    throw new Error(`No body ${bodyId}.`);
  }
  return Math.hypot(found.pose.positionMeters.x - start.x, found.pose.positionMeters.y - start.y);
}

// Statics: a stack of three 1 kg boxes standing on the ground stays where it is. Every contact pushes, none bounces, so
// after 10 s nothing has moved and no energy has appeared. 1e-3 m is 14 times the 7e-5 m the old engine settled by and
// 1000 times the 1e-6 m penetration the solver allows per contact; E(0) = Σ mgy = 44.145 J, and R must stay within 0.5%.
it("a stack of three boxes with e = 0.5 stands still for 10 s", () => {
  const material = { restitution: 0.5, staticFrictionCoefficient: 0.5, kineticFrictionCoefficient: 0.4 };
  const boxes: DynamicBoxBody[] = [0, 1, 2].map((level) => ({
    id: `box-${level}`,
    kind: "dynamic",
    shape: { kind: "box", widthMeters: 1, heightMeters: 1 },
    massKilograms: 1,
    material,
    pose: { positionMeters: { x: 0, y: 0.5 + level }, angleRadians: 0 },
    velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
  }));
  const engine = unwrap(createEngine(makeScene("stack-of-three", [makeGround(material), ...boxes], -g)));
  advanceTo(engine, 600);

  for (const box of boxes) {
    expectNear(displacementOf(engine, box.id, box.pose.positionMeters), 0, 1e-3);
  }
  const startingJoules = g * (0.5 + 1.5 + 2.5);
  expectNear(ledgerOf(snapshotOf(engine)).residualJoules, 0, 0.005 * startingJoules);
  expectClose(ledgerOf(snapshotOf(engine)).gravitationalPotentialJoules, startingJoules, startingJoules);
});

// Statics: two 0.5 m boxes stacked on a 20° slope with μs = 0.5 > tan 20° = 0.364 are held by friction, and the one on top
// by the one below. Neither moves: 1e-4 m is a hundred times the 1e-6 m penetration allowed per contact and 700 times
// below the 70 mm the old engine let them creep in 10 s.
it("two boxes stacked on a 20° slope do not creep", () => {
  const angle = 20 * Math.PI / 180;
  const material = { restitution: 0, staticFrictionCoefficient: 0.5, kineticFrictionCoefficient: 0.4 };
  const scene = makeInclineScene("stacked-on-slope", angle, makeBlock("lower", material), 0.25);
  const lowerStart = sliderStartMeters(angle, 0.25);
  const { normal } = inclineDirections(angle);
  const upper: Body = { ...makeBlock("upper", material), pose: { positionMeters: { x: lowerStart.x + 0.5 * normal.x, y: lowerStart.y + 0.5 * normal.y }, angleRadians: angle } };
  const engine = unwrap(createEngine({ ...scene, bodies: [...scene.bodies, upper] }));
  advanceTo(engine, 600);

  expectNear(displacementOf(engine, "lower", lowerStart), 0, 1e-4);
  expectNear(displacementOf(engine, "upper", upper.pose.positionMeters), 0, 1e-4);
});
