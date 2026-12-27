// Finds what a ball hits first within a substep, so stepping can stop the world at that moment instead of
// letting a fast ball pass through a wall or another ball. A ball hitting a fixed surface is answered here
// straight away (bounce, friction, the ground-contact event and its record); a ball-on-ball hit is handed to
// contact-solve.
import type { BoxShape, Pose, Vector2, Velocity } from "@eureka/contracts";
import { cannotMove, separationMeters, type MutableBodyState, type MutableDynamicBody, type MutableStaticBody } from "./body-state.js";
import { boxClearOfTrack, boxCurveContacts, boxFrame, CONTACT_MARGIN_METERS, contactToleranceMeters, findCircleContactCandidate, findStaticTouchTime, outOfReach, placedContactGeometry, touchesSurface, type CircleContactCandidate } from "./geometry.js";
import { centralForce, electricStrength } from "./fields.js";
import { nearestOnTrack } from "./track.js";
import { contactsBetween, holdBody, isImpact } from "./contact-solve.js";
import { jointsAroundHit, ropeSnapLossJoules, rotate, solveJointVelocities } from "./constraints.js";
import { applyImpulseToBody, cross, denominatorAlong, impulseBodyOf, VELOCITY_ITERATIONS, mixFriction, resolveStaticContactVelocity, speedAlong, type AimedPush, type SolverContact } from "./solver.js";
import { momentOfInertia } from "./mechanics.js";
import { boxCurveTouches, listNeighbours, staysInRoom, type NearPair } from "./neighbours.js";
import { EVENT_TIME_TOLERANCE_SECONDS, type TickContext, type SelectedStaticContact, circleRadiusMeters, movingCircleState, STILL_VELOCITY, copyVelocity, contactId, bodyPairKey, fieldPullOn, pullOn, restingSpeed, type BodyForces, type BodyMotionPlan } from "./tick-context.js";

// The farthest a body can get in this time, a little widened so rounding never makes it too short.
function travelMeters(maximumSpeedMetersPerSecond: number, seconds: number): number {
  return maximumSpeedMetersPerSecond * seconds * (1 + 1e-6);
}

// Choose the earliest unhandled contact, retaining the existing time and ID rules.
function findEarliestContact(item: PlannedBody, remainingTimeSeconds: number, context: TickContext): SelectedStaticContact | undefined {
  const { body, handledSurfaces, plan: { positionAtTime, maximumSpeedMetersPerSecond } } = item;
  const circle = movingCircleState(body);
  const velocity = body.velocity.linearMetersPerSecond;
  let earliestContact: SelectedStaticContact | undefined;
  let isClear = true;
  const travel = travelMeters(maximumSpeedMetersPerSecond, remainingTimeSeconds);

  for (const place of context.neighbours.surfacesNear[item.place]!) {
    const surface = context.staticSurfaces[place]!;
    const placed = context.placedSurfaces[place]!;
    // Too far away to reach in the time left.
    if (outOfReach(circle.positionMeters, circle.radiusMeters + travel, placed.bounds)) {
      continue;
    }
    // A wall already hit this substep and still touching now is a resting support, not a new hit.
    if (handledSurfaces.includes(place) && touchesSurface(circle, surface, placed)) {
      isClear = false;
      continue;
    }
    const timeOffsetSeconds = findStaticTouchTime(circle, surface, placed, remainingTimeSeconds, positionAtTime, maximumSpeedMetersPerSecond);
    if (timeOffsetSeconds === undefined) {
      continue;
    }
    isClear = false;
    if (timeOffsetSeconds === "undecided") {
      continue;
    }
    const touchesNow = timeOffsetSeconds <= EVENT_TIME_TOLERANCE_SECONDS;
    if (touchesNow && handledSurfaces.includes(place)) {
      continue;
    }

    const { pointMeters, normal } = placedContactGeometry({ ...circle, positionMeters: positionAtTime(timeOffsetSeconds) }, surface, placed);
    // Leaving the wall. A ball that gravity brings back before the time is up, or whose outward speed is only
    // rounding, is still resting on it.
    if (
      touchesNow &&
      velocity.x * normal.x + velocity.y * normal.y > 0 &&
      placedContactGeometry({ ...circle, positionMeters: positionAtTime(remainingTimeSeconds) }, surface, placed).clearanceMeters > contactToleranceMeters(body, surface)
    ) {
      continue;
    }

    const gapSeconds = earliestContact === undefined ? -Infinity : timeOffsetSeconds - earliestContact.candidate.timeOffsetSeconds;
    if (gapSeconds < 0 || (gapSeconds <= EVENT_TIME_TOLERANCE_SECONDS && surface.id < earliestContact!.surface.id)) {
      earliestContact = { candidate: { timeOffsetSeconds, bodyId: body.id, surfaceBodyId: surface.id, pointMeters, normal }, surface, place };
    }
  }

  item.clearOfSurfacesAt = isClear ? item.pathChanges : -1;
  return earliestContact;
}

