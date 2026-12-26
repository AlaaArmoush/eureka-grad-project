// Turns a run's hidden state into the plain JSON record a restart keeps, and checks and rebuilds it. Export writes
// everything the next tick reads, maps and sets as lists in their working order, and leaves out absent values the way
// JSON does. Reading refuses anything that is not a finite, well-shaped world and builds the whole new state before
// the engine changes anything, so a refused restart changes nothing.
import type { CollisionEnergyLosses, ContactObservation, RestartValue, SnapshotEvent, WeldObservation } from "@eureka/contracts";
import { failure, type EngineFailure, type EngineResult } from "./diagnostics.js";
import type { EnergyTotals } from "./energy.js";
import type { ForceInteraction } from "./mechanics.js";
import type { SavedPush } from "./tick-context.js";
import type { MutableBodyState } from "./body-state.js";
import { rebuildBodies, type WorldState } from "./world.js";

// Everything a run keeps between ticks besides its scene, queue and clock.
export interface RunState {
  readonly world: WorldState;
  readonly userInteractionWorkJoules: number;
  readonly sinusoidalForceWorkJoules: number;
  readonly collisionEnergyLosses: CollisionEnergyLosses;
  readonly energyTotals: EnergyTotals;
  readonly events: SnapshotEvent[];
  readonly contacts: ContactObservation[];
  readonly welds: WeldObservation[];
}

type JsonObject = { readonly [key: string]: RestartValue };

function plain(value: unknown): RestartValue {
  if (Array.isArray(value)) {
    return value.map(plain);
  }
  if (typeof value === "object" && value !== null) {
    const copy: { [key: string]: RestartValue } = {};
    for (const [key, inner] of Object.entries(value)) {
      if (inner !== undefined) {
        copy[key] = plain(inner);
      }
    }
    return copy;
  }
  return value as RestartValue;
}

// Values a tick sets before it reads them, or works out from the others, are left out of a body's record.
const WORKED_OUT_KEYS: ReadonlySet<string> = new Set(["startVelocityX", "startVelocityY", "startSpin", "wasHit", "hitPlace", "inverseMassPerKilogram", "inverseInertia"]);

function bodyRecord(body: MutableBodyState): RestartValue {
  return plain(Object.fromEntries(Object.entries(body).filter(([key]) => !WORKED_OUT_KEYS.has(key))));
}

export function exportRunState(state: RunState): JsonObject {
  const { world } = state;
  return plain({
    bodies: world.bodies.map(bodyRecord),
    targets: world.targets,
    environment: world.environment,
    interactions: [...world.interactions],
    warmStarts: world.warmStarts,
    weldClusters: world.weldClusters.map((cluster) => ({ ...cluster, body: bodyRecord(cluster.body) })),
    sinusoidalForces: world.sinusoidalForces,
    joints: world.joints,
    regions: world.regions,
    optics: world.optics,
    texts: world.texts,
    userInteractionWorkJoules: state.userInteractionWorkJoules,
    sinusoidalForceWorkJoules: state.sinusoidalForceWorkJoules,
    collisionEnergyLosses: state.collisionEnergyLosses,
    energyTotals: state.energyTotals,
    events: state.events,
    contacts: state.contacts,
    welds: state.welds,
  }) as JsonObject;
}

// The path of the first number that is not finite.
export function firstNonfinitePath(value: RestartValue, path: string): string | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? undefined : path;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, inner] of Object.entries(value)) {
      const found = firstNonfinitePath(inner, Array.isArray(value) ? `${path}[${key}]` : `${path}.${key}`);
      if (found !== undefined) {
        return found;
      }
    }
  }
  return undefined;
}

const LIST_KEYS = ["bodies", "targets", "interactions", "warmStarts", "weldClusters", "sinusoidalForces", "joints", "regions", "optics", "texts", "events", "contacts", "welds"] as const;
const RECORD_KEYS = ["environment", "collisionEnergyLosses", "energyTotals"] as const;
const NUMBER_KEYS = ["userInteractionWorkJoules", "sinusoidalForceWorkJoules"] as const;

const isRecord = (value: unknown): value is JsonObject => typeof value === "object" && value !== null && !Array.isArray(value);

// Rebuild a run's state from a world record, or say which part is missing or the wrong kind.
export function parseRunState(world: JsonObject): EngineResult<RunState> {
  const wrong = (key: string) => failure("OUT_OF_RANGE", `world.${key}`, `The restart state's world is missing "${key}" or it has the wrong kind of value.`);
  for (const key of LIST_KEYS) {
    if (!Array.isArray(world[key])) {
      return wrong(key);
    }
  }
  for (const key of RECORD_KEYS) {
    if (!isRecord(world[key])) {
      return wrong(key);
    }
  }
  for (const key of NUMBER_KEYS) {
    if (typeof world[key] !== "number") {
      return wrong(key);
    }
  }

  const copy = structuredClone(world) as unknown as Record<string, never>;
  const pairs = (key: string) => (copy[key] as unknown as [string, unknown][]);
  const bodies = rebuildBodies(copy.bodies as unknown as WorldState["bodies"]);
  const bodyIds = new Set(bodies.map((body) => body.id));
  const joints = copy.joints as unknown as WorldState["joints"];
  const clusters = (copy.weldClusters as unknown as WorldState["weldClusters"]).map((cluster) => ({ ...cluster, body: rebuildBodies([cluster.body])[0] as typeof cluster.body }));
  const interactions = new Map(pairs("interactions") as [string, ForceInteraction][]);

  const missing = (path: string, id: string): EngineFailure => failure("UNKNOWN_ENTITY_ID", path, `Body "${id}" does not exist.`, id);
  for (const [index, state] of joints.entries()) {
    const ids = state.joint.kind === "pin" ? [state.joint.bodyId] : [state.joint.bodyAId, state.joint.bodyBId];
    const absent = ids.find((id) => !bodyIds.has(id));
    if (absent !== undefined) {
      return missing(`world.joints[${index}]`, absent);
    }
  }
  for (const [index, cluster] of clusters.entries()) {
    const absent = cluster.members.find((member) => !bodyIds.has(member.bodyId));
    if (absent !== undefined) {
      return missing(`world.weldClusters[${index}]`, absent.bodyId);
    }
  }
  for (const interaction of interactions.values()) {
    if (!bodyIds.has(interaction.bodyId)) {
      return missing("world.interactions", interaction.bodyId);
    }
  }

  return {
    ok: true,
    value: {
      world: {
        bodies,
        targets: copy.targets as unknown as WorldState["targets"],
        environment: copy.environment as unknown as WorldState["environment"],
        interactions,
        warmStarts: copy.warmStarts as unknown as SavedPush[],
        weldClusters: clusters,
        sinusoidalForces: copy.sinusoidalForces as unknown as WorldState["sinusoidalForces"],
        joints,
        regions: copy.regions as unknown as WorldState["regions"],
        optics: copy.optics as unknown as WorldState["optics"],
        texts: copy.texts as unknown as WorldState["texts"],
        layout: undefined,
        neighbours: undefined,
      },
      userInteractionWorkJoules: copy.userInteractionWorkJoules as unknown as number,
      sinusoidalForceWorkJoules: copy.sinusoidalForceWorkJoules as unknown as number,
      collisionEnergyLosses: copy.collisionEnergyLosses as unknown as CollisionEnergyLosses,
      energyTotals: copy.energyTotals as unknown as EnergyTotals,
      events: copy.events as unknown as SnapshotEvent[],
      contacts: copy.contacts as unknown as ContactObservation[],
      welds: copy.welds as unknown as WeldObservation[],
    },
  };
}
