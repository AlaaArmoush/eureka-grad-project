import { expect } from "vitest";
import type { Body, Command, DynamicBoxBody, DynamicCircleBody, EnergyLedger, Joint, RestartState, SceneDefinition, SinusoidalForceDefinition, Snapshot, SnapshotBody, TargetTrigger } from "@eureka/contracts";
import { expectNear, unwrap } from "../test-support.js";
import { createEngine, type Engine, type EngineResult, type EngineStatus } from "../../src/index.js";

export const gravityMetersPerSecondSquared = 9.81;
export const tickSeconds = 1 / 60;

// The closing pairs meet 0.045 s in (0.09 m gap, 2 m/s), so they weld during tick 3.
export const pairWeldTick = 3;

const radiusMeters = 0.5;

function makeBall(id: string, x: number, y: number, vx: number, vy = 0): DynamicCircleBody {
  return {
    id,
    kind: "dynamic",
    shape: { kind: "circle", radiusMeters },
    massKilograms: 1,
    material: { restitution: 0, sticky: true },
    pose: { positionMeters: { x, y }, angleRadians: 0 },
    velocity: { linearMetersPerSecond: { x: vx, y: vy }, angularRadiansPerSecond: 0 },
  };
}

export function makeSupport(x: number, y: number): Body {
  return {
    id: "support",
    kind: "static",
    shape: { kind: "box", widthMeters: 0.2, heightMeters: 0.2 },
    material: { restitution: 0 },
    pose: { positionMeters: { x, y }, angleRadians: 0 },
  };
}

export function makeScene(id: string, bodies: Body[], gravityY: number, extras: { joints?: Joint[]; sinusoidalForces?: SinusoidalForceDefinition[] } = {}): SceneDefinition {
  return {
    schemaVersion: 1,
    id,
    revision: 1,
    seed: 17,
    numericalProfile: {
      fixedTimeStepSeconds: tickSeconds,
      substeps: 4,
      restitutionSpeedThresholdMetersPerSecond: 0,
      scales: { lengthMeters: 1, massKilograms: 1, timeSeconds: 1 },
    },
    environment: { gravityMetersPerSecondSquared: { x: 0, y: gravityY }, linearDragKilogramsPerSecond: 0 },
    bodies,
    triggers: [],
    ...extras,
  };
}

// Sticky balls "left" and "right" in a line, 0.09 m apart, closing at 2 m/s: the weld is a real hit.
// Speeds (1, -1) leave the pair at rest at the origin; (3, 1) leave it moving at 2 m/s.
export function makeClosingPairBodies(leftSpeed: number, rightSpeed: number): Body[] {
  return [makeBall("left", -0.545, 0, leftSpeed), makeBall("right", 0.545, 0, rightSpeed)];
}

// A constant push (ω = 0) on one ball along +x or +y from startSeconds for durationSeconds.
export function makePush(bodyId: string, newtons: { x: number; y: number }, startSeconds: number, durationSeconds: number): SinusoidalForceDefinition {
  return {
    forceVersion: 1,
    id: "push",
    bodyId,
    amplitudeNewtons: newtons,
    angularFrequencyRadiansPerSecond: 0,
    startTimeSeconds: startSeconds,
    endTimeSeconds: startSeconds + durationSeconds,
  };
}

// "left" rests on a 2 m spring from a fixed support, at its rest length; "right" hits it from the right at 2 m/s.
// The spring is slack until the weld (0.54 m at 2 m/s, 0.27 s, tick 17), so the pair starts at the spring's rest length.
export function makeSpringPairScene(): SceneDefinition {
  const spring: Joint = { kind: "spring", id: "spring", bodyAId: "support", bodyBId: "left", restLengthMeters: 2, stiffnessNewtonsPerMeter: 4, dampingNewtonSecondsPerMeter: 0 };
  return makeScene("welded-spring", [makeSupport(-2, 0), makeBall("left", 0, 0, 0), makeBall("right", 1.54, 0, -2)], 0, { joints: [spring] });
}

// "upper" hangs at rest 2 m below the support; "lower" rises at 1 m/s from 0.05 m short of touching it, slowing to
// √(1 − 2g·0.05) = 0.138 m/s at the hit (0.088 s, tick 6), and welds under it. The joint must hold both.
export function makeHangingPairScene(joint: "rod" | "rope"): SceneDefinition {
  const hold: Joint = { kind: joint, id: joint, bodyAId: "support", bodyBId: "upper", lengthMeters: 2 };
  return makeScene(`welded-${joint}`, [makeSupport(0, 3), makeBall("upper", 0, 1, 0), makeBall("lower", 0, -0.05, 0, 1)], -gravityMetersPerSecondSquared, { joints: [hold] });
}

