// Finds what a ball hits first within a substep, so stepping can stop the world at that moment instead of
// letting a fast ball pass through a wall or another ball. A ball hitting a fixed surface is answered here
// straight away (bounce, friction, the ground-contact event and its record); a ball-on-ball hit is handed to
// contact-solve.
import type { BoxShape, Pose, Vector2, Velocity } from "@eureka/contracts";
import { cannotMove, separationMeters, type MutableBodyState, type MutableDynamicBody, type MutableStaticBody } from "./body-state.js";
import { type Bounds, boundsApart, boxClearOfTrack, boxCurveContacts, CONTACT_MARGIN_METERS, contactToleranceMeters, findCircleContactCandidate, findStaticContactCandidate, type CircleContactCandidate, surfaceContactGeometry } from "./geometry.js";
import { centralForce, electricStrength } from "./fields.js";
import { nearestOnTrack } from "./track.js";
import { contactsBetween, holdBody, isImpact } from "./contact-solve.js";
import { jointsAroundHit, ropeSnapLossJoules, rotate, solveJointVelocities } from "./constraints.js";
import { applyImpulseToBody, cross, denominatorAlong, impulseBodyOf, VELOCITY_ITERATIONS, mixFriction, resolveStaticContactVelocity, speedAlong, type AimedPush, type SolverContact } from "./solver.js";
import { momentOfInertia } from "./mechanics.js";
import { EVENT_TIME_TOLERANCE_SECONDS, type TickContext, type SelectedStaticContact, circleRadiusMeters, movingCircleState, STILL_VELOCITY, copyVelocity, contactId, orderedPair, bodyPairKey, fieldPullOn, pullOn, restingSpeed, type BodyForces, type BodyMotionPlan } from "./tick-context.js";

// Room each listed ball gets beyond its own travel, so small bounces do not list the pairs again.
const NEARBY_PADDING_METERS = 1e-3;
// Wider than the contact tolerance, so a pair left out is never one that touches.
const NEARBY_SLACK_METERS = 1e-5;

// The farthest a body can get in this time, a little widened so rounding never makes it too short.
function travelMeters(maximumSpeedMetersPerSecond: number, seconds: number): number {
  return maximumSpeedMetersPerSecond * seconds * (1 + 1e-6);
}

