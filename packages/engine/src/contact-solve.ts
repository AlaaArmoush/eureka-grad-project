// Solves groups of touching bodies together and writes a record of each contact. It gathers the touching points
// (balls that just met, and at each substep end every box contact), welds a pair when a sticky hit calls for it,
// runs solver.ts with the joints included, and keeps each contact's push to start the next substep. Welded groups
// take part as single rigid bodies, and a sticky hit on one joins the body that hit it to the group. What hits a
// sticky fixed surface is held there instead, until an edit lets it go.
import type { BoxShape, Vector2, Velocity } from "@eureka/contracts";
import { cannotMove, type MutableBodyState, type MutableDynamicBody } from "./body-state.js";
import { createWeldCluster, jointsAroundHit, placeWeldMembers, recordTensions, ropeSnapLossJoules, solveJointPositions, solveJointVelocities, startJointRows, type WeldCluster } from "./constraints.js";
import { type Bounds, boundsApart, boundsOf, boxClearOfTrack, boxBoxContact, boxesTouch, boxFrame, boxCurveContacts, contactToleranceMeters, CONTACT_MARGIN_METERS, type BoxFrame, type BoxState, surfaceContactGeometry, circleCircleContactGeometry } from "./geometry.js";
import type { PlacedTrack } from "./track.js";
import { createSolverContact, kineticEnergy, normalSpeedWith, HIT_POSITION_ITERATIONS, HIT_VELOCITY_ITERATIONS, refreshBounceTarget, solveContactPositions, solveContactVelocities, VELOCITY_ITERATIONS, type SolverContact } from "./solver.js";
import { type WarmStartImpulse, type TickContext, movingCircleState, refreshGroupViews, STILL_VELOCITY, bodyPairKey, orderedPair, recordedVelocity, contactId, gravityOn, pullOn, restingSpeed } from "./tick-context.js";
import { type PlannedBody, type CirclePairEvent } from "./hits.js";

// One name per touching point: both bodies plus which point.
function warmStartKey(contact: SolverContact): string {
  return JSON.stringify([contact.bodyA.id, contact.bodyB.id, contact.feature]);
}

// Forget saved pushes for a body that was edited, launched or removed.
export function forgetWarmStarts(
  warmStarts: Map<string, WarmStartImpulse>,
  bodyId: string,
): void {
  for (const [key, saved] of warmStarts) {
    if (saved.bodyAId === bodyId || saved.bodyBId === bodyId) {
      warmStarts.delete(key);
    }
  }
}

// A real hit: the bodies were already closing, when the substep began, faster than gravity adds in one substep.
// Anything slower is a resting touch, where a body "falls" a hair into its support and is stopped again. In zero gravity
// only the contact tolerance remains, so slow elastic scenes keep their bounce.
export function isImpact(contact: SolverContact, context: TickContext): boolean {
  if (context.pressedPairs.size > 0 && context.pressedPairs.has(bodyPairKey(contact.bodyA.id, contact.bodyB.id))) {
    return false;
  }
  const startA =
    context.substepStartVelocities.get(contact.bodyA.id) ?? STILL_VELOCITY;
  const startB =
    context.substepStartVelocities.get(contact.bodyB.id) ?? STILL_VELOCITY;
  return normalSpeedWith(contact, startA, startB) < -restingSpeed(contactToleranceMeters(contact.bodyA, contact.bodyB), pullOn(context, contact.bodyA, contact.bodyB), context.internalTimeStepSeconds);
}

