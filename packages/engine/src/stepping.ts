// Runs the physics for one tick on a draft copy of the world. The tick is cut into substeps; in each, every body
// is planned to fly freely, the world is moved forward to the earliest hit (found by hits.ts), that hit is
// handled, and the rest of the substep is replanned, so fast balls never pass through anything. Scheduled pushes
// and springs land here, and at the substep end contact-solve.ts settles contacts, welds and joints. It never commits:
// engine.ts decides whether the draft becomes the real state.
import type { CollisionEnergyLosses, ContactObservation, SnapshotEvent, SpringJoint, Vector2, WeldObservation } from "@eureka/contracts";
import { cannotMove, startSubstep, type MutableBodyState, type MutableDynamicBody } from "./body-state.js";
import type { EnergyLosses } from "./energy.js";
import { aimJoints, applySprings, isKind, isPinnedOffCentre, MAXIMUM_SPRING_PHASE_PER_SUBSTEP, springStiffnessScale, dragGroupMotion, groupInteractions, maximumSpringRate, memberPosition, noteSlackPieces, placeWeldMembers, weldedBodyIds, type LinkedJoint, type RodState, type RopeState, type WeldCluster } from "./constraints.js";
import { failure, type EngineFailure, type EngineResult } from "./diagnostics.js";
import { integrateSmoothMotion, momentOfInertia, sinusoidalImpulse, type ForceInteraction, type SmoothMotionStepResult } from "./mechanics.js";
import { EVENT_TIME_TOLERANCE_SECONDS, type StepSettings, type SavedPush, type TickContext, type SelectedStaticContact, bodyPairKey, electricPullOn, fieldPullOn, gravityOn, pullOn, refreshGroupViews, restingSpeed, type BodyForces, type BodyMotionPlan } from "./tick-context.js";
import { isNearTarget, recordTargetEntries, updateTargetMembership } from "./targets.js";
import { aimAtArcs, aimPressedPairs, applyStaticContact, maintainHandledSupports, noteHandledSurface, type PlannedBody, findEarliestWorldEvent, startNearbyBalls } from "./hits.js";
import { solveAndRecordContacts, findTouchingCirclePairs, findBoxContacts, contactsBetween, findWeldedContacts } from "./contact-solve.js";
import { applyImpulseToBody, kineticEnergy, type SolverContact } from "./solver.js";
import { contactToleranceMeters } from "./geometry.js";
import { areTouching, measureNeighbours, neighboursOf, reachMeters, type Neighbours } from "./neighbours.js";
import { awakeBodies, awakeJoints, findSleepers, returnGroups, sleepLinks, takeSleepingGroups, wakeSleepersNear } from "./sleeping.js";
import { boxFlightSeconds, type FlyingBox } from "./box-sweep.js";
import { finishFieldPushes, MAXIMUM_FIELD_PHASE_PER_SUBSTEP, startFieldPushes, turnGroups } from "./field-pushes.js";
import { advancePoints } from "./points.js";
import { MAXIMUM_TURN_PER_STEP, noteRegionForces, pushSupported, regionPushOn, regionPushOnGroup, startRegionPushes } from "./region-pushes.js";
import { layOutScene, type WorldState } from "./world.js";

// A crowd or a body at rest that has taken this many hits in a substep has the rest of it settled together.
const MAXIMUM_EVENT_ADVANCES_PER_SUBSTEP = 8;
// Only a body that goes on taking hits with no time passing between them is stopped, however fast it flies.
const MAXIMUM_STALLED_EVENTS_PER_SUBSTEP = 64;
// Hits closer in time than this count as having no time between them.
const STALLED_EVENT_SECONDS = 1e-9;
// Most pieces a substep is cut into for a fast box; the rest of it then runs at once.
const MAXIMUM_PIECES_PER_SUBSTEP = 20000;

// The error of a strongly damped creep is about (c·h/m)²/12, kept within 0.5%.
const MAXIMUM_SPRING_DECAY_PER_SUBSTEP = Math.sqrt(12 * 0.005);

// What the run has added up before this tick.
export interface RunningTotals {
  readonly userInteractionWorkJoules: number;
  readonly sinusoidalForceWorkJoules: number;
  readonly collisionEnergyLosses: CollisionEnergyLosses;
  readonly energyLosses: EnergyLosses;
}

interface TickObservations {
  readonly events: SnapshotEvent[];
  readonly contacts: ContactObservation[];
  readonly userInteractionWorkJoules: number;
  readonly warmStarts: readonly SavedPush[];
  readonly collisionEnergyLosses: CollisionEnergyLosses;
  readonly welds: WeldObservation[];
  readonly sinusoidalForceWorkJoules: number; // running total after this tick
  readonly energyLosses: EnergyLosses; // running totals after this tick
  readonly pulledBodyIds: ReadonlySet<string>; // bodies a charge, planet or region acted on
}

const NO_VECTOR: Vector2 = { x: 0, y: 0 };
const NO_INTERACTIONS: readonly ForceInteraction[] = [];
const NOBODY: ReadonlySet<string> = new Set();
const HELD_FORCES: BodyForces = { interactions: NO_INTERACTIONS, gravityAfterDrift: true, gravityMetersPerSecondSquared: NO_VECTOR, gravityPull: 0, region: undefined, maximumInteractionAcceleration: 0, interactionDampingRate: 0 };

const NO_PRESSED_PAIRS: TickContext["pressedPairs"] = new Map();

// Translate a draft body's fields into the existing smooth-motion solver input.
function smoothMotion(
  body: MutableDynamicBody,
  timeStepSeconds: number,
  settings: StepSettings,
  forces: BodyForces,
) {
  return integrateSmoothMotion({
    positionMeters: body.pose.positionMeters,
    velocityMetersPerSecond: body.velocity.linearMetersPerSecond,
    massKilograms: body.massKilograms,
    gravityMetersPerSecondSquared: forces.gravityAfterDrift ? NO_VECTOR : forces.gravityMetersPerSecondSquared,
    linearDragKilogramsPerSecond: settings.linearDragKilogramsPerSecond,
    timeStepSeconds,
    angleRadians: body.pose.angleRadians,
    angularRadiansPerSecond: body.velocity.angularRadiansPerSecond,
    momentOfInertiaKilogramMetersSquared: momentOfInertia(body.massKilograms, body.shape, body.declaredMomentOfInertiaKilogramMetersSquared),
    interactions: forces.interactions,
    region: forces.gravityAfterDrift ? undefined : forces.region,
  });
}

// Both a sweep preview and its accepted segment must have finite physical values.
function isFiniteMotion(
  motion: ReturnType<typeof integrateSmoothMotion>,
): boolean {
  return (
    Number.isFinite(motion.positionMeters.x) &&
    Number.isFinite(motion.positionMeters.y) &&
    Number.isFinite(motion.velocityMetersPerSecond.x) &&
    Number.isFinite(motion.velocityMetersPerSecond.y) &&
    Number.isFinite(motion.angleRadians) &&
    Number.isFinite(motion.angularRadiansPerSecond) &&
    Number.isFinite(motion.interactionForceNewtons.x) &&
    Number.isFinite(motion.interactionForceNewtons.y) &&
    Number.isFinite(motion.interactionTorqueNewtonMeters)
  );
}

