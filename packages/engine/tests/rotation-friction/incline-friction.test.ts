import { it } from "vitest";
import type { Material } from "@eureka/contracts";
import { expectNear } from "../test-support.js";
import { dot, gravityMetersPerSecondSquared as g, inclineDirections, makeBlock, makeInclineScene, runBody, sliderStartMeters } from "./scene-fixtures.js";

const radiansPerDegree = Math.PI / 180;
const seconds = 1;
const ticks = 60;

function slideAfterOneSecond(angleRadians: number, material: Material): { distanceMeters: number; speedMetersPerSecond: number } {
  const block = runBody(makeInclineScene("block-on-incline", angleRadians, makeBlock("block", material), 0.25), "block", ticks);
  const start = sliderStartMeters(angleRadians, 0.25);
  const { downSlope } = inclineDirections(angleRadians);
  const moved = { x: block.pose.positionMeters.x - start.x, y: block.pose.positionMeters.y - start.y };

  return { distanceMeters: dot(moved, downSlope), speedMetersPerSecond: dot(block.velocity.linearMetersPerSecond, downSlope) };
}

// Rest needs tan 20° ≈ 0.364 ≤ μs = 0.5. Zero is compared against the frictionless slide's scale.
it("holds a block at 20° when the slope is below the static friction angle", () => {
  const angle = 20 * radiansPerDegree;
  const frictionlessAcceleration = g * Math.sin(angle);
  const { distanceMeters, speedMetersPerSecond } = slideAfterOneSecond(angle, { restitution: 0, staticFrictionCoefficient: 0.5, kineticFrictionCoefficient: 0.2 });

  expectNear(speedMetersPerSecond, 0, 0.005 * frictionlessAcceleration * seconds);
  expectNear(distanceMeters, 0, 0.005 * frictionlessAcceleration * seconds ** 2 / 2);
});

// tan 30° ≈ 0.577 > μs = 0.5, so it slides: a = g(sin30° − 0.2 cos30°) ≈ 3.2059 m/s².
it("slides a block at 30° with the kinetic friction acceleration", () => {
  const angle = 30 * radiansPerDegree;
  const acceleration = g * (Math.sin(angle) - 0.2 * Math.cos(angle));
  const { distanceMeters, speedMetersPerSecond } = slideAfterOneSecond(angle, { restitution: 0, staticFrictionCoefficient: 0.5, kineticFrictionCoefficient: 0.2 });

  expectNear(speedMetersPerSecond, acceleration * seconds, 0.005 * acceleration * seconds);
  expectNear(distanceMeters, acceleration * seconds ** 2 / 2, 0.005 * acceleration * seconds ** 2 / 2);
});