// The contacts of every touching group that holds a real hit. One hit passes along a row of touching bodies, so the
// whole group's bounce loss is physical; a stack at rest holds none, and a hit elsewhere does not touch it.
// Fixed bodies do not join groups.
function contactsOfHits(contacts: readonly SolverContact[], impacts: readonly boolean[], context: TickContext): ReadonlySet<SolverContact> {
  const parent = new Map<string, string>();
  const root = (id: string): string => {
    const up = parent.get(id) ?? id;
    return up === id ? id : root(up);
  };
  for (const contact of contacts) {
    if (contact.bodyA.kind === "dynamic" && contact.bodyB.kind === "dynamic") {
      parent.set(root(contact.bodyA.id), root(contact.bodyB.id));
    }
  }
  const hitRoots = new Set<string>();
  for (const [index, contact] of contacts.entries()) {
    const { bodyA, bodyB } = contact;
    const aHit = bodyA.kind === "dynamic" && context.hitBodyIds.has(bodyA.id);
    const bHit = bodyB.kind === "dynamic" && context.hitBodyIds.has(bodyB.id);
    if (aHit || bHit || impacts[index] === true) {
      if (bodyA.kind === "dynamic") {
        hitRoots.add(root(bodyA.id));
      }
      if (bodyB.kind === "dynamic") {
        hitRoots.add(root(bodyB.id));
      }
    }
  }
  const touched = new Set<SolverContact>();
  for (const contact of contacts) {
    const { bodyA, bodyB } = contact;
    if ((bodyA.kind === "dynamic" && hitRoots.has(root(bodyA.id))) || (bodyB.kind === "dynamic" && hitRoots.has(root(bodyB.id)))) {
      touched.add(contact);
    }
  }
  return touched;
}

function shouldWeld(
  contact: SolverContact,
  context: TickContext,
): boolean {
  // D54: either sticky material welds; for a group, the member that was hit. A fixed surface holds only when it is
  // sticky itself, so a sticky body still slides and bounces on a plain floor.
  const sides = [contact.memberA ?? contact.bodyA, contact.memberB ?? contact.bodyB];
  const deciding = sides.find((side) => side.kind === "static");
  if (!(deciding === undefined ? sides : [deciding]).some((side) => side.material.sticky === true)) {
    return false;
  }

  return isImpact(contact, context);
}

// The real bodies behind one side of a hit: the body itself, or every member of the group it stands for.
function membersOf(body: MutableDynamicBody, context: TickContext): MutableDynamicBody[] {
  const cluster = context.weldClusters.find((candidate) => candidate.body === body);
  if (cluster === undefined) {
    return [body];
  }
  return context.bodies.filter((candidate): candidate is MutableDynamicBody => candidate.kind === "dynamic" && cluster.members.some((member) => member.bodyId === candidate.id));
}

// Join the two sides of a hit (free bodies or groups) into one group, add the loss, and save B's impulse
function weldAtContact(
  contact: SolverContact,
  bodyA: MutableDynamicBody,
  bodyB: MutableDynamicBody,
  timeSeconds: number,
  context: TickContext,
): void {
  const bBefore = bodyB.velocity.linearMetersPerSecond;
  const weld = createWeldCluster([bodyA, bodyB], [...membersOf(bodyA, context), ...membersOf(bodyB, context)], timeSeconds);
  const bAfter = bodyB.velocity.linearMetersPerSecond;

  // Impulse on B is its momentum change: J = m (v_after − v_before).
  const impulseX = bodyB.massKilograms * (bAfter.x - bBefore.x);
  const impulseY = bodyB.massKilograms * (bAfter.y - bBefore.y);
  const normal = contact.normal;
  contact.accumulatedNormalImpulse = impulseX * normal.x + impulseY * normal.y;
  contact.accumulatedTangentImpulse =
    -impulseX * normal.y + impulseY * normal.x;

  // The new group is pulled as its parts were.
  if (context.fieldAccelerations.size > 0) {
    const uniform = context.settings.gravityMetersPerSecondSquared;
    const [pullA, pullB] = [gravityOn(bodyA, context), gravityOn(bodyB, context)];
    const share = bodyB.massKilograms / weld.cluster.body.massKilograms;
    context.fieldAccelerations.set(weld.cluster.id, { x: pullA.x + share * (pullB.x - pullA.x) - uniform.x, y: pullA.y + share * (pullB.y - pullA.y) - uniform.y });
  }

  // A group that took part is replaced by the bigger one.
  for (const joined of [bodyA, bodyB]) {
    const index = context.weldClusters.findIndex((cluster) => cluster.body === joined);
    if (index >= 0) {
      context.weldClusters.splice(index, 1);
    }
  }
  context.weldClusters.push(weld.cluster);
  placeWeldMembers(weld.cluster, context.bodies.filter((body): body is MutableDynamicBody => body.kind === "dynamic"));
  refreshGroupViews(context);
  // What stops it at the substep end is part of this hit.
  context.substepStartVelocities.set(weld.cluster.id, recordedVelocity(weld.cluster.body));
  context.hitBodyIds.add(weld.cluster.id);
  const heldLossJoules = settleJointsOf(weld.cluster.members.map((member) => member.bodyId), context);
  context.weldLossJoules += weld.energyLossJoules + heldLossJoules;
  context.tickWelds.push({
    id: `${weld.cluster.id}@${context.tick + 1}`,
    tick: context.tick + 1,
    timeSeconds,
    bodyAId: (contact.memberA ?? bodyA).id,
    bodyBId: (contact.memberB ?? bodyB).id,
    clusterId: weld.cluster.id,
    energyLossJoules: weld.energyLossJoules + heldLossJoules,
  });
}