// Pick out the force interactions acting on this body and the largest acceleration they can cause.
function collectBodyForces(
  body: MutableDynamicBody,
  seconds: number,
  context: TickContext,
): BodyForces {
  if (cannotMove(body)) {
    return HELD_FORCES;
  }

  const interactions = context.interactions.length === 0 ? NO_INTERACTIONS : context.interactions.filter((interaction) => interaction.bodyId === body.id);
  let maximumInteractionAcceleration = 0;
  let interactionDampingRate = 0;

  for (const interaction of interactions) {
    // a = F / m
    maximumInteractionAcceleration += interaction.maximumForceNewtons / body.massKilograms;
    interactionDampingRate += interaction.dampingKilogramsPerSecond / body.massKilograms;
  }

  const gravity = gravityOn(body, context);
  return {
    interactions,
    gravityAfterDrift: context.supportedBoxIds.has(body.id),
    gravityMetersPerSecondSquared: gravity,
    gravityPull: Math.hypot(gravity.x, gravity.y),
    region: regionPushOn(body, seconds, context),
    maximumInteractionAcceleration,
    interactionDampingRate,
  };
}

// The most speed the body can reach in the time left.
function maximumSpeed(body: MutableDynamicBody, forces: BodyForces, remainingTimeSeconds: number, settings: StepSettings): number {
  const velocity = body.velocity.linearMetersPerSecond;
  const initialSpeed = Math.hypot(velocity.x, velocity.y);

  // Speed now plus the most that gravity and user forces can add over the remaining time
  //  v_max = v_now + a_max × t
  let maximumSpeedMetersPerSecond =
    initialSpeed +
    (forces.gravityPull + forces.maximumInteractionAcceleration) *
      remainingTimeSeconds;

  if (
    forces.interactions.length > 0 &&
    settings.linearDragKilogramsPerSecond > 0 &&
    initialSpeed > 0 &&
    forces.interactionDampingRate > 0
  ) {
    const dragRate = settings.linearDragKilogramsPerSecond / body.massKilograms;
    maximumSpeedMetersPerSecond +=
      0.25 *
      remainingTimeSeconds ** 2 *
      dragRate *
      initialSpeed *
      forces.interactionDampingRate;
  }
  if (forces.region !== undefined) {
    // The end of a turning path swings by up to half its speed more, as the time it is given grows.
    const { acceleration, turn } = forces.region;
    maximumSpeedMetersPerSecond = (maximumSpeedMetersPerSecond + Math.hypot(acceleration.x, acceleration.y) * remainingTimeSeconds) * (1 + Math.min(0.5, 0.5 * Math.abs(turn.z) * remainingTimeSeconds));
  }
  return maximumSpeedMetersPerSecond;
}

// Build the free-flight path and speed limit that the contact sweeps need.
function planBodyMotion(body: MutableDynamicBody, forces: BodyForces, remainingTimeSeconds: number, context: TickContext): EngineResult<BodyMotionPlan> {
  const { tick, settings } = context;
  const maximumSpeedMetersPerSecond = maximumSpeed(body, forces, remainingTimeSeconds, settings);
  // Gravity alone moves the body: the sweeps can use a closed form.
  const constantAcceleration = forces.interactions.length > 0 || settings.linearDragKilogramsPerSecond > 0 || (forces.region !== undefined && !forces.gravityAfterDrift) ? undefined : forces.gravityAfterDrift ? NO_VECTOR : forces.gravityMetersPerSecondSquared;
  const fullMotion = constantAcceleration === undefined ? smoothMotion(body, remainingTimeSeconds, settings, forces) : undefined;
  const endIsFinite = constantAcceleration === undefined ? isFiniteMotion(fullMotion!) : endsFinite(body, constantAcceleration, remainingTimeSeconds);

  // Reject a bad force before passing its trajectory to swept geometry.
  if (!endIsFinite || !Number.isFinite(maximumSpeedMetersPerSecond)) {
    return failure("NONFINITE_STATE", "", `Advancing tick ${tick + 1} produced a nonfinite force or motion.`, body.id);
  }

  const positionAtTime = constantAcceleration === undefined
    ? (timeSeconds: number) => smoothMotion(body, timeSeconds, settings, forces).positionMeters
    : (timeSeconds: number) => {
      const halfSeconds = 0.5 * timeSeconds;
      const position = body.pose.positionMeters;
      const velocity = body.velocity.linearMetersPerSecond;
      return { x: position.x + (velocity.x + constantAcceleration.x * halfSeconds) * timeSeconds, y: position.y + (velocity.y + constantAcceleration.y * halfSeconds) * timeSeconds };
    };
  return { ok: true, value: { fullMotion, maximumSpeedMetersPerSecond, constantAcceleration, positionAtTime } };
}

// Whether a body that gravity alone moves ends its path at finite values: one that is not makes the whole sum so.
function endsFinite({ pose, velocity }: MutableDynamicBody, acceleration: Vector2, seconds: number): boolean {
  const halfSeconds = 0.5 * seconds;
  const middleX = velocity.linearMetersPerSecond.x + acceleration.x * halfSeconds;
  const middleY = velocity.linearMetersPerSecond.y + acceleration.y * halfSeconds;
  return Number.isFinite(
    (pose.positionMeters.x + middleX * seconds) + (pose.positionMeters.y + middleY * seconds) +
    (middleX + acceleration.x * halfSeconds) + (middleY + acceleration.y * halfSeconds) +
    (pose.angleRadians + velocity.angularRadiansPerSecond * seconds) + velocity.angularRadiansPerSecond,
  );
}

// The plan for the time left after a hit. Gravity alone keeps the same path formula, so only the top speed is new.
function replanBodyMotion(card: PlannedBody, remainingTimeSeconds: number, context: TickContext): EngineFailure | undefined {
  const { body, forces, plan } = card;
  if (plan.constantAcceleration !== undefined) {
    plan.maximumSpeedMetersPerSecond = maximumSpeed(body, forces, remainingTimeSeconds, context.settings);
    if (Number.isFinite(plan.maximumSpeedMetersPerSecond)) {
      return undefined;
    }
  }
  const replanned = planBodyMotion(body, forces, remainingTimeSeconds, context);
  if (!replanned.ok) {
    return replanned;
  }
  card.plan = replanned.value;
  return undefined;
}

// Move a body that gravity alone moves: half its push, the drift, the other half, as integrateSmoothMotion does it.
// Returns whether it ends at finite values.
function fallFreely({ pose, velocity }: MutableDynamicBody, acceleration: Vector2, seconds: number): boolean {
  const { positionMeters } = pose;
  const { linearMetersPerSecond, angularRadiansPerSecond: spin } = velocity;
  const halfSeconds = 0.5 * seconds;
  const middleX = linearMetersPerSecond.x + acceleration.x * halfSeconds;
  const middleY = linearMetersPerSecond.y + acceleration.y * halfSeconds;
  positionMeters.x += middleX * seconds;
  positionMeters.y += middleY * seconds;
  linearMetersPerSecond.x = middleX + acceleration.x * halfSeconds;
  linearMetersPerSecond.y = middleY + acceleration.y * halfSeconds;
  pose.angleRadians += spin * seconds;
  return Number.isFinite(positionMeters.x + positionMeters.y + linearMetersPerSecond.x + linearMetersPerSecond.y + pose.angleRadians + spin);
}

