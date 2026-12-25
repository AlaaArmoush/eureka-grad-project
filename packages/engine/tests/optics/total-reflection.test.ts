import { expect, it } from "vitest";
import type { GlassElement, RayHit, Vector2 } from "@eureka/contracts";
import { expectNear } from "../test-support.js";
import { glassIndex, hitOf, makeScene, oneRayLight, rayOf, segmentOf, traceScene } from "./scene-fixtures.js";

// Radians for angles, unit directions, power on the scale where the light emits 1.
const tolerance = 1e-9;

// Faces at y = ±1 m and x = ±10 m; the light at the centre meets the top face first.
const block: GlassElement = { id: "block", kind: "glass", centerMeters: { x: 0, y: 0 }, angleRadians: 0, shape: { kind: "block", widthMeters: 20, heightMeters: 2 }, refractiveIndex: glassIndex };

const radians = (degrees: number) => degrees * Math.PI / 180;

// θ is from the top face's normal, +y.
function traceFromInside(incidence: number) {
  const ray = rayOf(traceScene(makeScene({ optics: [oneRayLight("light", { x: 0, y: 0 }, Math.PI / 2 - incidence), block] })));
  return { hit: hitOf(ray, 0), after: segmentOf(ray, 1) };
}

const expectDirection = (actual: Vector2, x: number, y: number) => expectNear(Math.hypot(actual.x - x, actual.y - y), 0, tolerance);

function expectHit(hit: RayHit, kind: "refracted" | "totallyReflected", incoming: number, outgoing: number): void {
  if (hit.kind !== kind) {
    throw new Error(`Expected "${kind}", not "${hit.kind}".`);
  }
  expect(hit.objectId).toBe(block.id);
  expectNear(hit.incomingAngleRadians, incoming, tolerance);
  expectNear(hit.outgoingAngleRadians, outgoing, tolerance);
}

function expectLeaves(incidence: number): void {
  const { hit, after } = traceFromInside(incidence);
  // Snell out of the glass: sin θt = 1.5 sin θi.
  const refraction = Math.asin(glassIndex * Math.sin(incidence));

  expectHit(hit, "refracted", incidence, refraction);
  expectDirection(after.direction, Math.sin(refraction), Math.cos(refraction));
  expectNear(after.power, 1, tolerance);
}

function expectReflects(incidence: number): void {
  const { hit, after } = traceFromInside(incidence);

  expectHit(hit, "totallyReflected", incidence, incidence);
  expectDirection(after.direction, Math.sin(incidence), -Math.cos(incidence));
  expectNear(after.power, 1, tolerance);
}

it("lets light out of glass at 30° and reflects all of it at 60°", () => {
  // θt = asin(0.75) = 48.5904°.
  expectLeaves(radians(30));
  expectReflects(radians(60));
});

it("switches to total reflection at the critical angle", () => {
  // θc = asin(1/1.5) = 41.8103°.
  expectLeaves(radians(41.8));
  expectReflects(radians(41.82));
});