// Fix a body, or the group it is the body of, to the fixed or held body that its member `struck` hit. Its motion energy
// is the weld's loss. Gives back the push that stopped it.
export function holdBody(mover: MutableDynamicBody, struck: MutableDynamicBody, holder: MutableBodyState, timeSeconds: number, context: TickContext): Vector2 {
  const { x, y } = mover.velocity.linearMetersPerSecond;
  const stoppedJoules = kineticEnergy([mover]);
  mover.velocity = { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 };
  const members = membersOf(mover, context);
  for (const member of members) {
    member.heldById = member === struck ? holder.id : struck.id;
  }
  mover.heldById = holder.id;
  const cluster = context.weldClusters.find((candidate) => candidate.body === mover);
  if (cluster !== undefined) {
    placeWeldMembers(cluster, members);
    refreshGroupViews(context);
  }
  // Whatever meets it later in this substep meets it at rest.
  context.substepStartVelocities.set(mover.id, STILL_VELOCITY);

  const energyLossJoules = stoppedJoules + settleJointsOf(members.map((member) => member.id), context);
  context.weldLossJoules += energyLossJoules;
  const [bodyAId, bodyBId] = orderedPair(struck.id, holder.id) as [string, string];
  const clusterId = `weld:${bodyAId}+${bodyBId}`;
  context.tickWelds.push({ id: `${clusterId}@${context.tick + 1}`, tick: context.tick + 1, timeSeconds, bodyAId, bodyBId, clusterId, energyLossJoules });
  return { x: -mover.massKilograms * x, y: -mover.massKilograms * y };
}

// Hold the side of a contact that can still move, exactly touching the other.
function holdAtContact(contact: SolverContact, timeSeconds: number, context: TickContext): void {
  const { normal, startSeparationMeters } = contact;
  const holdsB = cannotMove(contact.bodyA);
  const mover = holdsB ? contact.bodyB : contact.bodyA;
  const struck = (holdsB ? contact.memberB : contact.memberA) ?? mover;
  const holder = holdsB ? contact.memberA ?? contact.bodyA : contact.memberB ?? contact.bodyB;
  if (mover.kind !== "dynamic" || struck.kind !== "dynamic") {
    return;
  }
  const sign = holdsB ? 1 : -1;
  mover.pose.positionMeters.x -= sign * startSeparationMeters * normal.x;
  mover.pose.positionMeters.y -= sign * startSeparationMeters * normal.y;
  const push = holdBody(mover, struck, holder, timeSeconds, context);
  // The records give the push on B.
  contact.accumulatedNormalImpulse = sign * (push.x * normal.x + push.y * normal.y);
  contact.accumulatedTangentImpulse = sign * (push.y * normal.x - push.x * normal.y);
}

// What joins these just welded or held bodies to others (a rod, a pin, a rope gone taut) takes its share of the hit
// now. The energy it takes is part of the weld's loss; a rope that snaps taut has its own.
function settleJointsOf(bodyIds: readonly string[], context: TickContext): number {
  const held = jointsAroundHit(context.joints, context.jointBodies, bodyIds);
  if (held.rows.length === 0) {
    return 0;
  }
  const movers = [...new Set(context.jointBodies.map((body) => (body.kind === "dynamic" && body.weldGroup !== undefined ? body.weldGroup : body)))];
  const before = kineticEnergy(movers);
  for (let pass = 0; pass < VELOCITY_ITERATIONS; pass += 1) {
    solveJointVelocities(held.rows);
  }
  held.finish();
  const ropeLossJoules = ropeSnapLossJoules(held.rows);
  context.ropeLossJoules += ropeLossJoules;
  return before - kineticEnergy(movers) - ropeLossJoules;
}