function followMotion({ pose, velocity }: MutableDynamicBody, motion: SmoothMotionStepResult): void {
  pose.positionMeters.x = motion.positionMeters.x;
  pose.positionMeters.y = motion.positionMeters.y;
  pose.angleRadians = motion.angleRadians;
  velocity.linearMetersPerSecond.x = motion.velocityMetersPerSecond.x;
  velocity.linearMetersPerSecond.y = motion.velocityMetersPerSecond.y;
  velocity.angularRadiansPerSecond = motion.angularRadiansPerSecond;
}

// Where a body's own path took it. If it is still there when the next hit is looked for, what the last look found it clear
// of it is still clear of.
function noteFlight(card: PlannedBody, isOnPath: boolean): void {
  const { pose: { positionMeters }, velocity: { linearMetersPerSecond } } = card.body;
  card.flownX = isOnPath ? positionMeters.x : NaN;
  card.flownY = positionMeters.y;
  card.flownVelocityX = linearMetersPerSecond.x;
  card.flownVelocityY = linearMetersPerSecond.y;
}

function isOffPath({ body: { pose: { positionMeters }, velocity: { linearMetersPerSecond } }, flownX, flownY, flownVelocityX, flownVelocityY }: PlannedBody): boolean {
  return positionMeters.x !== flownX || positionMeters.y !== flownY || linearMetersPerSecond.x !== flownVelocityX || linearMetersPerSecond.y !== flownVelocityY;
}

// Move one body forward by one segment (subset time between events) of the world loop, and apply its wall hit if it has one.
function advanceBodySegment(
  mover: PlannedBody,
  segmentStartTimeSeconds: number,
  segmentDurationSeconds: number,
  fullMotion: SmoothMotionStepResult | undefined, // its path to the substep end, when the segment goes that far
  staticContact: SelectedStaticContact | undefined,
  context: TickContext,
): EngineFailure | undefined {
  const { body, plan, forces: { interactions } } = mover;
  const { tick, settings } = context;

  //  Record targets the body enters during this segment; most balls are nowhere near one.
  const nearTarget = settings.targets.length > 0 && isNearTarget(body, plan.maximumSpeedMetersPerSecond * segmentDurationSeconds, settings.targets);
  if (nearTarget) {
    const { positionAtTime, maximumSpeedMetersPerSecond } = plan;
    recordTargetEntries(body, { segmentDurationSeconds, segmentStartTimeSeconds, positionAtTime, maximumSpeedMetersPerSecond }, staticContact, context);
  }

  //  Move the body: new position, velocity, angle and spin. Any failure discards this outer tick and all proposed events.
  const { x: previousX, y: previousY } = body.pose.positionMeters;
  const previousAngle = body.pose.angleRadians;
  const nextMotion = fullMotion ?? (plan.constantAcceleration === undefined ? smoothMotion(body, segmentDurationSeconds, settings, mover.forces) : undefined);
  let staysFinite: boolean;
  if (nextMotion === undefined) {
    staysFinite = fallFreely(body, plan.constantAcceleration!, segmentDurationSeconds);
  } else {
    staysFinite = isFiniteMotion(nextMotion);
    followMotion(body, nextMotion);
  }
  if (!staysFinite || !Number.isFinite((tick + 1) * settings.fixedTimeStepSeconds)) {
    return failure("NONFINITE_STATE", "", `Advancing tick ${tick + 1} produced a nonfinite value.`, body.id);
  }
  noteFlight(mover, nextMotion === undefined);

  //  This body's wall hit (Topic 1 bounce), or keep it from sinking into walls it already rests on.
  if (staticContact !== undefined) {
    applyStaticContact(mover, staticContact, segmentStartTimeSeconds, context);
    noteHandledSurface(mover, staticContact.place);
    mover.eventAdvanceCount += 1;
  } else if (mover.handledSurfaces.length > 0) {
    maintainHandledSupports(mover, segmentStartTimeSeconds + segmentDurationSeconds, context);
  }

  // Drag took this accepted motion's energy; previews and discarded plans never reach here.
  context.dragLossJoules += nextMotion?.dragLossJoules ?? 0;

  //  Work done by the user's drag force over the accepted movement (gravity and drag are not user work).
  if (interactions.length > 0 && nextMotion !== undefined) {
    const force = nextMotion.interactionForceNewtons;
    context.userInteractionWorkJoules +=
      force.x * (body.pose.positionMeters.x - previousX) +
      force.y * (body.pose.positionMeters.y - previousY) +
      nextMotion.interactionTorqueNewtonMeters * (body.pose.angleRadians - previousAngle);

    if (!Number.isFinite(context.userInteractionWorkJoules)) {
      return failure(
        "NONFINITE_STATE",
        "userInteractionWorkJoules",
        `Advancing tick ${tick + 1} produced nonfinite interaction work.`,
        body.id,
      );
    }
  }

  //  Remember which targets the body is inside now.
  if (nearTarget) {
    updateTargetMembership(body, settings.targets);
  }

  return undefined;
}

// Which of these moving bodies touch something outside the welded group they are in; a member touches if any of its group does.
function findTouching(ids: ReadonlySet<string>, neighbours: Neighbours, groupOf: ReadonlyMap<string, WeldCluster>): ReadonlySet<string> {
  const asked = groupOf.size === 0 ? ids : new Set([...ids].flatMap((id) => groupOf.get(id)?.members.map(({ bodyId }) => bodyId) ?? [id]));
  const touching = new Set<string>();
  const note = ({ id, kind }: MutableBodyState) => {
    if (kind === "static") {
      return;
    }
    const group = groupOf.size === 0 ? undefined : groupOf.get(id);
    if (group === undefined) {
      touching.add(id);
    } else {
      group.members.forEach(({ bodyId }) => touching.add(bodyId));
    }
  };
  for (const pair of neighbours.pairs) {
    const first = neighbours.bodies[pair.first]!;
    const second = neighbours.bodies[pair.second]!;
    const group = groupOf.size === 0 ? undefined : groupOf.get(first.id);
    if ((asked.has(first.id) || asked.has(second.id)) && (group === undefined || group !== groupOf.get(second.id)) && areTouching(neighbours, pair)) {
      note(first);
      note(second);
    }
  }
  return touching;
}

function groupsByMember(clusters: readonly WeldCluster[]): ReadonlyMap<string, WeldCluster> {
  return new Map(clusters.flatMap((cluster) => cluster.members.map((member) => [member.bodyId, cluster] as const)));
}

