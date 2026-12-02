// Coordinate one draft tick without owning the engine's queue or committed state.
import type {
  ContactObservation,
  SnapshotEvent,
  TargetTrigger,
  Velocity,
  Vector2,
} from "@eureka/contracts";
import type {
  MutableBodyState,
  MutableDynamicBody,
  MutableStaticBody,
} from "./body-state.js";
import {
  boxBoxContact,
  CONTACT_TOLERANCE_METERS,
  type BoxState,
  findCircleContactCandidate,
  findStaticContactCandidate,
  type CircleContactCandidate,
  findTargetEntryCandidate,
  isCircleInsideTarget,
  resolveStaticContactVelocity,
  surfaceContactGeometry,
  type MovingCircleState,
  type StaticContactCandidate,
  cross,
  normalImpulseMagnitude,
  type ImpulseBody,
} from "./contacts.js";
import {
  failure,
  type EngineFailure,
  type EngineResult,
} from "./diagnostics.js";
import {
  integrateSmoothMotion,
  momentOfInertia,
  type ForceInteraction,
} from "./mechanics.js";

const MAXIMUM_EVENT_ADVANCES_PER_SUBSTEP = 8;
const EVENT_TIME_TOLERANCE_SECONDS = 1e-12;

export interface StepSettings {
  readonly fixedTimeStepSeconds: number;
  readonly substepCount: number;
  readonly gravityMetersPerSecondSquared: Vector2;
  readonly linearDragKilogramsPerSecond: number;
  readonly targets: readonly TargetTrigger[];
}

interface TickObservations {
  readonly insideTargetPairs: Set<string>;
  readonly events: SnapshotEvent[];
  readonly contacts: ContactObservation[];
  readonly userInteractionWorkJoules: number;
}

interface TickContext {
  readonly tick: number;
  readonly settings: StepSettings;
  readonly internalTimeStepSeconds: number;
  readonly staticSurfaces: readonly MutableStaticBody[];
  readonly nextInsideTargetPairs: Set<string>;
  readonly tickEvents: SnapshotEvent[];
  readonly tickContacts: ContactObservation[];
  readonly interactions: readonly ForceInteraction[];
  userInteractionWorkJoules: number;
}

interface SelectedStaticContact {
  readonly candidate: StaticContactCandidate;
  readonly surface: MutableStaticBody;
}

interface MotionSegment {
  readonly segmentDurationSeconds: number;
  readonly segmentStartTimeSeconds: number;
  readonly positionAtTime: (timeSeconds: number) => Vector2;
  readonly maximumSpeedMetersPerSecond: number;
}
function circleRadiusMeters(body: MutableDynamicBody): number {
  if (body.shape.kind !== "circle")
    throw new Error(
      "Internal error: a moving box reached circle-only contact code.",
    );
  return body.shape.radiusMeters;
}
// Give contact geometry only the projectile fields it needs.
function movingCircleState(body: MutableDynamicBody): MovingCircleState {
  return {
    id: body.id,
    radiusMeters: circleRadiusMeters(body),
    positionMeters: body.pose.positionMeters,
  };
}

// Preserve an unambiguous identity for each projectile-target pair.
function targetPairKey(bodyId: string, targetId: string): string {
  return JSON.stringify([bodyId, targetId]);
}

// Initialize sensor membership at creation and reset without emitting events.
export function collectInsideTargetPairs(
  bodies: readonly MutableBodyState[],
  targets: readonly TargetTrigger[],
): Set<string> {
  const pairs = new Set<string>();

  for (const body of bodies) {
    if (body.kind === "dynamic") {
      updateTargetMembership(body, targets, pairs);
    }
  }

  return pairs;
}

// Recompute membership for pairs involving changed bodies or targets without emitting entry events, as at creation.
export function refreshTargetMembership(
  pairs: Set<string>,
  bodies: readonly MutableBodyState[],
  targets: readonly TargetTrigger[],
  changedIds: ReadonlySet<string>,
): void {
  for (const pairKey of Array.from(pairs)) {
    const [bodyId, targetId] = JSON.parse(pairKey) as [string, string];

    if (changedIds.has(bodyId) || changedIds.has(targetId)) {
      pairs.delete(pairKey);
    }
  }

  for (const body of bodies) {
    if (body.kind !== "dynamic" || body.shape.kind !== "circle") {
      continue;
    }

    const circle = movingCircleState(body);

    for (const target of targets) {
      if (
        (changedIds.has(body.id) || changedIds.has(target.id)) &&
        isCircleInsideTarget(circle, target)
      ) {
        pairs.add(targetPairKey(body.id, target.id));
      }
    }
  }
}