// A weld earlier in this solve puts a contact's bodies in a new group, which takes the push in their place.
function followWelds(contact: SolverContact, context: TickContext): SolverContact {
  const side = (body: MutableBodyState, member: MutableDynamicBody | undefined) => {
    const real = member ?? body;
    const cluster = context.weldClusters.find((candidate) => candidate.members.some((place) => place.bodyId === real.id));
    return cluster === undefined || cluster.body === body ? { body, member } : { body: cluster.body, member: real.kind === "dynamic" ? real : undefined };
  };
  const sideA = side(contact.bodyA, contact.memberA);
  const sideB = side(contact.bodyB, contact.memberB);
  if (sideA.body === contact.bodyA && sideB.body === contact.bodyB) {
    return contact;
  }
  return {
    ...contact,
    bodyA: sideA.body,
    bodyB: sideB.body,
    startPoseA: { positionMeters: { ...sideA.body.pose.positionMeters }, angleRadians: sideA.body.pose.angleRadians },
    startPoseB: { positionMeters: { ...sideB.body.pose.positionMeters }, angleRadians: sideB.body.pose.angleRadians },
    ...(sideA.member === undefined ? {} : { memberA: sideA.member }),
    ...(sideB.member === undefined ? {} : { memberB: sideB.member }),
  };
}

function contactBodyIds(contact: SolverContact): string[] {
  return [contact.bodyA, contact.bodyB, contact.memberA, contact.memberB].flatMap((body) => (body?.kind === "dynamic" ? [body.id] : []));
}