// The boxes and welded groups at rest on something: touching it and moving less than gravity adds in one substep.
// Gravity alone must not move them, or they creep before the contact can hold them. Everything in a touching group
// changes order together, so a stack never has some boxes feel gravity before the solve and others after it: one fast
// box, a ball, or a box on a joint keeps the whole group in the usual order. A group is named by its own id.
function restingBoxes(groupOf: ReadonlyMap<string, WeldCluster>, context: TickContext): ReadonlySet<string> {
  const { neighbours, settings, weldClusters } = context;
  const { bodies, pairs } = neighbours;
  const jointed = new Set<string>();
  for (const { state, bodyIds } of context.links) {
    // A slack rope holds nothing, so the body on it is as free as any other.
    if (state.kind !== "rope" || !state.slackAtStart.every(Boolean)) {
      bodyIds.forEach((id) => jointed.add(id));
    }
  }
  const slow = (mover: MutableDynamicBody, reach: number) => Math.hypot(mover.velocity.linearMetersPerSecond.x, mover.velocity.linearMetersPerSecond.y) + Math.abs(mover.velocity.angularRadiansPerSecond) * reach < pullOn(context, mover) * context.internalTimeStepSeconds;

  // Each candidate with the places of what it touches, filled in below; the parts of a welded group share one.
  const candidates: { readonly id: string; readonly touching: number[]; isResting: boolean }[] = [];
  const candidateAt: ((typeof candidates)[number] | undefined)[] = [];
  const addCandidate = (id: string, places: readonly number[]) => {
    const candidate = { id, touching: [], isResting: true };
    candidates.push(candidate);
    for (const place of places) {
      candidateAt[place] = candidate;
    }
  };
  for (let place = 0; place < bodies.length; place += 1) {
    const body = bodies[place]!;
    if (body.kind === "dynamic" && body.shape.kind === "box" && !cannotMove(body) && !groupOf.has(body.id) && !jointed.has(body.id) && slow(body, reachMeters(body))) {
      addCandidate(body.id, [place]);
    }
  }
  for (const cluster of weldClusters) {
    const places = bodies.flatMap((body, place) => (groupOf.get(body.id) === cluster ? [place] : []));
    const reach = Math.max(...cluster.members.map((member) => Math.hypot(member.offsetMeters.x, member.offsetMeters.y) + reachMeters(context.dynamicBodies.find((part) => part.id === member.bodyId) ?? cluster.body)));
    if (!cannotMove(cluster.body) && !places.some((place) => jointed.has(bodies[place]!.id)) && slow(cluster.body, reach)) {
      addCandidate(cluster.id, places);
    }
  }
  if (candidates.length === 0) {
    return NOBODY;
  }

  for (const pair of pairs) {
    const touchedByA = candidateAt[pair.first];
    const touchedByB = candidateAt[pair.second];
    if (touchedByA === touchedByB || (!settings.movingBodiesCollide && bodies[pair.first]!.kind === "dynamic" && bodies[pair.second]!.kind === "dynamic") || !areTouching(neighbours, pair)) {
      continue;
    }
    touchedByA?.touching.push(pair.second);
    touchedByB?.touching.push(pair.first);
  }

  // Drop every box that touches nothing, or a moving body outside the group, until the group is closed.
  for (let changed = true; changed; ) {
    changed = false;
    for (const candidate of candidates) {
      if (candidate.isResting && (candidate.touching.length === 0 || candidate.touching.some((place) => !cannotMove(bodies[place]!) && candidateAt[place]?.isResting !== true))) {
        candidate.isResting = false;
        changed = true;
      }
    }
  }
  return new Set(candidates.flatMap(({ id, isResting }) => (isResting ? [id] : [])));
}

// Free bodies take half their scheduled push before the drift and half after (kick-drift-kick).
// Bodies touching something take it all after the drift, just before the contact solve, so friction can hold against it.
// A push on a welded member acts on its group, at the member's centre plus the offset.
function applyScheduledPushes(fromSeconds: number, toSeconds: number, beforeDrift: boolean, touchingIds: () => ReadonlySet<string>, context: TickContext): void {
  for (const force of context.settings.sinusoidalForces) {
    const fullImpulse = sinusoidalImpulse(force, fromSeconds, toSeconds);
    if (fullImpulse.x === 0 && fullImpulse.y === 0) {
      continue;
    }

    const body = context.jointBodies.find((candidate) => candidate.id === force.bodyId);
    if (body === undefined || body.kind !== "dynamic") {
      continue;
    }
    const share = touchingIds().has(body.id) ? (beforeDrift ? 0 : 1) : 0.5;
    const impulse = { x: share * fullImpulse.x, y: share * fullImpulse.y };

    // Δv = J / m, Δω = (r × J) / I; the work is the kinetic energy it adds
    const offset = force.applicationOffsetMeters ?? { x: 0, y: 0 };
    const mover = body.weldGroup ?? body;
    const before = kineticEnergy([mover]);
    applyImpulseToBody(body, { x: body.pose.positionMeters.x + offset.x, y: body.pose.positionMeters.y + offset.y }, impulse);
    context.sinusoidalForceWorkJoules += kineticEnergy([mover]) - before;
  }
}

// A spring too stiff or too damped for this substep asks for more substeps. At the most it may be split into, the
// damping (exact for any size) is kept and the stiffness is lowered to what the substep can follow, so it stays stable.
function checkSprings(
  springs: readonly SpringJoint[],
  bodies: readonly MutableBodyState[],
  substepSeconds: number,
  tick: number,
  context: TickContext,
): EngineFailure | undefined {
  if (springs.length === 0) {
    context.springStiffnessScale = 1;
    return undefined;
  }
  const phase = Math.sqrt(maximumSpringRate(springs, bodies, (spring) => spring.stiffnessNewtonsPerMeter)) * substepSeconds;
  const decay = maximumSpringRate(springs, bodies, (spring) => spring.dampingNewtonSecondsPerMeter) * substepSeconds;
  context.springStiffnessScale = 1;
  if (context.settings.atSubstepLimit) {
    context.springStiffnessScale = springStiffnessScale(springs, bodies, substepSeconds);
    return undefined;
  }
  if (phase > MAXIMUM_SPRING_PHASE_PER_SUBSTEP || decay > MAXIMUM_SPRING_DECAY_PER_SUBSTEP) {
    return failure("UNSUPPORTED_SCENE_FEATURE", "numericalProfile.substeps", `Advancing tick ${tick + 1}: a spring is too stiff or too strongly damped for its masses to follow accurately.`);
  }
  return undefined;
}

// Where a welded group ends the rest of the substep as one body: gravity, the pulls on its members and the drag on
// each member (exact over each half, like a free body's). Nothing is changed, so a preview and the move agree.
function stepGroup(cluster: WeldCluster, endTimeSeconds: number, context: TickContext) {
  const { body } = cluster;
  const { settings } = context;
  const seconds = endTimeSeconds - cluster.poseTimeSeconds;
  const drag = settings.linearDragKilogramsPerSecond;
  const inertia = momentOfInertia(body.massKilograms, body.shape, body.declaredMomentOfInertiaKilogramMetersSquared);
  const energy = (velocity: Vector2, spin: number) => 0.5 * body.massKilograms * (velocity.x ** 2 + velocity.y ** 2) + 0.5 * inertia * spin ** 2;
  const decayed = (angle: number, velocity: Vector2, spin: number) =>
    drag > 0 ? dragGroupMotion(cluster, angle, velocity, spin, drag, seconds / 2) : { velocityMetersPerSecond: velocity, angularRadiansPerSecond: spin };

  const start = body.velocity;
  const first = decayed(body.pose.angleRadians, start.linearMetersPerSecond, start.angularRadiansPerSecond);
  const region = regionPushOnGroup(cluster, seconds, context);
  const moved = integrateSmoothMotion({
    positionMeters: body.pose.positionMeters,
    velocityMetersPerSecond: first.velocityMetersPerSecond,
    massKilograms: body.massKilograms,
    gravityMetersPerSecondSquared: context.supportedBoxIds.has(cluster.id) || cannotMove(body) ? { x: 0, y: 0 } : gravityOn(body, context),
    linearDragKilogramsPerSecond: 0,
    timeStepSeconds: seconds,
    angleRadians: body.pose.angleRadians,
    angularRadiansPerSecond: first.angularRadiansPerSecond,
    momentOfInertiaKilogramMetersSquared: inertia,
    interactions: cannotMove(body) ? [] : groupInteractions(cluster, context.interactions),
    region: context.supportedBoxIds.has(cluster.id) ? undefined : region,
  });
  const last = decayed(moved.angleRadians, moved.velocityMetersPerSecond, moved.angularRadiansPerSecond);
  return {
    region,
    moved,
    last,
    dragLossJoules:
      energy(start.linearMetersPerSecond, start.angularRadiansPerSecond) - energy(first.velocityMetersPerSecond, first.angularRadiansPerSecond) +
      energy(moved.velocityMetersPerSecond, moved.angularRadiansPerSecond) - energy(last.velocityMetersPerSecond, last.angularRadiansPerSecond),
  };
}