// Translate a draft body's fields into the existing smooth-motion solver input.
function smoothMotion(
  body: MutableDynamicBody,
  timeStepSeconds: number,
  settings: StepSettings,
  interactions: readonly ForceInteraction[],
) {
  return integrateSmoothMotion({
    positionMeters: body.pose.positionMeters,
    velocityMetersPerSecond: body.velocity.linearMetersPerSecond,
    massKilograms: body.massKilograms,
    gravityMetersPerSecondSquared: settings.gravityMetersPerSecondSquared,
    linearDragKilogramsPerSecond: settings.linearDragKilogramsPerSecond,
    timeStepSeconds,
    angleRadians: body.pose.angleRadians,
    interactions,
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
    Number.isFinite(motion.interactionForceNewtons.x) &&
    Number.isFinite(motion.interactionForceNewtons.y)
  );
}

// Choose the earliest unhandled contact, retaining the existing time and ID rules.
function findEarliestContact(
  body: MutableDynamicBody,
  staticSurfaces: readonly MutableStaticBody[],
  handledSurfaceIds: ReadonlySet<string>,
  remainingTimeSeconds: number,
  positionAtTime: (timeSeconds: number) => Vector2,
  maximumSpeedMetersPerSecond: number,
): SelectedStaticContact | undefined {
  const circle = movingCircleState(body);
  const velocity = body.velocity.linearMetersPerSecond;
  let earliestContact: SelectedStaticContact | undefined;

  for (const surface of staticSurfaces) {
    const candidate = findStaticContactCandidate(
      circle,
      surface,
      remainingTimeSeconds,
      positionAtTime,
      maximumSpeedMetersPerSecond,
    );
    // A wall already hit this substep and still touching now is a resting support, not a new hit.
    if (
      candidate !== undefined &&
      candidate.timeOffsetSeconds <= EVENT_TIME_TOLERANCE_SECONDS &&
      handledSurfaceIds.has(surface.id)
    ) {
      continue;
    }

    if (
      candidate !== undefined &&
      candidate.timeOffsetSeconds <= EVENT_TIME_TOLERANCE_SECONDS &&
      velocity.x * candidate.normal.x + velocity.y * candidate.normal.y > 0
    ) {
      continue;
    }

    if (
      candidate !== undefined &&
      (earliestContact === undefined ||
        candidate.timeOffsetSeconds <
          earliestContact.candidate.timeOffsetSeconds ||
        (Math.abs(
          candidate.timeOffsetSeconds -
            earliestContact.candidate.timeOffsetSeconds,
        ) <= EVENT_TIME_TOLERANCE_SECONDS &&
          candidate.surfaceBodyId < earliestContact.candidate.surfaceBodyId))
    ) {
      earliestContact = { candidate, surface };
    }
  }

  return earliestContact;
}

// Record sensor crossings along the current segment without changing its motion.
function recordTargetEntries(
  body: MutableDynamicBody,
  segment: MotionSegment,
  earliestContact: SelectedStaticContact | undefined,
  context: TickContext,
): void {
  if (body.shape.kind !== "circle") return;
  const circle = movingCircleState(body);
  const {
    segmentDurationSeconds,
    segmentStartTimeSeconds,
    positionAtTime,
    maximumSpeedMetersPerSecond,
  } = segment;
  const { tick, nextInsideTargetPairs, tickEvents } = context;
  const targets = context.settings.targets;

  for (const target of targets) {
    const pairKey = targetPairKey(body.id, target.id);

    if (
      nextInsideTargetPairs.has(pairKey) &&
      !isCircleInsideTarget(circle, target)
    ) {
      nextInsideTargetPairs.delete(pairKey);
    }

    if (nextInsideTargetPairs.has(pairKey)) {
      continue;
    }

    const candidate = findTargetEntryCandidate(
      circle,
      target,
      segmentDurationSeconds,
      positionAtTime,
      maximumSpeedMetersPerSecond,
    );

    if (candidate === undefined) {
      continue;
    }

    let timeOffsetSeconds = candidate.timeOffsetSeconds;

    if (
      earliestContact !== undefined &&
      Math.abs(
        candidate.timeOffsetSeconds -
          earliestContact.candidate.timeOffsetSeconds,
      ) <= EVENT_TIME_TOLERANCE_SECONDS
    ) {
      timeOffsetSeconds = earliestContact.candidate.timeOffsetSeconds;
    }

    tickEvents.push({
      id:
        `targetEntered:${tick + 1}:${tickEvents.length}:` +
        `${candidate.bodyId}:${candidate.targetId}`,
      kind: "targetEntered",
      tick: tick + 1,
      timeSeconds: segmentStartTimeSeconds + timeOffsetSeconds,
      bodyId: candidate.bodyId,
      targetId: candidate.targetId,
    });
    nextInsideTargetPairs.add(pairKey);
  }
}
// A wall never moves, so its velocity in a contact record is always zero.
const STILL_VELOCITY: Velocity = {
  linearMetersPerSecond: { x: 0, y: 0 },
  angularRadiansPerSecond: 0,
};

// A copy of a moving body's velocity right now (a copy, so later changes don't alter the record).
function copyVelocity(body: MutableDynamicBody): Velocity {
  return {
    linearMetersPerSecond: { ...body.velocity.linearMetersPerSecond },
    angularRadiansPerSecond: body.velocity.angularRadiansPerSecond,
  };
}

// One readable, unique ID per contact record in a tick.
function contactId(
  tickNumber: number,
  index: number,
  bodyAId: string,
  bodyBId: string,
): string {
  return `contact:${tickNumber}:${index}:${bodyAId}:${bodyBId}`;
}
// Apply the existing contact response and append its event to the draft.
function applyStaticContact(
  body: MutableDynamicBody,
  earliestContact: SelectedStaticContact,
  segmentStartTimeSeconds: number,
  context: TickContext,
): void {
  const { tick, tickEvents } = context;

  const { candidate, surface } = earliestContact;
  const ballBefore = copyVelocity(body);

  // Preserve the first impact time until another explicit launch occurs.
  const contactTimeSeconds =
    segmentStartTimeSeconds + candidate.timeOffsetSeconds;

  if (body.flight.firstContactTimeSeconds === undefined) {
    body.flight = {
      ...body.flight,
      firstContactTimeSeconds: contactTimeSeconds,
    };
  }

  // Snap roundoff-sized localization error to exact tangency.
  body.pose.positionMeters.x =
    candidate.pointMeters.x + candidate.normal.x * circleRadiusMeters(body);
  body.pose.positionMeters.y =
    candidate.pointMeters.y + candidate.normal.y * circleRadiusMeters(body);

  tickEvents.push({
    id:
      `groundContact:${tick + 1}:${tickEvents.length}:` +
      `${candidate.bodyId}:${candidate.surfaceBodyId}`,
    kind: "groundContact",
    tick: tick + 1,
    timeSeconds: contactTimeSeconds,
    bodyId: candidate.bodyId,
    surfaceBodyId: candidate.surfaceBodyId,
    pointMeters: { ...candidate.pointMeters },
    normal: { ...candidate.normal },
  });

  const resolvedVelocity = resolveStaticContactVelocity(
    body.velocity.linearMetersPerSecond,
    candidate.normal,
    body.material.restitution,
    surface.material.restitution,
  );
  body.velocity.linearMetersPerSecond.x = resolvedVelocity.x;
  body.velocity.linearMetersPerSecond.y = resolvedVelocity.y;

  // Push the wall gave the ball along the wall-to-ball normal: J = m × (v_after − v_before) · n.
  const ballAfter = copyVelocity(body);
  const wallToBall = candidate.normal;
  const changeX =
    ballAfter.linearMetersPerSecond.x - ballBefore.linearMetersPerSecond.x;
  const changeY =
    ballAfter.linearMetersPerSecond.y - ballBefore.linearMetersPerSecond.y;
  const normalImpulse =
    body.massKilograms * (changeX * wallToBall.x + changeY * wallToBall.y);

  // A is the name that sorts first; the normal must point from A to B.
  const ballIsA = body.id.localeCompare(candidate.surfaceBodyId) < 0;
  let bodyAId = candidate.surfaceBodyId;
  let bodyBId = body.id;
  let normal = { x: wallToBall.x, y: wallToBall.y };
  let aBefore = STILL_VELOCITY;
  let bBefore = ballBefore;
  let aAfter = STILL_VELOCITY;
  let bAfter = ballAfter;
  if (ballIsA) {
    bodyAId = body.id;
    bodyBId = candidate.surfaceBodyId;
    normal = { x: -wallToBall.x, y: -wallToBall.y };
    aBefore = ballBefore;
    bBefore = STILL_VELOCITY;
    aAfter = ballAfter;
    bAfter = STILL_VELOCITY;
  }

  context.tickContacts.push({
    id: contactId(tick + 1, context.tickContacts.length, bodyAId, bodyBId),
    tick: tick + 1,
    timeSeconds: contactTimeSeconds,
    bodyAId,
    bodyBId,
    pointMeters: { ...candidate.pointMeters },
    normal,
    normalImpulseNewtonSeconds: normalImpulse,
    tangentImpulseNewtonSeconds: 0, // Topic 1 walls are frictionless
    bodyAVelocityBefore: aBefore,
    bodyBVelocityBefore: bBefore,
    bodyAVelocityAfter: aAfter,
    bodyBVelocityAfter: bAfter,
  });
}

// Keep previously handled supports from accumulating penetration.
function maintainHandledSupports(
  body: MutableDynamicBody,
  staticSurfaces: readonly MutableStaticBody[],
  handledSurfaceIds: ReadonlySet<string>,
): void {
  if (body.shape.kind !== "circle") return;
  for (const surface of staticSurfaces) {
    if (!handledSurfaceIds.has(surface.id)) {
      continue;
    }

    const geometry = surfaceContactGeometry(movingCircleState(body), surface);

    if (geometry.clearanceMeters < 0) {
      body.pose.positionMeters.x -=
        geometry.clearanceMeters * geometry.normal.x;
      body.pose.positionMeters.y -=
        geometry.clearanceMeters * geometry.normal.y;

      const inwardSpeed =
        body.velocity.linearMetersPerSecond.x * geometry.normal.x +
        body.velocity.linearMetersPerSecond.y * geometry.normal.y;

      if (inwardSpeed < 0) {
        body.velocity.linearMetersPerSecond.x -=
          inwardSpeed * geometry.normal.x;
        body.velocity.linearMetersPerSecond.y -=
          inwardSpeed * geometry.normal.y;
      }
    }
  }
}

// Carry endpoint membership forward so later segments emit only new entries.
function updateTargetMembership(
  body: MutableDynamicBody,
  targets: readonly TargetTrigger[],
  nextInsideTargetPairs: Set<string>,
): void {
  if (body.shape.kind !== "circle") return;
  const updatedCircle = movingCircleState(body);

  for (const target of targets) {
    const pairKey = targetPairKey(body.id, target.id);

    if (isCircleInsideTarget(updatedCircle, target)) {
      nextInsideTargetPairs.add(pairKey);
    } else {
      nextInsideTargetPairs.delete(pairKey);
    }
  }
}

// The user forces that push one body during this substep, collected once.
interface BodyForces {
  readonly interactions: ForceInteraction[];
  readonly maximumInteractionAcceleration: number;
  readonly interactionDampingRate: number;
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
    maximumInteractionAcceleration,
    interactionDampingRate,
  };
}

