import { expect, it } from "vitest";
import type { GlassElement, RayHit, Vector2 } from "@eureka/contracts";
import { expectNear } from "../test-support.js";
import { endOf, glassIndex, hitOf, makeScene, oneRayLight, rayOf, segmentOf, traceScene } from "./scene-fixtures.js";

// Metres on the scene's 1 m scale, radians for angles.
const tolerance = 1e-9;

// Faces at y = 0 and y = −1 m.
const slab: GlassElement = { id: "slab", kind: "glass", centerMeters: { x: 0, y: -0.5 }, angleRadians: 0, shape: { kind: "block", widthMeters: 4, heightMeters: 1 }, refractiveIndex: glassIndex };
const scene = makeScene({ optics: [oneRayLight("light", { x: -1, y: 1 }, -Math.PI / 4), slab] });

const incidence = Math.PI / 4;
// sin θt = sin 45° / 1.5: θt = 28.1255°.
const refraction = Math.asin(Math.SQRT1_2 / glassIndex);

const expectPoint = (actual: Vector2, x: number, y: number) => expectNear(Math.hypot(actual.x - x, actual.y - y), 0, tolerance);

function expectRefraction(hit: RayHit, incoming: number, outgoing: number): void {
  if (hit.kind !== "refracted") {
    throw new Error(`Expected a refraction, not "${hit.kind}".`);
  }
  expect(hit.objectId).toBe(slab.id);
  expectNear(hit.incomingAngleRadians, incoming, tolerance);
  expectNear(hit.outgoingAngleRadians, outgoing, tolerance);
}

it("bends a ray into a glass slab and lets it out parallel, shifted sideways", () => {
  const ray = rayOf(traceScene(scene));
  const [inside, outside] = [segmentOf(ray, 1), segmentOf(ray, 2)];

  expectPoint(endOf(segmentOf(ray, 0)), 0, 0);
  expectPoint(hitOf(ray, 0).pointMeters, 0, 0);
  expectRefraction(hitOf(ray, 0), incidence, refraction);
  expectPoint(inside.direction, Math.sin(refraction), -Math.cos(refraction));

  // Through 1 m of glass, x = 1 m · tan θt = 0.534522 m.
  expectPoint(endOf(inside), Math.tan(refraction), -1);
  expectPoint(hitOf(ray, 1).pointMeters, Math.tan(refraction), -1);
  expectRefraction(hitOf(ray, 1), refraction, incidence);

  expectPoint(outside.startMeters, Math.tan(refraction), -1);
  expectPoint(outside.direction, Math.SQRT1_2, -Math.SQRT1_2);
  // The incoming ray's line is x + y = 0. Shift d·sin(θi − θt)/cos θt = 0.329142 m.
  expectNear(Math.abs(outside.startMeters.x + outside.startMeters.y) * Math.SQRT1_2, Math.sin(incidence - refraction) / Math.cos(refraction), tolerance);

  expect(ray.segments).toHaveLength(3);
  expect(ray.hits).toHaveLength(2);
  expect(ray.ended).toBe("escaped");
});