// Move every welded group to the substep end and place its members.
function advanceWeldGroups(endTimeSeconds: number, context: TickContext): EngineFailure | undefined {
  for (const cluster of context.weldClusters) {
    if (endTimeSeconds - cluster.poseTimeSeconds <= 0) {
      continue;
    }
    const { body } = cluster;
    const { region, moved, last, dragLossJoules } = stepGroup(cluster, endTimeSeconds, context);
    noteRegionForces(context, cluster.members.map((member) => member.bodyId), region);
    if (!isFiniteMotion(moved) || !Number.isFinite(dragLossJoules) || !Number.isFinite(last.angularRadiansPerSecond)) {
      return failure("NONFINITE_STATE", "", `Advancing tick ${context.tick + 1} produced a nonfinite value for the welded group "${cluster.id}".`, cluster.id);
    }

    // Work of the pulls on the group's members over the accepted movement.
    const force = moved.interactionForceNewtons;
    context.userInteractionWorkJoules +=
      force.x * (moved.positionMeters.x - body.pose.positionMeters.x) +
      force.y * (moved.positionMeters.y - body.pose.positionMeters.y) +
      moved.interactionTorqueNewtonMeters * (moved.angleRadians - body.pose.angleRadians);
    context.dragLossJoules += dragLossJoules;

    body.pose = { positionMeters: { ...moved.positionMeters }, angleRadians: moved.angleRadians };
    body.velocity = { linearMetersPerSecond: { ...last.velocityMetersPerSecond }, angularRadiansPerSecond: last.angularRadiansPerSecond };
    cluster.poseTimeSeconds = endTimeSeconds;
    placeWeldMembers(cluster, context.dynamicBodies);
  }
  return undefined;
}

// The hardest that gravity, charges, planets and regions pull on any of these bodies (m/s²).
function largestPull(bodies: readonly MutableBodyState[], context: TickContext): number {
  const pull = (body: MutableBodyState) => fieldPullOn(context, body) + electricPullOn(context, body);
  const fields = context.fieldAccelerations.size === 0 && context.electricPulls.size === 0 ? 0 : Math.max(0, ...bodies.map(pull), ...context.weldClusters.map((cluster) => pull(cluster.body)));
  return context.uniformPull + fields;
}

// How much of the rest of the substep can be run at once: all of it unless a box could move far enough to skip something.
function flightStep(bodies: readonly MutableBodyState[], remainingSeconds: number, context: TickContext): number {
  const { settings } = context;
  const gravity = largestPull(bodies, context);
  const welded = weldedBodyIds(context.weldClusters);
  const boxes: FlyingBox[] = [];
  for (const body of context.dynamicBodies) {
    if (body.shape.kind !== "box" || welded.has(body.id)) {
      continue;
    }
    let pull = gravity;
    for (const { bodyId, maximumForceNewtons } of cannotMove(body) ? NO_INTERACTIONS : context.interactions) {
      pull += bodyId === body.id ? maximumForceNewtons / body.massKilograms : 0;
    }
    const { x, y } = body.velocity.linearMetersPerSecond;
    boxes.push({ body, maximumSpeedMetersPerSecond: Math.hypot(x, y) + pull * remainingSeconds });
  }
  return boxes.length === 0 ? remainingSeconds : boxFlightSeconds(boxes, bodies, remainingSeconds, settings.movingBodiesCollide, gravity * remainingSeconds);
}