// How one body would move over the remaining time if nothing hit it.
interface BodyMotionPlan {
  //WHERE it ends up (and its speed there) at the END of the remaining time
  readonly fullMotion: ReturnType<typeof integrateSmoothMotion>;
  readonly positionAtTime: (timeSeconds: number) => Vector2;
  readonly maximumSpeedMetersPerSecond: number;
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
    forces.interactions,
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

  return {
    ok: true,
    value: {
      fullMotion,
      maximumSpeedMetersPerSecond,
      positionAtTime: (timeSeconds: number) =>
        smoothMotion(body, timeSeconds, settings, forces.interactions)
          .positionMeters,
    },
  };
}
// per moving body for the whole substep: the body, its forces, its current plan, and its hits so far.
interface PlannedBody {
  readonly body: MutableDynamicBody;
  readonly forces: BodyForces;
  readonly handledSurfaceIds: Set<string>;
  plan: BodyMotionPlan; // updated after every hit
  eventAdvanceCount: number; // hits so far this substep
}

// A ball hits a wall or floor.
interface SurfaceEvent {
  readonly kind: "surface";
  readonly timeOffsetSeconds: number; // when (from the start of what's left of the substep)
  readonly bodyAId: string; // first name alphabetically
  readonly bodyBId: string; // second name alphabetically
  readonly body: MutableDynamicBody; // the ball
  readonly contact: SelectedStaticContact; // the wall and the hit details
}

