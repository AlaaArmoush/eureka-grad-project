// This file contains mock data used to test the lab display.
// It supplies sample simulation results so we can check
// how they appear on screen without running the physics engine.

import type { EnergyLedger, SavedDemonstration, Snapshot } from "@eureka/contracts";
import type { RecordedCollision } from "./collision-readings.js";

const FIXED_TIME_STEP_SECONDS = 1 / 60;

const halfBounceMaterial = { restitution: 0.5 } as const;

export const HEAD_ON_COLLISION_MOCK = {
  bodies: [
    {
      id: "receiver",
      kind: "dynamic",
      shape: { kind: "circle", radiusMeters: 0.5 },
      massKilograms: 1,
      material: halfBounceMaterial,
      pose: { positionMeters: { x: 3, y: 0 }, angleRadians: 0 },
      velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
    },
    {
      id: "striker",
      kind: "dynamic",
      shape: { kind: "circle", radiusMeters: 0.5 },
      massKilograms: 2,
      material: halfBounceMaterial,
      pose: { positionMeters: { x: 2, y: 0 }, angleRadians: 0 },
      velocity: { linearMetersPerSecond: { x: 4, y: 0 }, angularRadiansPerSecond: 0 },
    },
  ],
  contact: {
    id: "head-on-half-bounce",
    tick: 30,
    timeSeconds: 0.5,
    bodyAId: "receiver",
    bodyBId: "striker",
    // The balls touch halfway between their centres; the normal points from the receiver to the striker.
    pointMeters: { x: 2.5, y: 0 },
    normal: { x: -1, y: 0 },
    normalImpulseNewtonSeconds: 4,
    tangentImpulseNewtonSeconds: 0,
    bodyAVelocityBefore: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
    bodyBVelocityBefore: { linearMetersPerSecond: { x: 4, y: 0 }, angularRadiansPerSecond: 0 },
    bodyAVelocityAfter: { linearMetersPerSecond: { x: 4, y: 0 }, angularRadiansPerSecond: 0 },
    bodyBVelocityAfter: { linearMetersPerSecond: { x: 2, y: 0 }, angularRadiansPerSecond: 0 },
  },
  bounce: 0.5,
  losses: { restitutionLossJoules: 4, frictionLossJoules: 0, weldLossJoules: 0 },
  stepSeconds: FIXED_TIME_STEP_SECONDS,
} as const satisfies RecordedCollision;

export const HEAD_ON_DEMONSTRATION_SAMPLE = {
  schemaVersion: 1,
  id: "head-on-sample",
  revision: 1,
  topic: "collisions",
  order: 1,
  title: "Head-on bounce",
  question: "Where does the kinetic energy go?",
  summary: "A 2 kg ball at 4 m/s hits a resting 1 kg ball.",
  prediction: { prompt: "Is total momentum the same after the hit?", choices: ["Yes", "No"], answerIndex: 0, reason: "No outside force acts along the line of the hit." },
  scenarioReference: "S02-01",
  primary: { key: "bounce", label: "Bounciness e", options: [{ value: "0.5", label: "0.5" }, { value: "1", label: "1" }] },
  reference: "0.5",
  comparison: "1",
  shared: [],
  sharedDefaults: {},
  overlays: { trail: true, velocity: true, components: false, events: true, grid: true, labels: false },
  scene: {
    schemaVersion: 1,
    id: "head-on-sample-e{bounce}",
    revision: 1,
    seed: 1,
    numericalProfile: { fixedTimeStepSeconds: FIXED_TIME_STEP_SECONDS, substeps: 1, scales: { lengthMeters: 1, massKilograms: 1, timeSeconds: 1 } },
    environment: { gravityMetersPerSecondSquared: { x: 0, y: 0 }, linearDragKilogramsPerSecond: 0 },
    bodies: [
      { kind: "dynamic", id: "striker", shape: { kind: "circle", radiusMeters: 0.5 }, massKilograms: 2, material: { restitution: 0 }, pose: { positionMeters: { x: 1, y: 0 }, angleRadians: 0 }, velocity: { linearMetersPerSecond: { x: 4, y: 0 }, angularRadiansPerSecond: 0 } },
      { kind: "dynamic", id: "receiver", shape: { kind: "circle", radiusMeters: 0.5 }, massKilograms: 1, material: { restitution: 0 }, pose: { positionMeters: { x: 3, y: 0 }, angleRadians: 0 }, velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 } },
    ],
    triggers: [],
  },
  bindings: [
    { setting: "bounce", path: "bodies.0.material.restitution", scale: 1, offset: 0 },
    { setting: "bounce", path: "bodies.1.material.restitution", scale: 1, offset: 0 },
  ],
  framing: { flight: { kind: "fixed", widthMeters: 8, heightMeters: 1 }, marginsMeters: { left: 1, right: 1, bottom: 1, top: 1 }, pixelsPerMeter: 40 },
} as const satisfies SavedDemonstration;