// The pair at rest, then a third sticky ball arrives at 3 m/s along the line, well after the pair has welded.
export function makeThirdBallScene(): SceneDefinition {
  return makeScene("welded-third-ball", [...makeClosingPairBodies(1, -1), makeBall("third", -2.5, 0, 3)], 0);
}

// Create an engine and advance it to the end of the tick in which the pair welds; a different tick means the setup is wrong.
export function advanceToWeld(scene: SceneDefinition, weldTick: number) {
  const engine = unwrap(createEngine(scene));
  unwrap(engine.advance(weldTick));
  const snapshot = unwrap(engine.getSnapshot());
  expect(snapshot.welds).toHaveLength(1);
  expect(snapshot.welds?.[0]?.tick).toBe(weldTick);
  return engine;
}

// |actual − expected| ≤ 1e-6·scale + 0.5%·max(|expected|, scale)
export function expectClose(actual: number, expected: number, scale: number): void {
  expectNear(actual, expected, 1e-6 * scale + 0.005 * Math.max(Math.abs(expected), scale));
}

export function snapshotOf(engine: Engine): Snapshot {
  return unwrap(engine.getSnapshot());
}

export function ball(engine: Engine, id: string): SnapshotBody {
  const found = snapshotOf(engine).bodies.find((body) => body.id === id);
  if (found === undefined) {
    throw new Error(`No body ${id} in the snapshot.`);
  }
  return found;
}

export function advanceTo(engine: Engine, tick: number): void {
  unwrap(engine.advance(tick - snapshotOf(engine).tick));
}

// A non-sticky ball: 1 kg, R = 0.25 m, e = 0, at rest unless overridden.
export function makeFreeBall(id: string, x: number, y: number, overrides: Partial<DynamicCircleBody> = {}): DynamicCircleBody {
  return { ...makeBall(id, x, y, 0), shape: { kind: "circle", radiusMeters: 0.25 }, material: { restitution: 0 }, ...overrides };
}

export function makeGround(material: Body["material"]): Body {
  return { id: "ground", kind: "static", shape: { kind: "box", widthMeters: 20, heightMeters: 1 }, material, pose: { positionMeters: { x: 0, y: -0.5 }, angleRadians: 0 } };
}

// A ball hanging on a spring from a fixed support, in zero gravity: stretched by startOffsetMeters from the rest length.
export function makeAnchoredSpringScene(id: string, restLengthMeters: number, stiffness: number, damping: number, startOffsetMeters: number): SceneDefinition {
  const spring: Joint = { kind: "spring", id: "spring", bodyAId: "support", bodyBId: "ball", restLengthMeters, stiffnessNewtonsPerMeter: stiffness, dampingNewtonSecondsPerMeter: damping };
  return makeScene(id, [makeSupport(0, 0), makeFreeBall("ball", restLengthMeters + startOffsetMeters, 0, { shape: { kind: "circle", radiusMeters: 0.1 } })], 0, { joints: [spring] });
}

// A ball 0.5 m from a fixed support, in zero gravity, on a plain rope of length 1.55 m, moving straight away at 2 m/s.
export function makeSlackRopeScene(): SceneDefinition {
  const rope: Joint = { kind: "rope", id: "rope", bodyAId: "support", bodyBId: "ball", lengthMeters: 1.55 };
  const moving = { velocity: { linearMetersPerSecond: { x: 2, y: 0 }, angularRadiansPerSecond: 0 }, shape: { kind: "circle", radiusMeters: 0.1 } } as const;
  return makeScene("slack-rope", [makeSupport(0, 0), makeFreeBall("ball", 0.5, 0, moving)], 0, { joints: [rope] });
}

const bobRadiusMeters = 0.25;
const bobSupportY = 3;
const bobLengthMeters = 2;
const elastic = { restitution: 1 };

function makeBob(x: number, y: number, velocity = { x: 0, y: 0 }): DynamicCircleBody {
  return makeFreeBall("bob", x, y, { material: elastic, velocity: { linearMetersPerSecond: velocity, angularRadiansPerSecond: 0 } });
}

// Zero gravity, e = 1, no friction. "bob" hangs at rest 2 m below its support on a rod or taut rope; "striker" arrives
// moving (3, ±3) m/s and first touches it with the normal exactly at 45°, 0.1083 s (tick 6.5) in.
export function makeHeldBobScene(joint: "rod" | "rope", strikerVelocityY: 3 | -3): SceneDefinition {
  const bobY = bobSupportY - bobLengthMeters;
  const offset = 2 * bobRadiusMeters / Math.SQRT2 + 0.325;
  const striker = makeFreeBall("striker", -offset, bobY - Math.sign(strikerVelocityY) * offset, { material: elastic, velocity: { linearMetersPerSecond: { x: 3, y: strikerVelocityY }, angularRadiansPerSecond: 0 } });
  const hold: Joint = { kind: joint, id: joint, bodyAId: "support", bodyBId: "bob", lengthMeters: bobLengthMeters };
  return makeScene(`held-bob-${joint}`, [makeSupport(0, bobSupportY), makeBob(0, bobY), striker], 0, { joints: [hold] });
}

