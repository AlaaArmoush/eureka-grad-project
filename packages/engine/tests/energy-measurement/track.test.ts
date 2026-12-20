import { describe, expect, it } from "vitest";
import type { Body, DynamicBoxBody, SceneDefinition, Snapshot, TrackPiece } from "@eureka/contracts";
import { createEngine, type Engine } from "../../src/index.js";
import { expectNear, unwrap } from "../test-support.js";
import { ball, expectClose, gravityMetersPerSecondSquared as g, ledgerOf, makeFreeBall, makeScene, snapshotOf } from "./scene-fixtures.js";

// A 1 kg ball (R = 0.25 m) or block falls H = 2 m from rest with no friction and does not turn:
// K = mgH = 19.62 J and v = √(2gH) = 6.2642 m/s, on any track shape.
const fallMeters = 2;
const ballRadiusMeters = 0.25;
const expectedJoules = g * fallMeters;
const expectedSpeed = Math.sqrt(2 * g * fallMeters);
const pieceCounts = [1, 2, 8];
const trackBody = (pieces: TrackPiece[], x: number, y: number, angleRadians: number): Body => ({
  id: "track",
  kind: "static",
  shape: { kind: "track", pieces },
  material: { restitution: 0 },
  pose: { positionMeters: { x, y }, angleRadians },
});

// A track length or turn cut into equal pieces.
const straightPieces = (lengthMeters: number, count: number): TrackPiece[] => Array.from({ length: count }, () => ({ kind: "straight", lengthMeters: lengthMeters / count }));
const arcPieces = (radiusMeters: number, turnRadians: number, count: number): TrackPiece[] => Array.from({ length: count }, () => ({ kind: "arc", radiusMeters, turnRadians: turnRadians / count }));

// The tick is the ride time ÷ ticks, so the ride ends exactly on a tick.
function makeRideScene(id: string, bodies: Body[], rideSeconds: number, ticks: number): SceneDefinition {
  const scene = makeScene(id, bodies, -g);
  return { ...scene, numericalProfile: { ...scene.numericalProfile, fixedTimeStepSeconds: rideSeconds / ticks } };
}

const pushNewtons = (snapshot: Snapshot, tickSeconds: number): number => (snapshot.contacts ?? []).reduce((total, contact) => total + contact.normalImpulseNewtonSeconds, 0) / tickSeconds;

// Runs tick by tick: the push is the contacts' impulse ÷ the tick. A push at a join would show as a tick above the formula's value.
function ride(scene: SceneDefinition, ticks: number) {
  const tickSeconds = scene.numericalProfile.fixedTimeStepSeconds;
  const engine = unwrap(createEngine(scene));
  let largestPush = 0;
  for (let tick = 1; tick <= ticks; tick += 1) {
    unwrap(engine.advance(1));
    largestPush = Math.max(largestPush, pushNewtons(snapshotOf(engine), tickSeconds));
  }
  return { engine, largestPush, finalPush: pushNewtons(snapshotOf(engine), tickSeconds) };
}

function expectFallen(engine: Engine, id: string): void {
  const { x, y } = ball(engine, id).velocity.linearMetersPerSecond;
  expectClose(Math.hypot(x, y), expectedSpeed, expectedSpeed);
  expectClose(ledgerOf(snapshotOf(engine)).kineticJoules, expectedJoules, expectedJoules);
}

// 30° down to the right, from the origin. Along the track s metres (left of travel is up and away from the slope),
// the point is (s cosθ − d sinθ, s sinθ + d cosθ) for d metres off the surface.
const slopeAngle = -Math.PI / 6;
const slopePoint = (s: number, d: number) => ({ x: s * Math.cos(slopeAngle) - d * Math.sin(slopeAngle), y: s * Math.sin(slopeAngle) + d * Math.cos(slopeAngle) });