// Apply the existing contact response and append its event to the draft.
export function applyStaticContact(
  { body, place }: PlannedBody,
  earliestContact: SelectedStaticContact,
  segmentStartTimeSeconds: number,
  context: TickContext,
): void {
  const { tick, tickEvents } = context;

  const { candidate, surface } = earliestContact;
  const ballBefore = copyVelocity(body);
  const ballIsA = place < context.neighbours.placesOfSurfaces[earliestContact.place]!;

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
    pointMeters: candidate.pointMeters,
    normal: candidate.normal,
  });

  // A ball an earlier hit this substep turned into this surface is hit as well; a resting ball's touch is numerical.
  const wallToBall = candidate.normal;
  const isHit =
    body.wasHit ||
    body.startVelocityX * wallToBall.x + body.startVelocityY * wallToBall.y <
    -restingSpeed(contactToleranceMeters(body, surface), fieldPullOn(context, body), context.internalTimeStepSeconds);

  if (isHit && surface.material.sticky === true) {
    const push = holdBody(body, body, surface, contactTimeSeconds, context);
    recordSurfacePush(body, surface.id, candidate.pointMeters, wallToBall, contactTimeSeconds, push.x * wallToBall.x + push.y * wallToBall.y, push.y * wallToBall.x - push.x * wallToBall.y, ballBefore, ballIsA, context);
    return;
  }

  // Push the wall gave the ball along the wall-to-ball normal: J = m × (v_after − v_before) · n, or what the
  // solve below gave when joints hold the ball.
  const { normalImpulse, normalBefore } = resolveWallHit(body, surface, wallToBall, context);
  const normalAfter = body.velocity.linearMetersPerSecond.x * wallToBall.x + body.velocity.linearMetersPerSecond.y * wallToBall.y;
  const tangentImpulse = applyCircleSurfaceFriction(body, surface, wallToBall, normalImpulse, context);

  // A real hit loses the wall push times the average normal speed it acted on: −J(vn_before + vn_after)/2.
  if (isHit) {
    context.restitutionLossJoules -= 0.5 * normalImpulse * (normalBefore + normalAfter);
    body.wasHit = true;
  }

  recordSurfacePush(body, surface.id, candidate.pointMeters, wallToBall, contactTimeSeconds, normalImpulse, tangentImpulse, ballBefore, ballIsA, context);
}

// Answer a ball's hit on a fixed surface: set its new velocity and give back the push the wall gave along the normal
// and the normal speed it started from.
// When joints hold the ball (or hold what holds it), the wall and those joints are solved together, with the same
// passes as a contact at a substep end, so the joint reaction is never mistaken for the wall's push.
function resolveWallHit(body: MutableDynamicBody, surface: MutableStaticBody, normal: Vector2, context: TickContext): { normalImpulse: number; normalBefore: number } {
  const normalSpeed = () => body.velocity.linearMetersPerSecond.x * normal.x + body.velocity.linearMetersPerSecond.y * normal.y;
  const held = normalSpeed() < 0 && context.jointedIds.has(body.id) ? jointsAroundHit(context.links, context.jointBodies, [body.id]) : undefined;
  const restitution = Math.min(body.material.restitution, surface.material.restitution);

  if (held === undefined || held.rows.length === 0) {
    const before = { ...body.velocity.linearMetersPerSecond };
    const resolved = resolveStaticContactVelocity(before, normal, body.material.restitution, surface.material.restitution);
    body.velocity.linearMetersPerSecond.x = resolved.x;
    body.velocity.linearMetersPerSecond.y = resolved.y;
    // J = m × (v_after − v_before) · n
    return { normalImpulse: body.massKilograms * ((resolved.x - before.x) * normal.x + (resolved.y - before.y) * normal.y), normalBefore: before.x * normal.x + before.y * normal.y };
  }

  // What holds the ball takes its share first, so the bounce is measured on the motion the joints allow.
  solveJointVelocities(held.rows);
  const approach = normalSpeed();
  // Only the total push is clamped, so the wall may take back some of its push but never pulls.
  let pushed = 0;
  for (let pass = 0; approach < 0 && pass < VELOCITY_ITERATIONS; pass += 1) {
    solveJointVelocities(held.rows);
    const total = Math.max(pushed + body.massKilograms * (-restitution * approach - normalSpeed()), 0);
    body.velocity.linearMetersPerSecond.x += ((total - pushed) * normal.x) / body.massKilograms;
    body.velocity.linearMetersPerSecond.y += ((total - pushed) * normal.y) / body.massKilograms;
    pushed = total;
  }
  held.finish();
  context.ropeLossJoules += ropeSnapLossJoules(held.rows);
  return { normalImpulse: pushed, normalBefore: approach };
}