// Solve a group of touching points together, then write one record per point with its total push and the motion before and after.
export function solveAndRecordContacts(
  contacts: SolverContact[],
  timeSeconds: number,
  context: TickContext,
  // Moves welded members to their group's new motion before the "after" values are read.
  afterSolve?: () => void,
  // True at the substep end: the joints are solved with these contacts.
  settleJoints = false,
): void {
  const entries = contacts.map((contact) => ({
    contact,
    key: "",
    aBefore: recordedVelocity(contact.memberA ?? contact.bodyA),
    bBefore: recordedVelocity(contact.memberB ?? contact.bodyB),
  }));

  // Sticky hits join first; they never bounce, so they are left out of the solve below.
  const loose: SolverContact[] = [];
  for (const entry of entries) {
    const contact = followWelds(entry.contact, context);
    entry.contact = contact;
    entry.key = warmStartKey(contact);
    const { bodyA, bodyB } = contact;
    const fixedA = cannotMove(bodyA);
    const fixedB = cannotMove(bodyB);
    if (bodyA === bodyB || (fixedA && fixedB)) {
      continue;
    }
    if (shouldWeld(contact, context)) {
      if (fixedA || fixedB || bodyA.kind === "static" || bodyB.kind === "static") {
        holdAtContact(contact, timeSeconds, context);
      } else {
        weldAtContact(contact, bodyA, bodyB, timeSeconds, context);
      }
    } else {
      // Start from last substep's push, if it was touching then.
      const saved = context.warmStarts.get(entry.key);
      if (saved !== undefined) {
        contact.accumulatedNormalImpulse = saved.normalImpulse;
        contact.accumulatedTangentImpulse = saved.tangentImpulse;
      }
      if (context.pressedPairs.size > 0) {
        contact.aimed = context.pressedPairs.get(bodyPairKey(bodyA.id, bodyB.id))?.get(contact.feature);
      }
      loose.push(contact);
    }
  }
  // A sticky hit further down the list may have held a body of an earlier contact, which then has nothing left to move.
  const bouncing = loose.filter(({ bodyA, bodyB }) => !cannotMove(bodyA) || !cannotMove(bodyB));

  // A box only bounces if it was already approaching when the substep began; gravity's own push into a support is not an impact.
  const impacts = bouncing.map((contact) => isImpact(contact, context));
  if (settleJoints) {
    bouncing.forEach((contact, index) => {
      if (impacts[index] !== true) {
        contact.targetNormalSpeed = 0;
      }
    });
  }

  // A hit inside a substep answers for the joints of the bodies it moves, so a held ball is never
  // pushed along its rod; the substep end then settles every joint with the box contacts.
  const joints = settleJoints ? context.joints : [];
  const hit = !settleJoints && bouncing.length > 0 ? jointsAroundHit(context.joints, context.jointBodies, bouncing.flatMap(contactBodyIds)) : undefined;
  if (bouncing.length > 0 || joints.length > 0) {
    const hits = contactsOfHits(bouncing, impacts, context);
    if (hits.size > 0) {
      bouncing.forEach((contact) => contactBodyIds(contact).forEach((id) => context.hitBodyIds.add(id)));
    }
    const jointRows = hit?.rows ?? startJointRows(joints, context.jointBodies);
    // What holds a hit body takes its share first, so a bounce is measured on the motion the joints allow.
    if (hit !== undefined) {
      solveJointVelocities(jointRows);
      bouncing.forEach(refreshBounceTarget);
    }
    // A hit with no joint gets the shorter solve.
    const short = hits.size > 0 && jointRows.length === 0;
    const losses = solveContactVelocities(bouncing, (contact) => hits.has(contact), jointRows.length === 0 ? undefined : () => solveJointVelocities(jointRows), short ? HIT_VELOCITY_ITERATIONS : undefined);
    hit?.finish();
    recordTensions(joints, context.internalTimeStepSeconds);
    context.ropeLossJoules += ropeSnapLossJoules(jointRows);
    context.restitutionLossJoules += losses.restitutionJoules;
    context.frictionLossJoules += losses.frictionJoules;
    const jointBodies = new Map(joints.length === 0 ? [] : context.jointBodies.map((body) => [body.id, body]));
    solveContactPositions(bouncing, joints.length === 0 ? undefined : () => solveJointPositions(joints, jointBodies), short ? HIT_POSITION_ITERATIONS : undefined);
  }
  afterSolve?.();

  for (const { contact, key, aBefore, bBefore } of entries) {
    const reportA = contact.memberA ?? contact.bodyA;
    const reportB = contact.memberB ?? contact.bodyB;
    context.tickContacts.push({
      id: contactId(
        context.tick + 1,
        context.tickContacts.length,
        reportA.id,
        reportB.id,
      ),
      tick: context.tick + 1,
      timeSeconds,
      bodyAId: reportA.id,
      bodyBId: reportB.id,
      pointMeters: { ...contact.pointMeters },
      normal: { ...contact.normal },
      normalImpulseNewtonSeconds: contact.accumulatedNormalImpulse + (contact.aimed?.normal ?? 0),
      tangentImpulseNewtonSeconds: contact.accumulatedTangentImpulse + (contact.aimed?.tangent ?? 0),
      bodyAVelocityBefore: aBefore,
      bodyBVelocityBefore: bBefore,
      bodyAVelocityAfter: recordedVelocity(reportA),
      bodyBVelocityAfter: recordedVelocity(reportB),
    });
    context.nextWarmStarts.set(key, {
      bodyAId: contact.bodyA.id,
      bodyBId: contact.bodyB.id,
      normalImpulse: contact.accumulatedNormalImpulse,
      tangentImpulse: contact.accumulatedTangentImpulse,
    });
  }
}

