// How a user command changes a world. Each command is first checked against the world it will act on (the body
// exists, it can be moved, a force has a usable limit), then applied: edits, launches, adds, removes, pulls,
// joints, environment, region, optics, text and scheduled-force changes, with the contacts, welds and joints of a changed body started fresh. Placements and
// target membership are rechecked once the whole batch is in. The engine uses it both to try a command when it
// is queued and to apply the due commands at the start of every tick.
import type { Command, CommandPayload, EditBodyCommand, Joint, LaunchBodyCommand, RemoveEntityCommand } from "@eureka/contracts";
import { cannotMove, createMutableBody, describeBody, refreshInverses, releasePoints, startPath } from "./body-state.js";
import { failure, type EngineFailure, type EngineResult } from "./diagnostics.js";
import { noteTargetsInside } from "./targets.js";
import { withoutPushesOn } from "./contact-solve.js";
import { validateBodyPlacements, validateJoint, validateSinusoidalForces } from "./validation.js";
import { breakWeldsWith, createJointStates, jointBodyIds, jointReachMeters, restartJointsWith, settleNewJoints } from "./constraints.js";
import { type WorldState, copyTarget, copyEnvironment } from "./world.js";

interface AppliedChanges {
  readonly placed: Set<string>;
  readonly membership: Set<string>;
  readonly removed: Set<string>;
  readonly joined: Set<string>;
}

// The existing entities a command acts on.
export function referencedEntityIds(payload: CommandPayload): readonly string[] {
  switch (payload.kind) {
    case "editBody":
    case "launchBody":
    case "setForceInteraction":
      return [payload.bodyId];
    case "editTarget":
      return [payload.targetId];
    case "removeEntity":
      return [payload.entityId];
    case "addJoint":
      return jointBodyIds(payload.joint);
    case "setDrives":
      return payload.drives.map((drive) => drive.bodyId);
    default:
      return [];
  }
}

// Changes that no motion can notice, so nothing at rest wakes and no contact, weld or joint starts fresh.
export function isUnfelt(payload: CommandPayload): boolean {
  return payload.kind === "setOptics" || payload.kind === "setTexts" ||
    (payload.kind === "editBody" && payload.changes.mirrored !== undefined && Object.entries(payload.changes).every(([key, value]) => key === "mirrored" || value === undefined));
}

function hasEntity(world: WorldState, id: string): boolean {
  return (
    world.bodies.some((body) => body.id === id) ||
    world.targets.some((target) => target.id === id) ||
    world.joints.some((state) => state.joint.id === id)
  );
}

// A length may miss the ends' distance by this share, which a run's own rounding stays well inside.
const JOINT_REACH_TOLERANCE = 1e-3;

function findJointFailure(joint: Joint, world: WorldState): EngineFailure | undefined {
  if (hasEntity(world, joint.id) || [...world.regions, ...world.optics, ...world.texts].some(({ id }) => id === joint.id)) {
    return failure("DUPLICATE_ENTITY_ID", "payload.joint.id", `Entity ID "${joint.id}" already exists.`, joint.id);
  }
  const jointFailure = validateJoint(joint, "payload.joint", { bodies: world.bodies.map(describeBody), joints: world.joints.map((state) => state.joint) });
  if (jointFailure !== undefined || joint.kind === "pin" || joint.kind === "spring") {
    return jointFailure;
  }
  const reachMeters = jointReachMeters(joint, world.bodies);
  if (reachMeters === undefined) {
    return failure("OUT_OF_RANGE", "payload.joint.pulley", "Both rope ends must be outside the pulley.", joint.id);
  }
  const slackMeters = joint.lengthMeters - reachMeters;
  const allowedMeters = JOINT_REACH_TOLERANCE * reachMeters;
  return slackMeters < -allowedMeters || (joint.kind === "rod" && slackMeters > allowedMeters)
    ? failure("OUT_OF_RANGE", "payload.joint.lengthMeters", `The ends are ${reachMeters} m apart; a rod must be that long and a rope no shorter.`, joint.id)
    : undefined;
}