// Two balls touch.
interface CirclePairEvent {
  readonly kind: "circlePair";
  readonly timeOffsetSeconds: number;
  readonly bodyAId: string;
  readonly bodyBId: string;
  readonly bodyA: MutableDynamicBody;
  readonly bodyB: MutableDynamicBody;
  readonly candidate: CircleContactCandidate; // when/where/which way
}

type WorldEvent = SurfaceEvent | CirclePairEvent;

// Return the two names in alphabetical order, so A is always the one that sorts first
function orderedPair(firstId: string, secondId: string): string[] {
  if (
    firstId.localeCompare(secondId) <= 0
  ) // negative means firstId before secondId
  {
    return [firstId, secondId];
  } else {
    return [secondId, firstId];
  }
}

function bodyPairKey(firstId: string, secondId: string): string {
  return JSON.stringify(orderedPair(firstId, secondId));
}

// Should `candidate` replace `current` as the earliest event so far
function isEarlierEvent(
  candidate: WorldEvent,
  current: WorldEvent | undefined,
): boolean {
  // Nothing chosen yet: take the candidate.
  if (current === undefined) {
    return true;
  }

  // Clearly different times: the smaller time wins.
  const timeGap = candidate.timeOffsetSeconds - current.timeOffsetSeconds;
  if (Math.abs(timeGap) > EVENT_TIME_TOLERANCE_SECONDS) {
    return timeGap < 0;
  }

  // Same moment: the pair whose names sort first wins (same answer every run).
  const compareA = candidate.bodyAId.localeCompare(current.bodyAId);
  if (compareA !== 0) {
    return compareA < 0;
  }
  return candidate.bodyBId.localeCompare(current.bodyBId) < 0;
}
//  search which wall this ball hits first, and package it as a SurfaceEvent.
function findSurfaceEvent(
  item: PlannedBody,
  staticSurfaces: readonly MutableStaticBody[],
  remainingTimeSeconds: number,
): SurfaceEvent | undefined {
  if (item.body.shape.kind !== "circle") return undefined;
  const contact = findEarliestContact(
    item.body,
    staticSurfaces,
    item.handledSurfaceIds,
    remainingTimeSeconds,
    item.plan.positionAtTime,
    item.plan.maximumSpeedMetersPerSecond,
  );

  if (contact === undefined) {
    return undefined;
  }

  const pair = orderedPair(item.body.id, contact.surface.id);

  return {
    kind: "surface",
    timeOffsetSeconds: contact.candidate.timeOffsetSeconds,
    bodyAId: pair[0]!,
    bodyBId: pair[1]!,
    body: item.body,
    contact: contact,
  };
}