// When two balls hit, collect every ball pair touching at that moment, so a hit passed along a row of balls is solved together.
export function findTouchingCirclePairs(
  cards: readonly PlannedBody[],
  event: CirclePairEvent,
  restitutionSpeedThreshold: number,
): SolverContact[] {
  const contacts: SolverContact[] = [];

  // Cards are sorted by name, so in every pair the first body is A.
  for (let i = 0; i < cards.length; i += 1) {
    for (let j = i + 1; j < cards.length; j += 1) {
      const first = cards[i]?.body;
      const second = cards[j]?.body;
      if (
        first === undefined ||
        second === undefined ||
        first.shape.kind !== "circle" ||
        second.shape.kind !== "circle"
      ) {
        continue;
      }

      // Other pairs join only if they touch now; most are plainly too far apart.
      const isHitPair = first === event.bodyA && second === event.bodyB;
      const tolerance = contactToleranceMeters(first, second);
      const reachMeters = (first.shape.radiusMeters + second.shape.radiusMeters) * 1.000001 + tolerance;
      if (!isHitPair && (Math.abs(second.pose.positionMeters.x - first.pose.positionMeters.x) > reachMeters || Math.abs(second.pose.positionMeters.y - first.pose.positionMeters.y) > reachMeters)) {
        continue;
      }

      // The gap between the two balls now.
      const geometry = circleCircleContactGeometry(
        movingCircleState(first),
        movingCircleState(second),
      );

      // The hit pair always takes part, with the exact point and normal from the sweep.
      if (isHitPair) {
        contacts.push(
          createSolverContact(
            first,
            second,
            event.candidate.pointMeters,
            event.candidate.normal,
            geometry.clearanceMeters,
            restitutionSpeedThreshold,
            "circle",
          ),
        );
        continue;
      }

      if (geometry.clearanceMeters <= tolerance) {
        contacts.push(
          createSolverContact(
            first,
            second,
            geometry.pointMeters,
            geometry.normal,
            geometry.clearanceMeters,
            restitutionSpeedThreshold,
            "circle",
          ),
        );
      }
    }
  }

  return contacts;
}

// Whether two bodies surely do not touch, from their bounds (as boundsOf gives them) and the placed tracks.
export function pairApart(first: MutableBodyState, firstBounds: Bounds, second: MutableBodyState, secondBounds: Bounds, placedTracks: ReadonlyMap<string, PlacedTrack>): boolean {
  if (boundsApart(firstBounds, secondBounds)) {
    return true;
  }
  const trackIsFirst = first.shape.kind === "track";
  if (!trackIsFirst && second.shape.kind !== "track") {
    return false;
  }
  const track = placedTracks.get(trackIsFirst ? first.id : second.id)!;
  const body = trackIsFirst ? second : first;
  return body.shape.kind === "box" ? boxClearOfTrack({ pose: body.pose, shape: body.shape }, track) : boundsApart(body === first ? firstBounds : secondBounds, track);
}

// Yes or no: would contactsBetween find a touching point? Good only while no body moves, so each body is measured once
// and each pair of boxes (or box and track) tested once; start new ones when the poses change.
export interface TouchTests {
  readonly boundsFor: (body: MutableBodyState) => Bounds;
  readonly touch: (first: MutableBodyState, second: MutableBodyState) => boolean;
}

function ballTouches(ball: MutableBodyState, radiusMeters: number, other: MutableBodyState): boolean {
  const circle = { id: ball.id, radiusMeters, positionMeters: ball.pose.positionMeters };
  const { pose, shape } = other;
  const { clearanceMeters } = shape.kind === "circle" ? circleCircleContactGeometry(circle, { id: other.id, radiusMeters: shape.radiusMeters, positionMeters: pose.positionMeters }) : surfaceContactGeometry(circle, { pose, shape });
  // A box on a fixed circle is not swept, so like a box on a wall or track it touches within the margin.
  return !(clearanceMeters > (ball.kind === "static" && shape.kind === "box" ? CONTACT_MARGIN_METERS : contactToleranceMeters(ball, other)));
}

