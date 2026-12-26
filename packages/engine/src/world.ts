// The engine's world: everything about a run that commands can change and ticks advance, gathered in one record
// so a tick can work on a full copy and the engine can swap it in only when the tick succeeds. It builds that
// record from a scene at the start of a run or after a reset, and makes the copies each tick works on.
import type { FieldRegion, OpticalElement, SceneDefinition, SceneText, SinusoidalForceDefinition, TargetTrigger } from "@eureka/contracts";
import { copyDynamicBody, copyStaticBody, createMutableBody, refreshInverses, type MutableBodyState, type MutableStaticBody } from "./body-state.js";
import type { SavedPush } from "./tick-context.js";
import { noteTargetsInside } from "./targets.js";
import type { ForceInteraction } from "./mechanics.js";
import { copyJointState, copyWeldCluster, createJointStates, type JointState, type WeldCluster } from "./constraints.js";
import { sleepLinks, type SleepLinks } from "./sleeping.js";
import type { Neighbours } from "./neighbours.js";
import { placeSurface, type PlacedSurface } from "./geometry.js";

type Environment = SceneDefinition["environment"];

// Everything a command can change. A tick works on a copy and commits it only on success.
export interface WorldState {
  bodies: MutableBodyState[];
  targets: TargetTrigger[];
  environment: Environment;
  interactions: Map<string, ForceInteraction>;
  warmStarts: readonly SavedPush[]; // last substep's contact pushes; replaced, never changed in place
  weldClusters: WeldCluster[];
  sinusoidalForces: SinusoidalForceDefinition[]; // scheduled pushes, replaced as a whole
  joints: JointState[];
  regions: readonly FieldRegion[]; // replaced as a whole, never changed in place
  optics: readonly OpticalElement[]; // the same; no tick reads them
  texts: readonly SceneText[]; // the same
  layout: SceneLayout | undefined; // worked out by the first tick after a change
  neighbours: Neighbours | undefined; // left by the last tick for the next; it only saves work
}

// What only a command can change, worked out once and shared by every tick until then.
export interface SceneLayout {
  readonly bodyOrder: readonly number[]; // places in the body list, sorted by body name
  readonly surfaces: readonly MutableStaticBody[]; // the fixed bodies, sorted by name
  readonly placedSurfaces: readonly PlacedSurface[]; // one per fixed body
  readonly targets: readonly TargetTrigger[]; // sorted by name
  readonly jointLinks: SleepLinks; // of the joints alone
}

export function layOutScene(world: WorldState): SceneLayout {
  const byName = world.bodies.map((body, index) => ({ body, index })).sort((left, right) => left.body.id.localeCompare(right.body.id));
  const surfaces = byName.flatMap(({ body }) => (body.kind === "static" ? [body] : []));
  return {
    bodyOrder: byName.map(({ index }) => index),
    surfaces,
    placedSurfaces: surfaces.map(placeSurface),
    targets: [...world.targets].sort((left, right) => left.id.localeCompare(right.id)),
    jointLinks: sleepLinks(world.joints, []),
  };
}

export function copyTarget(target: TargetTrigger): TargetTrigger {
  return {
    id: target.id,
    kind: target.kind,
    ...(target.name === undefined ? {} : { name: target.name }),
    shape: { ...target.shape },
    pose: {
      positionMeters: { ...target.pose.positionMeters },
      angleRadians: target.pose.angleRadians,
    },
  };
}

export function copyEnvironment(environment: Environment): Environment {
  return {
    gravityMetersPerSecondSquared: {
      ...environment.gravityMetersPerSecondSquared,
    },
    linearDragKilogramsPerSecond: environment.linearDragKilogramsPerSecond,
    ...(environment.movingBodiesCollide === undefined ? {} : { movingBodiesCollide: environment.movingBodiesCollide }),
  };
}

export function createWorld(scene: SceneDefinition): WorldState {
  const bodies = scene.bodies.map((body) => createMutableBody(body));
  const targets = scene.triggers.map(copyTarget);
  noteTargetsInside(bodies, targets);

  return {
    bodies,
    targets,
    environment: copyEnvironment(scene.environment),
    interactions: new Map(),
    warmStarts: [],
    weldClusters: [],
    // force records never change so sharing them is safe
    sinusoidalForces: [...(scene.sinusoidalForces ?? [])],
    joints: createJointStates(scene.joints ?? [], bodies),
    regions: scene.regions ?? [],
    optics: scene.optics ?? [],
    texts: scene.texts ?? [],
    layout: undefined,
    neighbours: undefined,
  };
}

// A draft the tick can change freely; the committed world stays untouched until the tick succeeds. Ticks never change
// a fixed body, so only a draft that commands will edit gets its own, and then its layout is worked out again.
export function copyWorld(world: WorldState, forEditing: boolean): WorldState {
  return {
    bodies: world.bodies.map((body) => (body.kind === "dynamic" ? copyDynamicBody(body) : forEditing ? copyStaticBody(body) : body)),
    // Targets and the environment are replaced, never changed in place, so sharing them is safe.
    targets: [...world.targets],
    environment: world.environment,
    interactions: new Map(world.interactions),
    warmStarts: world.warmStarts,
    weldClusters: world.weldClusters.map(copyWeldCluster),
    sinusoidalForces: [...world.sinusoidalForces],
    joints: world.joints.map(copyJointState),
    regions: world.regions,
    optics: world.optics,
    texts: world.texts,
    layout: forEditing ? undefined : world.layout,
    neighbours: forEditing ? undefined : world.neighbours,
  };
}

// The bodies of a restart record as this engine keeps them, with everything it works out itself worked out again.
export function rebuildBodies(bodies: readonly MutableBodyState[]): MutableBodyState[] {
  return bodies.map((body) => {
    if (body.kind === "static") {
      return copyStaticBody(body);
    }
    const copy = copyDynamicBody(body);
    refreshInverses(copy);
    return copy;
  });
}