// Zero gravity, e = 1. "bob" swings on a 2 m rod at 4 m/s, and reaches the bottom 0.105 s in, where a fixed wall
// whose face leans at 45° (normal (−1, −1)/√2) touches it.
export function makeWalledBobScene(): SceneDefinition {
  const start = 0.21;
  const wallAngle = Math.PI / 4;
  const wallHalfWidth = 1;
  const contact = { x: bobRadiusMeters / Math.SQRT2, y: bobSupportY - bobLengthMeters + bobRadiusMeters / Math.SQRT2 };
  const wall: Body = {
    id: "wall",
    kind: "static",
    shape: { kind: "box", widthMeters: 2 * wallHalfWidth, heightMeters: 4 },
    material: elastic,
    pose: { positionMeters: { x: contact.x + wallHalfWidth / Math.SQRT2, y: contact.y + wallHalfWidth / Math.SQRT2 }, angleRadians: wallAngle },
  };
  const bob = makeBob(-bobLengthMeters * Math.sin(start), bobSupportY - bobLengthMeters * Math.cos(start), { x: 4 * Math.cos(start), y: -4 * Math.sin(start) });
  const rod: Joint = { kind: "rod", id: "rod", bodyAId: "support", bodyBId: "bob", lengthMeters: bobLengthMeters };
  return makeScene("walled-bob", [makeSupport(0, bobSupportY), bob, wall], 0, { joints: [rod] });
}

export function ledgerOf(snapshot: Snapshot): EnergyLedger {
  if (snapshot.energy === undefined) {
    throw new Error(`Snapshot.energy is missing at tick ${snapshot.tick}.`);
  }
  return snapshot.energy;
}

// Each loss, work and edit total, in joules, by name.
function channelsOf(snapshot: Snapshot) {
  const ledger = ledgerOf(snapshot);
  const losses = snapshot.collisionEnergyLosses;
  return {
    friction: losses?.frictionLossJoules ?? NaN,
    restitution: losses?.restitutionLossJoules ?? NaN,
    weld: losses?.weldLossJoules ?? NaN,
    drag: ledger.dragLossJoules,
    springDamping: ledger.springDampingLossJoules,
    rope: ledger.ropeLossJoules,
    edit: ledger.editedEnergyJoules,
    userWork: snapshot.userInteractionWorkJoules ?? 0,
    driveWork: snapshot.sinusoidalForceWorkJoules ?? NaN,
  };
}

// The named channels hold their expected joules (0.5%); every other channel and the residual stay within 0.5% of scaleJoules.
export function expectChannels(snapshot: Snapshot, expected: Partial<ReturnType<typeof channelsOf>>, scaleJoules: number): void {
  const channels = channelsOf(snapshot);
  for (const [name, actual] of Object.entries(channels)) {
    const want = expected[name as keyof typeof channels];
    if (want === undefined) {
      expectNear(actual, 0, 0.005 * scaleJoules);
    } else {
      expectClose(actual, want, want);
    }
  }
  expectNear(ledgerOf(snapshot).residualJoules, 0, 0.005 * scaleJoules);
}

// Restart (tests 5 and 6): the proposed operations are not on `Engine` until E3 builds them.
export type RestartEngine = Engine & {
  exportRestartState(): EngineResult<RestartState>;
  restoreRestartState(state: RestartState): EngineStatus;
};

export const restartTick = 60;
export const restartRunTicks = 240;

const restartMaterial = { restitution: 0, staticFrictionCoefficient: 0.5, kineticFrictionCoefficient: 0.4 };
const restartBlock = (id: string, x: number): DynamicBoxBody => ({
  id,
  kind: "dynamic",
  shape: { kind: "box", widthMeters: 0.6, heightMeters: 0.4 },
  massKilograms: 1,
  material: restartMaterial,
  pose: { positionMeters: { x, y: 0.2 }, angleRadians: 0 },
  velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
});
const restartSupport = (id: string, x: number, y: number): Body => ({ ...makeSupport(x, y), id });
const restartBall = (id: string, x: number, y: number, overrides: Partial<DynamicCircleBody> = {}) => makeFreeBall(id, x, y, { material: restartMaterial, ...overrides });