// Write down one push a fixed surface gave a ball; the ball already has its new velocity.
export function recordSurfacePush(
  body: MutableDynamicBody,
  surfaceId: string,
  pointMeters: Vector2,
  wallToBall: Vector2,
  timeSeconds: number,
  normalImpulse: number,
  tangentImpulse: number,
  ballBefore: Velocity,
  ballIsA: boolean, // A is the one whose name sorts first
  context: TickContext,
): void {
  const tick = context.tick + 1;
  const ballAfter = copyVelocity(body);
  // The normal must point from A to B.
  let bodyAId = surfaceId;
  let bodyBId = body.id;
  let normal = { x: wallToBall.x, y: wallToBall.y };
  let aBefore = STILL_VELOCITY;
  let bBefore = ballBefore;
  let aAfter = STILL_VELOCITY;
  let bAfter = ballAfter;
  if (ballIsA) {
    bodyAId = body.id;
    bodyBId = surfaceId;
    normal = { x: -wallToBall.x, y: -wallToBall.y };
    aBefore = ballBefore;
    bBefore = STILL_VELOCITY;
    aAfter = ballAfter;
    bAfter = STILL_VELOCITY;
  }

  context.tickContacts.push({
    id: contactId(tick, context.tickContacts.length, bodyAId, bodyBId),
    tick,
    timeSeconds,
    bodyAId,
    bodyBId,
    pointMeters,
    normal,
    normalImpulseNewtonSeconds: normalImpulse,
    // Flipping n also flips t, so the push on B along t has the same sign either way.
    tangentImpulseNewtonSeconds: tangentImpulse,
    bodyAVelocityBefore: aBefore,
    bodyBVelocityBefore: bBefore,
    bodyAVelocityAfter: aAfter,
    bodyBVelocityAfter: bAfter,
  });
}

// Coulomb friction for one ball–surface touch, given the normal push it just took: stick under μs·Jn, else slide with μk·Jn.
// Returns the friction push along t = n turned 90°.
function applyCircleSurfaceFriction(
  body: MutableDynamicBody,
  surface: MutableStaticBody,
  normal: Vector2,
  normalImpulse: number,
  context: TickContext,
): number {
  const staticFriction = mixFriction(body.material.staticFrictionCoefficient, surface.material.staticFrictionCoefficient);
  if (body.shape.kind !== "circle" || normalImpulse <= 0 || staticFriction === 0) {
    return 0;
  }
  const kineticFriction = mixFriction(body.material.kineticFrictionCoefficient, surface.material.kineticFrictionCoefficient);
  const radius = body.shape.radiusMeters;
  const inertia = momentOfInertia(body.massKilograms, body.shape, body.declaredMomentOfInertiaKilogramMetersSquared);
  const tangent = { x: -normal.y, y: normal.x };
  const velocity = body.velocity.linearMetersPerSecond;
  const spinBefore = body.velocity.angularRadiansPerSecond;
  const speedBefore = { x: velocity.x, y: velocity.y };

  // Contact point r = −R·n, so its slip along t is v·t − ω·R and r × t = −R.
  const slip = velocity.x * tangent.x + velocity.y * tangent.y - spinBefore * radius;
  const wanted = -slip / (1 / body.massKilograms + radius ** 2 / inertia);
  const impulse = Math.abs(wanted) <= staticFriction * normalImpulse ? wanted : Math.sign(wanted) * kineticFriction * normalImpulse;

  velocity.x += (impulse * tangent.x) / body.massKilograms;
  velocity.y += (impulse * tangent.y) / body.massKilograms;
  body.velocity.angularRadiansPerSecond -= (radius * impulse) / inertia;
  context.frictionLossJoules +=
    0.5 * body.massKilograms * (speedBefore.x ** 2 + speedBefore.y ** 2 - velocity.x ** 2 - velocity.y ** 2) +
    0.5 * inertia * (spinBefore ** 2 - body.velocity.angularRadiansPerSecond ** 2);
  return impulse;
}

const NO_AIMED_IMPULSES: ReadonlyMap<number, number> = new Map();

// A ball riding a track's arc or a fixed circle is pushed before it drifts, just hard enough that the drift ends on
// the arc (as aimLengths does for rods). Taking the inward velocity out only afterwards would cut the corner each
// substep and lose energy. A ball that a magnetic field turns into a flat surface is pushed the same way.
// Returns each surface's push by its place among the fixed ones, which the end-of-substep support adds to the push it records.
export function aimAtArcs(
  body: MutableDynamicBody,
  place: number, // among the sorted bodies
  endAfterKick: (velocityChange: Vector2, spinChange: number) => { positionMeters: Vector2; angleRadians: number },
  remainingTimeSeconds: number,
  turns: boolean,
  context: TickContext,
): ReadonlyMap<number, number> {
  if (cannotMove(body)) return NO_AIMED_IMPULSES;
  if (body.shape.kind === "box") {
    aimBoxAtArcs(body, body.shape, place, endAfterKick, remainingTimeSeconds, context);
    return NO_AIMED_IMPULSES;
  }

  let aimedImpulses: Map<number, number> | undefined;
  for (const surfacePlace of context.neighbours.surfacesNear[place]!) {
    const surface = context.staticSurfaces[surfacePlace]!;
    const placed = context.placedSurfaces[surfacePlace]!;
    if (surface.shape.kind === "box" && !turns) {
      continue;
    }
    const circle = movingCircleState(body);
    if (outOfReach(circle.positionMeters, circle.radiusMeters, placed.bounds) || (surface.shape.kind === "track" && !turns && !nearestOnTrack({ pose: surface.pose, shape: surface.shape }, circle.positionMeters).onArc)) {
      continue;
    }
    const { clearanceMeters, normal } = placedContactGeometry(circle, surface, placed);
    const velocity = body.velocity.linearMetersPerSecond;
    const tolerance = contactToleranceMeters(body, surface);
    // A ball that is not touching, or is arriving fast, is a hit for the sweep, not a ride.
    if (clearanceMeters > tolerance || velocity.x * normal.x + velocity.y * normal.y < -restingSpeed(tolerance, pullOn(context, body), remainingTimeSeconds)) {
      continue;
    }
    const endClearance = (kickMetersPerSecond: number) => placedContactGeometry({ ...circle, positionMeters: endAfterKick({ x: kickMetersPerSecond * normal.x, y: kickMetersPerSecond * normal.y }, 0).positionMeters }, surface, placed).clearanceMeters;
    if (endClearance(0) >= 0) {
      continue;
    }
    // Each kick moves the end about its speed times the time along the normal; repeat for the turn.
    let kick = 0;
    for (let pass = 0; pass < 4; pass += 1) {
      kick -= endClearance(kick) / remainingTimeSeconds;
    }
    velocity.x += kick * normal.x;
    velocity.y += kick * normal.y;
    aimedImpulses ??= new Map();
    aimedImpulses.set(surfacePlace, body.massKilograms * kick);
  }

  return aimedImpulses ?? NO_AIMED_IMPULSES;
}