// A pulley keeps a pin for as long as a rope runs over it.
function findPulleyFailure(pinId: string, world: WorldState): EngineFailure | undefined {
  const joints = world.joints.map((state) => state.joint);
  const pin = joints.find((joint) => joint.id === pinId);
  const isNeeded = pin?.kind === "pin" && joints.some((joint) => joint.kind === "rope" && joint.pulley?.bodyId === pin.bodyId) &&
    !joints.some((joint) => joint !== pin && joint.kind === "pin" && joint.bodyId === pin.bodyId);
  return isNeeded ? failure("INVALID_BODY_KIND", "payload.entityId", "A rope runs over this pulley, so its pin has to stay.", pinId) : undefined;
}

// The first entry of a new list whose ID something outside that list already has.
function findTakenId(entries: readonly { readonly id: string }[], path: string, others: readonly { readonly id: string }[], world: WorldState): EngineFailure | undefined {
  const index = entries.findIndex(({ id }) => hasEntity(world, id) || world.joints.some((state) => state.joint.id === id) || others.some((other) => other.id === id));
  const taken = entries[index];
  return taken === undefined ? undefined : failure("DUPLICATE_ENTITY_ID", `${path}[${index}].id`, `Entity ID "${taken.id}" already exists.`, taken.id);
}

// Check a command's references against a world without changing it.
export function findReferenceFailure(
  payload: CommandPayload,
  world: WorldState,
  defaultForceUsable: boolean,
): EngineFailure | undefined {
  switch (payload.kind) {
    case "endForceInteraction":
    case "setEnvironment":
      return undefined;

    case "setRegions":
      return findTakenId(payload.regions, "payload.regions", [...world.optics, ...world.texts], world);

    case "setOptics": {
      const index = payload.optics.findIndex((element) => element.kind === "light" && element.turnsOnAt !== undefined && !world.targets.some(({ id }) => id === element.turnsOnAt));
      return index === -1
        ? findTakenId(payload.optics, "payload.optics", [...world.regions, ...world.texts], world)
        : failure("UNKNOWN_ENTITY_ID", `payload.optics[${index}].turnsOnAt`, "The light turns on at a target that does not exist.", payload.optics[index]?.id);
    }

    case "setTexts":
      return findTakenId(payload.texts, "payload.texts", [...world.regions, ...world.optics], world);

    case "addEntity":
      return hasEntity(world, payload.entity.id) || [...world.regions, ...world.optics, ...world.texts].some(({ id }) => id === payload.entity.id)
        ? failure(
            "DUPLICATE_ENTITY_ID",
            "payload.entity.id",
            `Entity ID "${payload.entity.id}" already exists.`,
            payload.entity.id,
          )
        : undefined;

    case "setDrives":
      return validateSinusoidalForces(payload.drives, "payload.drives", world.bodies);

    case "addJoint":
      return findJointFailure(payload.joint, world);

    case "removeEntity":
      return hasEntity(world, payload.entityId)
        ? findPulleyFailure(payload.entityId, world)
        : failure(
            "UNKNOWN_ENTITY_ID",
            "payload.entityId",
            `Entity "${payload.entityId}" does not exist.`,
            payload.entityId,
          );

    case "editTarget":
      return world.targets.some((target) => target.id === payload.targetId)
        ? undefined
        : failure(
            "UNKNOWN_ENTITY_ID",
            "payload.targetId",
            `Target "${payload.targetId}" does not exist.`,
            payload.targetId,
          );

    default:
      break;
  }

  const bodyId = payload.bodyId;
  const targetBody = world.bodies.find((body) => body.id === bodyId);

  if (targetBody === undefined) {
    return failure(
      "UNKNOWN_ENTITY_ID",
      "payload.bodyId",
      `Body "${bodyId}" does not exist.`,
      bodyId,
    );
  }

  if (
    targetBody.kind === "static" &&
    (payload.kind === "launchBody" ||
      payload.kind === "setForceInteraction" ||
      (payload.kind === "editBody" &&
        (payload.changes.massKilograms !== undefined ||
          payload.changes.momentOfInertiaKilogramMetersSquared !== undefined ||
          payload.changes.velocity !== undefined)))
  ) {
    return failure(
      "INVALID_BODY_KIND",
      "payload.bodyId",
      "This command requires a dynamic body.",
      targetBody.id,
    );
  }

  if (
    payload.kind === "editBody" &&
    payload.changes.shape !== undefined &&
    payload.changes.shape.kind !== targetBody.shape.kind
  ) {
    return failure(
      "INVALID_BODY_KIND",
      "payload.changes.shape",
      "The shape must match the body's kind.",
      targetBody.id,
    );
  }

  if (payload.kind === "editBody" && payload.changes.attractingMassKilograms !== undefined && (targetBody.kind !== "static" || targetBody.shape.kind !== "circle")) {
    return failure("INVALID_BODY_KIND", "payload.changes.attractingMassKilograms", "Only a fixed circle can have an attracting mass.", targetBody.id);
  }

  if (payload.kind === "editBody" && payload.changes.mirrored !== undefined && targetBody.shape.kind === "track") {
    return failure("INVALID_BODY_KIND", "payload.changes.mirrored", "Only a ball or box can have a mirror surface.", targetBody.id);
  }

  if (
    payload.kind === "setForceInteraction" &&
    payload.maximumForceNewtons === undefined &&
    !defaultForceUsable
  ) {
    return failure(
      "OUT_OF_RANGE",
      "payload.maximumForceNewtons",
      "The scene-scale default is not positive and finite; supply an explicit force limit.",
      bodyId,
    );
  }

  return undefined;
}

