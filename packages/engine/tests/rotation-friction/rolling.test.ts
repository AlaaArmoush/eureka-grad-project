import { it } from "vitest";
import { expectNear } from "../test-support.js";
import { dot, gravityMetersPerSecondSquared as g, inclineDirections, makeInclineScene, runBody, sliderStartMeters } from "./scene-fixtures.js";

const angle = 30 * (Math.PI / 180);
const radiusMeters = 0.5;
const seconds = 1;
const ticks = 60;

// Solid sphere, β = 0.4: a = g sinθ/1.4 ≈ 3.5036 m/s². Rolling needs μs ≥ tanθ·β/(1+β) ≈ 0.165.
// Contact point velocity v + ω × r is zero, with r = −R·normal.
it("rolls a solid sphere down 30° without slipping", () => {
  const scene = makeInclineScene("sphere-on-incline", angle, {
    id: "sphere",
    kind: "dynamic",
    shape: { kind: "circle", radiusMeters },
    massKilograms: 1,
    momentOfInertiaKilogramMetersSquared: 0.4 * 1 * radiusMeters ** 2,
    material: { restitution: 0, staticFrictionCoefficient: 0.5, kineticFrictionCoefficient: 0.4 },
    pose: { positionMeters: { x: 0, y: 0 }, angleRadians: 0 },
    velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
  }, radiusMeters);
  const start = sliderStartMeters(angle, radiusMeters);
  const sphere = runBody(scene, "sphere", ticks);
  const { downSlope, normal } = inclineDirections(angle);
  const acceleration = g * Math.sin(angle) / 1.4;
  const speed = acceleration * seconds;

  const moved = { x: sphere.pose.positionMeters.x - start.x, y: sphere.pose.positionMeters.y - start.y };
  const velocity = sphere.velocity.linearMetersPerSecond;
  const omega = sphere.velocity.angularRadiansPerSecond;
  const contactOffset = { x: -radiusMeters * normal.x, y: -radiusMeters * normal.y };
  const contactPointSpeed = Math.hypot(velocity.x - omega * contactOffset.y, velocity.y + omega * contactOffset.x);

  expectNear(dot(velocity, downSlope), speed, 0.005 * speed);
  expectNear(dot(moved, downSlope), acceleration * seconds ** 2 / 2, 0.005 * acceleration * seconds ** 2 / 2);
  expectNear(contactPointSpeed, 0, 0.005 * speed);
});
