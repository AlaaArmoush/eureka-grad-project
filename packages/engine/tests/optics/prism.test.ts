import { expect, it } from "vitest";
import type { GlassElement, RayHit, Vector2 } from "@eureka/contracts";
import { expectNear } from "../test-support.js";
import { endOf, glassIndex, hitOf, makeScene, oneRayLight, rayOf, segmentOf, traceScene } from "./scene-fixtures.js";

// Metres on the scene's 1 m scale, radians for angles.
const tolerance = 1e-9;

const apex = Math.PI / 3;
const side = 1;
const prism: GlassElement = { id: "prism", kind: "glass", centerMeters: { x: 0, y: 0 }, angleRadians: 0, shape: { kind: "prism", sideMeters: side, apexRadians: apex }, refractiveIndex: glassIndex };

// i1 = asin(0.75) = 48.5904°, r1 = asin(sin i1 / 1.5) = 30°, r2 = A − r1 = 30°, i2 = asin(1.5 sin r2) = 48.5904°.
const incidence = Math.asin(0.75);
const firstRefraction = Math.asin(Math.sin(incidence) / glassIndex);
const secondIncidence = apex - firstRefraction;
const emergence = Math.asin(glassIndex * Math.sin(secondIncidence));
// δ = i1 + i2 − A = 37.1808°.
const deviation = incidence + emergence - apex;

// The centroid is a third of the height above the base, so the middle of each slanted face is a sixth of the height above the centre.
const height = side * Math.cos(apex / 2);
const entry = { x: -side / 4, y: height / 6 };
const exit = { x: side / 4, y: height / 6 };

// The left face's outward normal is 150° from +x, so its inward normal is −30°; the ray comes in i1 counterclockwise of that.
const heading = incidence - Math.PI / 6;
const start = { x: entry.x - Math.cos(heading), y: entry.y - Math.sin(heading) };
const scene = makeScene({ optics: [oneRayLight("light", start, heading), prism] });

const expectPoint = (actual: Vector2, x: number, y: number) => expectNear(Math.hypot(actual.x - x, actual.y - y), 0, tolerance);

function expectRefraction(hit: RayHit, incoming: number, outgoing: number): void {
  if (hit.kind !== "refracted") {
    throw new Error(`Expected a refraction, not "${hit.kind}".`);
  }
  expect(hit.objectId).toBe(prism.id);
  expectNear(hit.incomingAngleRadians, incoming, tolerance);
  expectNear(hit.outgoingAngleRadians, outgoing, tolerance);
}

it("runs a ray parallel to the base of a prism at minimum deviation", () => {
  const ray = rayOf(traceScene(scene));
  const [incoming, inside, outgoing] = [segmentOf(ray, 0), segmentOf(ray, 1), segmentOf(ray, 2)];

  expectPoint(endOf(incoming), entry.x, entry.y);
  expectPoint(hitOf(ray, 0).pointMeters, entry.x, entry.y);
  expectRefraction(hitOf(ray, 0), incidence, firstRefraction);

  // The base is level.
  expectPoint(inside.direction, 1, 0);
  expectPoint(endOf(inside), exit.x, exit.y);
  expectPoint(hitOf(ray, 1).pointMeters, exit.x, exit.y);
  expectRefraction(hitOf(ray, 1), secondIncidence, emergence);

  // Turned clockwise, towards the base, by δ.
  expectPoint(outgoing.direction, Math.cos(heading - deviation), Math.sin(heading - deviation));
  expectNear(Math.atan2(incoming.direction.y, incoming.direction.x) - Math.atan2(outgoing.direction.y, outgoing.direction.x), deviation, tolerance);

  expect(ray.segments).toHaveLength(3);
  expect(ray.hits).toHaveLength(2);
  expect(ray.ended).toBe("escaped");
});