function applyBodyCommand(
  command: Command,
  world: WorldState,
  changes: AppliedChanges,
): void {
  const payload = command.payload;

  if (payload.kind !== "editBody" && payload.kind !== "launchBody") {
    return;
  }

  const body = world.bodies.find(
    (candidate) => candidate.id === payload.bodyId,
  );

  if (body === undefined) {
    return;
  }

  if (payload.kind === "launchBody") {
    body.pose.positionMeters = { ...payload.positionMeters };
    body.velocity = {
      linearMetersPerSecond: { ...payload.velocity.linearMetersPerSecond },
      angularRadiansPerSecond: payload.velocity.angularRadiansPerSecond,
    };
    // An explicit launch starts a new measurement interval.
    if (body.kind === "dynamic") {
      body.flight = {
        launchTick: command.targetTick,
        launchPositionXMeters: payload.positionMeters.x,
        firstContactTimeSeconds: undefined,
      };
      if (body.path !== undefined) {
        body.path = startPath(payload.positionMeters);
      }
    }
    changes.placed.add(body.id);
    return;
  }

  if (payload.changes.massKilograms !== undefined && body.kind === "dynamic") {
    body.massKilograms = payload.changes.massKilograms;
  }

  if (payload.changes.momentOfInertiaKilogramMetersSquared !== undefined && body.kind === "dynamic") {
    body.declaredMomentOfInertiaKilogramMetersSquared = payload.changes.momentOfInertiaKilogramMetersSquared;
  }

  if (payload.changes.chargeCoulombs !== undefined) {
    body.chargeCoulombs = payload.changes.chargeCoulombs;
  }

  if (payload.changes.attractingMassKilograms !== undefined && body.kind === "static") {
    body.attractingMassKilograms = payload.changes.attractingMassKilograms;
  }

  if (payload.changes.mirrored !== undefined) {
    body.mirrored = payload.changes.mirrored || undefined;
  }

  if (payload.changes.material !== undefined) {
    body.material = { ...payload.changes.material };
  }

  if (payload.changes.pose !== undefined) {
    body.pose = {
      positionMeters: { ...payload.changes.pose.positionMeters },
      angleRadians: payload.changes.pose.angleRadians,
    };
    if (body.kind === "dynamic" && body.path !== undefined) {
      body.path = startPath(payload.changes.pose.positionMeters);
    }
    changes.placed.add(body.id);
  }

  if (payload.changes.velocity !== undefined) {
    body.velocity = {
      linearMetersPerSecond: {
        ...payload.changes.velocity.linearMetersPerSecond,
      },
      angularRadiansPerSecond: payload.changes.velocity.angularRadiansPerSecond,
    };
  }

  const shape = payload.changes.shape;

  if (shape !== undefined) {
    if (body.kind === "static") {
      body.shape = { ...shape };
    } else if (shape.kind !== "track") {
      body.shape = { ...shape };
    }
    changes.placed.add(body.id);
    changes.membership.add(body.id);
  }

  if (body.kind === "dynamic") {
    refreshInverses(body);
  }
}