// The same for a box on an arc: each touching point gets a push along its normal, found by passes like a contact solve,
// so the drift ends with the box on the line (turning with it) instead of cutting into it and losing speed to the solve.
function aimBoxAtArcs(
  body: MutableDynamicBody,
  shape: BoxShape,
  place: number,
  endAfterKick: (velocityChange: Vector2, spinChange: number) => { positionMeters: Vector2; angleRadians: number },
  remainingTimeSeconds: number,
  context: TickContext,
): void {
  const inertia = momentOfInertia(body.massKilograms, shape, body.declaredMomentOfInertiaKilogramMetersSquared);
  const velocity = body.velocity.linearMetersPerSecond;
  const spin = body.velocity.angularRadiansPerSecond;

  for (const surfacePlace of context.neighbours.surfacesNear[place]!) {
    const surface = context.staticSurfaces[surfacePlace]!;
    if (surface.shape.kind === "box" || (surface.shape.kind === "track" && boxClearOfTrack({ pose: body.pose, shape }, context.placedSurfaces[surfacePlace]!.track!))) {
      continue;
    }
    const curve = { pose: surface.pose, shape: surface.shape };
    const tolerance = contactToleranceMeters(body, surface);
    const slowest = restingSpeed(tolerance, pullOn(context, body), remainingTimeSeconds);
    // The points on an arc that touch now and are not arriving fast (that is a hit, not a ride).
    const points = boxCurveTouches(context.neighbours, place, surfacePlace).flatMap((contact) => {
      const arm = { x: contact.pointMeters.x - body.pose.positionMeters.x, y: contact.pointMeters.y - body.pose.positionMeters.y };
      const closing = (velocity.x - spin * arm.y) * contact.normal.x + (velocity.y + spin * arm.x) * contact.normal.y;
      if (!contact.onArc || contact.clearanceMeters > tolerance || closing < -slowest) {
        return [];
      }
      const lever = cross(arm, contact.normal);
      return [{ feature: contact.feature, normal: contact.normal, lever, response: 1 / body.massKilograms + (lever * lever) / inertia }];
    });
    if (points.length === 0) {
      continue;
    }

    const pushes = points.map(() => 0);
    const endClearances = () => {
      let change = { x: 0, y: 0 };
      let spinChange = 0;
      points.forEach((point, index) => {
        change = { x: change.x + (pushes[index]! * point.normal.x) / body.massKilograms, y: change.y + (pushes[index]! * point.normal.y) / body.massKilograms };
        spinChange += (pushes[index]! * point.lever) / inertia;
      });
      const end = endAfterKick(change, spinChange);
      const box = { pose: { positionMeters: end.positionMeters, angleRadians: end.angleRadians }, shape };
      const touching = boxCurveContacts(box, boxFrame(box), curve);
      return points.map((point) => touching.find((contact) => contact.feature === point.feature)?.clearanceMeters ?? Infinity);
    };
    if (endClearances().every((clearance) => clearance >= 0)) {
      continue;
    }
    for (let pass = 0; pass < 4; pass += 1) {
      points.forEach((point, index) => {
        const clearance = endClearances()[index]!;
        if (Number.isFinite(clearance)) {
          pushes[index] = Math.max(0, pushes[index]! - clearance / (remainingTimeSeconds * point.response));
        }
      });
    }
    points.forEach((point, index) => {
      velocity.x += (pushes[index]! * point.normal.x) / body.massKilograms;
      velocity.y += (pushes[index]! * point.normal.y) / body.massKilograms;
      body.velocity.angularRadiansPerSecond += (pushes[index]! * point.lever) / inertia;
    });
  }
}