export function startTouchTests(placedTracks: ReadonlyMap<string, PlacedTrack>): TouchTests {
  const bounds = new Map<MutableBodyState, Bounds>();
  const boundsFor = (body: MutableBodyState) => {
    let found = bounds.get(body);
    if (found === undefined) {
      found = boundsOf(body);
      bounds.set(body, found);
    }
    return found;
  };
  const frames = new Map<MutableBodyState, BoxFrame>();
  const frameFor = (body: MutableBodyState, shape: BoxShape) => {
    let found = frames.get(body);
    if (found === undefined) {
      found = boxFrame({ pose: body.pose, shape });
      frames.set(body, found);
    }
    return found;
  };

  const tested = new Map<MutableBodyState, Map<MutableBodyState, boolean>>();
  const touch = (first: MutableBodyState, second: MutableBodyState) => {
    if (pairApart(first, boundsFor(first), second, boundsFor(second), placedTracks)) {
      return false;
    }
    if (first.shape.kind === "circle") {
      return ballTouches(first, first.shape.radiusMeters, second);
    }
    if (second.shape.kind === "circle") {
      return ballTouches(second, second.shape.radiusMeters, first);
    }

    let answer = tested.get(second)?.get(first) ?? tested.get(first)?.get(second);
    if (answer === undefined) {
      answer = first.shape.kind === "box" && second.shape.kind === "box" ? boxesTouch(frameFor(first, first.shape), frameFor(second, second.shape)) : contactsBetween(first, second, 0).length > 0;
      const answers = tested.get(first);
      if (answers === undefined) {
        tested.set(first, new Map([[second, answer]]));
      } else {
        answers.set(second, answer);
      }
    }
    return answer;
  };
  return { boundsFor, touch };
}

// Boxes are not swept, nor are the pairs that aimPressedPairs brought to touch, so at the end of a substep collect every
// touching point that has a moving box or such a pair in it.
export function findBoxContacts(
  sorted: readonly MutableBodyState[], // by name, so in every pair the first body is A
  restitutionSpeedThreshold: number,
  movingBodiesCollide: boolean,
  startVelocities: ReadonlyMap<string, Velocity>,
  placedTracks: ReadonlyMap<string, PlacedTrack>,
  pressedPairs: TickContext["pressedPairs"],
): SolverContact[] {
  const contacts: SolverContact[] = [];

  const bounds = sorted.map(boundsOf);

  for (let i = 0; i < sorted.length; i += 1) {
    for (let j = i + 1; j < sorted.length; j += 1) {
      const first = sorted[i];
      const second = sorted[j];
      if (first === undefined || second === undefined) {
        continue;
      }
      const pressed = pressedPairs.size > 0 && (pressedPairs.get(bodyPairKey(first.id, second.id))?.size ?? 0) > 0;
      if (!pressed && pairApart(first, bounds[i]!, second, bounds[j]!, placedTracks)) {
        continue;
      }

      // Only pairs with a moving box or pressed together; other ball pairs and ball-wall pairs were already swept.
      const firstIsMovingBox =
        first.kind === "dynamic" && first.shape.kind === "box";
      const secondIsMovingBox =
        second.kind === "dynamic" && second.shape.kind === "box";
      if (!firstIsMovingBox && !secondIsMovingBox && !pressed) {
        continue;
      }
      if (!movingBodiesCollide && first.kind === "dynamic" && second.kind === "dynamic") {
        continue;
      }

      contacts.push(...contactsBetween(first, second, restitutionSpeedThreshold, pressed ? undefined : startVelocities, pressed ? CONTACT_MARGIN_METERS : undefined));
    }
  }

  return contacts;
}