// Let go of what this body holds, and of what those hold in turn.
function releaseHeldBy(world: WorldState, bodyId: string): void {
  for (const body of world.bodies) {
    if (body.kind === "dynamic" && body.heldById === bodyId) {
      body.heldById = undefined;
      releaseHeldBy(world, body.id);
    }
  }
}

// A held body comes loose when it is moved or launched, and when what holds it is moved, removed or no longer sticky.
function releaseAfter(payload: EditBodyCommand | LaunchBodyCommand | RemoveEntityCommand, bodyId: string, world: WorldState): void {
  const body = world.bodies.find((candidate) => candidate.id === bodyId);
  const moved = payload.kind !== "editBody" || payload.changes.pose !== undefined || payload.changes.velocity !== undefined || payload.changes.shape !== undefined;
  if (moved && body?.kind === "dynamic") {
    body.heldById = undefined;
  }
  if (moved || (body?.kind === "static" && body.material.sticky !== true)) {
    releaseHeldBy(world, bodyId);
  }
  for (const cluster of world.weldClusters) {
    if (!cluster.members.some((member) => world.bodies.some((candidate) => candidate.id === member.bodyId && cannotMove(candidate)))) {
      cluster.body.heldById = undefined;
    }
  }
}

export function defaultForceUsable(defaultMaximumForceNewtons: number): boolean {
  return (
    Number.isFinite(defaultMaximumForceNewtons) &&
    defaultMaximumForceNewtons > 0
  );
}

// Apply commands in order to a draft world; returns the removed IDs, or the first failure.
export function applyCommands(
  world: WorldState,
  commands: readonly Command[],
  defaultMaximumForceNewtons: number,
): EngineResult<ReadonlySet<string>> {
  const changes: AppliedChanges = {
    placed: new Set(),
    membership: new Set(),
    removed: new Set(),
    joined: new Set(),
  };

  for (const command of commands) {
    const referenceFailure = findReferenceFailure(
      command.payload,
      world,
      defaultForceUsable(defaultMaximumForceNewtons),
    );

    if (referenceFailure !== undefined) {
      return referenceFailure;
    }

    applyCommand(command, world, changes, defaultMaximumForceNewtons);
    if (isUnfelt(command.payload)) {
      continue;
    }

    // An edited, launched or removed body starts its contacts fresh.
    const payload = command.payload;
    // An edited launched or removed body also leaves its weld group
    if (payload.kind === "editBody" || payload.kind === "launchBody") {
      releasePoints(world.bodies, payload.bodyId);
      world.warmStarts = withoutPushesOn(world.warmStarts, payload.bodyId);
      world.weldClusters = breakWeldsWith(world.weldClusters, payload.bodyId);
      releaseAfter(payload, payload.bodyId, world);
      world.joints = restartJointsWith(world.joints, world.bodies, payload.bodyId);
    } else if (payload.kind === "removeEntity") {
      releasePoints(world.bodies, payload.entityId);
      world.warmStarts = withoutPushesOn(world.warmStarts, payload.entityId);
      world.weldClusters = breakWeldsWith(
        world.weldClusters,
        payload.entityId,
      );
      releaseAfter(payload, payload.entityId, world);
      world.joints = restartJointsWith(world.joints, world.bodies, payload.entityId);
    }
  }

  if (changes.placed.size > 0) {
    const placementFailure = validateBodyPlacements(
      world.bodies.map(describeBody), //reads public scene bodies
      changes.placed,
    );

    if (placementFailure !== undefined) {
      return placementFailure;
    }
  }

  if (changes.joined.size > 0) {
    settleNewJoints(world.joints, world.bodies, world.weldClusters, changes.joined);
  }

  if (changes.membership.size > 0) {
    noteTargetsInside(world.bodies, world.targets, changes.membership);
  }

  return { ok: true, value: changes.removed };
}

