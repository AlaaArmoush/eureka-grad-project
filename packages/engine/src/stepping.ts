// Runs the physics for one tick on a draft copy of the world. The tick is cut into substeps; in each, every body
// is planned to fly freely, the world is moved forward to the earliest hit (found by hits.ts), that hit is
// handled, and the rest of the substep is replanned, so fast balls never pass through anything. Scheduled pushes
// and springs land here, and at the substep end contact-solve.ts settles contacts, welds and joints. It never commits:
// engine.ts decides whether the draft becomes the real state.
import type { CollisionEnergyLosses, ContactObservation, RodJoint, RopeJoint, SnapshotEvent, SpringJoint, Vector2, WeldObservation } from "@eureka/contracts";
import { cannotMove, type MutableBodyState, type MutableDynamicBody, type MutableStaticBody } from "./body-state.js";
import type { EnergyLosses } from "./energy.js";
import { aimLengths, applySprings, MAXIMUM_SPRING_PHASE_PER_SUBSTEP, springStiffnessScale, dragGroupMotion, groupInteractions, jointBodyIds, maximumSpringRate, memberPosition, noteSlackPieces, placeWeldMembers, weldedBodyIds, withGroupViews, type JointState, type WeldCluster } from "./constraints.js";
import { failure, type EngineFailure, type EngineResult } from "./diagnostics.js";
import { integrateSmoothMotion, momentOfInertia, sinusoidalImpulse, type ForceInteraction, type SmoothMotionStepResult } from "./mechanics.js";
import { EVENT_TIME_TOLERANCE_SECONDS, type StepSettings, type WarmStartImpulse, type TickContext, type SelectedStaticContact, type MotionSegment, recordedVelocity, bodyPairKey, electricPullOn, fieldPullOn, gravityOn, pullOn, restingSpeed, type BodyForces, type BodyMotionPlan } from "./tick-context.js";
import { recordTargetEntries, updateTargetMembership } from "./targets.js";
import { aimAtArcs, aimPressedPairs, applyStaticContact, maintainHandledSupports, type PlannedBody, findEarliestWorldEvent, startNearbyBalls } from "./hits.js";
import { solveAndRecordContacts, findTouchingCirclePairs, findBoxContacts, contactsBetween, findWeldedContacts, startTouchTests, type TouchTests } from "./contact-solve.js";
import { applyImpulseToBody, kineticEnergy, type SolverContact } from "./solver.js";
import { boundsApart, boundsOf, contactToleranceMeters } from "./geometry.js";
import { placeTrack, trackLengthMeters } from "./track.js";
import { awakeBodies, awakeJoints, returnGroups, sleepLinks, takeSleepingGroups, wakeSleepersNear } from "./sleeping.js";
import { boxFlightSeconds, type FlyingBox } from "./box-sweep.js";
import { finishFieldPushes, MAXIMUM_FIELD_PHASE_PER_SUBSTEP, startFieldPushes, turnGroups } from "./field-pushes.js";
import { advancePoints } from "./points.js";
import { MAXIMUM_TURN_PER_STEP, noteRegionForces, pushSupported, regionPushOn, regionPushOnGroup, startRegionPushes } from "./region-pushes.js";

// A crowd or a body at rest that has taken this many hits in a substep has the rest of it settled together.
const MAXIMUM_EVENT_ADVANCES_PER_SUBSTEP = 8;
// Only a body that goes on taking hits with no time passing between them is stopped, however fast it flies.
const MAXIMUM_STALLED_EVENTS_PER_SUBSTEP = 64;
// Most pieces a substep is cut into for a fast box; the rest of it then runs at once.
// Hits closer in time than this count as having no time between them.
const STALLED_EVENT_SECONDS = 1e-9;
const MAXIMUM_PIECES_PER_SUBSTEP = 20000;

// The error of a strongly damped creep is about (c·h/m)²/12, kept within 0.5%.
const MAXIMUM_SPRING_DECAY_PER_SUBSTEP = Math.sqrt(12 * 0.005);

interface TickObservations {
  readonly insideTargetPairs: Set<string>;
  readonly events: SnapshotEvent[];
  readonly contacts: ContactObservation[];
  readonly userInteractionWorkJoules: number;
  readonly warmStarts: Map<string, WarmStartImpulse>;
  readonly collisionEnergyLosses: CollisionEnergyLosses;
  readonly welds: WeldObservation[];
  readonly sinusoidalForceWorkJoules: number; // running total after this tick
  readonly energyLosses: EnergyLosses; // running totals after this tick
  readonly pulledBodyIds: ReadonlySet<string>; // bodies a charge, planet or region acted on
}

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
    gravityMetersPerSecondSquared: forces.gravityAfterDrift ? { x: 0, y: 0 } : forces.gravityMetersPerSecondSquared,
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
    return { interactions: [], gravityAfterDrift: true, gravityMetersPerSecondSquared: { x: 0, y: 0 }, region: undefined, maximumInteractionAcceleration: 0, interactionDampingRate: 0 };
  }

  const interactions: ForceInteraction[] = [];
  let maximumInteractionAcceleration = 0;
  let interactionDampingRate = 0;

  for (const interaction of context.interactions) {
    if (interaction.bodyId === body.id) {
      interactions.push(interaction);
      // a = F / m
      maximumInteractionAcceleration +=
        interaction.maximumForceNewtons / body.massKilograms;
      interactionDampingRate +=
        interaction.dampingKilogramsPerSecond / body.massKilograms;
    }
  }

  return {
    interactions,
    gravityAfterDrift: context.supportedBoxIds.has(body.id),
    gravityMetersPerSecondSquared: gravityOn(body, context),
    region: regionPushOn(body, seconds, context),
    maximumInteractionAcceleration,
    interactionDampingRate,
  };
}