// Gravity on, 5 s long. Left to right: a ball inside a target, a block pushed by a scheduled force, a block at rest, a
// welded pair (it falls and lands), a rope over a pulley (taut from the start), a rod pendulum, a damped spring, and a ball
// pulled toward a second target by the command at tick 30.
export function makeRestartScene(): SceneDefinition {
  const pair = makeClosingPairBodies(1, -1).map((body) => ({ ...body, pose: { ...body.pose, positionMeters: { x: body.pose.positionMeters.x - 4, y: 3 } } }));
  const pulleyRadius = 0.5;
  const pulley: DynamicCircleBody = { ...restartBall("pulley", 4, 12), shape: { kind: "circle", radiusMeters: pulleyRadius }, momentOfInertiaKilogramMetersSquared: 0.125 };
  const bobAngle = Math.PI / 6;
  const joints: Joint[] = [
    { kind: "pin", id: "axle", bodyId: "pulley", anchorMeters: { x: 4, y: 12 } },
    // The weights hang 2 m and 4 m below the pulley's tangent points.
    { kind: "rope", id: "rope", bodyAId: "weight-a", bodyBId: "weight-b", lengthMeters: 6 + Math.PI * pulleyRadius, pulley: { bodyId: "pulley", wrap: "clockwise" } },
    { kind: "rod", id: "rod", bodyAId: "rod-support", bodyBId: "bob", lengthMeters: 2 },
    { kind: "spring", id: "spring", bodyAId: "spring-support", bodyBId: "spring-ball", restLengthMeters: 1, stiffnessNewtonsPerMeter: 20, dampingNewtonSecondsPerMeter: 0.4 },
  ];
  const zone: TargetTrigger = { id: "zone", kind: "target", shape: { kind: "circle", radiusMeters: 1 }, pose: { positionMeters: { x: -12, y: 0.4 }, angleRadians: 0 } };
  const goal: TargetTrigger = { id: "goal", kind: "target", shape: { kind: "circle", radiusMeters: 0.6 }, pose: { positionMeters: { x: 17, y: 2 }, angleRadians: 0 } };
  const scene = makeScene("restart-mixed", [
    { id: "ground", kind: "static", shape: { kind: "box", widthMeters: 40, heightMeters: 1 }, material: restartMaterial, pose: { positionMeters: { x: 0, y: -0.5 }, angleRadians: 0 } },
    restartBall("in-zone", -12, 0.25),
    restartBlock("driven-block", -8),
    restartBlock("rest-block", -6),
    ...pair,
    pulley,
    restartBall("weight-a", 3.5, 10, { massKilograms: 1.05 }),
    restartBall("weight-b", 4.5, 8),
    restartSupport("rod-support", 8, 5),
    restartBall("bob", 8 + 2 * Math.sin(bobAngle), 5 - 2 * Math.cos(bobAngle)),
    restartSupport("spring-support", 12, 6),
    restartBall("spring-ball", 12, 4.9, { shape: { kind: "circle", radiusMeters: 0.2 } }),
    restartBall("pulled", 15, 0.25),
  ], -gravityMetersPerSecondSquared, { joints, sinusoidalForces: [{ ...makePush("driven-block", { x: 8, y: 0 }, 0.5, 3), angularFrequencyRadiansPerSecond: 2 }] });

  return { ...scene, triggers: [zone, goal] };
}

// The pull starts at tick 30 and is still on at the checkpoint; the edit and the end of the pull are still queued there.
export const restartCommands: Command[] = [
  { commandVersion: 1, id: "pull-start", targetTick: 30, payload: { kind: "setForceInteraction", interactionId: "pull", bodyId: "pulled", localAnchorMeters: { x: 0, y: 0 }, targetPositionMeters: { x: 17, y: 2 }, stiffnessNewtonsPerMeter: 30, dampingKilogramsPerSecond: 3, maximumForceNewtons: 40 } },
  { commandVersion: 1, id: "queued-edit", targetTick: 100, payload: { kind: "editBody", bodyId: "rest-block", changes: { massKilograms: 2 } } },
  { commandVersion: 1, id: "pull-end", targetTick: 150, payload: { kind: "endForceInteraction", interactionId: "pull" } },
];

// A new engine for the mixed scene with every command queued at tick 0.
export function startRestartRun(): RestartEngine {
  const engine = unwrap(createEngine(makeRestartScene())) as RestartEngine;
  for (const command of restartCommands) {
    unwrap(engine.enqueue(command));
  }
  return engine;
}

// JSON writes −0 as 0, so snapshots are compared after a trip through JSON text.
export function writtenAsJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

// Snapshots of ticks from+1 … from+ticks, one tick at a time.
export function snapshotsOver(engine: Engine, ticks: number): Snapshot[] {
  return Array.from({ length: ticks }, () => {
    unwrap(engine.advance(1));
    return writtenAsJson(snapshotOf(engine));
  });
}

// The restart state at tick 60 of the mixed run, written to JSON text and read back.
export function checkpointAtTick60(): RestartState {
  const engine = startRestartRun();
  unwrap(engine.advance(restartTick));
  return writtenAsJson(unwrap(engine.exportRestartState()));
}
