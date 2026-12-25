import type { DynamicCircleBody, LightElement, OpticalElement, OpticalTrace, RayHit, RaySegment, SceneDefinition, TracedRay, Vector2 } from "@eureka/contracts";
import { traceOptics } from "../../src/index.js";
import { withEngine } from "../fields/scene-fixtures.js";
import { unwrap } from "../test-support.js";

export { advanceTo, withEngine } from "../fields/scene-fixtures.js";

export const glassIndex = 1.5;

interface SceneOptions {
  readonly optics: readonly OpticalElement[];
  readonly bodies?: SceneDefinition["bodies"];
}

export function makeScene({ optics, bodies = [] }: SceneOptions): SceneDefinition {
  return {
    schemaVersion: 1,
    id: "optics",
    revision: 1,
    seed: 17,
    numericalProfile: {
      fixedTimeStepSeconds: 1 / 60,
      substeps: 1,
      restitutionSpeedThresholdMetersPerSecond: 0,
      scales: { lengthMeters: 1, massKilograms: 1, timeSeconds: 1 },
    },
    environment: { gravityMetersPerSecondSquared: { x: 0, y: 0 }, linearDragKilogramsPerSecond: 0 },
    bodies,
    triggers: [],
    optics,
  };
}

// Creating the engine validates the scene.
export function traceScene(scene: SceneDefinition): OpticalTrace {
  return withEngine(scene, (engine) => traceOptics(scene, unwrap(engine.getSnapshot()).bodies));
}

export function oneRayLight(id: string, centerMeters: Vector2, angleRadians: number): LightElement {
  return { id, kind: "light", centerMeters, angleRadians, rayCount: 1, beamWidthMeters: 0, spreadRadians: 0 };
}

export function makeBall(id: string, positionMeters: Vector2, radiusMeters: number, mirrored?: true): DynamicCircleBody {
  return {
    id,
    kind: "dynamic",
    shape: { kind: "circle", radiusMeters },
    massKilograms: 1,
    material: { restitution: 0 },
    pose: { positionMeters, angleRadians: 0 },
    velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
    ...(mirrored === undefined ? {} : { mirrored }),
  };
}

export function rayOf(trace: OpticalTrace, index = 0): TracedRay {
  const ray = trace.rays[index];
  if (ray === undefined) {
    throw new Error(`Expected ray ${index}, but the trace has ${trace.rays.length}.`);
  }
  return ray;
}

export function segmentOf(ray: TracedRay, index: number): RaySegment {
  const segment = ray.segments[index];
  if (segment === undefined) {
    throw new Error(`Expected segment ${index}, but the ray of "${ray.lightId}" has ${ray.segments.length}.`);
  }
  return segment;
}

export function hitOf(ray: TracedRay, index: number): RayHit {
  const hit = ray.hits[index];
  if (hit === undefined) {
    throw new Error(`Expected hit ${index}, but the ray of "${ray.lightId}" has ${ray.hits.length}.`);
  }
  return hit;
}

export function endOf(segment: RaySegment): Vector2 {
  if (segment.endMeters === undefined) {
    throw new Error(`Expected the segment from (${segment.startMeters.x}, ${segment.startMeters.y}) to have an end.`);
  }
  return segment.endMeters;
}
