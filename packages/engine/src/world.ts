// The engine's world: everything about a run that commands can change and ticks advance, gathered in one record
// so a tick can work on a full copy and the engine can swap it in only when the tick succeeds. It builds that
// record from a scene at the start of a run or after a reset, and makes the copies each tick works on.
import type { FieldRegion, SceneDefinition, SinusoidalForceDefinition, TargetTrigger } from "@eureka/contracts";
import { cloneBodies, createMutableBody, type MutableBodyState } from "./body-state.js";
import type { WarmStartImpulse } from "./tick-context.js";
import { collectInsideTargetPairs } from "./targets.js";
import type { ForceInteraction } from "./mechanics.js";
import { createJointStates, type JointState, type WeldCluster } from "./constraints.js";

type Environment = SceneDefinition["environment"];

// Everything a command can change. A tick works on a copy and commits it only on success.
export interface WorldState {
  bodies: MutableBodyState[];
  targets: TargetTrigger[];
  environment: Environment;
  interactions: Map<string, ForceInteraction>;
  insideTargetPairs: Set<string>;
  warmStarts: Map<string, WarmStartImpulse>; // last substep's contact pushes
  weldClusters: WeldCluster[];
  sinusoidalForces: SinusoidalForceDefinition[]; // scheduled pushes from the scene
  joints: JointState[];
  regions: readonly FieldRegion[]; // replaced as a whole, never changed in place
}

export function copyTarget(target: TargetTrigger): TargetTrigger {
  return {
    id: target.id,
    kind: target.kind,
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

  return {
    bodies,
    targets,
    environment: copyEnvironment(scene.environment),
    interactions: new Map(),
    insideTargetPairs: collectInsideTargetPairs(bodies, targets),
    warmStarts: new Map(),
    weldClusters: [],
    // force records never change so sharing them is safe
    sinusoidalForces: [...(scene.sinusoidalForces ?? [])],
    joints: createJointStates(scene.joints ?? [], bodies),
    regions: scene.regions ?? [],
  };
}

// A draft the tick can change freely; the committed world stays untouched until the tick succeeds.
export function copyWorld(world: WorldState): WorldState {
  return {
    bodies: cloneBodies(world.bodies),
    // Targets and the environment are replaced, never changed in place, so sharing them is safe.
    targets: [...world.targets],
    environment: world.environment,
    interactions: new Map(world.interactions),
    insideTargetPairs: new Set(world.insideTargetPairs),
    warmStarts: new Map(world.warmStarts),
    weldClusters: world.weldClusters.length === 0 ? [] : structuredClone(world.weldClusters),
    sinusoidalForces: [...world.sinusoidalForces],
    joints: world.joints.length === 0 ? [] : structuredClone(world.joints),
    regions: world.regions,
  };
}