// when these two balls touch, and package it as a CirclePairEvent.
function findCirclePairEvent(
  first: PlannedBody,
  second: PlannedBody,
  handledPairs: ReadonlySet<string>,
  remainingTimeSeconds: number,
): CirclePairEvent | undefined {
  if (first.body.shape.kind !== "circle" || second.body.shape.kind !== "circle")
    return undefined;
  // Already handled this pair earlier in this substep.
  if (handledPairs.has(bodyPairKey(first.body.id, second.body.id))) {
    return undefined;
  }

  //  When do they touch?
  const candidate = findCircleContactCandidate(
    movingCircleState(first.body),
    movingCircleState(second.body),
    remainingTimeSeconds,
    first.plan.positionAtTime,
    second.plan.positionAtTime,
    first.plan.maximumSpeedMetersPerSecond,
    second.plan.maximumSpeedMetersPerSecond,
  );
  if (candidate === undefined) {
    return undefined;
  }

  // 3. Touching right now but flying apart: not a new hit.
  const velocityA = first.body.velocity.linearMetersPerSecond;
  const velocityB = second.body.velocity.linearMetersPerSecond;
  const separatingSpeed =
    (velocityB.x - velocityA.x) * candidate.normal.x +
    (velocityB.y - velocityA.y) * candidate.normal.y;
  const touchingNow =
    candidate.timeOffsetSeconds <= EVENT_TIME_TOLERANCE_SECONDS;
  if (touchingNow && separatingSpeed > 0) {
    return undefined;
  }

  return {
    kind: "circlePair",
    timeOffsetSeconds: candidate.timeOffsetSeconds,
    bodyAId: first.body.id,
    bodyBId: second.body.id,
    bodyA: first.body,
    bodyB: second.body,
    candidate: candidate,
  };
}