function applyCommand(
  command: Command,
  world: WorldState,
  changes: AppliedChanges,
  defaultMaximumForceNewtons: number,
): void {
  const payload = command.payload;

  switch (payload.kind) {
    case "setForceInteraction":
      world.interactions.set(payload.interactionId, {
        ...payload,
        maximumForceNewtons:
          payload.maximumForceNewtons ?? defaultMaximumForceNewtons,
      });
      return;

    case "endForceInteraction":
      world.interactions.delete(payload.interactionId);
      return;

    case "setEnvironment":
      world.environment = copyEnvironment(payload.environment);
      return;

    case "setRegions":
      world.regions = payload.regions;
      return;

    case "setDrives":
      world.sinusoidalForces = [...payload.drives];
      return;

    case "setOptics":
      world.optics = payload.optics;
      return;

    case "setTexts":
      world.texts = payload.texts;
      return;

    case "addEntity": {
      const entity = payload.entity;

      if (entity.kind === "target") {
        world.targets.push(copyTarget(entity));
      } else {
        world.bodies.push(createMutableBody(entity, command.targetTick));
        changes.placed.add(entity.id);
      }

      changes.membership.add(entity.id);
      return;
    }

    case "addJoint":
      world.joints.push(...createJointStates([payload.joint], world.bodies));
      jointBodyIds(payload.joint).forEach((id) => changes.joined.add(id));
      changes.removed.delete(payload.joint.id);
      return;

    case "removeEntity": {
      const id = payload.entityId;
      world.joints = world.joints.filter((state) => state.joint.id !== id);
      world.bodies = world.bodies.filter((body) => body.id !== id);
      world.targets = world.targets.filter((target) => target.id !== id);
      // a light that waited for a removed target is an ordinary light again
      if (world.optics.some((element) => element.kind === "light" && element.turnsOnAt === id)) {
        world.optics = world.optics.map((element) => {
          if (element.kind !== "light" || element.turnsOnAt !== id) return element;
          const light: typeof element & { turnsOnAt?: string } = { ...element };
          delete light.turnsOnAt;
          return light;
        });
      }
      // a removed body takes its scheduled pushes with it
      world.sinusoidalForces = world.sinusoidalForces.filter(
        (force) => force.bodyId !== id,
      );

      for (const [interactionId, interaction] of world.interactions) {
        if (interaction.bodyId === id) {
          world.interactions.delete(interactionId);
        }
      }

      changes.membership.add(id);
      changes.removed.add(id);
      return;
    }

    case "editTarget": {
      const index = world.targets.findIndex(
        (target) => target.id === payload.targetId,
      );
      const current = world.targets[index];

      if (current === undefined) {
        return;
      }

      world.targets[index] = copyTarget({
        ...current,
        pose: payload.changes.pose ?? current.pose,
        shape: payload.changes.shape ?? current.shape,
      });
      changes.membership.add(current.id);
      return;
    }

    default:
      applyBodyCommand(command, world, changes);
  }
}