// A touching point once its bodies have moved to these poses. A corner of a box stays that corner, against the same face
// of the other box: the one gap between two boxes would let them tilt about either corner.
function contactAtEnd(contact: SolverContact, poseA: Pose, poseB: Pose): SolverContact {
  const { pointMeters, startPoseA, startPoseB, startSeparationMeters } = contact;
  const [bodyA, bodyB] = [{ ...contact.bodyA, pose: poseA }, { ...contact.bodyB, pose: poseB }];
  if (bodyA.shape.kind !== "box" || bodyB.shape.kind !== "box") {
    return contactsBetween(bodyA, bodyB, 0, false, Infinity)[0] ?? contact;
  }
  const carried = (from: Pose, to: Pose) => {
    const arm = rotate({ x: pointMeters.x - from.positionMeters.x, y: pointMeters.y - from.positionMeters.y }, to.angleRadians - from.angleRadians);
    return { x: to.positionMeters.x + arm.x, y: to.positionMeters.y + arm.y };
  };
  const [onA, onB, cornerOfA] = [carried(startPoseA, poseA), carried(startPoseB, poseB), contact.feature.startsWith("a")];
  const normal = rotate(contact.normal, cornerOfA ? poseB.angleRadians - startPoseB.angleRadians : poseA.angleRadians - startPoseA.angleRadians);
  return { ...contact, bodyA, bodyB, normal, pointMeters: cornerOfA ? onA : onB, startSeparationMeters: startSeparationMeters + (onB.x - onA.x) * normal.x + (onB.y - onA.y) * normal.y };
}

const tangentOf = ({ normal }: SolverContact): Vector2 => ({ x: -normal.y, y: normal.x });

function speedOf(contact: SolverContact, direction: Vector2): number {
  return speedAlong(impulseBodyOf(contact.bodyA, contact.pointMeters), impulseBodyOf(contact.bodyB, contact.pointMeters), direction);
}

// Opposite charges in contact move together, circling or rolling on each other. Each pair gets half of its pull before
// the drift, with the push at its touching points that ends the drift just touching; the other half and what the contact
// answers to it come after the drift. The push cancels the pull of a pair at rest, so what it lies on sees no motion.
// Friction goes with the push, so that the surfaces do not slip on average over the drift; without it the pair would creep.
// Returns the pushes by pair and touching point.
export function aimPressedPairs(bodies: readonly MutableBodyState[], endOf: (body: MutableBodyState) => Pose, seconds: number, context: TickContext): Map<string, Map<string, AimedPush>> {
  const pressed = new Map<string, Map<string, AimedPush>>();
  const rows: { readonly contact: SolverContact; readonly response: number; readonly tangentResponse: number; readonly startSlip: number; readonly pushes: Map<string, AimedPush>; slipping: boolean }[] = [];
  const charged = bodies.filter((body) => (body.chargeCoulombs ?? 0) !== 0);
  for (const [index, a] of charged.entries()) {
    for (const b of charged.slice(index + 1)) {
      // aimBoxAtArcs takes care of a box on a fixed charge.
      if ((a.kind === "static" && b.shape.kind === "box") || (b.kind === "static" && a.shape.kind === "box")) {
        continue;
      }
      const strength = electricStrength(a, b);
      const contacts = strength < 0 ? contactsBetween(a, b, 0, false, CONTACT_MARGIN_METERS) : [];
      if (contacts.length === 0 || contacts.some((contact) => isImpact(contact, context))) {
        continue;
      }
      const pushes = new Map<string, AimedPush>();
      pressed.set(bodyPairKey(a.id, b.id), pushes);
      rows.push(...contacts.map((contact) => {
        const [sideA, sideB] = [impulseBodyOf(a, contact.pointMeters), impulseBodyOf(b, contact.pointMeters)];
        return { contact, pushes, response: denominatorAlong(sideA, sideB, contact.normal), tangentResponse: denominatorAlong(sideA, sideB, tangentOf(contact)), startSlip: speedOf(contact, tangentOf(contact)), slipping: false };
      }));
      const force = centralForce(strength, separationMeters(a, b));
      for (const [body, sign] of [[a, -1], [b, 1]] as const) {
        const fromBodies = context.fieldForces.get(body.id)?.fromBodies;
        if (body.kind === "static" || fromBodies === undefined) {
          continue;
        }
        const [x, y] = [sign * force.x, sign * force.y];
        fromBodies.x -= x;
        fromBodies.y -= y;
        const given = context.pressedPulls.get(body.id) ?? { x: 0, y: 0 };
        context.pressedPulls.set(body.id, { x: given.x + x / body.massKilograms, y: given.y + y / body.massKilograms });
        applyImpulseToBody(body, body.pose.positionMeters, { x: (x * seconds) / 2, y: (y * seconds) / 2 });
      }
    }
  }

  for (let pass = 0; pass < VELOCITY_ITERATIONS; pass += 1) {
    for (const row of rows) {
      const { contact, response, tangentResponse, pushes } = row;
      const { bodyA, bodyB, feature, pointMeters, normal, staticFriction, kineticFriction } = contact;
      const end = contactAtEnd(contact, endOf(bodyA), endOf(bodyB));
      const before = pushes.get(feature) ?? { normal: 0, tangent: 0, slip: 0 };
      const push = Math.max(before.normal - end.startSeparationMeters / (seconds * response), 0);
      const slip = (speedOf(contact, tangentOf(contact)) + speedOf(end, tangentOf(end))) / 2;
      const wanted = before.tangent - slip / tangentResponse;
      row.slipping = Math.abs(wanted) > staticFriction * push;
      const tangent = row.slipping ? Math.sign(wanted) * kineticFriction * push : wanted;
      if (push === before.normal && tangent === before.tangent) {
        continue;
      }
      pushes.set(feature, { normal: push, tangent, slip: slip + (tangent - before.tangent) * tangentResponse });
      const [along, across] = [push - before.normal, tangent - before.tangent];
      const impulse = { x: along * normal.x - across * normal.y, y: along * normal.y + across * normal.x };
      applyImpulseToBody(bodyA, pointMeters, { x: -impulse.x, y: -impulse.y });
      applyImpulseToBody(bodyB, pointMeters, impulse);
    }
  }
  for (const { contact, startSlip, pushes, slipping } of rows) {
    const aimed = pushes.get(contact.feature);
    if (slipping && aimed !== undefined) {
      context.frictionLossJoules -= aimed.tangent * 0.5 * (startSlip + aimed.slip);
    }
  }
  return pressed;
}