// Every touching point between two bodies, with A the one whose name sorts first.
export function contactsBetween(
  first: MutableBodyState,
  second: MutableBodyState,
  restitutionSpeedThreshold: number,
  startVelocities?: ReadonlyMap<string, Velocity>,
  ballReachMeters?: number, // the widest gap at which a ball still counts, if not the contact tolerance
): SolverContact[] {
  // Two boxes (a wall is a box too): up to two touching points.
  if (first.shape.kind === "box" && second.shape.kind === "box") {
    const firstBox: BoxState = { pose: first.pose, shape: first.shape };
    const secondBox: BoxState = { pose: second.pose, shape: second.shape };
    // How they were moving when the substep began, if known: the contact normal is the face they are not closing along.
    const contact = boxBoxContact(firstBox, secondBox, startVelocities?.get(first.id)?.linearMetersPerSecond, startVelocities?.get(second.id)?.linearMetersPerSecond);
    if (contact === undefined) {
      return [];
    }
    return contact.points.map((point) =>
      createSolverContact(first, second, point.pointMeters, contact.normal, -contact.depthMeters, restitutionSpeedThreshold, point.feature),
    );
  }

  // A box on a track or a fixed circle: one touching point at each corner on the line.
  const boxBody = first.shape.kind === "box" ? first : second;
  const curveBody = boxBody === first ? second : first;
  if (boxBody.kind === "dynamic" && boxBody.shape.kind === "box" && curveBody.kind === "static" && curveBody.shape.kind !== "box") {
    const curveIsA = curveBody === first;
    return boxCurveContacts({ pose: boxBody.pose, shape: boxBody.shape }, { pose: curveBody.pose, shape: curveBody.shape }).map((corner) => {
      // The normal points from the curve to the box; flip it when the box is A.
      const normal = curveIsA ? corner.normal : { x: -corner.normal.x, y: -corner.normal.y };
      return createSolverContact(first, second, corner.pointMeters, normal, corner.clearanceMeters, restitutionSpeedThreshold, corner.feature);
    });
  }

  // Two balls, one of them perhaps fixed: one touching point.
  if (first.shape.kind === "circle" && second.shape.kind === "circle") {
    const geometry = circleCircleContactGeometry(movingCircleState(first), movingCircleState(second));
    return geometry.clearanceMeters > (ballReachMeters ?? contactToleranceMeters(first, second))
      ? []
      : [createSolverContact(first, second, geometry.pointMeters, geometry.normal, geometry.clearanceMeters, restitutionSpeedThreshold, "circle")];
  }

  // A ball and a box: one touching point.
  const ball = first.shape.kind === "circle" ? first : second;
  const box = ball === first ? second : first;
  if (ball.shape.kind !== "circle" || box.shape.kind === "circle") {
    return [];
  }
  const geometry = surfaceContactGeometry(movingCircleState(ball), { pose: box.pose, shape: box.shape });
  if (geometry.clearanceMeters > (ballReachMeters ?? contactToleranceMeters(ball, box))) {
    return [];
  }

  // The geometry normal points from the box to the ball; flip it when the ball is A.
  const normal = ball === first ? { x: -geometry.normal.x, y: -geometry.normal.y } : geometry.normal;
  return [createSolverContact(first, second, geometry.pointMeters, normal, geometry.clearanceMeters, restitutionSpeedThreshold, "circle")];
}

// Touching points between welded members and anything outside their group. Each is measured on the member
// (its material, shape and point speed), then handed to its group's body.
export function findWeldedContacts(
  sorted: readonly MutableBodyState[], // by name, so in every pair the first body is A
  groupOf: ReadonlyMap<string, WeldCluster>,
  restitutionSpeedThreshold: number,
  movingBodiesCollide: boolean,
  placedTracks: ReadonlyMap<string, PlacedTrack>,
): SolverContact[] {
  if (groupOf.size === 0) {
    return [];
  }

  const contacts: SolverContact[] = [];
  const bounds = sorted.map(boundsOf);

  for (let i = 0; i < sorted.length; i += 1) {
    for (let j = i + 1; j < sorted.length; j += 1) {
      const first = sorted[i];
      const second = sorted[j];
      if (first === undefined || second === undefined) {
        continue;
      }
      const groupA = groupOf.get(first.id);
      const groupB = groupOf.get(second.id);
      if ((groupA === undefined && groupB === undefined) || groupA === groupB) {
        continue;
      }
      if (!movingBodiesCollide && first.kind === "dynamic" && second.kind === "dynamic") {
        continue;
      }

      if (pairApart(first, bounds[i]!, second, bounds[j]!, placedTracks)) {
        continue;
      }

      for (const contact of contactsBetween(first, second, restitutionSpeedThreshold)) {
        const bodyA = groupA?.body ?? contact.bodyA;
        const bodyB = groupB?.body ?? contact.bodyB;
        contacts.push({
          ...contact,
          bodyA,
          bodyB,
          startPoseA: { positionMeters: { ...bodyA.pose.positionMeters }, angleRadians: bodyA.pose.angleRadians },
          startPoseB: { positionMeters: { ...bodyB.pose.positionMeters }, angleRadians: bodyB.pose.angleRadians },
          ...(groupA === undefined || first.kind !== "dynamic" ? {} : { memberA: first }),
          ...(groupB === undefined || second.kind !== "dynamic" ? {} : { memberB: second }),
        });
      }
    }
  }

  return contacts;
}