// The most speed the body can reach in the time left.
function maximumSpeed(body: MutableDynamicBody, forces: BodyForces, remainingTimeSeconds: number, settings: StepSettings): number {
  const gravity = forces.gravityMetersPerSecondSquared;
  const velocity = body.velocity.linearMetersPerSecond;
  const initialSpeed = Math.hypot(velocity.x, velocity.y);

  // Speed now plus the most that gravity and user forces can add over the remaining time
  //  v_max = v_now + a_max × t
  let maximumSpeedMetersPerSecond =
    initialSpeed +
    (Math.hypot(gravity.x, gravity.y) + forces.maximumInteractionAcceleration) *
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
function planBodyMotion(
  body: MutableDynamicBody,
  forces: BodyForces,
  remainingTimeSeconds: number,
  context: TickContext,
): EngineResult<BodyMotionPlan> {
  const { tick, settings } = context;
  const maximumSpeedMetersPerSecond = maximumSpeed(body, forces, remainingTimeSeconds, settings);
  const fullMotion = smoothMotion(
    body,
    remainingTimeSeconds,
    settings,
    forces,
  );

  // Reject a bad force before passing its trajectory to swept geometry.
  if (
    !isFiniteMotion(fullMotion) ||
    !Number.isFinite(maximumSpeedMetersPerSecond)
  ) {
    return failure(
      "NONFINITE_STATE",
      "",
      `Advancing tick ${tick + 1} produced a nonfinite force or motion.`,
      body.id,
    );
  }

  // Gravity alone moves the body: the sweeps can use a closed form.
  const constantAcceleration = forces.interactions.length > 0 || settings.linearDragKilogramsPerSecond > 0 || (forces.region !== undefined && !forces.gravityAfterDrift) ? undefined : forces.gravityAfterDrift ? { x: 0, y: 0 } : forces.gravityMetersPerSecondSquared;

  return {
    ok: true,
    value: {
      fullMotion,
      maximumSpeedMetersPerSecond,
      ...(constantAcceleration === undefined ? {} : { constantAcceleration }),
      positionAtTime: (timeSeconds: number) => {
        if (constantAcceleration === undefined) {
          return smoothMotion(body, timeSeconds, settings, forces).positionMeters;
        }
        const halfSeconds = 0.5 * timeSeconds;
        const position = body.pose.positionMeters;
        const { x: velocityX, y: velocityY } = body.velocity.linearMetersPerSecond;
        return {
          x: position.x + (velocityX + constantAcceleration.x * halfSeconds) * timeSeconds,
          y: position.y + (velocityY + constantAcceleration.y * halfSeconds) * timeSeconds,
        };
      },
    },
  };
}

// The plan for the time left after a hit. Gravity alone keeps the same path formula, so only the top speed is new; the
// end of the path is checked here but built only if the body gets that far.
function replanBodyMotion(mover: PlannedBody, remainingTimeSeconds: number, context: TickContext): EngineResult<BodyMotionPlan> {
  const { body, forces, plan } = mover;
  const acceleration = plan.constantAcceleration;
  if (acceleration !== undefined) {
    const maximumSpeedMetersPerSecond = maximumSpeed(body, forces, remainingTimeSeconds, context.settings);
    const { pose, velocity } = body;
    const halfSeconds = 0.5 * remainingTimeSeconds;
    const middleX = velocity.linearMetersPerSecond.x + acceleration.x * halfSeconds;
    const middleY = velocity.linearMetersPerSecond.y + acceleration.y * halfSeconds;
    // One value that is not finite makes the whole sum so; planBodyMotion then finds and reports it.
    const sum =
      maximumSpeedMetersPerSecond +
      (pose.positionMeters.x + middleX * remainingTimeSeconds) + (pose.positionMeters.y + middleY * remainingTimeSeconds) +
      (middleX + acceleration.x * halfSeconds) + (middleY + acceleration.y * halfSeconds) +
      (pose.angleRadians + velocity.angularRadiansPerSecond * remainingTimeSeconds) + velocity.angularRadiansPerSecond;
    if (Number.isFinite(sum)) {
      return { ok: true, value: { fullMotion: undefined, maximumSpeedMetersPerSecond, constantAcceleration: acceleration, positionAtTime: plan.positionAtTime } };
    }
  }
  return planBodyMotion(body, forces, remainingTimeSeconds, context);
}

// Move one body forward by one segment (subset time between events) of the world loop, and apply its wall hit if it has one.
function advanceBodySegment(
  mover: PlannedBody,
  segment: MotionSegment,
  fullMotion: SmoothMotionStepResult | undefined, // its path to the substep end, when the segment goes that far
  staticContact: SelectedStaticContact | undefined,
  context: TickContext,
): EngineFailure | undefined {
  const body = mover.body;
  const interactions = mover.forces.interactions;
  const { tick, settings, staticSurfaces } = context;

  //  Record targets the body enters during this segment.
  recordTargetEntries(body, segment, staticContact, context);

  const nextMotion = fullMotion ?? smoothMotion(body, segment.segmentDurationSeconds, settings, mover.forces);

  // Any failure discards this outer tick and all proposed events.
  const nextTimeSeconds = (tick + 1) * settings.fixedTimeStepSeconds;
  if (!isFiniteMotion(nextMotion) || !Number.isFinite(nextTimeSeconds)) {
    return failure(
      "NONFINITE_STATE",
      "",
      `Advancing tick ${tick + 1} produced a nonfinite value.`,
      body.id,
    );
  }

  //  Move the body: new position, velocity, angle and spin.
  const previousX = body.pose.positionMeters.x;
  const previousY = body.pose.positionMeters.y;
  const previousAngle = body.pose.angleRadians;
  body.pose.positionMeters.x = nextMotion.positionMeters.x;
  body.pose.positionMeters.y = nextMotion.positionMeters.y;
  body.velocity.linearMetersPerSecond.x = nextMotion.velocityMetersPerSecond.x;
  body.velocity.linearMetersPerSecond.y = nextMotion.velocityMetersPerSecond.y;
  body.pose.angleRadians = nextMotion.angleRadians;
  body.velocity.angularRadiansPerSecond = nextMotion.angularRadiansPerSecond;

  //  This body's wall hit (Topic 1 bounce), or keep it from sinking into walls it already rests on.
  if (staticContact !== undefined) {
    applyStaticContact(
      body,
      staticContact,
      segment.segmentStartTimeSeconds,
      context,
    );
    mover.handledSurfaceIds.add(staticContact.surface.id);
    mover.eventAdvanceCount += 1;
  } else {
    maintainHandledSupports(body, staticSurfaces, mover.handledSurfaceIds, segment.segmentStartTimeSeconds + segment.segmentDurationSeconds, mover.aimedImpulses, context);
  }

  // Drag took this accepted motion's energy; previews and discarded plans never reach here.
  context.dragLossJoules += nextMotion.dragLossJoules;

  //  Work done by the user's drag force over the accepted movement (gravity and drag are not user work).
  if (interactions.length > 0) {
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
  updateTargetMembership(body, settings.targets, context.nextInsideTargetPairs);

  return undefined;
}

// Whether the body, or any member of the group it is welded into, touches something outside that group.
function touchesAny(body: MutableBodyState, others: readonly MutableBodyState[], tests: TouchTests): boolean {
  const group = body.kind === "dynamic" ? body.weldGroup : undefined;
  const inGroup = (other: MutableBodyState) => group !== undefined && other.kind === "dynamic" && other.weldGroup === group;
  return others.some((mate) => (mate === body || inGroup(mate)) && others.some((other) => other !== mate && !inGroup(other) && tests.touch(mate, other)));
}

// The boxes and welded groups at rest on something: touching it and moving less than gravity adds in one substep.
// Gravity alone must not move them, or they creep before the contact can hold them. Everything in a touching group
// changes order together, so a stack never has some boxes feel gravity before the solve and others after it: one fast
// box, a ball, or a box on a joint keeps the whole group in the usual order. A group is named by its own id.
function restingBoxes(bodies: readonly MutableBodyState[], tests: TouchTests, context: TickContext): Set<string> {
  const jointed = new Set(context.joints.flatMap((state) => {
    if (state.kind === "pin") {
      return [state.joint.bodyId];
    }
    // A slack rope holds nothing, so the body on it is as free as any other.
    return state.kind === "rope" && state.slackAtStart.every(Boolean) ? [] : [state.joint.bodyAId, state.joint.bodyBId, ...(state.kind === "rope" && state.joint.pulley !== undefined ? [state.joint.pulley.bodyId] : [])];
  }));
  const touchable = context.settings.movingBodiesCollide ? bodies : context.staticSurfaces;
  const reach = (item: MutableBodyState) => (item.shape.kind === "circle" ? item.shape.radiusMeters : item.shape.kind === "track" ? trackLengthMeters(item.shape) : Math.hypot(item.shape.widthMeters, item.shape.heightMeters) / 2);
  const groupOf = new Map(context.weldClusters.flatMap((cluster) => cluster.members.map((member) => [member.bodyId, cluster.id] as const)));
  const keyOf = (item: MutableBodyState) => groupOf.get(item.id) ?? item.id;
  const slow = (mover: MutableDynamicBody, reachMeters: number) => Math.hypot(mover.velocity.linearMetersPerSecond.x, mover.velocity.linearMetersPerSecond.y) + Math.abs(mover.velocity.angularRadiansPerSecond) * reachMeters < pullOn(context, mover) * context.internalTimeStepSeconds;

  // Each candidate with the bodies it is made of.
  const candidates = new Map<string, readonly MutableBodyState[]>();
  for (const body of bodies) {
    if (body.kind === "dynamic" && body.shape.kind === "box" && !cannotMove(body) && !groupOf.has(body.id) && !jointed.has(body.id) && slow(body, reach(body))) {
      candidates.set(body.id, [body]);
    }
  }
  for (const cluster of context.weldClusters) {
    const parts = bodies.filter((body) => groupOf.get(body.id) === cluster.id);
    const reachMeters = Math.max(...cluster.members.map((member) => Math.hypot(member.offsetMeters.x, member.offsetMeters.y) + reach(parts.find((part) => part.id === member.bodyId) ?? cluster.body)));
    if (!cannotMove(cluster.body) && !parts.some((part) => jointed.has(part.id)) && slow(cluster.body, reachMeters)) {
      candidates.set(cluster.id, parts);
    }
  }

  if (candidates.size === 0) {
    return new Set();
  }

  const keys = touchable.map(keyOf);
  const bounds = touchable.map(tests.boundsFor);
  const resting = new Map<string, readonly MutableBodyState[]>();
  for (const [key, parts] of candidates) {
    const touching: MutableBodyState[] = [];
    for (const part of parts) {
      const partBounds = tests.boundsFor(part);
      for (let index = 0; index < touchable.length; index += 1) {
        const other = touchable[index]!;
        if (!boundsApart(partBounds, bounds[index]!) && keys[index] !== key && tests.touch(part, other)) {
          touching.push(other);
        }
      }
    }
    if (touching.length > 0) {
      resting.set(key, touching);
    }
  }
  // Drop every box that touches a moving body outside the group, until the group is closed.
  for (let changed = true; changed; ) {
    changed = false;
    for (const [key, touching] of resting) {
      if (touching.some((other) => !cannotMove(other) && !resting.has(keyOf(other)))) {
        resting.delete(key);
        changed = true;
      }
    }
  }
  return new Set(resting.keys());
}

// Free bodies take half their scheduled push before the drift and half after (kick-drift-kick).
// Bodies touching something take it all after the drift, just before the contact solve, so friction can hold against it.
// A push on a welded member acts on its group, at the member's centre plus the offset.
function applyScheduledPushes(
  bodies: readonly MutableBodyState[],
  fromSeconds: number,
  toSeconds: number,
  beforeDrift: boolean,
  tests: TouchTests,
  context: TickContext,
): void {
  for (const force of context.settings.sinusoidalForces) {
    const fullImpulse = sinusoidalImpulse(force, fromSeconds, toSeconds);
    if (fullImpulse.x === 0 && fullImpulse.y === 0) {
      continue;
    }

    const body = bodies.find((candidate) => candidate.id === force.bodyId);
    if (body === undefined || body.kind !== "dynamic") {
      continue;
    }
    const touching = touchesAny(body, bodies, tests);
    const share = touching ? (beforeDrift ? 0 : 1) : 0.5;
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
  const dynamicBodies = context.bodies.filter((body): body is MutableDynamicBody => body.kind === "dynamic");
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
    placeWeldMembers(cluster, dynamicBodies);
  }
  return undefined;
}

// The hardest that gravity, charges, planets and regions pull on any of these bodies (m/s²).
function largestPull(bodies: readonly MutableBodyState[], context: TickContext): number {
  const { x, y } = context.settings.gravityMetersPerSecondSquared;
  const pull = (body: MutableBodyState) => fieldPullOn(context, body) + electricPullOn(context, body);
  const fields = context.fieldAccelerations.size === 0 && context.electricPulls.size === 0 ? 0 : Math.max(0, ...bodies.map(pull), ...context.weldClusters.map((cluster) => pull(cluster.body)));
  return Math.hypot(x, y) + fields;
}

// How much of the rest of the substep can be run at once: all of it unless a box could move far enough to skip something.
function flightStep(bodies: readonly MutableBodyState[], remainingSeconds: number, context: TickContext): number {
  const { settings } = context;
  const gravity = largestPull(bodies, context);
  const welded = weldedBodyIds(context.weldClusters);
  const boxes: FlyingBox[] = [];
  for (const body of bodies) {
    if (body.kind === "dynamic" && body.shape.kind === "box" && !welded.has(body.id)) {
      const forces = collectBodyForces(body, remainingSeconds, context);
      const speed = Math.hypot(body.velocity.linearMetersPerSecond.x, body.velocity.linearMetersPerSecond.y);
      boxes.push({ body, maximumSpeedMetersPerSecond: speed + (gravity + forces.maximumInteractionAcceleration) * remainingSeconds });
    }
  }
  return boxes.length === 0 ? remainingSeconds : boxFlightSeconds(boxes, bodies, remainingSeconds, settings.movingBodiesCollide, gravity * remainingSeconds);
}

// Move the whole world through one substep: pause at every hit, in time order, until the substep ends.
function advanceWorldSubstep(
  bodies: readonly MutableBodyState[],
  substepStartSeconds: number,
  substepEndSeconds: number,
  durationSeconds: number,
  context: TickContext,
): EngineFailure | undefined {
  context.internalTimeStepSeconds = durationSeconds;
  const { tick, settings, internalTimeStepSeconds, staticSurfaces } = context;
  const startPositions = new Map(context.points.length === 0 ? [] : bodies.map((body) => [body.id, { ...body.pose.positionMeters }]));
  let remainingTimeSeconds = internalTimeStepSeconds;
  let substepElapsedSeconds = 0;
  const handledPairs = new Set<string>();
  context.hitBodyIds = new Set();
  context.substepStartVelocities = new Map(
    bodies.map((body) => [body.id, recordedVelocity(body)]),
  );

  // Pick out the moving bodies, by name (so in every pair, A is the name that sorts first).
  // welded bodies move with their group at the substep end
  const weldedAtStart = weldedBodyIds(context.weldClusters);
  const jointBodies = context.jointBodies;
  noteSlackPieces(context.joints, jointBodies);
  const touchTests = startTouchTests(context.placedTracks); // good until the bodies drift
  startRegionPushes(context, internalTimeStepSeconds);
  context.supportedBoxIds = restingBoxes(bodies, touchTests, context);
  for (const cluster of context.weldClusters) {
    context.substepStartVelocities.set(cluster.id, recordedVelocity(cluster.body));
  }

  const springs = context.joints.flatMap((state) => (state.kind === "spring" ? [state.joint] : []));
  const jointFailure = checkSprings(springs, jointBodies, settings.fixedTimeStepSeconds / settings.substepCount, tick, context);
  if (jointFailure !== undefined) {
    return jointFailure;
  }
  // Two charges too close for this substep ask for more of them, like a spring too stiff for it.
  if (!settings.atSubstepLimit && context.fastestFieldRate * (settings.fixedTimeStepSeconds / settings.substepCount) > MAXIMUM_FIELD_PHASE_PER_SUBSTEP) {
    return failure("UNSUPPORTED_SCENE_FEATURE", "numericalProfile.substeps", `Advancing tick ${tick + 1}: two bodies push each other too hard to follow accurately.`);
  }
  if (!settings.atSubstepLimit && context.fastestTurnRate * (settings.fixedTimeStepSeconds / settings.substepCount) > MAXIMUM_TURN_PER_STEP) {
    return failure("UNSUPPORTED_SCENE_FEATURE", "numericalProfile.substeps", `Advancing tick ${tick + 1}: a magnetic field turns a body too fast to follow accurately.`);
  }
  // Like scheduled pushes, a joint on a touching body acts only after the drift, so friction can hold against it.
  const touchable = settings.movingBodiesCollide ? jointBodies : staticSurfaces;
  const touchingIds = new Map<string, boolean>();
  const isTouching = (id: string) => {
    let answer = touchingIds.get(id);
    if (answer === undefined) {
      const body = jointBodies.find((candidate) => candidate.id === id);
      answer = body?.kind === "dynamic" && touchesAny(body, touchable, touchTests);
      touchingIds.set(id, answer);
    }
    return answer;
  };
  const onTouchingBody = (joint: SpringJoint | RodJoint | RopeJoint) => isTouching(joint.bodyAId) || isTouching(joint.bodyBId);
  const lateSprings = springs.filter(onTouchingBody);
  const splitSprings = springs.filter((spring) => !lateSprings.includes(spring));
  const freeLengths = context.joints
    .flatMap((state) => (state.kind === "rod" || (state.kind === "rope" && state.joint.pulley === undefined) ? [state] : []))
    .filter(({ joint }) => !onTouchingBody(joint));
  context.springDampingLossJoules += applySprings(splitSprings, jointBodies, internalTimeStepSeconds / 2, true, context.springStiffnessScale);

  applyScheduledPushes(jointBodies, substepStartSeconds, substepEndSeconds, true, touchTests, context);
  const turnedGroups = turnGroups(context, internalTimeStepSeconds);
  const movingBodies: MutableDynamicBody[] = [];
  for (const body of context.sortedBodies) {
    if (body.kind === "dynamic" && !weldedAtStart.has(body.id)) {
      movingBodies.push(body);
    }
  }

  if (freeLengths.length > 0) {
    const endPositions = new Map(movingBodies.map((body) => [body.id, smoothMotion(body, internalTimeStepSeconds, settings, collectBodyForces(body, internalTimeStepSeconds, context)).positionMeters]));
    for (const cluster of context.weldClusters) {
      const { moved } = stepGroup(cluster, substepEndSeconds, context);
      for (const member of cluster.members) {
        endPositions.set(member.bodyId, memberPosition(member, moved.positionMeters, moved.angleRadians));
      }
    }
    aimLengths(freeLengths, jointBodies, endPositions, internalTimeStepSeconds);
  }

  context.pressedPairs = new Map();
  context.pressedPulls = new Map();
  if (context.fieldForces.size > 0 && settings.movingBodiesCollide) {
    const sortedFree = context.sortedBodies.filter((body) => !weldedAtStart.has(body.id));
    context.pressedPairs = aimPressedPairs(sortedFree, (body) => body.kind === "static" ? body.pose : smoothMotion(body, internalTimeStepSeconds, settings, collectBodyForces(body, internalTimeStepSeconds, context)), internalTimeStepSeconds, context);
    // Between two touching ends the straight path cuts inside the curve, which is no hit.
    [...context.pressedPairs.keys()].forEach((pair) => handledPairs.add(pair));
  }

  //  Make one card per moving body, with its first plan.
  const cards: PlannedBody[] = [];
  for (const body of movingBodies) {
    const forces = collectBodyForces(body, remainingTimeSeconds, context);
    noteRegionForces(context, [body.id], forces.region);
    const endAfterKick = (change: Vector2, spinChange: number) => smoothMotion({ ...body, velocity: { linearMetersPerSecond: { x: body.velocity.linearMetersPerSecond.x + change.x, y: body.velocity.linearMetersPerSecond.y + change.y }, angularRadiansPerSecond: body.velocity.angularRadiansPerSecond + spinChange } }, remainingTimeSeconds, settings, forces);
    const aimedImpulses = aimAtArcs(body, staticSurfaces, endAfterKick, remainingTimeSeconds, (forces.region?.turn.z ?? 0) !== 0, context);
    const plan = planBodyMotion(body, forces, remainingTimeSeconds, context);
    if (!plan.ok) {
      return plan;
    }
    cards.push({
      body,
      forces,
      handledSurfaceIds: new Set(context.pressedPairs.size === 0 ? [] : staticSurfaces.map(({ id }) => id).filter((id) => context.pressedPairs.has(bodyPairKey(id, body.id)))),
      aimedImpulses,
      plan: plan.value,
      eventAdvanceCount: 0,
      hitBall: false,
      stalledHits: 0,
    });
  }

  // Balls are swept and hit in this loop, and joints pass a hit on. A loose box takes no part, so it is not stopped at every
  // hit: it moves once, after the loop, along the path planned here.
  const jointedIds = new Set(context.joints.flatMap((state) => jointBodyIds(state.joint)));
  const looseBoxes = cards.filter(({ body, forces }) => body.shape.kind === "box" && !jointedIds.has(body.id) && forces.interactions.length === 0 && forces.region === undefined);
  if (looseBoxes.length > 0) {
    cards.splice(0, cards.length, ...cards.filter((card) => !looseBoxes.includes(card)));
  }

  let nearbyBalls = startNearbyBalls(cards);
  let settleTogether = false;
  while (remainingTimeSeconds > EVENT_TIME_TOLERANCE_SECONDS) {
    //  What happens first in the whole world?
    let event = findEarliestWorldEvent(
      cards,
      nearbyBalls,
      staticSurfaces,
      context.staticBounds,
      handledPairs,
      remainingTimeSeconds,
      settings.movingBodiesCollide,
    );

    // A ball in a crowd, or at rest, that is already in 8 hits this substep takes no more: the rest of the substep is
    // settled together with what it touches below. So is any body whose hits come with no time passing between them.
    if (event !== undefined && event.kind === "surface") {
      const struck = event.body;
      const capped = cards.find((card) => card.body === struck);
      const slow = Math.hypot(struck.velocity.linearMetersPerSecond.x, struck.velocity.linearMetersPerSecond.y) <= restingSpeed(contactToleranceMeters(struck, event.contact.surface), pullOn(context, struck), internalTimeStepSeconds);
      if (capped !== undefined && ((capped.eventAdvanceCount >= MAXIMUM_EVENT_ADVANCES_PER_SUBSTEP && (capped.hitBall || slow)) || capped.stalledHits >= MAXIMUM_STALLED_EVENTS_PER_SUBSTEP)) {
        settleTogether = true;
        event = undefined;
      } else if (capped !== undefined && event.timeOffsetSeconds < STALLED_EVENT_SECONDS) {
        capped.stalledHits += 1;
      }
    }

    //  How long this segment is: up to the hit, or all the time left if nothing happens.
    let segmentDurationSeconds = remainingTimeSeconds;
    if (event !== undefined) {
      segmentDurationSeconds = event.timeOffsetSeconds;
    }
    const segmentStartTimeSeconds = substepStartSeconds + substepElapsedSeconds;

    // Take every path to the substep end before any body moves: a hit on a jointed ball changes other bodies too.
    const fullMotions = segmentDurationSeconds === remainingTimeSeconds ? cards.map((card) => card.plan.fullMotion ?? smoothMotion(card.body, remainingTimeSeconds, settings, card.forces)) : undefined;

    //  Move EVERY body by the same segment; only the body in a wall hit gets that hit.
    for (const [cardIndex, card] of cards.entries()) {
      let staticContact: SelectedStaticContact | undefined = undefined;
      if (
        event !== undefined &&
        event.kind === "surface" &&
        event.body === card.body
      ) {
        staticContact = event.contact;
      }

      const segment: MotionSegment = {
        segmentDurationSeconds,
        segmentStartTimeSeconds,
        positionAtTime: card.plan.positionAtTime,
        maximumSpeedMetersPerSecond: card.plan.maximumSpeedMetersPerSecond,
      };
      const moveFailure = advanceBodySegment(
        card,
        segment,
        fullMotions?.[cardIndex],
        staticContact,
        context,
      );
      if (moveFailure !== undefined) {
        return moveFailure;
      }
    }

    // Two balls hit: solve them together with every other ball pair touching now, and don't find those touches again this substep.
    if (event !== undefined && event.kind === "circlePair") {
      const touchingPairs = findTouchingCirclePairs(
        cards,
        event,
        settings.restitutionSpeedThresholdMetersPerSecond,
      );
      for (const contact of touchingPairs) {
        handledPairs.add(bodyPairKey(contact.bodyA.id, contact.bodyB.id));
      }
      solveAndRecordContacts(
        touchingPairs,
        segmentStartTimeSeconds + segmentDurationSeconds,
        context,
      );
      for (const card of cards) {
        if (card.body === event.bodyA || card.body === event.bodyB) {
          card.hitBall = true;
        }
      }
      // Bodies the hit welded follow their group from here on, which moves them at the substep end.
      const welded = weldedBodyIds(context.weldClusters);
      if (cards.some((card) => welded.has(card.body.id))) {
        cards.splice(0, cards.length, ...cards.filter((card) => !welded.has(card.body.id)));
        nearbyBalls = startNearbyBalls(cards);
      }
    }

    //  Use up the time of this segment; stop if nothing happened.
    substepElapsedSeconds += segmentDurationSeconds;
    remainingTimeSeconds = Math.max(
      0,
      remainingTimeSeconds - segmentDurationSeconds,
    );
    if (event === undefined) {
      break;
    }

    //  Bodies moved and maybe bounced, so update every card's plan for the time that's left.
    for (const card of cards) {
      // A hit that held the body took it out of its old plan.
      const justHeld = cannotMove(card.body) && !card.forces.gravityAfterDrift;
      const mayCrossRegion = settings.regions.length > 0 && (card.body.chargeCoulombs ?? 0) !== 0;
      if (justHeld || mayCrossRegion) {
        card.forces = collectBodyForces(card.body, remainingTimeSeconds, context);
        noteRegionForces(context, [card.body.id], card.forces.region);
      }
      const plan = justHeld || mayCrossRegion ? planBodyMotion(card.body, card.forces, remainingTimeSeconds, context) : replanBodyMotion(card, remainingTimeSeconds, context);
      if (!plan.ok) {
        return plan;
      }
      card.plan = plan.value;
    }
  }

  for (const card of looseBoxes) {
    const moveFailure = advanceBodySegment(card, { segmentDurationSeconds: internalTimeStepSeconds, segmentStartTimeSeconds: substepStartSeconds, positionAtTime: card.plan.positionAtTime, maximumSpeedMetersPerSecond: card.plan.maximumSpeedMetersPerSecond }, card.plan.fullMotion, undefined, context);
    if (moveFailure !== undefined) {
      return moveFailure;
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
          touching.push(...contactsBetween(first, second, settings.restitutionSpeedThresholdMetersPerSecond, context.substepStartVelocities));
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
    const pointFailure = advancePoints(context, startPositions, substepStartSeconds, internalTimeStepSeconds);
    if (pointFailure !== undefined) {
      return pointFailure;
    }
  }

  // bodies inside a group never touch each other as contacts
  const weldedNow = weldedBodyIds(context.weldClusters);
  const freeBodies = context.sortedBodies.filter((body) => !weldedNow.has(body.id));

  // a box or group at rest on something takes its gravity here, with the other pushes, so friction and the normal push answer before it moves
  for (const body of freeBodies) {
    if (body.kind === "dynamic" && context.supportedBoxIds.has(body.id)) {
      const gravity = gravityOn(body, context);
      body.velocity.linearMetersPerSecond.x += gravity.x * internalTimeStepSeconds;
      body.velocity.linearMetersPerSecond.y += gravity.y * internalTimeStepSeconds;
    }
  }
  for (const cluster of context.weldClusters) {
    if (context.supportedBoxIds.has(cluster.id)) {
      const gravity = gravityOn(cluster.body, context);
      cluster.body.velocity.linearMetersPerSecond.x += gravity.x * internalTimeStepSeconds;
      cluster.body.velocity.linearMetersPerSecond.y += gravity.y * internalTimeStepSeconds;
      placeWeldMembers(cluster, bodies.filter((body): body is MutableDynamicBody => body.kind === "dynamic"));
    }
  }

  pushSupported(context, internalTimeStepSeconds);

  // scheduled pushes land just before the contact solve so friction can hold against them
  applyScheduledPushes(context.jointBodies, substepStartSeconds, substepEndSeconds, false, startTouchTests(context.placedTracks), context);
  finishFieldPushes(context, internalTimeStepSeconds, turnedGroups);
  context.springDampingLossJoules += applySprings(splitSprings, context.jointBodies, internalTimeStepSeconds / 2, false, context.springStiffnessScale);
  context.springDampingLossJoules += applySprings(lateSprings, context.jointBodies, internalTimeStepSeconds, false, context.springStiffnessScale);

  // Groups touch the world through their members but move as one rigid body.
  const groupOf = new Map<string, WeldCluster>();
  for (const cluster of context.weldClusters) {
    for (const member of cluster.members) {
      groupOf.set(member.bodyId, cluster);
    }
  }
  const dynamicBodies = bodies.filter((body): body is MutableDynamicBody => body.kind === "dynamic");

  solveAndRecordContacts(
    [
      ...findBoxContacts(freeBodies, settings.restitutionSpeedThresholdMetersPerSecond, settings.movingBodiesCollide, context.substepStartVelocities, context.placedTracks, context.pressedPairs),
      ...findWeldedContacts(context.sortedBodies, groupOf, settings.restitutionSpeedThresholdMetersPerSecond, settings.movingBodiesCollide, context.placedTracks),
    ],
    substepEndSeconds,
    context,
    () => {
      // Move each group's members with it, groups made by this solve included.
      for (const cluster of context.weldClusters) {
        placeWeldMembers(cluster, dynamicBodies);
      }
    },
    true,
  );

  noteRegionForces(context, [...context.regionForces.keys()], undefined);

  // Keep only this substep's pushes; pairs that came apart are forgotten.
  context.warmStarts = context.nextWarmStarts;
  context.nextWarmStarts = new Map();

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

// Mutate only the caller's draft bodies; successful observations are committed by the engine.
export function simulateTick(
  allBodies: readonly MutableBodyState[],
  insideTargetPairs: ReadonlySet<string>,
  tick: number,
  settings: StepSettings,
  interactions: ReadonlyMap<string, ForceInteraction>,
  userInteractionWorkJoules: number,
  warmStarts: ReadonlyMap<string, WarmStartImpulse>,
  collisionEnergyLosses: CollisionEnergyLosses,
  weldClusters: WeldCluster[],
  sinusoidalForceWorkJoules: number,
  joints: readonly JointState[],
  energyLosses: EnergyLosses,
): EngineResult<TickObservations> {
  const points = allBodies.filter((body): body is MutableDynamicBody => body.kind === "dynamic" && body.point === true);
  const bodies = points.length === 0 ? allBodies : allBodies.filter((body) => body.kind === "static" || !body.point);
  const sortedBodies = [...bodies].sort((left, right) => left.id.localeCompare(right.id));
  const staticSurfaces = sortedBodies.filter((body): body is MutableStaticBody => body.kind === "static");
  const placedTracks = new Map(staticSurfaces.flatMap(({ id, pose, shape }) => (shape.kind === "track" ? [[id, placeTrack({ pose, shape })] as const] : [])));
  const orderedInteractions = Array.from(interactions.values());
  orderedInteractions.sort((left, right) =>
    left.interactionId.localeCompare(right.interactionId),
  );

  const context: TickContext = {
    tick,
    settings,
    internalTimeStepSeconds:
      settings.fixedTimeStepSeconds / settings.substepCount,
    staticSurfaces,
    staticBounds: staticSurfaces.map((surface) => placedTracks.get(surface.id) ?? boundsOf(surface)),
    placedTracks,
    nextInsideTargetPairs: new Set(insideTargetPairs),
    tickEvents: [],
    tickContacts: [],
    interactions: orderedInteractions,
    userInteractionWorkJoules,
    warmStarts,
    nextWarmStarts: new Map(),
    substepStartVelocities: new Map(),
    hitBodyIds: new Set(),
    restitutionLossJoules: collisionEnergyLosses.restitutionLossJoules,
    frictionLossJoules: collisionEnergyLosses.frictionLossJoules,
    weldClusters,
    tickWelds: [],
    weldLossJoules: collisionEnergyLosses.weldLossJoules,
    sinusoidalForceWorkJoules,
    dragLossJoules: energyLosses.dragLossJoules,
    springDampingLossJoules: energyLosses.springDampingLossJoules,
    springStiffnessScale: 1,
    ropeLossJoules: energyLosses.ropeLossJoules,
    joints,
    bodies,
    sortedBodies,
    jointBodies: withGroupViews(bodies, weldClusters),
    points,
    ordinaryBodies: bodies,
    pointReactions: new Map(),
    fieldSources: allBodies.filter((body) => (body.chargeCoulombs ?? 0) !== 0 || (body.kind === "static" && (body.attractingMassKilograms ?? 0) !== 0)),
    fieldForces: new Map(),
    fieldAccelerations: new Map(),
    pressedPairs: new Map(),
    pressedPulls: new Map(),
    fastestFieldRate: 0,
    electricPulls: new Map(),
    fastestTurnRate: 0,
    regionForces: new Map(),
    fieldWorkJoules: energyLosses.fieldWorkJoules,
    pulledBodyIds: new Set(),
    supportedBoxIds: new Set(),
  };

  // The substeps work only with the bodies, joints and weld groups that are awake; a sleeper wakes when something could reach it.
  let active = awakeBodies(bodies);
  const links = sleepLinks(joints, weldClusters);
  const groupOrder = weldClusters.map((cluster) => cluster.id);
  let sleepingGroups = takeSleepingGroups(weldClusters, bodies);
  context.joints = awakeJoints(joints, bodies);
  const tickStartSeconds = tick * settings.fixedTimeStepSeconds;
  const nominalSeconds = context.internalTimeStepSeconds;
  for (
    let substepIndex = 0;
    substepIndex < settings.substepCount;
    substepIndex += 1
  ) {
    // Move the whole world together through this substep, in shorter steps while a box flies too fast to check at its end.
    let doneSeconds = 0;
    for (let piece = 0; ; piece += 1) {
      const remainingSeconds = nominalSeconds - doneSeconds;
      startFieldPushes(context);
      startRegionPushes(context, remainingSeconds);
      const stepSeconds = piece < MAXIMUM_PIECES_PER_SUBSTEP ? flightStep(active, remainingSeconds, context) : remainingSeconds;
      const last = stepSeconds >= remainingSeconds;
      const startSeconds = tickStartSeconds + substepIndex * nominalSeconds + doneSeconds;
      const endSeconds = last ? tickStartSeconds + (substepIndex + 1) * nominalSeconds : startSeconds + stepSeconds;
      const pieceSeconds = last ? remainingSeconds : stepSeconds;
      if (wakeSleepersNear(bodies, pieceSeconds, largestPull(active, context), links)) {
        active = awakeBodies(bodies);
        sleepingGroups = returnGroups(weldClusters, sleepingGroups, groupOrder, bodies);
        context.joints = awakeJoints(joints, bodies);
        startFieldPushes(context);
      }
      if (context.bodies !== active) {
        context.bodies = active;
        context.sortedBodies = awakeBodies(sortedBodies);
        context.jointBodies = withGroupViews(active, weldClusters);
      }
      const substepFailure = advanceWorldSubstep(active, startSeconds, endSeconds, pieceSeconds, context);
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
      insideTargetPairs: context.nextInsideTargetPairs,
      events: context.tickEvents,
      contacts: context.tickContacts,
      userInteractionWorkJoules: context.userInteractionWorkJoules,
      warmStarts: new Map(context.warmStarts),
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