// Keep previously handled supports from accumulating penetration. For a resting ball this is the push that carries
// its weight, so it is recorded like a hit. A support that aimed the ball (aimedImpulses) still holds it on the arc
// when the drift ends on it, and its push counts too.
export function maintainHandledSupports({ body, place, handledSurfaces, aimedImpulses }: PlannedBody, timeSeconds: number, context: TickContext): void {
  if (body.shape.kind !== "circle" || cannotMove(body)) return;
  for (const surfacePlace of handledSurfaces) {
    const surface = context.staticSurfaces[surfacePlace]!;
    const geometry = placedContactGeometry(movingCircleState(body), surface, context.placedSurfaces[surfacePlace]!);
    const aimedImpulse = aimedImpulses.size === 0 ? 0 : aimedImpulses.get(surfacePlace) ?? 0;

    if (geometry.clearanceMeters < 0 || (aimedImpulse > 0 && geometry.clearanceMeters <= contactToleranceMeters(body, surface))) {
      body.pose.positionMeters.x -=
        geometry.clearanceMeters * geometry.normal.x;
      body.pose.positionMeters.y -=
        geometry.clearanceMeters * geometry.normal.y;

      const inwardSpeed =
        body.velocity.linearMetersPerSecond.x * geometry.normal.x +
        body.velocity.linearMetersPerSecond.y * geometry.normal.y;

      if (inwardSpeed < 0 || aimedImpulse > 0) {
        const removedSpeed = Math.max(-inwardSpeed, 0);
        // What stops a ball an earlier hit sent into this support is lost energy; only gravity's own push is not.
        if (body.wasHit && removedSpeed > restingSpeed(contactToleranceMeters(body, surface), pullOn(context, body), context.internalTimeStepSeconds)) {
          context.restitutionLossJoules += 0.5 * body.massKilograms * removedSpeed ** 2;
        }
        const ballBefore = copyVelocity(body);
        body.velocity.linearMetersPerSecond.x +=
          removedSpeed * geometry.normal.x;
        body.velocity.linearMetersPerSecond.y +=
          removedSpeed * geometry.normal.y;
        const normalImpulse = removedSpeed * body.massKilograms + aimedImpulse;
        const tangentImpulse = applyCircleSurfaceFriction(body, surface, geometry.normal, normalImpulse, context);
        recordSurfacePush(body, surface.id, geometry.pointMeters, geometry.normal, timeSeconds, normalImpulse, tangentImpulse, ballBefore, place < context.neighbours.placesOfSurfaces[surfacePlace]!, context);
      }
    }
  }
}

// per moving body for the whole substep: the body, its forces, its current plan, and its hits so far.
export interface PlannedBody {
  readonly body: MutableDynamicBody;
  readonly place: number; // among the sorted bodies, so a lower place is a name that sorts first
  forces: BodyForces; // replaced when a hit holds the body
  readonly handledSurfaces: number[]; // the surfaces it hit, as places among the fixed ones, lowest first
  readonly aimedImpulses: ReadonlyMap<number, number>; // pushes given before the drift, by surface
  plan: BodyMotionPlan; // updated after every hit
  eventAdvanceCount: number; // hits so far this substep
  hitBall: boolean; // a ball hit it this substep
  stalledHits: number; // hits with no time between them
  // Where its own path last took it (see noteFlight in stepping.ts), and how often something else moved or turned it.
  flownX: number;
  flownY: number;
  flownVelocityX: number;
  flownVelocityY: number;
  pathChanges: number;
  clearOfSurfacesAt: number; // the count when its path was last found to reach no surface in the time left
  // The last search of the surfaces. It still holds while the count and the time left are the same.
  searchedAt: number;
  searchedSeconds: number;
  foundContact: SelectedStaticContact | undefined;
}

export function noteHandledSurface(card: PlannedBody, surfacePlace: number): void {
  const { handledSurfaces } = card;
  card.searchedAt = -1;
  if (!handledSurfaces.includes(surfacePlace)) {
    handledSurfaces.push(surfacePlace);
    handledSurfaces.sort((left, right) => left - right);
  }
}

// A ball hits a wall or floor.
interface SurfaceEvent {
  readonly kind: "surface";
  readonly timeOffsetSeconds: number; // when (from the start of what's left of the substep)
  readonly placeA: number; // of the two bodies among the sorted ones, lower first
  readonly placeB: number;
  readonly card: PlannedBody; // the ball
  readonly contact: SelectedStaticContact; // the wall and the hit details
}

// Two balls touch.
export interface CirclePairEvent {
  readonly kind: "circlePair";
  readonly timeOffsetSeconds: number;
  readonly placeA: number;
  readonly placeB: number;
  readonly bodyA: MutableDynamicBody;
  readonly bodyB: MutableDynamicBody;
  readonly candidate: CircleContactCandidate; // when/where/which way
}

