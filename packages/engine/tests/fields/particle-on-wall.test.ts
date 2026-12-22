import { it } from "vitest";
import { expectNear } from "../test-support.js";
import { advanceTo, bodyOf, elementaryCharge, makePoint, makeScene, protonMassKilograms, protonRadiusMeters, withEngine } from "./scene-fixtures.js";

it("bounces a proton off a level wall at 45° with its speed kept", () => {
  const startMeters = 0.01;
  const speed = 1e5;
  const component = speed / Math.SQRT2;
  const tickSeconds = 1e-9;
  // √2·0.01 m / 1e5 m/s = 141.42 ns
  const hitSeconds = Math.SQRT2 * startMeters / speed;
  const scene = makeScene({
    id: "particle-on-wall",
    bodies: [
      { id: "wall", kind: "static", shape: { kind: "box", widthMeters: 0.1, heightMeters: 0.02 }, material: { restitution: 1 }, pose: { positionMeters: { x: 0, y: -0.01 }, angleRadians: 0 } },
      makePoint({ id: "proton", position: { x: -startMeters, y: startMeters }, velocity: { x: component, y: -component }, massKilograms: protonMassKilograms, radiusMeters: protonRadiusMeters, chargeCoulombs: elementaryCharge, restitution: 1 }),
    ],
    tickSeconds,
  });

  withEngine(scene, (engine) => {
    for (let tick = 1; tick <= 250; tick += 1) {
      const proton = bodyOf(advanceTo(engine, tick), "proton");
      const { x, y } = proton.pose.positionMeters;
      const velocity = proton.velocity.linearMetersPerSecond;
      const time = tick * tickSeconds;
      const falling = time < hitSeconds;
      expectNear(velocity.x, component, 1e-6 * speed);
      expectNear(velocity.y, falling ? -component : component, 1e-6 * speed);

      if (falling) {
        expectNear(x, -startMeters + component * time, 1e-6 * startMeters);
        expectNear(y, startMeters - component * time, 1e-6 * startMeters);
      } else {
        // Traced back along its path to y = 0.
        const sinceHit = y / velocity.y;
        expectNear(time - sinceHit, hitSeconds, 1e-5 * hitSeconds);
        expectNear(x - velocity.x * sinceHit, 0, 1e-6 * startMeters);
      }
    }
  });
});