function findEarliestWorldEvent(
  planned: readonly PlannedBody[],
  staticSurfaces: readonly MutableStaticBody[],
  handledPairs: ReadonlySet<string>,
  remainingTimeSeconds: number,
): WorldEvent | undefined {
  let earliest: WorldEvent | undefined = undefined;

  // every ball against the walls.
  for (const item of planned) {
    const event = findSurfaceEvent(item, staticSurfaces, remainingTimeSeconds);
    if (event !== undefined && isEarlierEvent(event, earliest)) {
      earliest = event;
    }
  }

  // every pair of balls, once each.
  for (let i = 0; i < planned.length; i += 1) {
    for (let j = i + 1; j < planned.length; j += 1) {
      const first = planned[i];
      const second = planned[j];
      if (first === undefined || second === undefined) {
        continue;
      }

      const event = findCirclePairEvent(
        first,
        second,
        handledPairs,
        remainingTimeSeconds,
      );
      if (event !== undefined && isEarlierEvent(event, earliest)) {
        earliest = event;
      }
    }
  }

  return earliest;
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
      interactions,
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

  //  Move the body: new position, velocity and angle (θ_new = θ_old + ω · Δt).
  const previousX = body.pose.positionMeters.x;
  const previousY = body.pose.positionMeters.y;
  body.pose.positionMeters.x = nextMotion.positionMeters.x;
  body.pose.positionMeters.y = nextMotion.positionMeters.y;
  body.velocity.linearMetersPerSecond.x = nextMotion.velocityMetersPerSecond.x;
  body.velocity.linearMetersPerSecond.y = nextMotion.velocityMetersPerSecond.y;
  body.pose.angleRadians +=
    body.velocity.angularRadiansPerSecond * segment.segmentDurationSeconds;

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
    maintainHandledSupports(body, staticSurfaces, mover.handledSurfaceIds);
  }

  //  Work done by the user's drag force over the accepted movement (gravity and drag are not user work).
  if (interactions.length > 0) {
    const force = nextMotion.interactionForceNewtons;
    context.userInteractionWorkJoules +=
      force.x * (body.pose.positionMeters.x - previousX) +
      force.y * (body.pose.positionMeters.y - previousY);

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
    } else {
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
        "",
        `Advancing tick ${tick + 1}: box "${card.body.id}" moves too far in one substep to check its contacts safely.`,
        card.body.id,
      );
    }
  }

  return undefined;
}