// Move the whole world through one substep: pause at every hit, in time order, until the substep ends.
function advanceWorldSubstep(substepStartSeconds: number, substepEndSeconds: number, durationSeconds: number, context: TickContext): EngineFailure | undefined {
  context.internalTimeStepSeconds = durationSeconds;
  const { tick, settings, bodies, sortedBodies, jointBodies, neighbours, placedSurfaces } = context;
  const nominalSeconds = settings.fixedTimeStepSeconds / settings.substepCount;
  const startPositions = new Map(context.points.length === 0 ? [] : bodies.map((body) => [body.id, { ...body.pose.positionMeters }]));
  context.dynamicBodies.forEach(startSubstep);
  context.weldClusters.forEach((cluster) => startSubstep(cluster.body));

  noteSlackPieces(context.links);
  measureNeighbours(neighbours); // good until the bodies drift
  startRegionPushes(context, durationSeconds);
  // welded bodies move with their group at the substep end
  const groupAtStart = groupsByMember(context.weldClusters);
  context.supportedBoxIds = restingBoxes(groupAtStart, context);
  let touchingAtStart: ReadonlySet<string> | undefined;
  // The bodies that springs, free lengths, pins and scheduled pushes act on.
  const pushedIds = new Set(settings.sinusoidalForces.map(({ bodyId }) => bodyId));
  for (const link of context.links) {
    if (link.state.kind !== "pin" || isPinnedOffCentre(link)) {
      link.bodyIds.forEach((id) => pushedIds.add(id));
    }
  }
  const touchingIds = () => (touchingAtStart ??= findTouching(pushedIds, neighbours, groupAtStart));

  const springs = context.links.filter((link) => isKind(link, "spring"));
  const jointFailure = checkSprings(springs.map(({ state }) => state.joint), jointBodies, nominalSeconds, tick, context);
  if (jointFailure !== undefined) {
    return jointFailure;
  }
  // Two charges too close for this substep ask for more of them, like a spring too stiff for it.
  if (!settings.atSubstepLimit && context.fastestFieldRate * nominalSeconds > MAXIMUM_FIELD_PHASE_PER_SUBSTEP) {
    return failure("UNSUPPORTED_SCENE_FEATURE", "numericalProfile.substeps", `Advancing tick ${tick + 1}: two bodies push each other too hard to follow accurately.`);
  }
  if (!settings.atSubstepLimit && context.fastestTurnRate * nominalSeconds > MAXIMUM_TURN_PER_STEP) {
    return failure("UNSUPPORTED_SCENE_FEATURE", "numericalProfile.substeps", `Advancing tick ${tick + 1}: a magnetic field turns a body too fast to follow accurately.`);
  }
  // Like scheduled pushes, a joint on a touching body acts only after the drift, so friction can hold against it.
  const onTouchingBody = ({ bodyIds }: LinkedJoint) => settings.movingBodiesCollide && bodyIds.some((id) => touchingIds().has(id));
  const lateSprings = springs.filter(onTouchingBody);
  const splitSprings = springs.filter((spring) => !lateSprings.includes(spring));
  const freeLengths = context.links.filter((link) => (isKind(link, "rod") || (isKind(link, "rope") && link.state.joint.pulley === undefined)) && !onTouchingBody(link)) as LinkedJoint<RodState | RopeState>[];
  context.springDampingLossJoules += applySprings(splitSprings, durationSeconds / 2, true, context.springStiffnessScale);

  applyScheduledPushes(substepStartSeconds, substepEndSeconds, true, touchingIds, context);
  const turnedGroups = turnGroups(context, durationSeconds);
  const isWelded = (body: MutableBodyState) => groupAtStart.size > 0 && groupAtStart.has(body.id);
  const isFree = (body: MutableBodyState): body is MutableDynamicBody => body.kind === "dynamic" && !isWelded(body);

  const freePins = context.links.filter(isPinnedOffCentre).filter((link) => isFree(link.bodyA) && !onTouchingBody(link));
  if (freeLengths.length > 0 || freePins.length > 0) {
    const endPositions = new Map<string, { x: number; y: number }>();
    const aimedIds = new Set([...freeLengths, ...freePins].flatMap(({ bodyIds }) => bodyIds));
    for (const body of sortedBodies) {
      if (isFree(body) && aimedIds.has(body.id)) {
        endPositions.set(body.id, { ...smoothMotion(body, durationSeconds, settings, collectBodyForces(body, durationSeconds, context)).positionMeters });
      }
    }
    for (const cluster of context.weldClusters) {
      const { moved } = stepGroup(cluster, substepEndSeconds, context);
      for (const member of cluster.members) {
        endPositions.set(member.bodyId, { ...memberPosition(member, moved.positionMeters, moved.angleRadians) });
      }
    }
    aimJoints(freeLengths, freePins, jointBodies, endPositions, durationSeconds);
  }

  context.pressedPairs = NO_PRESSED_PAIRS;
  context.pressedPulls.clear();
  if (context.fieldForces.size > 0 && settings.movingBodiesCollide) {
    const sortedFree = sortedBodies.filter((body) => !isWelded(body));
    context.pressedPairs = aimPressedPairs(sortedFree, (body) => body.kind === "static" ? body.pose : smoothMotion(body, durationSeconds, settings, collectBodyForces(body, durationSeconds, context)), durationSeconds, context);
  }

  //  Make one card per free moving body, with its first plan; in name order, so in every pair A is the name that sorts first.
  // Balls are swept and hit in the loop below, and joints pass a hit on. A loose box takes no part, so it is not stopped at
  // every hit: it moves once, after the loop.
  let cards: PlannedBody[] = [];
  const looseBoxes: { readonly body: MutableDynamicBody; readonly forces: BodyForces }[] = [];
  const { jointedIds } = context;
  for (let place = 0; place < sortedBodies.length; place += 1) {
    const body = sortedBodies[place]!;
    if (!isFree(body)) {
      continue;
    }
    const forces = collectBodyForces(body, durationSeconds, context);
    noteRegionForces(context, [body.id], forces.region);
    const endAfterKick = (change: Vector2, spinChange: number) => smoothMotion({ ...body, velocity: { linearMetersPerSecond: { x: body.velocity.linearMetersPerSecond.x + change.x, y: body.velocity.linearMetersPerSecond.y + change.y }, angularRadiansPerSecond: body.velocity.angularRadiansPerSecond + spinChange } }, durationSeconds, settings, forces);
    const aimedImpulses = aimAtArcs(body, place, endAfterKick, durationSeconds, (forces.region?.turn.z ?? 0) !== 0, context);
    if (body.shape.kind === "box" && !jointedIds.has(body.id) && forces.interactions.length === 0 && forces.region === undefined) {
      looseBoxes.push({ body, forces });
      continue;
    }
    const plan = planBodyMotion(body, forces, durationSeconds, context);
    if (!plan.ok) {
      return plan;
    }
    const handledSurfaces = context.pressedPairs.size === 0 ? [] : placedSurfaces.flatMap((_, surfacePlace) => (context.pressedPairs.has(bodyPairKey(context.staticSurfaces[surfacePlace]!.id, body.id)) ? [surfacePlace] : []));
    cards.push({ body, place, forces, handledSurfaces, aimedImpulses, plan: plan.value, eventAdvanceCount: 0, hitBall: false, stalledHits: 0, flownX: NaN, flownY: 0, flownVelocityX: 0, flownVelocityY: 0, pathChanges: 0, clearOfSurfacesAt: -1, searchedAt: -1, searchedSeconds: 0, foundContact: undefined });
  }

  const mayCrossRegion = ({ body }: PlannedBody) => settings.regions.length > 0 && (body.chargeCoulombs ?? 0) !== 0;
  const handledPairs = new Set<number>();
  let nearbyBalls = startNearbyBalls(cards);
  let remainingTimeSeconds = durationSeconds;
  let substepElapsedSeconds = 0;
  let settleTogether = false;
  while (remainingTimeSeconds > EVENT_TIME_TOLERANCE_SECONDS) {
    //  What happens first in the whole world?
    let event = findEarliestWorldEvent(nearbyBalls, handledPairs, remainingTimeSeconds, context);

    // A ball in a crowd, or at rest, that is already in 8 hits this substep takes no more: the rest of the substep is
    // settled together with what it touches below. So is any body whose hits come with no time passing between them.
    if (event !== undefined && event.kind === "surface") {
      const { card, contact } = event;
      const { x, y } = card.body.velocity.linearMetersPerSecond;
      const slow = Math.hypot(x, y) <= restingSpeed(contactToleranceMeters(card.body, contact.surface), pullOn(context, card.body), durationSeconds);
      if ((card.eventAdvanceCount >= MAXIMUM_EVENT_ADVANCES_PER_SUBSTEP && (card.hitBall || slow)) || card.stalledHits >= MAXIMUM_STALLED_EVENTS_PER_SUBSTEP) {
        settleTogether = true;
        event = undefined;
      } else if (event.timeOffsetSeconds < STALLED_EVENT_SECONDS) {
        card.stalledHits += 1;
      }
    }

    //  How long this segment is: up to the hit, or all the time left if nothing happens.
    const segmentDurationSeconds = event?.timeOffsetSeconds ?? remainingTimeSeconds;
    const segmentStartTimeSeconds = substepStartSeconds + substepElapsedSeconds;

    // Take every path to the substep end before any body moves: a hit on a jointed ball changes other bodies too.
    const fullMotions = event !== undefined && segmentDurationSeconds === remainingTimeSeconds ? cards.map((card) => card.plan.fullMotion ?? smoothMotion(card.body, remainingTimeSeconds, settings, card.forces)) : undefined;

    //  Move EVERY body by the same segment; only the body in a wall hit gets that hit.
    for (let index = 0; index < cards.length; index += 1) {
      const card = cards[index]!;
      const staticContact = event !== undefined && event.kind === "surface" && event.card === card ? event.contact : undefined;
      const fullMotion = fullMotions?.[index] ?? (event === undefined ? card.plan.fullMotion : undefined);
      const moveFailure = advanceBodySegment(card, segmentStartTimeSeconds, segmentDurationSeconds, fullMotion, staticContact, context);
      if (moveFailure !== undefined) {
        return moveFailure;
      }
    }

    // Two balls hit: solve them together with every other ball pair touching now, and don't find those touches again this substep.
    if (event !== undefined && event.kind === "circlePair") {
      const { bodyA, bodyB } = event;
      const touchingPairs = findTouchingCirclePairs(nearbyBalls, event, handledPairs, context);
      solveAndRecordContacts(touchingPairs, segmentStartTimeSeconds + segmentDurationSeconds, context);
      for (const card of cards) {
        card.hitBall ||= card.body === bodyA || card.body === bodyB;
      }
      // Bodies the hit welded follow their group from here on, which moves them at the substep end.
      const welded = weldedBodyIds(context.weldClusters);
      if (welded.size > 0 && cards.some((card) => welded.has(card.body.id))) {
        cards = cards.filter((card) => !welded.has(card.body.id));
        nearbyBalls = startNearbyBalls(cards);
      }
    }

    //  Use up the time of this segment; stop if nothing happened.
    substepElapsedSeconds += segmentDurationSeconds;
    remainingTimeSeconds = Math.max(0, remainingTimeSeconds - segmentDurationSeconds);
    if (event === undefined) {
      break;
    }

    //  Bodies moved and maybe bounced, so update every card's plan for the time that's left.
    const hitJoints = event.kind === "surface" && jointedIds.has(event.card.body.id);
    for (const card of cards) {
      // A hit on a jointed ball may have changed what it is joined to before that flew on.
      if (isOffPath(card) || (hitJoints && jointedIds.has(card.body.id))) {
        card.pathChanges += 1;
      }
      // A hit that held the body took it out of its old plan.
      const justHeld = cannotMove(card.body) && !card.forces.gravityAfterDrift;
      let planFailure: EngineFailure | undefined;
      if (justHeld || mayCrossRegion(card)) {
        card.forces = collectBodyForces(card.body, remainingTimeSeconds, context);
        noteRegionForces(context, [card.body.id], card.forces.region);
        const plan = planBodyMotion(card.body, card.forces, remainingTimeSeconds, context);
        if (plan.ok) {
          card.plan = plan.value;
        } else {
          planFailure = plan;
        }
      } else {
        planFailure = replanBodyMotion(card, remainingTimeSeconds, context);
      }
      if (planFailure !== undefined) {
        return planFailure;
      }
    }
  }

  for (const { body, forces } of looseBoxes) {
    let staysFinite: boolean;
    if (settings.linearDragKilogramsPerSecond > 0) {
      const motion = smoothMotion(body, durationSeconds, settings, forces);
      staysFinite = isFiniteMotion(motion);
      followMotion(body, motion);
      context.dragLossJoules += motion.dragLossJoules;
    } else {
      staysFinite = fallFreely(body, forces.gravityAfterDrift ? NO_VECTOR : forces.gravityMetersPerSecondSquared, durationSeconds);
    }
    if (!staysFinite) {
      return failure("NONFINITE_STATE", "", `Advancing tick ${tick + 1} produced a nonfinite force or motion.`, body.id);
    }
  }

  // A crowd that used up its hits: every ball touching a ball or a fixed surface at the substep end is solved together.
  if (settleTogether) {
    const crowd = new Set<MutableBodyState>(cards.map((card) => card.body).filter((body) => body.shape.kind === "circle"));
    const others = context.sortedBodies.filter((body) => body.kind === "static" || crowd.has(body));
    const touching: SolverContact[] = [];
    for (let i = 0; i < others.length; i += 1) {
      for (let j = i + 1; j < others.length; j += 1) {
        const [first, second] = [others[i]!, others[j]!];
        if ((crowd.has(first) || crowd.has(second)) && (settings.movingBodiesCollide || first.kind === "static" || second.kind === "static")) {
          touching.push(...contactsBetween(first, second, settings.restitutionSpeedThresholdMetersPerSecond, true));
        }
      }
    }
    solveAndRecordContacts(touching, substepEndSeconds, context);
  }

  // groups move as rigid bodies to the substep end; members follow
  const clusterFailure = advanceWeldGroups(substepEndSeconds, context);
  if (clusterFailure !== undefined) {
    return clusterFailure;
  }

  if (context.points.length > 0) {
    const pointFailure = advancePoints(context, startPositions, substepStartSeconds, durationSeconds);
    if (pointFailure !== undefined) {
      return pointFailure;
    }
  }

  // a box or group at rest on something takes its gravity here, with the other pushes, so friction and the normal push answer before it moves
  const groupOf = groupsByMember(context.weldClusters);
  const fall = (body: MutableDynamicBody) => {
    const gravity = gravityOn(body, context);
    body.velocity.linearMetersPerSecond.x += gravity.x * durationSeconds;
    body.velocity.linearMetersPerSecond.y += gravity.y * durationSeconds;
  };
  for (const body of context.supportedBoxIds.size === 0 ? [] : context.dynamicBodies) {
    if (context.supportedBoxIds.has(body.id) && !groupOf.has(body.id)) {
      fall(body);
    }
  }
  for (const cluster of context.weldClusters) {
    if (context.supportedBoxIds.has(cluster.id)) {
      fall(cluster.body);
      placeWeldMembers(cluster, context.dynamicBodies);
    }
  }

  pushSupported(context, durationSeconds);

  // scheduled pushes land just before the contact solve so friction can hold against them
  measureNeighbours(neighbours);
  applyScheduledPushes(substepStartSeconds, substepEndSeconds, false, () => findTouching(pushedIds, neighbours, groupOf), context);
  finishFieldPushes(context, durationSeconds, turnedGroups);
  context.springDampingLossJoules += applySprings(splitSprings, durationSeconds / 2, false, context.springStiffnessScale);
  context.springDampingLossJoules += applySprings(lateSprings, durationSeconds, false, context.springStiffnessScale);

  // Groups touch the world through their members but move as one rigid body.
  const contacts = findBoxContacts(neighbours, settings.restitutionSpeedThresholdMetersPerSecond, settings.movingBodiesCollide, context.pressedPairs, groupOf);
  for (const contact of findWeldedContacts(neighbours, groupOf, settings.restitutionSpeedThresholdMetersPerSecond, settings.movingBodiesCollide)) {
    contacts.push(contact);
  }
  solveAndRecordContacts(
    contacts,
    substepEndSeconds,
    context,
    () => {
      // Move each group's members with it, groups made by this solve included.
      for (const cluster of context.weldClusters) {
        placeWeldMembers(cluster, context.dynamicBodies);
      }
    },
    true,
  );

  noteRegionForces(context, [...context.regionForces.keys()], undefined);

  // Keep only this substep's pushes; pairs that came apart are forgotten.
  context.warmStarts = { pushes: context.nextWarmStarts.pushes, next: 0 };
  context.nextWarmStarts = { pushes: [], next: 0 };

  return undefined;
}