// 4 m along the slope drops 4 sin30° = 2 m, at a = g sin30° = 4.905 m/s²: s = ½at², so t = √(2·4/a) = 1.2771 s.
const slopeRideSeconds = Math.sqrt(2 * 4 / (g * Math.sin(Math.PI / 6)));
const slopeTicks = 80;
// The track runs 1 m before the rider and 2 m past where it stops.
const slopeTrack = (count: number) => trackBody(straightPieces(7, count), 0, 0, slopeAngle);

describe("a frictionless ride down a straight 30° track", () => {
  // Pushing on the slope: N = mg cos30° = 8.4957 N on every tick.
  it.each(pieceCounts)("takes a ball 4 m in 1.2771 s to K = 19.62 J and v = 6.2642 m/s on %i piece(s), with no push at a join", (count) => {
    const start = slopePoint(1, ballRadiusMeters);
    const scene = makeRideScene("track-slope-ball", [slopeTrack(count), makeFreeBall("rider", start.x, start.y)], slopeRideSeconds, slopeTicks);
    const { engine, largestPush, finalPush } = ride(scene, slopeTicks);

    const { x, y } = ball(engine, "rider").pose.positionMeters;
    expectClose(Math.hypot(x - start.x, y - start.y), 4, 4);
    expectFallen(engine, "rider");
    const slopePush = g * Math.cos(Math.PI / 6);
    expectClose(finalPush, slopePush, slopePush);
    expect(largestPush).toBeLessThanOrEqual(1.005 * slopePush);
  });

  // The block lies flat on the slope (angle −30°), its centre half its height above the surface.
  it.each([1, 8])("takes a 1 kg block to the same K and v on %i piece(s)", (count) => {
    const start = slopePoint(1, 0.2);
    const block: DynamicBoxBody = {
      id: "rider",
      kind: "dynamic",
      shape: { kind: "box", widthMeters: 0.6, heightMeters: 0.4 },
      massKilograms: 1,
      material: { restitution: 0 },
      pose: { positionMeters: start, angleRadians: slopeAngle },
      velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
    };
    const { engine } = ride(makeRideScene("track-slope-block", [slopeTrack(count), block], slopeRideSeconds, slopeTicks), slopeTicks);

    expectFallen(engine, "rider");
  });
});

// The ball's centre path is a circle of radius r = 2 m about the origin, so the track's arc radius is r + R = 2.25 m. The
// ball starts level with the centre at (−2, 0), at the end of a 1 m vertical run-in, and a 4 m flat follows the bottom.
// It moves like a pendulum of length r from 90°: a quarter swing takes √(r/g)·K(sin45°) = 0.8372 s, with K = 1.8540747.
const bowlRadiusMeters = 2;
const arcSeconds = Math.sqrt(bowlRadiusMeters / g) * 1.8540747;
const arcTicks = 50;

describe("a frictionless ride down a quarter circle", () => {
  // At the bottom N = mg + mv²/r = 3mg = 29.43 N; the push never exceeds it on the way down (N = 3mg cosα from the vertical).
  it.each(pieceCounts)("takes a ball to the bottom in 0.8372 s at K = 19.62 J, v = 6.2642 m/s and a push of 3mg on %i piece(s)", (count) => {
    const pieces: TrackPiece[] = [{ kind: "straight", lengthMeters: 1 }, ...arcPieces(bowlRadiusMeters + ballRadiusMeters, Math.PI / 2, count), { kind: "straight", lengthMeters: 4 }];
    const track = trackBody(pieces, -(bowlRadiusMeters + ballRadiusMeters), 1, -Math.PI / 2);
    const scene = makeRideScene("track-bowl-ball", [track, makeFreeBall("rider", -bowlRadiusMeters, 0)], arcSeconds, arcTicks);
    const { engine, largestPush, finalPush } = ride(scene, arcTicks);

    // The ball is at the bottom (0, −2): within 0.5% of the time, at that speed, of it.
    expectNear(ball(engine, "rider").pose.positionMeters.x, 0, 0.005 * expectedSpeed * arcSeconds);
    expectFallen(engine, "rider");
    const bottomPush = 3 * g;
    expectClose(finalPush, bottomPush, bottomPush);
    expect(largestPush).toBeLessThanOrEqual(1.005 * bottomPush);
  });
});
