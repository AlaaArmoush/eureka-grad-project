// Builds the snapshot the app reads after a tick: positions, velocities, readouts, events, contacts, welds, rope
// tensions and energy totals. Every value is checked to be finite first, so a tick that would show a broken
// number is refused instead of reaching the screen, and the internal records are copied so the app can never
// change engine state through what it reads.
import type { CollisionEnergyLosses, EnergyLedger, ProjectileReadout, Snapshot, SnapshotBody, SnapshotEvent, ContactObservation, WeldClusterObservation, WeldObservation } from "@eureka/contracts";
import type { MutableBodyState } from "./body-state.js";
import { failure, type EngineResult } from "./diagnostics.js";
import { observeRods, observeRopes, type JointState, type WeldCluster } from "./constraints.js";

// A new name whenever results can change: a restart state is accepted only from the same build.
export const ENGINE_BUILD = "fields-v2";

// Build a finite public snapshot without exposing internal body or flight records.
export function makeSnapshot(
  bodies: readonly MutableBodyState[],
  events: readonly SnapshotEvent[],
  contacts: readonly ContactObservation[],
  tick: number,
  fixedTimeStepSeconds: number,
  userInteractionWorkJoules: number,
  collisionEnergyLosses: CollisionEnergyLosses,
  welds: readonly WeldObservation[],
  weldClusters: readonly WeldCluster[],
  sinusoidalForceWorkJoules: number,
  joints: readonly JointState[],
  energy: EnergyLedger,
  fieldWorkJoules: number,
): EngineResult<Snapshot> {
  const simulationTimeSeconds = tick * fixedTimeStepSeconds;
  const snapshotBodies: SnapshotBody[] = [];
  const projectileReadouts: ProjectileReadout[] = [];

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

  const ropes = observeRopes(joints);
  if (!ropes.every((rope) => Number.isFinite(rope.tensionANewtons) && Number.isFinite(rope.tensionBNewtons))) {
    return failure("NONFINITE_STATE", "ropes", `Tick ${tick} would expose a nonfinite rope tension.`);
  }

  const rods = observeRods(joints);
  if (!rods.every((rod) => Number.isFinite(rod.tensionNewtons))) {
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

    snapshotBodies.push({
      id: body.id,
      pose: {
        positionMeters: { ...position },
        angleRadians: body.pose.angleRadians,
      },
      velocity: {
        linearMetersPerSecond: { ...velocity },
        angularRadiansPerSecond: body.velocity.angularRadiansPerSecond,
      },
    });

    if (body.kind === "static") {
      continue;
    }

    // Hold the flight timer at first contact while position readouts remain current.
    let flightEndTimeSeconds = simulationTimeSeconds;

    if (body.flight.firstContactTimeSeconds !== undefined) {
      flightEndTimeSeconds = body.flight.firstContactTimeSeconds;
    }

    const flightTimeSeconds =
      flightEndTimeSeconds - body.flight.launchTick * fixedTimeStepSeconds;
    const horizontalDisplacementMeters =
      position.x - body.flight.launchPositionXMeters;

    // Finite positions can still produce an overflowing displacement.
    if (
      !Number.isFinite(flightTimeSeconds) ||
      !Number.isFinite(horizontalDisplacementMeters)
    ) {
      return failure(
        "NONFINITE_STATE",
        "projectileReadouts",
        `Tick ${tick} would expose a nonfinite readout for body "${body.id}".`,
        body.id,
      );
    }

    projectileReadouts.push({
      bodyId: body.id,
      flightTimeSeconds,
      horizontalDisplacementMeters,
      heightMeters: position.y,
    });
  }

  // Publish entity collections in stable ID order.
  snapshotBodies.sort((left, right) => left.id.localeCompare(right.id));
  projectileReadouts.sort((left, right) =>
    left.bodyId.localeCompare(right.bodyId),
  );

  return {
    ok: true,
    value: {
      contractVersion: 1,
      engineVersion: "0.0.0",
      engineBuild: ENGINE_BUILD,
      tick,
      simulationTimeSeconds,
      bodies: snapshotBodies,
      projectileReadouts,
      userInteractionWorkJoules,
      events: [...events],
      contacts: [...contacts],
      collisionEnergyLosses: { ...collisionEnergyLosses },
      sinusoidalForceWorkJoules,
      fieldWorkJoules,
      welds: [...welds],
      // only the group ID and original body IDs are public
      weldClusters: [...weldClusters]
        .sort((left, right) => left.id.localeCompare(right.id))
        .map(
          (cluster): WeldClusterObservation => ({
            id: cluster.id,
            bodyIds: cluster.members.map((member) => member.bodyId),
          }),
        ),
      diagnostics: [],
      ropes,
      rods,
      // Finite bodies can still have energies beyond the number range; then the ledger is unavailable, not the tick.
      ...(Object.values(energy).every(Number.isFinite) ? { energy } : {}),
    },
  };
}