// Preserve the existing deterministic event order after all bodies have advanced.
function sortTickEvents(tickEvents: SnapshotEvent[]): void {
  tickEvents.sort((left, right) => {
    if (left.timeSeconds !== right.timeSeconds) {
      return left.timeSeconds - right.timeSeconds;
    }

    if (left.bodyId !== right.bodyId) {
      return left.bodyId.localeCompare(right.bodyId);
    }

    if (left.kind !== right.kind) {
      if (left.kind === "targetEntered") {
        return -1;
      }

      return 1;
    }

    let leftFeatureId: string;
    let rightFeatureId: string;

    if (left.kind === "targetEntered") {
      leftFeatureId = left.targetId;
    } else {
      leftFeatureId = left.surfaceBodyId;
    }

    if (right.kind === "targetEntered") {
      rightFeatureId = right.targetId;
    } else {
      rightFeatureId = right.surfaceBodyId;
    }

    return leftFeatureId.localeCompare(rightFeatureId);
  });
}

// Mutate only the caller's draft world; successful observations are committed by the engine.
export function simulateTick(draft: WorldState, tick: number, settings: StepSettings, totals: RunningTotals): EngineResult<TickObservations> {
  const { bodies: allBodies, weldClusters, joints } = draft;
  const layout = (draft.layout ??= layOutScene(draft));
  const allSorted = layout.bodyOrder.map((index) => allBodies[index]!);
  const isPoint = (body: MutableBodyState): body is MutableDynamicBody => body.kind === "dynamic" && body.point === true;
  const points = allBodies.filter(isPoint);
  const bodies = points.length === 0 ? allBodies : allBodies.filter((body) => !isPoint(body));
  const sortedBodies = points.length === 0 ? allSorted : allSorted.filter((body) => !isPoint(body));
  const orderedInteractions = Array.from(draft.interactions.values()).sort((left, right) => left.interactionId.localeCompare(right.interactionId));
  const { x: gravityX, y: gravityY } = settings.gravityMetersPerSecondSquared;

  // The substeps work only with the bodies, joints and weld groups that are awake; a sleeper wakes when something could reach it.
  const links = weldClusters.length === 0 ? layout.jointLinks : sleepLinks(joints, weldClusters);
  const groupOrder = weldClusters.map((cluster) => cluster.id);
  let sleepingGroups = takeSleepingGroups(weldClusters, bodies);
  const awake = awakeBodies(bodies);
  const awakeSorted = awakeBodies(sortedBodies);
  draft.neighbours = neighboursOf(awakeSorted, layout.placedSurfaces, settings.fixedTimeStepSeconds, draft.neighbours);
  let sleepers = findSleepers(bodies);

  const context: TickContext = {
    tick,
    settings,
    uniformPull: Math.hypot(gravityX, gravityY),
    internalTimeStepSeconds: settings.fixedTimeStepSeconds / settings.substepCount,
    staticSurfaces: layout.surfaces,
    placedSurfaces: layout.placedSurfaces,
    tickEvents: [],
    tickContacts: [],
    interactions: orderedInteractions,
    userInteractionWorkJoules: totals.userInteractionWorkJoules,
    warmStarts: { pushes: draft.warmStarts, next: 0 },
    nextWarmStarts: { pushes: [], next: 0 },
    restitutionLossJoules: totals.collisionEnergyLosses.restitutionLossJoules,
    frictionLossJoules: totals.collisionEnergyLosses.frictionLossJoules,
    weldClusters,
    tickWelds: [],
    weldLossJoules: totals.collisionEnergyLosses.weldLossJoules,
    sinusoidalForceWorkJoules: totals.sinusoidalForceWorkJoules,
    dragLossJoules: totals.energyLosses.dragLossJoules,
    springDampingLossJoules: totals.energyLosses.springDampingLossJoules,
    hitPlaces: 0,
    springStiffnessScale: 1,
    ropeLossJoules: totals.energyLosses.ropeLossJoules,
    joints: awakeJoints(joints, bodies),
    links: [],
    jointedIds: NOBODY,
    bodies: awake,
    dynamicBodies: awake.filter((body): body is MutableDynamicBody => body.kind === "dynamic"),
    sortedBodies: awakeSorted,
    neighbours: draft.neighbours,
    jointBodies: [],
    points,
    ordinaryBodies: bodies,
    pointReactions: new Map(),
    fieldSources: allBodies.filter((body) => (body.chargeCoulombs ?? 0) !== 0 || (body.kind === "static" && (body.attractingMassKilograms ?? 0) !== 0)),
    fieldForces: new Map(),
    fieldAccelerations: new Map(),
    pressedPairs: NO_PRESSED_PAIRS,
    pressedPulls: new Map(),
    fastestFieldRate: 0,
    electricPulls: new Map(),
    fastestTurnRate: 0,
    regionForces: new Map(),
    fieldWorkJoules: totals.energyLosses.fieldWorkJoules,
    pulledBodyIds: new Set(),
    supportedBoxIds: NOBODY,
  };
  refreshGroupViews(context);

  const tickStartSeconds = tick * settings.fixedTimeStepSeconds;
  const nominalSeconds = context.internalTimeStepSeconds;
  for (let substepIndex = 0; substepIndex < settings.substepCount; substepIndex += 1) {
    // Move the whole world together through this substep, in shorter steps while a box flies too fast to check at its end.
    let doneSeconds = 0;
    for (let piece = 0; ; piece += 1) {
      const remainingSeconds = nominalSeconds - doneSeconds;
      startFieldPushes(context);
      startRegionPushes(context, remainingSeconds);
      const stepSeconds = piece < MAXIMUM_PIECES_PER_SUBSTEP ? flightStep(context.bodies, remainingSeconds, context) : remainingSeconds;
      const last = stepSeconds >= remainingSeconds;
      const startSeconds = tickStartSeconds + substepIndex * nominalSeconds + doneSeconds;
      const endSeconds = last ? tickStartSeconds + (substepIndex + 1) * nominalSeconds : startSeconds + stepSeconds;
      const pieceSeconds = last ? remainingSeconds : stepSeconds;
      if (wakeSleepersNear(sleepers, context.dynamicBodies, pieceSeconds, largestPull(context.bodies, context), links)) {
        sleepers = findSleepers(bodies);
        context.bodies = awakeBodies(bodies);
        context.dynamicBodies = context.bodies.filter((body): body is MutableDynamicBody => body.kind === "dynamic");
        context.sortedBodies = awakeBodies(sortedBodies);
        context.neighbours = neighboursOf(context.sortedBodies, layout.placedSurfaces, settings.fixedTimeStepSeconds);
        draft.neighbours = context.neighbours;
        sleepingGroups = returnGroups(weldClusters, sleepingGroups, groupOrder, bodies);
        context.joints = awakeJoints(joints, bodies);
        refreshGroupViews(context);
        startFieldPushes(context);
      }
      const substepFailure = advanceWorldSubstep(startSeconds, endSeconds, pieceSeconds, context);
      if (substepFailure !== undefined) {
        return substepFailure;
      }
      // A sleeping group's clock keeps up, or on waking it would move through all the time it slept.
      for (const group of sleepingGroups) {
        group.poseTimeSeconds = endSeconds;
      }
      if (last) {
        break;
      }
      doneSeconds += stepSeconds;
    }
  }

  returnGroups(weldClusters, sleepingGroups, groupOrder);
  sortTickEvents(context.tickEvents);

  return {
    ok: true,
    value: {
      events: context.tickEvents,
      contacts: context.tickContacts,
      userInteractionWorkJoules: context.userInteractionWorkJoules,
      warmStarts: context.warmStarts.pushes,
      collisionEnergyLosses: {
        restitutionLossJoules: context.restitutionLossJoules,
        frictionLossJoules: context.frictionLossJoules,
        weldLossJoules: context.weldLossJoules,
      },
      welds: context.tickWelds,
      pulledBodyIds: context.pulledBodyIds,
      sinusoidalForceWorkJoules: context.sinusoidalForceWorkJoules,
      energyLosses: {
        dragLossJoules: context.dragLossJoules,
        springDampingLossJoules: context.springDampingLossJoules,
        ropeLossJoules: context.ropeLossJoules,
        fieldWorkJoules: context.fieldWorkJoules,
      },
    },
  };
}