// The velocity to write in a record: moving bodies copy theirs, walls are still.
function recordedVelocity(body: MutableBodyState): Velocity {
  return body.kind === "dynamic" ? copyVelocity(body) : STILL_VELOCITY;
}
// Describe one side of a contact for the impulse formula
function impulseBodyOf(
  body: MutableBodyState,
  pointMeters: Vector2,
): ImpulseBody {
  const offsetMeters = {
    x: pointMeters.x - body.pose.positionMeters.x,
    y: pointMeters.y - body.pose.positionMeters.y,
  };
  // Static body: inverse mass 0, inverse inertia 0, linear velocity {0,0}, angular 0.
  if (body.kind === "static") {
    return {
      inverseMassPerKilogram: 0,
      inverseInertia: 0,
      linearVelocity: { x: 0, y: 0 },
      angularVelocity: 0, //w
      offsetMeters,
    };
  }
  // so its dynamic
  return {
    inverseMassPerKilogram: 1 / body.massKilograms,
    inverseInertia:
      1 /
      momentOfInertia(
        body.massKilograms,
        body.shape,
        body.declaredMomentOfInertiaKilogramMetersSquared,
      ), // 1 / I
    linearVelocity: { ...body.velocity.linearMetersPerSecond },
    angularVelocity: body.velocity.angularRadiansPerSecond,
    offsetMeters,
  };
}

// Push two touching moving bodies apart at one point and return j (N·s); n points from A to B.
function applyPairImpulse(
  bodyA: MutableDynamicBody,
  bodyB: MutableDynamicBody,
  pointMeters: Vector2,
  normal: Vector2,
): number {
  const a = impulseBodyOf(bodyA, pointMeters);
  const b = impulseBodyOf(bodyB, pointMeters);

  //the less bouncy material decides.
  const restitution = Math.min(
    bodyA.material.restitution,
    bodyB.material.restitution,
  );
  const j = normalImpulseMagnitude(a, b, normal, restitution);

  // A is pushed backward along n: Δv = −j·n/m, Δω = −(rA×n)·j/I.
  bodyA.velocity.linearMetersPerSecond.x -=
    j * normal.x * a.inverseMassPerKilogram;
  bodyA.velocity.linearMetersPerSecond.y -=
    j * normal.y * a.inverseMassPerKilogram;
  bodyA.velocity.angularRadiansPerSecond -=
    cross(a.offsetMeters, normal) * j * a.inverseInertia;

  // B is pushed forward along n by the same amount (Newton's third law).
  bodyB.velocity.linearMetersPerSecond.x +=
    j * normal.x * b.inverseMassPerKilogram;
  bodyB.velocity.linearMetersPerSecond.y +=
    j * normal.y * b.inverseMassPerKilogram;
  bodyB.velocity.angularRadiansPerSecond +=
    cross(b.offsetMeters, normal) * j * b.inverseInertia;

  return j;
}
// Write one touch with no push yet; the bounce comes in the next task. A must be the name that sorts first.
function recordTouch(
  context: TickContext,
  timeSeconds: number,
  bodyA: MutableBodyState,
  bodyB: MutableBodyState,
  pointMeters: Vector2,
  normal: Vector2,
): void {
  context.tickContacts.push({
    id: contactId(
      context.tick + 1,
      context.tickContacts.length,
      bodyA.id,
      bodyB.id,
    ),
    tick: context.tick + 1,
    timeSeconds,
    bodyAId: bodyA.id,
    bodyBId: bodyB.id,
    pointMeters: { ...pointMeters },
    normal: { ...normal },
    normalImpulseNewtonSeconds: 0,
    tangentImpulseNewtonSeconds: 0,
    bodyAVelocityBefore: recordedVelocity(bodyA),
    bodyBVelocityBefore: recordedVelocity(bodyB),
    bodyAVelocityAfter: recordedVelocity(bodyA),
    bodyBVelocityAfter: recordedVelocity(bodyB),
  });
}

