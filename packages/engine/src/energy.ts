// The energy ledger: where a world's energy is (moving, in height, in springs) and where it went. Losses and the
// energy edits add are totals the engine carries tick to tick; this module measures the stored energy of a world
// and closes the books into a residual, which is numerical error and is never forced to zero.
import type { CollisionEnergyLosses, EnergyLedger } from "@eureka/contracts";
import { springStiffnessScale, withGroupViews } from "./constraints.js";
import { kineticEnergy } from "./solver.js";
import type { WorldState } from "./world.js";

// Losses the ticks add up, beside the collision losses.
export interface EnergyLosses {
  readonly dragLossJoules: number;
  readonly springDampingLossJoules: number;
  readonly ropeLossJoules: number;
}

// Totals since the run began or was reset, carried by the engine and committed only with a successful tick.
export interface EnergyTotals extends EnergyLosses {
  // Energy after minus before the commands of each tick, summed.
  readonly editedEnergyJoules: number;
  // The world's stored energy when the run began; commands due at tick 0 count as edits.
  readonly startingJoules: number;
}

export function startingTotals(world: WorldState, finestSubstepSeconds: number): EnergyTotals {
  return { dragLossJoules: 0, springDampingLossJoules: 0, ropeLossJoules: 0, editedEnergyJoules: 0, startingJoules: storedEnergyJoules(world, finestSubstepSeconds) };
}

// Σ −m g·r over moving bodies, r from the origin to each centre.
function gravitationalEnergy(world: WorldState): number {
  const gravity = world.environment.gravityMetersPerSecondSquared;
  let total = 0;
  for (const body of world.bodies) {
    if (body.kind === "dynamic") {
      const position = body.pose.positionMeters;
      total -= body.massKilograms * (gravity.x * position.x + gravity.y * position.y);
    }
  }
  return total;
}

// Σ ½k(d − L0)² over springs, d the distance between the two centres, with the stiffness the run actually uses: a
// spring too stiff for even the finest substep is run softer (see springStiffnessScale).
function springEnergy(world: WorldState, finestSubstepSeconds: number): number {
  const positions = new Map(world.bodies.map((body) => [body.id, body.pose.positionMeters]));
  const scale = springStiffnessScale(world.joints.flatMap((state) => (state.kind === "spring" ? [state.joint] : [])), withGroupViews(world.bodies, world.weldClusters), finestSubstepSeconds);
  let total = 0;
  for (const state of world.joints) {
    if (state.kind !== "spring") {
      continue;
    }
    const a = positions.get(state.joint.bodyAId);
    const b = positions.get(state.joint.bodyBId);
    if (a !== undefined && b !== undefined) {
      total += 0.5 * scale * state.joint.stiffnessNewtonsPerMeter * (Math.hypot(b.x - a.x, b.y - a.y) - state.joint.restLengthMeters) ** 2;
    }
  }
  return total;
}

// K + Ug + Us of a world. Welded bodies count through their members, whose velocities follow the group.
export function storedEnergyJoules(world: WorldState, finestSubstepSeconds: number): number {
  return kineticEnergy(world.bodies) + gravitationalEnergy(world) + springEnergy(world, finestSubstepSeconds);
}

export function makeEnergyLedger(
  world: WorldState,
  totals: EnergyTotals,
  collisionEnergyLosses: CollisionEnergyLosses,
  workJoules: number,
  finestSubstepSeconds: number,
): EnergyLedger {
  const kineticJoules = kineticEnergy(world.bodies);
  const gravitationalPotentialJoules = gravitationalEnergy(world);
  const springPotentialJoules = springEnergy(world, finestSubstepSeconds);
  const lostJoules = collisionEnergyLosses.restitutionLossJoules + collisionEnergyLosses.frictionLossJoules + collisionEnergyLosses.weldLossJoules + totals.dragLossJoules + totals.springDampingLossJoules + totals.ropeLossJoules;
  return {
    kineticJoules,
    gravitationalPotentialJoules,
    springPotentialJoules,
    dragLossJoules: totals.dragLossJoules,
    springDampingLossJoules: totals.springDampingLossJoules,
    ropeLossJoules: totals.ropeLossJoules,
    editedEnergyJoules: totals.editedEnergyJoules,
    residualJoules: kineticJoules + gravitationalPotentialJoules + springPotentialJoules + lostJoules - totals.startingJoules - workJoules - totals.editedEnergyJoules,
  };
}
