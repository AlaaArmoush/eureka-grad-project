import { expect, it } from "vitest";
import type { MirrorElement, OpticalTrace, SensorElement, Vector2 } from "@eureka/contracts";
import { expectNear } from "../test-support.js";
import { hitOf, makeBall, makeScene, oneRayLight, rayOf, segmentOf, traceScene } from "./scene-fixtures.js";

// Shares of one light's power of 1; metres on the scene's 1 m scale.
const tolerance = 1e-9;

// The ray goes along +x, meets the 45° mirror at (0, 0) and goes up to the screen at (0, 1) m.
const light = oneRayLight("light", { x: -1, y: 0 }, 0);
const mirror: MirrorElement = { id: "mirror", kind: "mirror", centerMeters: { x: 0, y: 0 }, angleRadians: 3 * Math.PI / 4, lengthMeters: 0.5, reflectivity: 0.9 };
const sensor: SensorElement = { id: "screen", kind: "sensor", centerMeters: { x: 0, y: 1 }, angleRadians: Math.PI / 2, lengthMeters: 0.5 };

const expectVector = (actual: Vector2, x: number, y: number) => expectNear(Math.hypot(actual.x - x, actual.y - y), 0, tolerance);

function expectTotals(trace: OpticalTrace, sensorPower: number, absorbedPower: number, escapedPower: number, untracedPower: number): void {
  const { totals } = trace;
  expectNear(totals.sensorPower, sensorPower, tolerance);
  expectNear(totals.absorbedPower, absorbedPower, tolerance);
  expectNear(totals.escapedPower, escapedPower, tolerance);
  expectNear(totals.untracedPower, untracedPower, tolerance);
  expectNear(totals.sensorPower + totals.absorbedPower + totals.escapedPower + totals.untracedPower, 1, tolerance);
}

function sensorPowerOf(trace: OpticalTrace, sensorId: string): number {
  const reading = trace.sensors.find((entry) => entry.sensorId === sensorId);
  if (reading === undefined) {
    throw new Error(`Expected a reading for the sensor "${sensorId}".`);
  }
  return reading.power;
}

it("delivers a mirror's share to the sensor and absorbs the rest", () => {
  const trace = traceScene(makeScene({ optics: [light, mirror, sensor] }));

  // Reflectivity 0.9 arrives, 1 − 0.9 = 0.1 is absorbed.
  expectNear(sensorPowerOf(trace, sensor.id), 0.9, tolerance);
  expectTotals(trace, 0.9, 1 - 0.9, 0, 0);
  expect(trace.complete).toBe(true);
});

it("reads nothing while a ball stands in the beam", () => {
  const trace = traceScene(makeScene({ optics: [light, mirror, sensor], bodies: [makeBall("ball", { x: 0, y: 0.5 }, 0.1)] }));

  // 0.1 lost at the mirror and 0.9 on the ball.
  expectNear(sensorPowerOf(trace, sensor.id), 0, tolerance);
  expectTotals(trace, 0, 1, 0, 0);
  expect(trace.complete).toBe(true);
});

it("lets the reflected share escape without a sensor", () => {
  const trace = traceScene(makeScene({ optics: [light, mirror] }));

  expectTotals(trace, 0, 1 - 0.9, 0.9, 0);
  expect(trace.complete).toBe(true);
});

it("turns a ray off a mirrored ball with full power", () => {
  const trace = traceScene(makeScene({ optics: [oneRayLight("light", { x: -3, y: Math.SQRT1_2 }, 0)], bodies: [makeBall("ball", { x: 0, y: 0 }, 1, true)] }));
  const ray = rayOf(trace);

  // On the unit circle at y = √½ the normal is (−√½, √½), so d − 2(d·n)n turns (1, 0) into (0, 1).
  expectVector(hitOf(ray, 0).pointMeters, -Math.SQRT1_2, Math.SQRT1_2);
  expectVector(segmentOf(ray, 1).direction, 0, 1);
  expectNear(segmentOf(ray, 1).power, 1, tolerance);
  expectTotals(trace, 0, 0, 1, 0);
  expect(trace.complete).toBe(true);
});

it("cuts off a ray between two facing mirrors after 32 hits", () => {
  const left: MirrorElement = { id: "left", kind: "mirror", centerMeters: { x: -1, y: 0 }, angleRadians: 0, lengthMeters: 0.5 };
  const right: MirrorElement = { ...left, id: "right", centerMeters: { x: 1, y: 0 } };
  const trace = traceScene(makeScene({ optics: [oneRayLight("light", { x: 0, y: 0 }, 0), left, right] }));
  const ray = rayOf(trace);

  expect(ray.hits).toHaveLength(32);
  expect(ray.ended).toBe("cutOff");
  expectTotals(trace, 0, 0, 0, 1);
  expect(trace.complete).toBe(false);
});