// Boxes are not swept, so at the end of a substep record every touch that has a moving box in it.
function recordBoxTouches(
  bodies: readonly MutableBodyState[],
  timeSeconds: number,
  context: TickContext,
): void {
  // Sort by name so in every pair the first body is A.
  const sorted = [...bodies].sort((left, right) =>
    left.id.localeCompare(right.id),
  );

  for (let i = 0; i < sorted.length; i += 1) {
    for (let j = i + 1; j < sorted.length; j += 1) {
      const first = sorted[i];
      const second = sorted[j];
      if (first === undefined || second === undefined) {
        continue;
      }

      // Only pairs with a moving box; ball pairs and ball-wall pairs were already swept.
      const firstIsMovingBox =
        first.kind === "dynamic" && first.shape.kind === "box";
      const secondIsMovingBox =
        second.kind === "dynamic" && second.shape.kind === "box";
      if (!firstIsMovingBox && !secondIsMovingBox) {
        continue;
      }

      // Two boxes (a wall is a box too): up to two touching points.
      if (first.shape.kind === "box" && second.shape.kind === "box") {
        const firstBox: BoxState = { pose: first.pose, shape: first.shape };
        const secondBox: BoxState = { pose: second.pose, shape: second.shape };
        const contact = boxBoxContact(firstBox, secondBox);
        if (contact !== undefined) {
          for (const point of contact.points) {
            recordTouch(
              context,
              timeSeconds,
              first,
              second,
              point,
              contact.normal,
            );
          }
        }
        continue;
      }

      // A ball and a box: one touching point.
      const ball = first.shape.kind === "circle" ? first : second;
      const box = ball === first ? second : first;
      if (ball.kind !== "dynamic" || box.shape.kind !== "box") {
        continue;
      }
      const geometry = surfaceContactGeometry(movingCircleState(ball), {
        pose: box.pose,
        shape: box.shape,
      });
      if (geometry.clearanceMeters > CONTACT_TOLERANCE_METERS) {
        continue;
      }

      // The geometry normal points from the box to the ball; flip it when the ball is A.
      let normal = geometry.normal;
      if (ball === first) {
        normal = { x: -normal.x, y: -normal.y };
      }
      recordTouch(
        context,
        timeSeconds,
        first,
        second,
        geometry.pointMeters,
        normal,
      );
    }
  }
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

  // Pick out the moving bodies and sort them by name (so in every pair, A is the name that sorts first).
  const movingBodies: MutableDynamicBody[] = [];
  for (const body of bodies) {
    if (body.kind === "dynamic") {
      movingBodies.push(body);
    }
  }
  movingBodies.sort((left, right) => left.id.localeCompare(right.id));

  //  Make one card per moving body, with its first plan.
  const cards: PlannedBody[] = [];
  for (const body of movingBodies) {
    const forces = collectBodyForces(body, context);
    const plan = planBodyMotion(body, forces, remainingTimeSeconds, context);
    if (!plan.ok) {
      return plan;
    }
    cards.push({
      body,
      forces,
      handledSurfaceIds: new Set<string>(),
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

    // Two balls touched: remember the pair so we don't find the same touch again.
    if (event !== undefined && event.kind === "circlePair") {
      handledPairs.add(bodyPairKey(event.bodyAId, event.bodyBId));
      // Save velocities before the push, then push the balls apart and record before and after.
      const aBefore = copyVelocity(event.bodyA);
      const bBefore = copyVelocity(event.bodyB);
      const normalImpulse = applyPairImpulse(
        event.bodyA,
        event.bodyB,
        event.candidate.pointMeters,
        event.candidate.normal,
      );
      context.tickContacts.push({
        id: contactId(
          tick + 1,
          context.tickContacts.length,
          event.bodyAId,
          event.bodyBId,
        ),
        tick: tick + 1,
        timeSeconds: segmentStartTimeSeconds + segmentDurationSeconds,
        bodyAId: event.bodyAId,
        bodyBId: event.bodyBId,
        pointMeters: { ...event.candidate.pointMeters },
        normal: { ...event.candidate.normal },
        normalImpulseNewtonSeconds: normalImpulse,
        tangentImpulseNewtonSeconds: 0,
        bodyAVelocityBefore: aBefore,
        bodyBVelocityBefore: bBefore,
        bodyAVelocityAfter: copyVelocity(event.bodyA),
        bodyBVelocityAfter: copyVelocity(event.bodyB),
      });
      for (const card of cards) {
        if (card.body === event.bodyA || card.body === event.bodyB) {
          card.eventAdvanceCount += 1;
        }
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

  // Boxes are not swept, so look for their touches once the substep is done.
  const substepEndSeconds =
    tick * settings.fixedTimeStepSeconds +
    (substepIndex + 1) * internalTimeStepSeconds;
  recordBoxTouches(bodies, substepEndSeconds, context);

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
    },
  };
}
