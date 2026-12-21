// Runs the physics for one tick on a draft copy of the world. The tick is cut into substeps; in each, every body
// is planned to fly freely, the world is moved forward to the earliest hit (found by hits.ts), that hit is
// handled, and the rest of the substep is replanned, so fast balls never pass through anything. Scheduled pushes
// and springs land here, and at the substep end contact-solve.ts settles contacts, welds and joints. It never commits:
// engine.ts decides whether the draft becomes the real state.
import type { CollisionEnergyLosses, ContactObservation, RodJoint, RopeJoint, SnapshotEvent, SpringJoint, Vector2, WeldObservation } from "@eureka/contracts";
import type { MutableBodyState, MutableDynamicBody, MutableStaticBody } from "./body-state.js";
import type { EnergyLosses } from "./energy.js";
import { aimLengths, applySprings, dragGroupMotion, groupInteractions, maximumSpringRate, memberPosition, noteSlackPieces, placeWeldMembers, weldedBodyIds, withGroupViews, type JointState, type WeldCluster } from "./constraints.js";
import { failure, type EngineFailure, type EngineResult } from "./diagnostics.js";
import { integrateSmoothMotion, momentOfInertia, sinusoidalImpulse, type ForceInteraction } from "./mechanics.js";
import { EVENT_TIME_TOLERANCE_SECONDS, type StepSettings, type WarmStartImpulse, type TickContext, type SelectedStaticContact, type MotionSegment, recordedVelocity, bodyPairKey, type BodyForces, type BodyMotionPlan } from "./tick-context.js";
import { recordTargetEntries, updateTargetMembership } from "./targets.js";
import { aimAtArcs, applyStaticContact, maintainHandledSupports, type PlannedBody, findEarliestWorldEvent } from "./hits.js";
import { solveAndRecordContacts, findTouchingCirclePairs, findBoxContacts, contactsBetween, findWeldedContacts } from "./contact-solve.js";
import { applyImpulseToBody, kineticEnergy } from "./solver.js";
import { trackLengthMeters } from "./track.js";

const MAXIMUM_EVENT_ADVANCES_PER_SUBSTEP = 8;

// Limits that keep a spring within about 0.5%: the period error is about (ω·h)²/24,
// and the error of a strongly damped creep about (c·h/m)²/12.
const MAXIMUM_SPRING_PHASE_PER_SUBSTEP = Math.sqrt(24 * 0.005);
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
    gravityMetersPerSecondSquared: forces.gravityAfterDrift ? { x: 0, y: 0 } : settings.gravityMetersPerSecondSquared,
    linearDragKilogramsPerSecond: settings.linearDragKilogramsPerSecond,
    timeStepSeconds,
    angleRadians: body.pose.angleRadians,
    angularRadiansPerSecond: body.velocity.angularRadiansPerSecond,
    momentOfInertiaKilogramMetersSquared: momentOfInertia(body.massKilograms, body.shape, body.declaredMomentOfInertiaKilogramMetersSquared),
    interactions: forces.interactions,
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
  context: TickContext,
): BodyForces {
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
    maximumInteractionAcceleration,
    interactionDampingRate,
  };
}

