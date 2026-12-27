import { expect, it } from "vitest";
import type { GlassElement, SensorElement } from "@eureka/contracts";
import { expectNear } from "../test-support.js";
import { hitOf, makeScene, oneRayLight, rayOf, segmentOf, traceScene } from "./scene-fixtures.js";

// Radians for angles, power on the scale where the light emits 1.
const tolerance = 1e-9;

// Dense flint: n(λ) = n + B·(1/λ² − 1/λD²), with λD = 589.3 nm.
const dispersion = 1.34e-14;
const radians = (degrees: number) => degrees * Math.PI / 180;

const apex = Math.PI / 3;
const prism: GlassElement = { id: "prism", kind: "glass", centerMeters: { x: 0, y: 0 }, angleRadians: 0, shape: { kind: "prism", sideMeters: 1, apexRadians: apex }, refractiveIndex: 1.62, dispersionMetersSquared: dispersion };

// i1 = 55°, r1 = asin(sin i1/n(λ)), r2 = A − r1, i2 = asin(n(λ) sin r2), δ = i1 + i2 − A.
it.each([
  // n = 1.608761, δ = 47.1405°.
  { color: "red", wavelengthMeters: 700e-9, deviation: 0.8227563164719414 },
  // n = 1.62, δ = 48.2078°.
  { color: "yellow", wavelengthMeters: 589.3e-9, deviation: 0.8413855761346196 },
  // n = 1.665164, δ = 52.7728°.
  { color: "violet", wavelengthMeters: 400e-9, deviation: 0.9210588155178294 },
])("turns $color light in a prism by the refractive index for its color", ({ wavelengthMeters, deviation }) => {
  // The left face's inward normal is −30°, and its middle is a sixth of the height above the centre.
  const heading = radians(55) - Math.PI / 6;
  const start = { x: -0.25 - Math.cos(heading), y: Math.cos(apex / 2) / 6 - Math.sin(heading) };
  const ray = rayOf(traceScene(makeScene({ optics: [{ ...oneRayLight("light", start, heading), wavelengthMeters }, prism] })));
  const { direction } = segmentOf(ray, 2);

  expect(ray.wavelengthMeters).toBe(wavelengthMeters);
  // Turned clockwise, towards the base.
  expectNear(heading - Math.atan2(direction.y, direction.x), deviation, tolerance);
});

it("lets the red part of white light out of glass and totally reflects the violet part", () => {
  // The light meets the top face, y = 1 m, at 41.2°. The critical angle asin(1/n(λ)) falls from 42.1984° at 700 nm to 41.3044° at 500 nm,
  // 40.8914° at 450 nm and 40.3294° at 400 nm: of the colors 700, 650, …, 400 nm the first five leave and the last two do not.
  const incidence = radians(41.2);
  const block: GlassElement = { id: "block", kind: "glass", centerMeters: { x: 0, y: 0 }, angleRadians: 0, shape: { kind: "block", widthMeters: 20, heightMeters: 2 }, refractiveIndex: 1.5, dispersionMetersSquared: dispersion };
  // Light that leaves meets x = 9 m between y = 1.52 and 2.63 m; light thrown back meets y = −0.5 m at x = 2.19 m.
  const outside: SensorElement = { id: "outside", kind: "sensor", centerMeters: { x: 9, y: 2 }, angleRadians: 0, lengthMeters: 1.9 };
  const inside: SensorElement = { id: "inside", kind: "sensor", centerMeters: { x: 2.2, y: -0.5 }, angleRadians: Math.PI / 2, lengthMeters: 1 };
  const trace = traceScene(makeScene({ optics: [{ ...oneRayLight("light", { x: 0, y: 0 }, Math.PI / 2 - incidence), wavelengthMeters: "white" }, block, outside, inside] }));
  const red = hitOf(rayOf(trace, 0), 0);

  expect(trace.rays.map((ray) => hitOf(ray, 0).kind)).toEqual([...Array<string>(5).fill("refracted"), "totallyReflected", "totallyReflected"]);
  // asin(1.488761 sin 41.2°) at 700 nm.
  expectNear(red.kind === "absorbed" ? Number.NaN : red.outgoingAngleRadians, 1.373657601861008, tolerance);

  expect(trace.sensors.map(({ sensorId }) => sensorId)).toEqual(["outside", "inside"]);
  expectNear(trace.sensors[0]?.power ?? Number.NaN, 5 / 7, tolerance);
  expectNear(trace.sensors[1]?.power ?? Number.NaN, 2 / 7, tolerance);
  expectNear(trace.totals.sensorPower, 1, tolerance);
  expectNear(trace.totals.absorbedPower + trace.totals.escapedPower + trace.totals.untracedPower, 0, tolerance);
});
