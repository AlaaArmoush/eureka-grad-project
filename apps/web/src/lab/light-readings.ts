// Reads a light question's picture from the trace of its scene: where a lamp's rays meet again and
// the normal where a ray meets a surface. Worked out from the trace for any scene, never per question.
import type { LightElement, OpticalTrace, RayHit, SceneDefinition, TracedRay, Vector2 } from "@eureka/contracts";
import { traceOptics } from "@eureka/engine";
import { copyInitialSnapshot } from "./demo-loading.js";

// A question about light has nothing to run: its picture follows the settings.
export const isLightPicture = (scene: SceneDefinition): boolean => (scene.optics?.length ?? 0) > 0 && !scene.bodies.some((body) => body.kind === "dynamic");

export function traceScene(scene: SceneDefinition): OpticalTrace | undefined {
  const snapshot = copyInitialSnapshot(scene);
  return snapshot.ok ? traceOptics(scene, snapshot.value.bodies) : undefined;
}

const dot = (a: Vector2, b: Vector2): number => a.x * b.x + a.y * b.y;
const cross = (a: Vector2, b: Vector2): number => a.x * b.y - a.y * b.x;
const lightsOn = (scene: SceneDefinition): LightElement[] => (scene.optics ?? []).filter((element): element is LightElement => element.kind === "light" && element.off !== true);

// Where two rays of a lamp cross after the lens or mirror: ahead of it (real), behind it on their backward extensions (virtual), or nowhere.
export type Meeting =
  | { readonly kind: "parallel" }
  | { readonly kind: "real" | "virtual"; readonly point: Vector2 };

interface Leaving {
  readonly from: Vector2;
  readonly direction: Vector2;
}

export interface Focus {
  // Where the two rays nearest to the middle of the light cross.
  readonly middle: Meeting;
  // Every ray through the element, with where it leaves it.
  readonly leaving: readonly Leaving[];
}

function leavingFrom(ray: TracedRay, elementId: string): Leaving | undefined {
  const index = ray.hits.findIndex((hit) => hit.objectId === elementId);
  const hit = ray.hits[index];
  const next = ray.segments[index + 1];
  return hit === undefined || next === undefined ? undefined : { from: hit.pointMeters, direction: next.direction };
}

function meet(a: Leaving, b: Leaving): Meeting {
  const turn = cross(a.direction, b.direction);

  if (Math.abs(turn) < 1e-6) {
    return { kind: "parallel" };
  }

  const gap = { x: b.from.x - a.from.x, y: b.from.y - a.from.y };
  const along = cross(gap, b.direction) / turn;
  const point = { x: a.from.x + along * a.direction.x, y: a.from.y + along * a.direction.y };
  return { kind: along > 0 ? "real" : "virtual", point };
}

// The first lens or mirror that the light's rays meet, and where they cross after it.
export function lightFocus(scene: SceneDefinition, trace: OpticalTrace, light: LightElement): Focus | undefined {
  const rays = trace.rays.filter((ray) => ray.lightId === light.id);
  const focusing = new Map((scene.optics ?? []).flatMap((element) => element.kind === "lens" || element.kind === "mirror" ? [[element.id, element] as const] : []));
  const elementId = rays.flatMap((ray) => ray.hits).find((hit) => focusing.has(hit.objectId))?.objectId;
  const element = elementId === undefined ? undefined : focusing.get(elementId);

  if (element === undefined) {
    return undefined;
  }

  const pairs = Array.from({ length: Math.floor(rays.length / 2) }, (_, index) => [rays[index], rays[rays.length - 1 - index]] as const).flatMap(([a, b]) => {
    const first = a === undefined ? undefined : leavingFrom(a, element.id);
    const second = b === undefined ? undefined : leavingFrom(b, element.id);
    return first === undefined || second === undefined ? [] : [meet(first, second)];
  });
  const outer = pairs[0];
  const middle = pairs.at(-1);
  const leaving = rays.flatMap((ray) => leavingFrom(ray, element.id) ?? []);

  // Rays that stay side by side off a flat mirror say nothing.
  if (outer === undefined || middle === undefined || (element.kind === "mirror" && element.radiusMeters === undefined && outer.kind === "parallel")) {
    return undefined;
  }

  return { middle, leaving };
}

type Bend = Exclude<RayHit, { readonly kind: "absorbed" }>;

// The surfaces whose angles are written: the first two a single ray meets, leaving out lenses. A ray trapped in glass meets
// dozens, and numbers at each would cover the picture.
export const angleHits = (trace: OpticalTrace, scene: SceneDefinition) => lightsOn(scene).filter((light) => light.rayCount === 1)
  .flatMap((light) => trace.rays.filter((ray) => ray.lightId === light.id))
  .flatMap((ray) => ray.hits.flatMap((hit, index) => {
    const before = ray.segments[index]?.direction;
    const after = ray.segments[index + 1]?.direction;
    return hit.kind === "absorbed" || hit.kind === "focused" || before === undefined || after === undefined ? [] : [{ hit: hit as Bend, before, after }];
  }).slice(0, 2));

// The surface normal on the side the light came from, found from the ray before and after and the angles to it.
export function hitNormal(hit: Bend, before: Vector2, after: Vector2): Vector2 {
  const back = { x: -before.x, y: -before.y };
  const candidates = [hit.incomingAngleRadians, -hit.incomingAngleRadians].map((turn) => ({ x: back.x * Math.cos(turn) - back.y * Math.sin(turn), y: back.x * Math.sin(turn) + back.y * Math.cos(turn) }));
  // A reflected ray leaves on the normal's side; a refracted one on the other, still turning the same way past it.
  const side = hit.kind === "refracted" ? -1 : 1;
  const miss = (normal: Vector2) => Math.abs(side * dot(after, normal) - Math.cos(hit.outgoingAngleRadians)) + (hit.kind === "refracted" && cross(before, normal) * cross(after, normal) < 0 ? 1 : 0);
  const [first = back, second = back] = candidates;
  return miss(first) <= miss(second) ? first : second;
}