// Build the free-flight path and speed limit that the contact sweeps need.
function planBodyMotion(
  body: MutableDynamicBody,
  forces: BodyForces,
  remainingTimeSeconds: number,
  context: TickContext,
): EngineResult<BodyMotionPlan> {
  const { tick, settings } = context;
  const gravity = settings.gravityMetersPerSecondSquared;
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
  const constantAcceleration = forces.interactions.length > 0 || settings.linearDragKilogramsPerSecond > 0 ? undefined : forces.gravityAfterDrift ? { x: 0, y: 0 } : gravity;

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

// Move one body forward by one segment (subset time between events) of the world loop, and apply its wall hit if it has one.
function advanceBodySegment(
  mover: PlannedBody,
  segment: MotionSegment,
  remainingTimeSeconds: number,
  staticContact: SelectedStaticContact | undefined,
  context: TickContext,
): EngineFailure | undefined {
  const body = mover.body;
  const interactions = mover.forces.interactions;
  const { tick, settings, staticSurfaces } = context;

  //  Record targets the body enters during this segment.
  recordTargetEntries(body, segment, staticContact, context);

  // End of the segment: reuse the full path if the segment is all the time left, otherwise recompute.
  let nextMotion = mover.plan.fullMotion;
  if (segment.segmentDurationSeconds !== remainingTimeSeconds) {
    nextMotion = smoothMotion(
      body,
      segment.segmentDurationSeconds,
      settings,
      mover.forces,
    );
  }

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

// Boxes are only checked at the end of each substep, so stop a box that could move far enough to skip through something thin.
function checkBoxMotionLimit(
  cards: readonly PlannedBody[],
  bodies: readonly MutableBodyState[],
  substepSeconds: number,
  tick: number,
): EngineFailure | undefined {
  // Find the thinnest thing in the scene: the short side of a box or the width of a ball.
  let thinnestMeters = Infinity;
  for (const body of bodies) {
    if (body.shape.kind === "circle") {
      thinnestMeters = Math.min(thinnestMeters, 2 * body.shape.radiusMeters);
    } else if (body.shape.kind === "box") {
      thinnestMeters = Math.min(
        thinnestMeters,
        body.shape.widthMeters,
        body.shape.heightMeters,
      );
    }
  }

  // A box may move at most half of that between two checks, so any overlap is still seen.
  const limitMeters = thinnestMeters / 2;

  for (const card of cards) {
    const shape = card.body.shape;
    if (shape.kind !== "box") {
      continue;
    }

    // The corner moves fastest: the box's own speed plus spin times the distance to the corner.
    const cornerDistance =
      Math.hypot(shape.widthMeters, shape.heightMeters) / 2;
    const spin = Math.abs(card.body.velocity.angularRadiansPerSecond);
    const travelMeters =
      (card.plan.maximumSpeedMetersPerSecond + spin * cornerDistance) *
      substepSeconds;

    if (travelMeters > limitMeters) {
      return failure(
        "UNSUPPORTED_SCENE_FEATURE",
        "numericalProfile.substeps",
        `Advancing tick ${tick + 1}: box "${card.body.id}" moves too far in one substep to check its contacts safely.`,
        card.body.id,
      );
    }
  }

  return undefined;
}

// Whether the body, or any member of the group it is welded into, touches something outside that group.
function touchesAny(body: MutableBodyState, others: readonly MutableBodyState[]): boolean {
  const group = body.kind === "dynamic" ? body.weldGroup : undefined;
  const inGroup = (other: MutableBodyState) => group !== undefined && other.kind === "dynamic" && other.weldGroup === group;
  return others.some((mate) => (mate === body || inGroup(mate)) && others.some((other) => other !== mate && !inGroup(other) && contactsBetween(mate, other, 0).length > 0));
}

// The boxes and welded groups at rest on something: touching it and moving less than gravity adds in one substep.
// Gravity alone must not move them, or they creep before the contact can hold them. Everything in a touching group
// changes order together, so a stack never has some boxes feel gravity before the solve and others after it: one fast
// box, a ball, or a box on a joint keeps the whole group in the usual order. A group is named by its own id.
function restingBoxes(bodies: readonly MutableBodyState[], context: TickContext): Set<string> {
  const jointed = new Set(context.joints.flatMap((state) => {
    if (state.kind === "pin") {
      return [state.joint.bodyId];
    }
    // A slack rope holds nothing, so the body on it is as free as any other.
    return state.kind === "rope" && state.slackAtStart.every(Boolean) ? [] : [state.joint.bodyAId, state.joint.bodyBId, ...(state.kind === "rope" && state.joint.pulley !== undefined ? [state.joint.pulley.bodyId] : [])];
  }));
  const gravity = context.settings.gravityMetersPerSecondSquared;
  const kickMetersPerSecond = Math.hypot(gravity.x, gravity.y) * context.internalTimeStepSeconds;
  const touchable = context.settings.movingBodiesCollide ? bodies : context.staticSurfaces;
  const reach = (item: MutableBodyState) => (item.shape.kind === "circle" ? item.shape.radiusMeters : item.shape.kind === "track" ? trackLengthMeters(item.shape) : Math.hypot(item.shape.widthMeters, item.shape.heightMeters) / 2);
  const groupOf = new Map(context.weldClusters.flatMap((cluster) => cluster.members.map((member) => [member.bodyId, cluster.id] as const)));
  const keyOf = (item: MutableBodyState) => groupOf.get(item.id) ?? item.id;
  const slow = (speed: number, spin: number, reachMeters: number) => speed + Math.abs(spin) * reachMeters < kickMetersPerSecond;

  // Each candidate with the bodies it is made of.
  const candidates = new Map<string, readonly MutableBodyState[]>();
  for (const body of bodies) {
    if (body.kind === "dynamic" && body.shape.kind === "box" && !groupOf.has(body.id) && !jointed.has(body.id) && slow(Math.hypot(body.velocity.linearMetersPerSecond.x, body.velocity.linearMetersPerSecond.y), body.velocity.angularRadiansPerSecond, reach(body))) {
      candidates.set(body.id, [body]);
    }
  }
  for (const cluster of context.weldClusters) {
    const parts = bodies.filter((body) => groupOf.get(body.id) === cluster.id);
    const { velocity } = cluster.body;
    const reachMeters = Math.max(...cluster.members.map((member) => Math.hypot(member.offsetMeters.x, member.offsetMeters.y) + reach(parts.find((part) => part.id === member.bodyId) ?? cluster.body)));
    if (!parts.some((part) => jointed.has(part.id)) && slow(Math.hypot(velocity.linearMetersPerSecond.x, velocity.linearMetersPerSecond.y), velocity.angularRadiansPerSecond, reachMeters)) {
      candidates.set(cluster.id, parts);
    }
  }

  const resting = new Map<string, readonly MutableBodyState[]>();
  for (const [key, parts] of candidates) {
    const near = (part: MutableBodyState, other: MutableBodyState) => Math.hypot(other.pose.positionMeters.x - part.pose.positionMeters.x, other.pose.positionMeters.y - part.pose.positionMeters.y) <= reach(part) + reach(other) + 1e-3;
    const touching = touchable.filter((other) => keyOf(other) !== key && parts.some((part) => near(part, other) && contactsBetween(part, other, 0).length > 0));
    if (touching.length > 0) {
      resting.set(key, touching);
    }
  }
  // Drop every box that touches a moving body outside the group, until the group is closed.
  for (let changed = true; changed; ) {
    changed = false;
    for (const [key, touching] of resting) {
      if (touching.some((other) => other.kind === "dynamic" && !resting.has(keyOf(other)))) {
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
    const touching = touchesAny(body, bodies);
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

// Ask for more substeps when a spring acts too fast for this one.
function checkSprings(
  springs: readonly SpringJoint[],
  bodies: readonly MutableBodyState[],
  substepSeconds: number,
  tick: number,
): EngineFailure | undefined {
  const phase = Math.sqrt(maximumSpringRate(springs, bodies, (spring) => spring.stiffnessNewtonsPerMeter)) * substepSeconds;
  const decay = maximumSpringRate(springs, bodies, (spring) => spring.dampingNewtonSecondsPerMeter) * substepSeconds;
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
  const moved = integrateSmoothMotion({
    positionMeters: body.pose.positionMeters,
    velocityMetersPerSecond: first.velocityMetersPerSecond,
    massKilograms: body.massKilograms,
    gravityMetersPerSecondSquared: context.supportedBoxIds.has(cluster.id) ? { x: 0, y: 0 } : settings.gravityMetersPerSecondSquared,
    linearDragKilogramsPerSecond: 0,
    timeStepSeconds: seconds,
    angleRadians: body.pose.angleRadians,
    angularRadiansPerSecond: first.angularRadiansPerSecond,
    momentOfInertiaKilogramMetersSquared: inertia,
    interactions: groupInteractions(cluster, context.interactions),
  });
  const last = decayed(moved.angleRadians, moved.velocityMetersPerSecond, moved.angularRadiansPerSecond);
  return {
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
    const { moved, last, dragLossJoules } = stepGroup(cluster, endTimeSeconds, context);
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

// Move the whole world through one substep: pause at every hit, in time order, until the substep ends.
function advanceWorldSubstep(
  bodies: readonly MutableBodyState[],
  substepIndex: number,
  context: TickContext,
): EngineFailure | undefined {
  const { tick, settings, internalTimeStepSeconds, staticSurfaces } = context;
  let remainingTimeSeconds = internalTimeStepSeconds;
  let substepElapsedSeconds = 0;
  const handledPairs = new Set<string>();
  context.hitBodyIds = new Set();
  context.substepStartVelocities = new Map(
    bodies.map((body) => [body.id, recordedVelocity(body)]),
  );

  // Pick out the moving bodies and sort them by name (so in every pair, A is the name that sorts first).
  // welded bodies move with their group at the substep end
  const weldedAtStart = weldedBodyIds(context.weldClusters);
  const jointBodies = context.jointBodies;
  noteSlackPieces(context.joints, jointBodies);
  context.supportedBoxIds = restingBoxes(bodies, context);
  const substepStartSeconds = tick * settings.fixedTimeStepSeconds + substepIndex * internalTimeStepSeconds;
  const substepEndSeconds = tick * settings.fixedTimeStepSeconds + (substepIndex + 1) * internalTimeStepSeconds;
  for (const cluster of context.weldClusters) {
    context.substepStartVelocities.set(cluster.id, recordedVelocity(cluster.body));
  }

  const springs = context.joints.flatMap((state) => (state.kind === "spring" ? [state.joint] : []));
  const jointFailure = checkSprings(springs, jointBodies, internalTimeStepSeconds, tick);
  if (jointFailure !== undefined) {
    return jointFailure;
  }
  // Like scheduled pushes, a joint on a touching body acts only after the drift, so friction can hold against it.
  const touchable = settings.movingBodiesCollide ? jointBodies : staticSurfaces;
  const onTouchingBody = (joint: SpringJoint | RodJoint | RopeJoint) => jointBodies.some((body) => body.kind === "dynamic" && (body.id === joint.bodyAId || body.id === joint.bodyBId) && touchesAny(body, touchable));
  const lateSprings = springs.filter(onTouchingBody);
  const splitSprings = springs.filter((spring) => !lateSprings.includes(spring));
  const freeLengths = context.joints
    .flatMap((state) => (state.kind === "rod" || (state.kind === "rope" && state.joint.pulley === undefined) ? [state] : []))
    .filter(({ joint }) => !onTouchingBody(joint));
  context.springDampingLossJoules += applySprings(splitSprings, jointBodies, internalTimeStepSeconds / 2, true);

  applyScheduledPushes(jointBodies, substepStartSeconds, substepEndSeconds, true, context);
  const movingBodies: MutableDynamicBody[] = [];
  for (const body of bodies) {
    if (body.kind === "dynamic" && !weldedAtStart.has(body.id)) {
      movingBodies.push(body);
    }
  }
  movingBodies.sort((left, right) => left.id.localeCompare(right.id));

  if (freeLengths.length > 0) {
    const endPositions = new Map(movingBodies.map((body) => [body.id, smoothMotion(body, internalTimeStepSeconds, settings, collectBodyForces(body, context)).positionMeters]));
    for (const cluster of context.weldClusters) {
      const { moved } = stepGroup(cluster, substepEndSeconds, context);
      for (const member of cluster.members) {
        endPositions.set(member.bodyId, memberPosition(member, moved.positionMeters, moved.angleRadians));
      }
    }
    aimLengths(freeLengths, jointBodies, endPositions, internalTimeStepSeconds);
  }

  //  Make one card per moving body, with its first plan.
  const cards: PlannedBody[] = [];
  for (const body of movingBodies) {
    const forces = collectBodyForces(body, context);
    const endAfterKick = (change: Vector2) => smoothMotion({ ...body, velocity: { ...body.velocity, linearMetersPerSecond: { x: body.velocity.linearMetersPerSecond.x + change.x, y: body.velocity.linearMetersPerSecond.y + change.y } } }, remainingTimeSeconds, settings, forces).positionMeters;
    const aimedImpulses = aimAtArcs(body, staticSurfaces, endAfterKick, remainingTimeSeconds, context);
    const plan = planBodyMotion(body, forces, remainingTimeSeconds, context);
    if (!plan.ok) {
      return plan;
    }
    cards.push({
      body,
      forces,
      handledSurfaceIds: new Set<string>(),
      aimedImpulses,
      plan: plan.value,
      eventAdvanceCount: 0,
    });
  }

  // Stop before moving anything if a box is too fast to check safely.
  const motionFailure = checkBoxMotionLimit(
    cards,
    bodies,
    internalTimeStepSeconds,
    tick,
  );
  if (motionFailure !== undefined) {
    return motionFailure;
  }

  while (remainingTimeSeconds > EVENT_TIME_TOLERANCE_SECONDS) {
    //  What happens first in the whole world?
    const event = findEarliestWorldEvent(
      cards,
      staticSurfaces,
      handledPairs,
      remainingTimeSeconds,
      settings.movingBodiesCollide,
    );

    // Safety cap: a body already in 8 hits this substep must not take another one.
    if (event !== undefined) {
      for (const card of cards) {
        const inThisEvent =
          card.body.id === event.bodyAId || card.body.id === event.bodyBId;
        if (
          inThisEvent &&
          card.eventAdvanceCount >= MAXIMUM_EVENT_ADVANCES_PER_SUBSTEP
        ) {
          return failure(
            "UNRESOLVED_EVENT_LIMIT",
            "",
            `Advancing tick ${tick + 1} exceeded ${MAXIMUM_EVENT_ADVANCES_PER_SUBSTEP} event advances for body "${card.body.id}".`,
            card.body.id,
          );
        }
      }
    }

    //  How long this segment is: up to the hit, or all the time left if nothing happens.
    let segmentDurationSeconds = remainingTimeSeconds;
    if (event !== undefined) {
      segmentDurationSeconds = event.timeOffsetSeconds;
    }
    const segmentStartTimeSeconds =
      tick * settings.fixedTimeStepSeconds +
      substepIndex * internalTimeStepSeconds +
      substepElapsedSeconds;

    //  Move EVERY body by the same segment; only the body in a wall hit gets that hit.
    for (const card of cards) {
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
        remainingTimeSeconds,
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
          card.eventAdvanceCount += 1;
        }
      }
      // Bodies the hit welded follow their group from here on, which moves them at the substep end.
      const welded = weldedBodyIds(context.weldClusters);
      cards.splice(0, cards.length, ...cards.filter((card) => !welded.has(card.body.id)));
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
      const plan = planBodyMotion(
        card.body,
        card.forces,
        remainingTimeSeconds,
        context,
      );
      if (!plan.ok) {
        return plan;
      }
      card.plan = plan.value;
    }
  }

  // groups move as rigid bodies to the substep end; members follow
  const clusterFailure = advanceWeldGroups(substepEndSeconds, context);
  if (clusterFailure !== undefined) {
    return clusterFailure;
  }

  // bodies inside a group never touch each other as contacts
  const weldedNow = weldedBodyIds(context.weldClusters);
  const freeBodies = bodies.filter((body) => !weldedNow.has(body.id));

  // a box or group at rest on something takes its gravity here, with the other pushes, so friction and the normal push answer before it moves
  for (const body of freeBodies) {
    if (body.kind === "dynamic" && context.supportedBoxIds.has(body.id)) {
      body.velocity.linearMetersPerSecond.x += settings.gravityMetersPerSecondSquared.x * internalTimeStepSeconds;
      body.velocity.linearMetersPerSecond.y += settings.gravityMetersPerSecondSquared.y * internalTimeStepSeconds;
    }
  }
  for (const cluster of context.weldClusters) {
    if (context.supportedBoxIds.has(cluster.id)) {
      cluster.body.velocity.linearMetersPerSecond.x += settings.gravityMetersPerSecondSquared.x * internalTimeStepSeconds;
      cluster.body.velocity.linearMetersPerSecond.y += settings.gravityMetersPerSecondSquared.y * internalTimeStepSeconds;
      placeWeldMembers(cluster, bodies.filter((body): body is MutableDynamicBody => body.kind === "dynamic"));
    }
  }

  // scheduled pushes land just before the contact solve so friction can hold against them
  applyScheduledPushes(context.jointBodies, substepStartSeconds, substepEndSeconds, false, context);
  context.springDampingLossJoules += applySprings(splitSprings, context.jointBodies, internalTimeStepSeconds / 2, false);
  context.springDampingLossJoules += applySprings(lateSprings, context.jointBodies, internalTimeStepSeconds, false);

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
      ...findBoxContacts(freeBodies, settings.restitutionSpeedThresholdMetersPerSecond, settings.movingBodiesCollide, context.substepStartVelocities),
      ...findWeldedContacts(bodies, groupOf, settings.restitutionSpeedThresholdMetersPerSecond, settings.movingBodiesCollide),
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
  bodies: MutableBodyState[],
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
  const staticSurfaces: MutableStaticBody[] = [];

  for (const body of bodies) {
    if (body.kind === "static") {
      staticSurfaces.push(body);
    }
  }

  staticSurfaces.sort((left, right) => left.id.localeCompare(right.id));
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
    ropeLossJoules: energyLosses.ropeLossJoules,
    joints,
    bodies,
    jointBodies: withGroupViews(bodies, weldClusters),
    supportedBoxIds: new Set(),
  };

  for (
    let substepIndex = 0;
    substepIndex < settings.substepCount;
    substepIndex += 1
  ) {
    // Move the whole world together through this substep.
    const substepFailure = advanceWorldSubstep(bodies, substepIndex, context);
    if (substepFailure !== undefined) {
      return substepFailure;
    }
  }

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
      sinusoidalForceWorkJoules: context.sinusoidalForceWorkJoules,
      energyLosses: {
        dragLossJoules: context.dragLossJoules,
        springDampingLossJoules: context.springDampingLossJoules,
        ropeLossJoules: context.ropeLossJoules,
      },
    },
  };
}
