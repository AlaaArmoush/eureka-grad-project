// Builds the snapshot the app reads after a tick: positions, velocities, readouts, events, contacts, welds, rope
// tensions and energy totals. Every value is checked to be finite first, so a tick that would show a broken
// number is refused instead of reaching the screen. The snapshot itself is built only when someone asks for it,
// and the internal records are copied so the app can never change engine state through what it reads.
import type { CollisionEnergyLosses, EnergyLedger, ProjectileReadout, Snapshot, SnapshotBody, SnapshotEvent, ContactObservation, WeldClusterObservation, WeldObservation } from "@eureka/contracts";
import type { MutableBodyState, MutableDynamicBody } from "./body-state.js";
import { failure, type EngineFailure } from "./diagnostics.js";
import { observeRods, observeRopes, type JointState, type WeldCluster } from "./constraints.js";

// A new name whenever results can change: a restart state is accepted only from the same build.
export const ENGINE_BUILD = "fields-v6";

// What a snapshot is read from: the world after a tick, and what the run recorded and added up.
export interface SnapshotSource {
  readonly bodies: readonly MutableBodyState[];
  readonly bodyOrder: readonly number[]; // places in that list, sorted by name
  readonly events: readonly SnapshotEvent[];
  readonly contacts: readonly ContactObservation[];
  readonly tick: number;
  readonly fixedTimeStepSeconds: number;
  readonly userInteractionWorkJoules: number;
  readonly collisionEnergyLosses: CollisionEnergyLosses;
  readonly welds: readonly WeldObservation[];
  readonly weldClusters: readonly WeldCluster[];
  readonly sinusoidalForceWorkJoules: number;
  readonly joints: readonly JointState[];
  readonly fieldWorkJoules: number;
}

// The flight time of a body and how far it got sideways; the timer holds at first contact while positions stay current.
function readFlight({ flight, pose }: MutableDynamicBody, simulationTimeSeconds: number, fixedTimeStepSeconds: number) {
  return {
    flightTimeSeconds: (flight.firstContactTimeSeconds ?? simulationTimeSeconds) - flight.launchTick * fixedTimeStepSeconds,
    horizontalDisplacementMeters: pose.positionMeters.x - flight.launchPositionXMeters,
  };
}

// The first value that a snapshot of this tick could not show.
export function findSnapshotFailure(source: SnapshotSource): EngineFailure | undefined {
  const { bodies, tick, fixedTimeStepSeconds, userInteractionWorkJoules, collisionEnergyLosses, sinusoidalForceWorkJoules, joints, fieldWorkJoules } = source;
  const simulationTimeSeconds = tick * fixedTimeStepSeconds;

  // Reject an unrepresentable public time before accepting the proposed tick.
  if (!Number.isFinite(simulationTimeSeconds)) {
    return failure(
      "NONFINITE_STATE",
      "simulationTimeSeconds",
      `Tick ${tick} would expose a nonfinite simulation time.`,
    );
  }

  if (!Number.isFinite(userInteractionWorkJoules)) {
    return failure(
      "NONFINITE_STATE",
      "userInteractionWorkJoules",
      `Tick ${tick} would expose nonfinite interaction work.`,
    );
  }

  if (!Number.isFinite(sinusoidalForceWorkJoules)) {
    return failure(
      "NONFINITE_STATE",
      "sinusoidalForceWorkJoules",
      `Tick ${tick} would expose nonfinite scheduled force work.`,
    );
  }

  if (!Number.isFinite(fieldWorkJoules)) {
    return failure("NONFINITE_STATE", "fieldWorkJoules", `Tick ${tick} would expose nonfinite work by electric regions.`);
  }

  if (!Object.values(collisionEnergyLosses).every(Number.isFinite)) {
    return failure(
      "NONFINITE_STATE",
      "collisionEnergyLosses",
      `Tick ${tick} would expose a nonfinite collision energy loss.`,
    );
  }

  if (joints.some((state) => state.kind === "rope" && !Number.isFinite(state.tensionANewtons + state.tensionBNewtons))) {
    return failure("NONFINITE_STATE", "ropes", `Tick ${tick} would expose a nonfinite rope tension.`);
  }
  if (joints.some((state) => state.kind === "rod" && !Number.isFinite(state.tensionNewtons))) {
    return failure("NONFINITE_STATE", "rods", `Tick ${tick} would expose a nonfinite rod tension.`);
  }

  for (const body of bodies) {
    const position = body.pose.positionMeters;
    const velocity = body.velocity.linearMetersPerSecond;

    // Contact response and all other updates must leave public body values finite.
    if (
      !Number.isFinite(position.x) ||
      !Number.isFinite(position.y) ||
      !Number.isFinite(body.pose.angleRadians) ||
      !Number.isFinite(velocity.x) ||
      !Number.isFinite(velocity.y) ||
      !Number.isFinite(body.velocity.angularRadiansPerSecond)
    ) {
      return failure(
        "NONFINITE_STATE",
        "bodies",
        `Tick ${tick} would expose nonfinite state for body "${body.id}".`,
        body.id,
      );
    }

    // Finite positions can still produce an overflowing displacement.
    if (body.kind === "dynamic") {
      const { flightTimeSeconds, horizontalDisplacementMeters } = readFlight(body, simulationTimeSeconds, fixedTimeStepSeconds);
      if (!Number.isFinite(flightTimeSeconds) || !Number.isFinite(horizontalDisplacementMeters)) {
        return failure("NONFINITE_STATE", "projectileReadouts", `Tick ${tick} would expose a nonfinite readout for body "${body.id}".`, body.id);
      }
    }
  }
  return undefined;
}

