// The energy ledger: where a world's energy is (moving, in height, in springs) and where it went. Losses and the
// energy edits add are totals the engine carries tick to tick; this module measures the stored energy of a world
// and closes the books into a residual, which is numerical error and is never forced to zero.
import type { CollisionEnergyLosses, EnergyLedger } from "@eureka/contracts";
import { separationMeters, type MutableBodyState } from "./body-state.js";
import { springStiffnessScale, withGroupViews } from "./constraints.js";
import { centralEnergy, electricStrength, gravityStrength } from "./fields.js";
import { kineticEnergy } from "./solver.js";
import type { WorldState } from "./world.js";

// Losses the ticks add up, beside the collision losses, and the work electric regions put in.
export interface EnergyLosses {
  readonly dragLossJoules: number;
  readonly springDampingLossJoules: number;
  readonly ropeLossJoules: number;
  readonly fieldWorkJoules: number;
}

// Totals since the run began or was reset, carried by the engine and committed only with a successful tick.
export interface EnergyTotals extends EnergyLosses {
  // Energy after minus before the commands of each tick, summed.
  readonly editedEnergyJoules: number;
  // The world's stored energy when the run began; commands due at tick 0 count as edits.
  readonly startingJoules: number;
}

export function startingTotals(world: WorldState, finestSubstepSeconds: number): EnergyTotals {
  return { dragLossJoules: 0, springDampingLossJoules: 0, ropeLossJoules: 0, fieldWorkJoules: 0, editedEnergyJoules: 0, startingJoules: storedEnergyJoules(world, finestSubstepSeconds) };
}

// Σ −m g·r over moving bodies, r from the origin to each centre, and Σ −GMm/r over planets.
function gravitationalEnergy(world: WorldState): number {
  const gravity = world.environment.gravityMetersPerSecondSquared;
  let total = 0;
  for (const body of world.bodies) {
    if (body.kind === "dynamic") {
      const position = body.pose.positionMeters;
      total -= body.massKilograms * (gravity.x * position.x + gravity.y * position.y);
    }
  }
  for (const planet of world.bodies) {
    if (planet.kind === "static" && planet.attractingMassKilograms !== undefined) {
      total += pairEnergy(planet, world.bodies, gravityStrength);
    }
  }
  return total;
}

function pairEnergy(body: MutableBodyState, others: readonly MutableBodyState[], strengthOf: typeof electricStrength): number {
  let total = 0;
  for (const other of others) {
    const strength = strengthOf(body, other);
    if (strength !== 0) {
      total += centralEnergy(strength, separationMeters(other, body));
    }
  }
  return total;
}

// Σ ke·qi·qj/r over pairs of charged bodies, each pair once.
function electricEnergy(world: WorldState): number {
  const charged = world.bodies.filter((body) => body.chargeCoulombs !== undefined && body.chargeCoulombs !== 0);
  return charged.reduce((total, body, index) => total + pairEnergy(body, charged.slice(index + 1), electricStrength), 0);
}

// Σ ½k(d − L0)² over springs, d the distance between the two centres, with the stiffness the run actually uses: a
// spring too stiff for even the finest substep is run softer (see springStiffnessScale).
function springEnergy(world: WorldState, finestSubstepSeconds: number): number {
  if (!world.joints.some((state) => state.kind === "spring")) {
    return 0;
  }
  const positionOf = (id: string) => world.bodies.find((body) => body.id === id)?.pose.positionMeters;
  const scale = springStiffnessScale(world.joints.flatMap((state) => (state.kind === "spring" ? [state.joint] : [])), withGroupViews(world.bodies, world.weldClusters), finestSubstepSeconds);
  let total = 0;
  for (const state of world.joints) {
    if (state.kind !== "spring") {
      continue;
    }
    const a = positionOf(state.joint.bodyAId);
    const b = positionOf(state.joint.bodyBId);
    if (a !== undefined && b !== undefined) {
      total += 0.5 * scale * state.joint.stiffnessNewtonsPerMeter * (Math.hypot(b.x - a.x, b.y - a.y) - state.joint.restLengthMeters) ** 2;
    }
  }
  return total;
}

// K + Ug + Us + Ue of a world. Welded bodies count through their members, whose velocities follow the group.
export function storedEnergyJoules(world: WorldState, finestSubstepSeconds: number): number {
  return kineticEnergy(world.bodies) + gravitationalEnergy(world) + springEnergy(world, finestSubstepSeconds) + electricEnergy(world);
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
  const electricPotentialJoules = electricEnergy(world);
  const lostJoules = collisionEnergyLosses.restitutionLossJoules + collisionEnergyLosses.frictionLossJoules + collisionEnergyLosses.weldLossJoules + totals.dragLossJoules + totals.springDampingLossJoules + totals.ropeLossJoules;
  return {
    kineticJoules,
    gravitationalPotentialJoules,
    springPotentialJoules,
    electricPotentialJoules,
    dragLossJoules: totals.dragLossJoules,
    springDampingLossJoules: totals.springDampingLossJoules,
    ropeLossJoules: totals.ropeLossJoules,
    editedEnergyJoules: totals.editedEnergyJoules,
    residualJoules: kineticJoules + gravitationalPotentialJoules + springPotentialJoules + electricPotentialJoules + lostJoules - totals.startingJoules - workJoules - totals.fieldWorkJoules - totals.editedEnergyJoules,
  };
}