// Choose the earliest unhandled contact, retaining the existing time and ID rules.
function findEarliestContact(
  body: MutableDynamicBody,
  staticSurfaces: readonly MutableStaticBody[],
  staticBounds: readonly Bounds[],
  handledSurfaceIds: ReadonlySet<string>,
  remainingTimeSeconds: number,
  positionAtTime: (timeSeconds: number) => Vector2,
  maximumSpeedMetersPerSecond: number,
): SelectedStaticContact | undefined {
  const circle = movingCircleState(body);
  const velocity = body.velocity.linearMetersPerSecond;
  let earliestContact: SelectedStaticContact | undefined;
  const { x, y } = circle.positionMeters;
  const centre: Bounds = { minX: x, maxX: x, minY: y, maxY: y };
  const reachMeters = circle.radiusMeters + travelMeters(maximumSpeedMetersPerSecond, remainingTimeSeconds);

  for (const [surfaceIndex, surface] of staticSurfaces.entries()) {
    // Too far away to reach in the time left.
    if (boundsApart(centre, staticBounds[surfaceIndex]!, reachMeters)) {
      continue;
    }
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

    // Leaving the wall. A ball that gravity brings back before the time is up, or whose outward speed is only
    // rounding, is still resting on it.
    if (
      candidate !== undefined &&
      candidate.timeOffsetSeconds <= EVENT_TIME_TOLERANCE_SECONDS &&
      velocity.x * candidate.normal.x + velocity.y * candidate.normal.y > 0 &&
      surfaceContactGeometry({ ...circle, positionMeters: positionAtTime(remainingTimeSeconds) }, surface).clearanceMeters > contactToleranceMeters(body, surface)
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

// Apply the existing contact response and append its event to the draft.
export function applyStaticContact(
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

  // A ball an earlier hit this substep turned into this surface is hit as well; a resting ball's touch is numerical.
  const wallToBall = candidate.normal;
  const start = context.substepStartVelocities.get(body.id)
    ?.linearMetersPerSecond ?? { x: 0, y: 0 };
  const isHit =
    context.hitBodyIds.has(body.id) ||
    start.x * wallToBall.x + start.y * wallToBall.y <
    -restingSpeed(contactToleranceMeters(body, surface), fieldPullOn(context, body), context.internalTimeStepSeconds);

  if (isHit && surface.material.sticky === true) {
    const push = holdBody(body, body, surface, contactTimeSeconds, context);
    recordSurfacePush(body, surface.id, candidate.pointMeters, wallToBall, contactTimeSeconds, push.x * wallToBall.x + push.y * wallToBall.y, push.y * wallToBall.x - push.x * wallToBall.y, ballBefore, context);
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
    context.hitBodyIds.add(body.id);
  }

  recordSurfacePush(body, surface.id, candidate.pointMeters, wallToBall, contactTimeSeconds, normalImpulse, tangentImpulse, ballBefore, context);
}

// Answer a ball's hit on a fixed surface: set its new velocity and give back the push the wall gave along the normal
// and the normal speed it started from.
// When joints hold the ball (or hold what holds it), the wall and those joints are solved together, with the same
// passes as a contact at a substep end, so the joint reaction is never mistaken for the wall's push.
function resolveWallHit(body: MutableDynamicBody, surface: MutableStaticBody, normal: Vector2, context: TickContext): { normalImpulse: number; normalBefore: number } {
  const normalSpeed = () => body.velocity.linearMetersPerSecond.x * normal.x + body.velocity.linearMetersPerSecond.y * normal.y;
  const held = normalSpeed() < 0 ? jointsAroundHit(context.joints, context.jointBodies, [body.id]) : undefined;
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
  context: TickContext,
): void {
  const tick = context.tick + 1;
  const ballAfter = copyVelocity(body);
  // A is the name that sorts first; the normal must point from A to B.
  const ballIsA = body.id.localeCompare(surfaceId) < 0;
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
    pointMeters: { ...pointMeters },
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

// A ball riding a track's arc or a fixed circle is pushed before it drifts, just hard enough that the drift ends on
// the arc (as aimLengths does for rods). Taking the inward velocity out only afterwards would cut the corner each
// substep and lose energy. A ball that a magnetic field turns into a flat surface is pushed the same way.
// Returns each surface's push, which the end-of-substep support adds to the push it records.
export function aimAtArcs(
  body: MutableDynamicBody,
  staticSurfaces: readonly MutableStaticBody[],
  endAfterKick: (velocityChange: Vector2, spinChange: number) => { positionMeters: Vector2; angleRadians: number },
  remainingTimeSeconds: number,
  turns: boolean,
  context: TickContext,
): Map<string, number> {
  const aimedImpulses = new Map<string, number>();
  if (cannotMove(body)) return aimedImpulses;
  if (body.shape.kind === "box") {
    aimBoxAtArcs(body, body.shape, staticSurfaces, endAfterKick, remainingTimeSeconds, context);
    return aimedImpulses;
  }
  if (body.shape.kind !== "circle") return aimedImpulses;

  const { x, y } = body.pose.positionMeters;
  const centre: Bounds = { minX: x, maxX: x, minY: y, maxY: y };
  for (const [surfaceIndex, surface] of staticSurfaces.entries()) {
    const circle = movingCircleState(body);
    if ((surface.shape.kind === "box" && !turns) || boundsApart(centre, context.staticBounds[surfaceIndex]!, circle.radiusMeters) || (surface.shape.kind === "track" && !turns && !nearestOnTrack({ pose: surface.pose, shape: surface.shape }, circle.positionMeters).onArc)) {
      continue;
    }
    const { clearanceMeters, normal } = surfaceContactGeometry(circle, surface);
    const velocity = body.velocity.linearMetersPerSecond;
    const tolerance = contactToleranceMeters(body, surface);
    // A ball that is not touching, or is arriving fast, is a hit for the sweep, not a ride.
    if (clearanceMeters > tolerance || velocity.x * normal.x + velocity.y * normal.y < -restingSpeed(tolerance, pullOn(context, body), remainingTimeSeconds)) {
      continue;
    }
    const endClearance = (kickMetersPerSecond: number) => surfaceContactGeometry({ ...circle, positionMeters: endAfterKick({ x: kickMetersPerSecond * normal.x, y: kickMetersPerSecond * normal.y }, 0).positionMeters }, surface).clearanceMeters;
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
    aimedImpulses.set(surface.id, body.massKilograms * kick);
  }

  return aimedImpulses;
}

// The same for a box on an arc: each touching point gets a push along its normal, found by passes like a contact solve,
// so the drift ends with the box on the line (turning with it) instead of cutting into it and losing speed to the solve.
function aimBoxAtArcs(
  body: MutableDynamicBody,
  shape: BoxShape,
  staticSurfaces: readonly MutableStaticBody[],
  endAfterKick: (velocityChange: Vector2, spinChange: number) => { positionMeters: Vector2; angleRadians: number },
  remainingTimeSeconds: number,
  context: TickContext,
): void {
  const inertia = momentOfInertia(body.massKilograms, shape, body.declaredMomentOfInertiaKilogramMetersSquared);
  const velocity = body.velocity.linearMetersPerSecond;
  const spin = body.velocity.angularRadiansPerSecond;

  for (const surface of staticSurfaces) {
    if (surface.shape.kind === "box" || (surface.shape.kind === "track" && boxClearOfTrack({ pose: body.pose, shape }, context.placedTracks.get(surface.id)!))) {
      continue;
    }
    const curve = { pose: surface.pose, shape: surface.shape };
    const track = surface.shape.kind === "track" ? { pose: surface.pose, shape: surface.shape } : undefined;
    const tolerance = contactToleranceMeters(body, surface);
    const slowest = restingSpeed(tolerance, pullOn(context, body), remainingTimeSeconds);
    // The points on an arc that touch now and are not arriving fast (that is a hit, not a ride).
    const points = boxCurveContacts({ pose: body.pose, shape }, curve).flatMap((contact) => {
      const arm = { x: contact.pointMeters.x - body.pose.positionMeters.x, y: contact.pointMeters.y - body.pose.positionMeters.y };
      const closing = (velocity.x - spin * arm.y) * contact.normal.x + (velocity.y + spin * arm.x) * contact.normal.y;
      const onArc = track === undefined || contact.feature.startsWith("face") || nearestOnTrack(track, contact.pointMeters).onArc;
      if (!onArc || contact.clearanceMeters > tolerance || closing < -slowest) {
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
      const touching = boxCurveContacts({ pose: { positionMeters: end.positionMeters, angleRadians: end.angleRadians }, shape }, curve);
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
    return contactsBetween(bodyA, bodyB, 0, undefined, Infinity)[0] ?? contact;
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
      const contacts = strength < 0 ? contactsBetween(a, b, 0, undefined, CONTACT_MARGIN_METERS) : [];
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
export function maintainHandledSupports(
  body: MutableDynamicBody,
  staticSurfaces: readonly MutableStaticBody[],
  handledSurfaceIds: ReadonlySet<string>,
  timeSeconds: number,
  aimedImpulses: ReadonlyMap<string, number>,
  context: TickContext,
): void {
  if (body.shape.kind !== "circle" || cannotMove(body)) return;
  for (const surface of staticSurfaces) {
    if (!handledSurfaceIds.has(surface.id)) {
      continue;
    }

    const geometry = surfaceContactGeometry(movingCircleState(body), surface);
    const aimedImpulse = aimedImpulses.get(surface.id) ?? 0;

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
        if (context.hitBodyIds.has(body.id) && removedSpeed > restingSpeed(contactToleranceMeters(body, surface), pullOn(context, body), context.internalTimeStepSeconds)) {
          context.restitutionLossJoules += 0.5 * body.massKilograms * removedSpeed ** 2;
        }
        const ballBefore = copyVelocity(body);
        body.velocity.linearMetersPerSecond.x +=
          removedSpeed * geometry.normal.x;
        body.velocity.linearMetersPerSecond.y +=
          removedSpeed * geometry.normal.y;
        const normalImpulse = removedSpeed * body.massKilograms + aimedImpulse;
        const tangentImpulse = applyCircleSurfaceFriction(body, surface, geometry.normal, normalImpulse, context);
        recordSurfacePush(body, surface.id, geometry.pointMeters, geometry.normal, timeSeconds, normalImpulse, tangentImpulse, ballBefore, context);
      }
    }
  }
}

// per moving body for the whole substep: the body, its forces, its current plan, and its hits so far.
export interface PlannedBody {
  readonly body: MutableDynamicBody;
  forces: BodyForces; // replaced when a hit holds the body
  readonly handledSurfaceIds: Set<string>;
  readonly aimedImpulses: ReadonlyMap<string, number>; // pushes given before the drift, by surface
  plan: BodyMotionPlan; // updated after every hit
  eventAdvanceCount: number; // hits so far this substep
  hitBall: boolean; // a ball hit it this substep
  stalledHits: number; // hits with no time between them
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
export interface CirclePairEvent {
  readonly kind: "circlePair";
  readonly timeOffsetSeconds: number;
  readonly bodyAId: string;
  readonly bodyBId: string;
  readonly bodyA: MutableDynamicBody;
  readonly bodyB: MutableDynamicBody;
  readonly candidate: CircleContactCandidate; // when/where/which way
}

type WorldEvent = SurfaceEvent | CirclePairEvent;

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
  staticBounds: readonly Bounds[],
  remainingTimeSeconds: number,
): SurfaceEvent | undefined {
  if (item.body.shape.kind !== "circle" || cannotMove(item.body)) return undefined;
  const contact = findEarliestContact(
    item.body,
    staticSurfaces,
    staticBounds,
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
  // Already handled this pair earlier in this substep, or both are held.
  if ((cannotMove(first.body) && cannotMove(second.body)) || handledPairs.has(bodyPairKey(first.body.id, second.body.id))) {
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

// True when no sweep could find a new hit between these two balls in the time left. Skipped pairs are ones the sweep
// and findCirclePairEvent would reject anyway: out of reach at top speed, never close enough along their path (balls
// moved by gravity alone follow a path that is a line plus a known bend), or touching and already moving apart.
function cannotMeet(first: PlannedBody, second: PlannedBody, remainingTimeSeconds: number): boolean {
  const positionA = first.body.pose.positionMeters;
  const positionB = second.body.pose.positionMeters;
  const offsetX = positionB.x - positionA.x;
  const offsetY = positionB.y - positionA.y;
  const touchDistance = circleRadiusMeters(first.body) + circleRadiusMeters(second.body);
  const tolerance = contactToleranceMeters(first.body, second.body);
  const margin = tolerance + 1e-7;
  const reach = (first.plan.maximumSpeedMetersPerSecond + second.plan.maximumSpeedMetersPerSecond) * remainingTimeSeconds;
  const distance = Math.hypot(offsetX, offsetY);
  if (distance - touchDistance - margin > reach * (1 + 1e-6)) {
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

// The balls of a substep and the pairs of them near enough to meet. Each ball was listed with a padded reach around
// the place it had then; as long as every ball stays inside its own, the pairs left out cannot meet.
export interface NearbyBalls {
  readonly balls: readonly PlannedBody[];
  readonly listed: { x: number; y: number; reachMeters: number }[]; // one per ball, empty before the first listing
  pairs: (readonly [PlannedBody, PlannedBody])[]; // in the order of the balls
}

export function startNearbyBalls(planned: readonly PlannedBody[]): NearbyBalls {
  return { balls: planned.filter((item) => item.body.shape.kind === "circle"), listed: [], pairs: [] };
}

// List the pairs again if any ball could leave its reach in the time left. Whatever moved or sped a ball up since the
// last listing, its position and top speed now are what is checked.
function refreshNearbyPairs(nearby: NearbyBalls, remainingTimeSeconds: number): void {
  const { balls, listed } = nearby;
  const staysInReach = (ball: PlannedBody, index: number) => {
    const place = listed[index];
    if (place === undefined) {
      return false;
    }
    const { x, y } = ball.body.pose.positionMeters;
    const travel = travelMeters(ball.plan.maximumSpeedMetersPerSecond, remainingTimeSeconds);
    return Math.abs(x - place.x) + travel <= place.reachMeters && Math.abs(y - place.y) + travel <= place.reachMeters;
  };
  if (balls.every(staysInReach)) {
    return;
  }

  balls.forEach((ball, index) => {
    const { x, y } = ball.body.pose.positionMeters;
    listed[index] = { x, y, reachMeters: 1.5 * travelMeters(ball.plan.maximumSpeedMetersPerSecond, remainingTimeSeconds) + NEARBY_PADDING_METERS };
  });
  nearby.pairs = [];
  for (let i = 0; i < balls.length; i += 1) {
    const first = listed[i]!;
    const firstReach = first.reachMeters + circleRadiusMeters(balls[i]!.body) + NEARBY_SLACK_METERS;
    for (let j = i + 1; j < balls.length; j += 1) {
      const second = listed[j]!;
      const reach = firstReach + second.reachMeters + circleRadiusMeters(balls[j]!.body);
      if (Math.abs(first.x - second.x) <= reach && Math.abs(first.y - second.y) <= reach) {
        nearby.pairs.push([balls[i]!, balls[j]!]);
      }
    }
  }
}

export function findEarliestWorldEvent(
  planned: readonly PlannedBody[],
  nearby: NearbyBalls,
  staticSurfaces: readonly MutableStaticBody[],
  staticBounds: readonly Bounds[],
  handledPairs: ReadonlySet<string>,
  remainingTimeSeconds: number,
  movingBodiesCollide: boolean,
): WorldEvent | undefined {
  let earliest: WorldEvent | undefined = undefined;

  // every ball against the walls.
  for (const item of planned) {
    const event = findSurfaceEvent(item, staticSurfaces, staticBounds, remainingTimeSeconds);
    if (event !== undefined && isEarlierEvent(event, earliest)) {
      earliest = event;
    }
  }

  if (!movingBodiesCollide) {
    return earliest;
  }

  // every pair of nearby balls, once each, skipping those that cannot meet this substep without a sweep.
  refreshNearbyPairs(nearby, remainingTimeSeconds);
  for (const [first, second] of nearby.pairs) {
    if (cannotMeet(first, second, remainingTimeSeconds)) {
      continue;
    }

    const event = findCirclePairEvent(first, second, handledPairs, remainingTimeSeconds);
    if (event !== undefined && isEarlierEvent(event, earliest)) {
      earliest = event;
    }
  }

  return earliest;
}