// Build the public snapshot of values findSnapshotFailure let through, without exposing internal records.
export function makeSnapshot(source: SnapshotSource, energy: EnergyLedger): Snapshot {
  const { bodies, bodyOrder, tick, fixedTimeStepSeconds, userInteractionWorkJoules, collisionEnergyLosses, sinusoidalForceWorkJoules, joints, fieldWorkJoules } = source;
  const simulationTimeSeconds = tick * fixedTimeStepSeconds;
  const snapshotBodies: SnapshotBody[] = [];
  const projectileReadouts: ProjectileReadout[] = [];
  for (const index of bodyOrder) {
    const body = bodies[index]!;
    const { positionMeters: position, angleRadians } = body.pose;
    const { linearMetersPerSecond: velocity, angularRadiansPerSecond } = body.velocity;
    snapshotBodies.push({ id: body.id, pose: { positionMeters: { x: position.x, y: position.y }, angleRadians }, velocity: { linearMetersPerSecond: { x: velocity.x, y: velocity.y }, angularRadiansPerSecond } });
    if (body.kind === "dynamic") {
      projectileReadouts.push({ bodyId: body.id, ...readFlight(body, simulationTimeSeconds, fixedTimeStepSeconds), heightMeters: position.y });
    }
  }

  return {
    contractVersion: 1,
    engineVersion: "0.0.0",
    engineBuild: ENGINE_BUILD,
    tick,
    simulationTimeSeconds,
    bodies: snapshotBodies,
    projectileReadouts,
    userInteractionWorkJoules,
    events: [...source.events],
    contacts: [...source.contacts],
    collisionEnergyLosses: { ...collisionEnergyLosses },
    sinusoidalForceWorkJoules,
    fieldWorkJoules,
    welds: [...source.welds],
    // only the group ID and original body IDs are public
    weldClusters: [...source.weldClusters]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map((cluster): WeldClusterObservation => ({ id: cluster.id, bodyIds: cluster.members.map((member) => member.bodyId) })),
    diagnostics: [],
    ropes: observeRopes(joints),
    rods: observeRods(joints),
    // Finite bodies can still have energies beyond the number range; then the ledger is unavailable, not the tick.
    ...(Object.values(energy).every(Number.isFinite) ? { energy } : {}),
  };
}
