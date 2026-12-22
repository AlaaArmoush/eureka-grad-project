import { expect } from "vitest";
import type { Body, DynamicCircleBody, FieldRegion, SceneDefinition, Snapshot, SnapshotBody, StaticCircleBody, Vector2 } from "@eureka/contracts";
import { createEngine, type Engine } from "../../src/index.js";
import { unwrap } from "../test-support.js";

export const coulombConstant = 8.9875517862e9;
export const gravitationalConstant = 6.6743e-11;
export const elementaryCharge = 1.602176634e-19;
export const electronMassKilograms = 9.1093837139e-31;
export const protonMassKilograms = 1.67262192595e-27;
export const electronRadiusMeters = 1e-19;
export const protonRadiusMeters = 0.841e-15;

export const earthGM = 3.986004418e14;
export const earthMassKilograms = earthGM / gravitationalConstant;
export const earthRadiusMeters = 6.371e6;

// The electron's circular orbit around a fixed proton: v = √(ke·e²/(m·r)), T = 2πr/v.
export const atomRadiusMeters = 5.29177e-11;
export const atomSpeed = Math.sqrt(coulombConstant * elementaryCharge ** 2 / (electronMassKilograms * atomRadiusMeters));
export const atomPeriodSeconds = 2 * Math.PI * atomRadiusMeters / atomSpeed;

interface BallOptions {
  readonly id: string;
  readonly position: Vector2;
  readonly velocity?: Vector2;
  readonly massKilograms: number;
  readonly radiusMeters: number;
  readonly chargeCoulombs?: number;
  readonly restitution?: number;
}

export function makeBall({ id, position, velocity = { x: 0, y: 0 }, massKilograms, radiusMeters, chargeCoulombs, restitution = 0 }: BallOptions): DynamicCircleBody {
  return {
    id,
    kind: "dynamic",
    shape: { kind: "circle", radiusMeters },
    massKilograms,
    material: { restitution },
    pose: { positionMeters: position, angleRadians: 0 },
    velocity: { linearMetersPerSecond: velocity, angularRadiansPerSecond: 0 },
    ...(chargeCoulombs === undefined ? {} : { chargeCoulombs }),
  };
}

export function makePoint(options: BallOptions): DynamicCircleBody {
  return { ...makeBall(options), point: true };
}

export function makeElectron(position: Vector2, velocity: Vector2): DynamicCircleBody {
  return makePoint({ id: "electron", position, velocity, massKilograms: electronMassKilograms, radiusMeters: electronRadiusMeters, chargeCoulombs: -elementaryCharge });
}

export function makeFixedCharge(id: string, position: Vector2, radiusMeters: number, chargeCoulombs: number): StaticCircleBody {
  return { id, kind: "static", shape: { kind: "circle", radiusMeters }, material: { restitution: 0 }, pose: { positionMeters: position, angleRadians: 0 }, chargeCoulombs };
}

export function makeFixedProton(position: Vector2): StaticCircleBody {
  return makeFixedCharge("proton", position, protonRadiusMeters, elementaryCharge);
}

// Earth, centred on the origin.
export function makeEarth(material: StaticCircleBody["material"]): StaticCircleBody {
  return { id: "earth", kind: "static", shape: { kind: "circle", radiusMeters: earthRadiusMeters }, material, pose: { positionMeters: { x: 0, y: 0 }, angleRadians: 0 }, attractingMassKilograms: earthMassKilograms };
}

interface SceneOptions {
  readonly id: string;
  readonly bodies: readonly Body[];
  readonly regions?: readonly FieldRegion[];
  readonly tickSeconds: number;
  readonly substeps?: number;
  readonly gravityY?: number;
}

export function makeScene({ id, bodies, regions, tickSeconds, substeps = 1, gravityY = 0 }: SceneOptions): SceneDefinition {
  return {
    schemaVersion: 1,
    id,
    revision: 1,
    seed: 17,
    numericalProfile: {
      fixedTimeStepSeconds: tickSeconds,
      substeps,
      restitutionSpeedThresholdMetersPerSecond: 0,
      scales: { lengthMeters: 1, massKilograms: 1, timeSeconds: 1 },
    },
    environment: { gravityMetersPerSecondSquared: { x: 0, y: gravityY }, linearDragKilogramsPerSecond: 0 },
    bodies,
    triggers: [],
    ...(regions === undefined ? {} : { regions }),
  };
}

export function withEngine<T>(scene: SceneDefinition, use: (engine: Engine) => T): T {
  const engine = unwrap(createEngine(scene));
  try {
    return use(engine);
  } finally {
    expect(engine.dispose().ok).toBe(true);
  }
}

export function advanceTo(engine: Engine, tick: number): Snapshot {
  unwrap(engine.advance(tick - unwrap(engine.getSnapshot()).tick));
  return unwrap(engine.getSnapshot());
}

export function bodyOf(snapshot: Snapshot, id: string): SnapshotBody {
  const body = snapshot.bodies.find((candidate) => candidate.id === id);
  if (body === undefined) {
    throw new Error(`Expected "${id}" in the snapshot.`);
  }
  return body;
}

export function speedOf(body: SnapshotBody): number {
  return Math.hypot(body.velocity.linearMetersPerSecond.x, body.velocity.linearMetersPerSecond.y);
}