type WorldEvent = SurfaceEvent | CirclePairEvent;

// Should a hit at this time between the bodies at these places replace `current` as the earliest event so far
function isEarlierEvent(timeOffsetSeconds: number, placeA: number, placeB: number, current: WorldEvent | undefined): boolean {
  // Nothing chosen yet: take the candidate.
  if (current === undefined) {
    return true;
  }

  // Clearly different times: the smaller time wins.
  const timeGap = timeOffsetSeconds - current.timeOffsetSeconds;
  if (Math.abs(timeGap) > EVENT_TIME_TOLERANCE_SECONDS) {
    return timeGap < 0;
  }

  // Same moment: the pair whose names sort first wins (same answer every run).
  return placeA === current.placeA ? placeB < current.placeB : placeA < current.placeA;
}

// What a pair of balls already handled this substep is remembered by.
export function ballPairKey(first: PlannedBody, second: PlannedBody, context: TickContext): number {
  return first.place * context.sortedBodies.length + second.place;
}

// when these two balls touch, unless the pair is no new hit.
function findCirclePairTouch(first: PlannedBody, second: PlannedBody, remainingTimeSeconds: number, context: TickContext): CircleContactCandidate | "undecided" | undefined {
  // Between two touching ends the straight path cuts inside the curve, which is no hit.
  if (context.pressedPairs.size > 0 && context.pressedPairs.has(bodyPairKey(first.body.id, second.body.id))) {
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
  if (candidate === undefined || candidate === "undecided") {
    return candidate;
  }

  // 3. Touching right now but flying apart: not a new hit.
  const velocityA = first.body.velocity.linearMetersPerSecond;
  const velocityB = second.body.velocity.linearMetersPerSecond;
  const separatingSpeed =
    (velocityB.x - velocityA.x) * candidate.normal.x +
    (velocityB.y - velocityA.y) * candidate.normal.y;
  const touchingNow =
    candidate.timeOffsetSeconds <= EVENT_TIME_TOLERANCE_SECONDS;
  return touchingNow && separatingSpeed > 0 ? undefined : candidate;
}

// True when no sweep could find a new hit between these two balls in the time left. Skipped pairs are ones the sweep
// and findCirclePairTouch would reject anyway: out of reach at top speed, never close enough along their path (balls
// moved by gravity alone follow a path that is a line plus a known bend), or touching and already moving apart.
function cannotMeet(first: PlannedBody, second: PlannedBody, remainingTimeSeconds: number): boolean {
  const positionA = first.body.pose.positionMeters;
  const positionB = second.body.pose.positionMeters;
  const offsetX = positionB.x - positionA.x;
  const offsetY = positionB.y - positionA.y;
  const touchDistance = circleRadiusMeters(first.body) + circleRadiusMeters(second.body);
  const tolerance = contactToleranceMeters(first.body, second.body);
  const margin = tolerance + 1e-7;
  const farthest = touchDistance + margin + (first.plan.maximumSpeedMetersPerSecond + second.plan.maximumSpeedMetersPerSecond) * remainingTimeSeconds * (1 + 1e-6);
  if (Math.abs(offsetX) > farthest || Math.abs(offsetY) > farthest) {
    return true;
  }
  const distance = Math.hypot(offsetX, offsetY);
  if (distance > farthest) {
    return true;
  }
  const accelerationA = first.plan.constantAcceleration;
  const accelerationB = second.plan.constantAcceleration;
  if (accelerationA === undefined || accelerationB === undefined) {
    return false;
  }

  const velocityA = first.body.velocity.linearMetersPerSecond;
  const velocityB = second.body.velocity.linearMetersPerSecond;
  const relativeVelocityX = velocityB.x - velocityA.x;
  const relativeVelocityY = velocityB.y - velocityA.y;
  if (distance - touchDistance <= tolerance) {
    const closing = distance === 0 ? relativeVelocityX : (relativeVelocityX * offsetX + relativeVelocityY * offsetY) / distance;
    return closing > 0;
  }

  // Closest approach of the straight line, less the most the gravity difference can bend the path.
  const speedSquared = relativeVelocityX * relativeVelocityX + relativeVelocityY * relativeVelocityY;
  const closestTime = speedSquared === 0 ? 0 : Math.min(remainingTimeSeconds, Math.max(0, -(offsetX * relativeVelocityX + offsetY * relativeVelocityY) / speedSquared));
  const closestDistance = Math.hypot(offsetX + relativeVelocityX * closestTime, offsetY + relativeVelocityY * closestTime);
  const bend = 0.5 * Math.hypot(accelerationB.x - accelerationA.x, accelerationB.y - accelerationA.y) * remainingTimeSeconds ** 2;
  return closestDistance - bend - touchDistance - margin > 0;
}

// Two balls near each other, and how often each had changed path when they were last found not to meet in the time left.
interface BallPair {
  readonly first: PlannedBody;
  readonly second: PlannedBody;
  clearAtFirst: number;
  clearAtSecond: number;
  // The last search of this pair. It still holds while both counts and the time left are the same.
  searchedAtFirst: number;
  searchedAtSecond: number;
  searchedSeconds: number;
  found: CircleContactCandidate | "undecided" | undefined;
}

// The balls of a substep and the pairs of them near enough to meet, taken from the neighbours of all bodies.
export interface NearbyBalls {
  readonly balls: readonly PlannedBody[];
  readonly cardAt: ReadonlyMap<number, PlannedBody>; // by place
  listedFrom: readonly NearPair[] | undefined; // the neighbours' list the pairs were taken from
  pairs: BallPair[]; // in the order of the balls
}

export function startNearbyBalls(planned: readonly PlannedBody[]): NearbyBalls {
  const balls = planned.filter((item) => item.body.shape.kind === "circle");
  return { balls, cardAt: new Map(balls.map((ball) => [ball.place, ball])), listedFrom: undefined, pairs: [] };
}

// Have the neighbours listed again if any ball could leave its room in the time left. Whatever moved or sped a ball up
// since then, its position and top speed now are what is checked.
function refreshNearbyPairs(nearby: NearbyBalls, remainingTimeSeconds: number, { neighbours }: TickContext): void {
  let allStay = true;
  let farthestMeters = 0;
  for (const { place, plan } of nearby.balls) {
    const travel = travelMeters(plan.maximumSpeedMetersPerSecond, remainingTimeSeconds);
    allStay &&= staysInRoom(neighbours, place, travel);
    farthestMeters = Math.max(farthestMeters, travel);
  }
  if (!allStay) {
    listNeighbours(neighbours, farthestMeters);
  }
  if (nearby.listedFrom === neighbours.pairs) {
    return;
  }

  nearby.listedFrom = neighbours.pairs;
  nearby.pairs = [];
  for (const pair of neighbours.pairs) {
    const first = nearby.cardAt.get(pair.first);
    const second = nearby.cardAt.get(pair.second);
    if (first !== undefined && second !== undefined) {
      nearby.pairs.push({ first, second, clearAtFirst: -1, clearAtSecond: -1, searchedAtFirst: -1, searchedAtSecond: -1, searchedSeconds: 0, found: undefined });
    }
  }
}

export function findEarliestWorldEvent(nearby: NearbyBalls, handledPairs: ReadonlySet<number>, remainingTimeSeconds: number, context: TickContext): WorldEvent | undefined {
  let earliest: WorldEvent | undefined = undefined;
  refreshNearbyPairs(nearby, remainingTimeSeconds, context);

  // every ball against the walls.
  for (const card of nearby.balls) {
    if (cannotMove(card.body) || card.clearOfSurfacesAt === card.pathChanges) {
      continue;
    }
    if (card.searchedAt !== card.pathChanges || card.searchedSeconds !== remainingTimeSeconds) {
      card.foundContact = findEarliestContact(card, remainingTimeSeconds, context);
      card.searchedAt = card.pathChanges;
      card.searchedSeconds = remainingTimeSeconds;
    }
    const contact = card.foundContact;
    if (contact === undefined) {
      continue;
    }
    const { timeOffsetSeconds } = contact.candidate;
    const surfacePlace = context.neighbours.placesOfSurfaces[contact.place]!;
    const placeA = Math.min(card.place, surfacePlace);
    const placeB = Math.max(card.place, surfacePlace);
    if (isEarlierEvent(timeOffsetSeconds, placeA, placeB, earliest)) {
      earliest = { kind: "surface", timeOffsetSeconds, placeA, placeB, card, contact };
    }
  }

  if (!context.settings.movingBodiesCollide) {
    return earliest;
  }

  // every pair of nearby balls, once each, skipping those that cannot meet this substep without a sweep.
  for (const pair of nearby.pairs) {
    const { first, second } = pair;
    if (pair.clearAtFirst === first.pathChanges && pair.clearAtSecond === second.pathChanges) {
      continue;
    }
    if (pair.searchedAtFirst !== first.pathChanges || pair.searchedAtSecond !== second.pathChanges || pair.searchedSeconds !== remainingTimeSeconds) {
      pair.found = cannotMeet(first, second, remainingTimeSeconds) ? undefined : findCirclePairTouch(first, second, remainingTimeSeconds, context);
      pair.searchedAtFirst = first.pathChanges;
      pair.searchedAtSecond = second.pathChanges;
      pair.searchedSeconds = remainingTimeSeconds;
    }
    // Two held balls and a pair already handled this substep give no new hit.
    const candidate = pair.found === undefined || (cannotMove(first.body) && cannotMove(second.body)) || handledPairs.has(ballPairKey(first, second, context)) ? undefined : pair.found;
    // Pulled alike, two balls that do not meet now meet no later either, unless something changes a path.
    if (candidate === undefined && first.plan.constantAcceleration !== undefined && first.plan.constantAcceleration === second.plan.constantAcceleration) {
      pair.clearAtFirst = first.pathChanges;
      pair.clearAtSecond = second.pathChanges;
    }
    if (candidate !== undefined && candidate !== "undecided" && isEarlierEvent(candidate.timeOffsetSeconds, first.place, second.place, earliest)) {
      earliest = { kind: "circlePair", timeOffsetSeconds: candidate.timeOffsetSeconds, placeA: first.place, placeB: second.place, bodyA: first.body, bodyB: second.body, candidate };
    }
  }

  return earliest;
}
