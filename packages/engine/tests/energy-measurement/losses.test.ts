import { describe, it } from "vitest";
import type { DynamicBoxBody } from "@eureka/contracts";
import { createEngine } from "../../src/index.js";
import { expectNear, unwrap } from "../test-support.js";
import {
  advanceTo,
  ball,
  expectChannels,
  expectClose,
  gravityMetersPerSecondSquared as g,
  ledgerOf,
  makeAnchoredSpringScene,
  makeFreeBall,
  makeGround,
  makeScene,
  makeSlackRopeScene,
  snapshotOf,
  tickSeconds,
} from "./scene-fixtures.js";

describe("each loss lands in its own channel", () => {
  const mu = 0.25;
  const speed = 4;
  const deceleration = mu * g;

  // A 1 kg box (a ball would roll) at 4 m/s on a pad with μs = μk = 0.25 on both surfaces.
  // Stops after v0²/2μg = 3.262 m at v0/μg = 1.631 s, losing ½mv0² = 8 J. E(0) = ½mv0² + mg(0.5 m) = 12.905 J.
  it("friction: a block stops on a pad", () => {
    const friction = { restitution: 0, staticFrictionCoefficient: mu, kineticFrictionCoefficient: mu };
    const block: DynamicBoxBody = {
      id: "block",
      kind: "dynamic",
      shape: { kind: "box", widthMeters: 1, heightMeters: 1 },
      massKilograms: 1,
      material: friction,
      pose: { positionMeters: { x: 0, y: 0.5 }, angleRadians: 0 },
      velocity: { linearMetersPerSecond: { x: speed, y: 0 }, angularRadiansPerSecond: 0 },
    };
    const engine = unwrap(createEngine(makeScene("pad", [makeGround(friction), block], -g)));
    const startingJoules = 0.5 * speed ** 2 + g * 0.5;
    const startSnapshot = unwrap(engine.copySnapshot());

    // At 1 s: v = v0 − μg·t = 1.5475 m/s, loss = ½m(v0² − v²) = 6.803 J.
    advanceTo(engine, 60);
    const speedAtOneSecond = speed - deceleration;
    expectClose(ball(engine, "block").velocity.linearMetersPerSecond.x, speedAtOneSecond, speed);
    expectChannels(snapshotOf(engine), { friction: 0.5 * (speed ** 2 - speedAtOneSecond ** 2) }, startingJoules);

    // Tick 98 is the first one after the stop (1.631 s = 97.9 ticks), so the static-friction creep has run for under one tick.
    advanceTo(engine, Math.ceil(speed / deceleration / tickSeconds));
    expectClose(ball(engine, "block").pose.positionMeters.x, speed ** 2 / (2 * deceleration), 4);
    expectChannels(snapshotOf(engine), { friction: 0.5 * speed ** 2 }, startingJoules);

    // Tick 0 already reports the starting energy.
    const start = ledgerOf(startSnapshot);
    expectClose(start.kineticJoules, 0.5 * speed ** 2, 8);
    expectClose(start.gravitationalPotentialJoules, g * 0.5, 5);
    expectNear(start.springPotentialJoules, 0, 0.005 * startingJoules);
  });

  // b = 0.5 kg/s on a 1 kg ball at 4 m/s in zero gravity: v = v0·e^(−bt/m), loss = ½mv0²(1 − e^(−2bt/m)). At 2 s: 1.4715 m/s, 6.917 J.
  it("drag: a ball slows in zero gravity", () => {
    const dragKilogramsPerSecond = 0.5;
    const scene = makeScene("drag", [makeFreeBall("ball", 0, 0, { velocity: { linearMetersPerSecond: { x: speed, y: 0 }, angularRadiansPerSecond: 0 } })], 0);
    const engine = unwrap(createEngine({ ...scene, environment: { ...scene.environment, linearDragKilogramsPerSecond: dragKilogramsPerSecond } }));
    advanceTo(engine, 120);

    const decay = Math.exp(-dragKilogramsPerSecond * 2);
    expectClose(ball(engine, "ball").velocity.linearMetersPerSecond.x, speed * decay, speed);
    expectChannels(snapshotOf(engine), { drag: 0.5 * speed ** 2 * (1 - decay ** 2) }, 0.5 * speed ** 2);
  });

  // m = 1 kg, k = 4 N/m, c = 0.2 N·s/m released 0.5 m from the rest length, zero gravity: ω0 = 2, ζ = 0.05, ωd = ω0√(1 − ζ²).
  // x(t) = A·e^(−ζω0·t)(cos ωd·t + (ζω0/ωd) sin ωd·t); the loss is ½kA² − ½mv² − ½kx². At 5 s: x = −0.2646 m, v = 0.3240 m/s, 0.3075 J.
  it("spring damping: a damped spring in zero gravity", () => {
    const stiffness = 4;
    const amplitude = 0.5;
    const decayRate = 0.05 * 2;
    const dampedOmega = 2 * Math.sqrt(1 - 0.05 ** 2);
    const engine = unwrap(createEngine(makeAnchoredSpringScene("damped", 2, stiffness, 0.2, amplitude)));
    advanceTo(engine, 300);

    const seconds = 300 * tickSeconds;
    const envelope = amplitude * Math.exp(-decayRate * seconds);
    const stretch = envelope * (Math.cos(dampedOmega * seconds) + decayRate / dampedOmega * Math.sin(dampedOmega * seconds));
    const velocity = -envelope * (dampedOmega + decayRate ** 2 / dampedOmega) * Math.sin(dampedOmega * seconds);
    const startingJoules = 0.5 * stiffness * amplitude ** 2;
    expectClose(ball(engine, "ball").pose.positionMeters.x, 2 + stretch, amplitude);
    expectClose(ball(engine, "ball").velocity.linearMetersPerSecond.x, velocity, 1);
    expectChannels(snapshotOf(engine), { springDamping: startingJoules - 0.5 * velocity ** 2 - 0.5 * stiffness * stretch ** 2 }, startingJoules);
  });

  // A 1 kg, R = 0.25 m ball with e = 0.5 falls H = 2 m (centre 2.25 m up): loss (1 − e²)mgH = 14.715 J, rebound e²H = 0.5 m.
  // It lands at t = √(2H/g) = 0.6385 s (tick 39), peaks e·t later (tick 57.5) and lands again at 2t = 1.277 s (tick 77), where
  // the loss grows, so the reading is tick 58, the first one after the peak and before the second hit.
  it("bounce: a ball falls and rebounds", () => {
    const fallMeters = 2;
    const restitution = 0.5;
    const material = { restitution };
    const scene = makeScene("bounce", [makeGround(material), makeFreeBall("ball", 0, fallMeters + 0.25, { material })], -g);
    const engine = unwrap(createEngine(scene));
    advanceTo(engine, 58);

    expectClose(ball(engine, "ball").pose.positionMeters.y - 0.25, restitution ** 2 * fallMeters, 0.5);
    expectChannels(snapshotOf(engine), { restitution: (1 - restitution ** 2) * g * fallMeters }, g * (fallMeters + 0.25));
  });

  // A 1 kg ball leaves a plain rope's slack at 2 m/s in zero gravity and is stopped when it goes taut, at (1.55 − 0.5)/2 = 0.525 s
  // (tick 31.5): loss ½mv² = 2 J. At 1 s it rests at the rope's length, 1.55 m from the support.
  it("rope: a ball is stopped by a slack rope going taut", () => {
    const engine = unwrap(createEngine(makeSlackRopeScene()));
    advanceTo(engine, 60);

    expectClose(ball(engine, "ball").pose.positionMeters.x, 1.55, 1.55);
    expectNear(ball(engine, "ball").velocity.linearMetersPerSecond.x, 0, 0.005 * 2);
    expectChannels(snapshotOf(engine), { rope: 0.5 * 2 ** 2 }, 0.5 * 2 ** 2);
  });
});