// The energy samples (T05-V Task 4), each value from its formula for a 1 kg body and g = 9.81 m/s².
const SAMPLE_MASS_KILOGRAMS = 1;
const SAMPLE_GRAVITY = 9.81;
const noEnergyLedger = { dragLossJoules: 0, springDampingLossJoules: 0, ropeLossJoules: 0, editedEnergyJoules: 0, residualJoules: 0 };

function energySample(positionMeters: { x: number; y: number }, speedMetersPerSecond: number, tick: number, energy: EnergyLedger, extras: Partial<Snapshot> = {}): Snapshot {
  return {
    contractVersion: 1,
    engineVersion: "mock",
    engineBuild: "energy-samples",
    tick,
    simulationTimeSeconds: tick * FIXED_TIME_STEP_SECONDS,
    bodies: [{ id: "cart", pose: { positionMeters, angleRadians: 0 }, velocity: { linearMetersPerSecond: { x: speedMetersPerSecond, y: 0 }, angularRadiansPerSecond: 0 } }],
    projectileReadouts: [],
    events: [],
    diagnostics: [],
    energy,
    ...extras,
  };
}

// A cart on a frictionless track, released from rest at y = 2 m: K = mg(2 − y), Ug = mgy.
function cartAt(heightMeters: number): Snapshot {
  const kinetic = SAMPLE_MASS_KILOGRAMS * SAMPLE_GRAVITY * (2 - heightMeters);
  const speed = Math.sqrt(2 * kinetic / SAMPLE_MASS_KILOGRAMS);
  return energySample({ x: 0, y: heightMeters }, speed, 60, { kineticJoules: kinetic, gravitationalPotentialJoules: SAMPLE_MASS_KILOGRAMS * SAMPLE_GRAVITY * heightMeters, springPotentialJoules: 0, ...noEnergyLedger });
}

// 1 kg at 4 m/s on a pad with μ = 0.25, after 1 s: v = v0 − μgt, s = v0t − ½μgt², friction = μmgs, K = ½mv². The block's centre is at y = 0, so Ug stays 0.
const PAD_FRICTION = 0.25;
const PAD_SPEED = 4;
const padSpeed = PAD_SPEED - PAD_FRICTION * SAMPLE_GRAVITY;
const padDistance = PAD_SPEED - 0.5 * PAD_FRICTION * SAMPLE_GRAVITY;

// A function, so nothing builds these (or keeps them in the app's bundle) unless a check asks.
export function energySamples() {
  return {
    cartAt2m: cartAt(2),
    cartAt1m: cartAt(1),
    cartAt0m: cartAt(0),
    cartAtMinus1m: cartAt(-1),
    frictionPadAt1s: energySample({ x: padDistance, y: 0 }, padSpeed, 60, { kineticJoules: 0.5 * SAMPLE_MASS_KILOGRAMS * padSpeed ** 2, gravitationalPotentialJoules: 0, springPotentialJoules: 0, ...noEnergyLedger }, {
      collisionEnergyLosses: { restitutionLossJoules: 0, frictionLossJoules: PAD_FRICTION * SAMPLE_MASS_KILOGRAMS * SAMPLE_GRAVITY * padDistance, weldLossJoules: 0 },
      userInteractionWorkJoules: 0,
      sinusoidalForceWorkJoules: 0,
    }),
    // k = 50 N/m held 0.2 m short by a pull: Us = ½kx², and the pull's work is the same.
    heldSpring: energySample({ x: 0.2, y: 0 }, 0, 60, { kineticJoules: 0, gravitationalPotentialJoules: 0, springPotentialJoules: 0.5 * 50 * 0.2 ** 2, ...noEnergyLedger }, {
      collisionEnergyLosses: { restitutionLossJoules: 0, frictionLossJoules: 0, weldLossJoules: 0 },
      userInteractionWorkJoules: 0.5 * 50 * 0.2 ** 2,
      sinusoidalForceWorkJoules: 0,
    }),
  } as const satisfies Record<string, Snapshot>;
}
