import { expect, it } from "vitest";
import type { LensElement, MirrorElement, Vector2 } from "@eureka/contracts";
import { expectNear } from "../test-support.js";
import { makeScene, oneRayLight, rayOf, segmentOf, traceScene } from "./scene-fixtures.js";

// Metres. The ideal lens and the wide mirror ray are exact on the 1 m scale.
const exact = 1e-9;
// The mirror's images are paraxial: 0.5% of the image distance, at least of 1 m.
const paraxial = 0.005;

// Height at which the aimed rays meet the lens or mirror.
const height = 0.02;
const radius = 2;

const lens = (focalLengthMeters: number): LensElement => ({ id: "lens", kind: "lens", centerMeters: { x: 0, y: 0 }, angleRadians: 0, heightMeters: 1, focalLengthMeters });
// Vertex at the origin, hollow side towards −x, so the circle's centre is (−2, 0).
const mirror = (lengthMeters: number): MirrorElement => ({ id: "mirror", kind: "mirror", centerMeters: { x: 0, y: 0 }, angleRadians: Math.PI, lengthMeters, radiusMeters: radius });

// Where the line of the outgoing ray meets the axis y = 0, and whether that is ahead of the ray or behind it.
function axisCrossing(element: LensElement | MirrorElement, start: Vector2, angleRadians: number): { x: number; ahead: boolean } {
  const outgoing = segmentOf(rayOf(traceScene(makeScene({ optics: [oneRayLight("light", start, angleRadians), element] }))), 1);
  const distance = -outgoing.startMeters.y / outgoing.direction.y;
  const x = outgoing.startMeters.x + distance * outgoing.direction.x;
  expect(Number.isFinite(x)).toBe(true);
  return { x, ahead: distance > 0 };
}

it("focuses rays through a thin lens by 1/f = 1/do + 1/di", () => {
  const fromInfinity = axisCrossing(lens(1), { x: -1, y: height }, 0);
  // di = f = 1 m.
  expectNear(fromInfinity.x, 1, exact);
  expect(fromInfinity.ahead).toBe(true);

  const real = axisCrossing(lens(1), { x: -3, y: 0 }, Math.atan2(height, 3));
  // di = 1/(1/1 − 1/3) = 1.5 m.
  expectNear(real.x, 1 / (1 - 1 / 3), 1.5 * exact);
  expect(real.ahead).toBe(true);

  const virtual = axisCrossing(lens(1), { x: -0.5, y: 0 }, Math.atan2(height, 0.5));
  // di = 1/(1/1 − 1/0.5) = −1 m.
  expectNear(virtual.x, 1 / (1 - 1 / 0.5), exact);
  expect(virtual.ahead).toBe(false);

  const diverged = axisCrossing(lens(-1), { x: -1, y: height }, 0);
  // di = f = −1 m.
  expectNear(diverged.x, -1, exact);
  expect(diverged.ahead).toBe(false);
});

it("images near the axis of a concave mirror as a lens of f = R/2 does", () => {
  // The arc's x at the aimed height.
  const hitX = Math.sqrt(radius ** 2 - height ** 2) - radius;

  const real = axisCrossing(mirror(1), { x: -3, y: 0 }, Math.atan2(height, hitX + 3));
  // di = 1/(2/R − 1/3) = 1.5 m, in front of the mirror (−x).
  expectNear(-real.x, 1 / (2 / radius - 1 / 3), 1.5 * paraxial);
  expect(real.ahead).toBe(true);

  const virtual = axisCrossing(mirror(1), { x: -0.5, y: 0 }, Math.atan2(height, hitX + 0.5));
  // di = 1/(2/R − 1/0.5) = −1 m, behind the mirror (+x).
  expectNear(-virtual.x, 1 / (2 / radius - 1 / 0.5), paraxial);
  expect(virtual.ahead).toBe(false);
});

it("makes a wide parallel ray on a concave mirror miss the focus", () => {
  const wide = axisCrossing(mirror(3), { x: -3, y: 1 }, 0);
  // R − R²/(2√(R² − y²)) = 2 − 2/√3 = 0.845299 m from the vertex, not R/2 = 1 m.
  expectNear(-wide.x, radius - radius ** 2 / (2 * Math.sqrt(radius ** 2 - 1)), exact);
  expect(wide.ahead).toBe(true);
});

it("lets a ray that only grazes a curved mirror go straight on", () => {
  // A tangent touches the circle at one point, the vertex, and meets it at 90° to the normal, so its reflection keeps its direction.
  const axis = 165 * Math.PI / 180;
  const along = axis + Math.PI / 2;
  const vertex = { x: 1, y: 2 };
  const start = { x: vertex.x - Math.cos(along), y: vertex.y - Math.sin(along) };
  const ray = rayOf(traceScene(makeScene({ optics: [oneRayLight("light", start, along), { ...mirror(2), centerMeters: vertex, angleRadians: axis }] })));
  const { direction } = segmentOf(ray, ray.segments.length - 1);
  expectNear(direction.x, Math.cos(along), 1e-6);
  expectNear(direction.y, Math.sin(along), 1e-6);
});
