// Solves groups of touching bodies together and writes a record of each contact. It gathers the touching points
// (balls that just met, and at each substep end every box contact), welds a pair when a sticky hit calls for it,
// runs solver.ts with the joints included, and keeps each contact's push to start the next substep. Welded groups
// take part as single rigid bodies, and a sticky hit on one joins the body that hit it to the group. What hits a
// sticky fixed surface is held there instead, until an edit lets it go.
import type { Vector2 } from "@eureka/contracts";
import { cannotMove, noteStartVelocity, type MutableBodyState, type MutableDynamicBody } from "./body-state.js";
import { createWeldCluster, jointsAroundHit, placeWeldMembers, recordTensions, ropeSnapLossJoules, solveJointPositions, solveJointVelocities, startJointRows, type WeldCluster } from "./constraints.js";
import { boxBoxContact, boxCurveContacts, boxFrame, contactToleranceMeters, CONTACT_MARGIN_METERS, type BoxFrame, surfaceContactGeometry, circleCircleContactGeometry } from "./geometry.js";
import { isApart, type Neighbours } from "./neighbours.js";
import { createSolverContact, kineticEnergy, startNormalSpeed, HIT_POSITION_ITERATIONS, HIT_VELOCITY_ITERATIONS, refreshBounceTarget, solveContactPositions, solveContactVelocities, VELOCITY_ITERATIONS, type SolverContact } from "./solver.js";
import { type SavedPush, type TickContext, findPush, movingCircleState, refreshGroupViews, bodyPairKey, orderedPair, recordedVelocity, contactId, gravityOn, pullOn, restingSpeed } from "./tick-context.js";
import { ballPairKey, type CirclePairEvent, type NearbyBalls } from "./hits.js";

// The saved pushes left when a body was edited, launched or removed.
export function withoutPushesOn(pushes: readonly SavedPush[], bodyId: string): readonly SavedPush[] {
  return pushes.filter((push) => push.bodyAId !== bodyId && push.bodyBId !== bodyId);
}

// A real hit: the bodies were already closing, when the substep began, faster than gravity adds in one substep.
// Anything slower is a resting touch, where a body "falls" a hair into its support and is stopped again. In zero gravity
// only the contact tolerance remains, so slow elastic scenes keep their bounce.
export function isImpact(contact: SolverContact, context: TickContext): boolean {
  if (context.pressedPairs.size > 0 && context.pressedPairs.has(bodyPairKey(contact.bodyA.id, contact.bodyB.id))) {
    return false;
  }
  return startNormalSpeed(contact) < -restingSpeed(contactToleranceMeters(contact.bodyA, contact.bodyB), pullOn(context, contact.bodyA, contact.bodyB), context.internalTimeStepSeconds);
}

// The contacts of every touching group that holds a real hit. One hit passes along a row of touching bodies, so the
// whole group's bounce loss is physical; a stack at rest holds none, and a hit elsewhere does not touch it.
// Fixed bodies do not join groups. Returns one answer per contact, or undefined when nothing was hit.
function contactsOfHits(contacts: readonly SolverContact[], impacts: readonly boolean[], context: TickContext): readonly boolean[] | undefined {
  if (!contacts.some(({ bodyA, bodyB }, index) => impacts[index] || bodyA.wasHit || bodyB.wasHit)) {
    return undefined;
  }

  const placeOf = (body: MutableBodyState): number => {
    if (body.kind === "dynamic" && body.hitPlace < 0) {
      body.hitPlace = context.hitPlaces;
      context.hitPlaces += 1;
    }
    return body.hitPlace;
  };
  const ends = contacts.map(({ bodyA, bodyB }) => {
    const [a, b] = [placeOf(bodyA), placeOf(bodyB)];
    return { a: a >= 0 ? a : b, b: b >= 0 ? b : a };
  });
  // Each moving body points at another of its group, and one at itself.
  const parent = Int32Array.from({ length: context.hitPlaces }, (_, place) => place);
  const root = (place: number): number => {
    while (parent[place] !== place) {
      parent[place] = parent[parent[place]!]!;
      place = parent[place]!;
    }
    return place;
  };
  for (const { a, b } of ends) {
    parent[root(a)] = root(b);
  }
  const groupIsHit = new Uint8Array(context.hitPlaces);
  contacts.forEach(({ bodyA, bodyB }, index) => {
    if (impacts[index] || bodyA.wasHit || bodyB.wasHit) {
      groupIsHit[root(ends[index]!.a)] = 1;
    }
  });
  return ends.map(({ a }) => groupIsHit[root(a)] === 1);
}

function shouldWeld(
  contact: SolverContact,
  context: TickContext,
): boolean {
  // D54: either sticky material welds; for a group, the member that was hit. A fixed surface holds only when it is
  // sticky itself, so a sticky body still slides and bounces on a plain floor.
  const sideA = contact.memberA ?? contact.bodyA;
  const sideB = contact.memberB ?? contact.bodyB;
  const isSticky = (side: MutableBodyState, other: MutableBodyState) => side.material.sticky === true && (side.kind === "static" || other.kind !== "static");
  return (isSticky(sideA, sideB) || isSticky(sideB, sideA)) && isImpact(contact, context);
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
  placeWeldMembers(weld.cluster, context.dynamicBodies);
  refreshGroupViews(context);
  // What stops it at the substep end is part of this hit.
  noteStartVelocity(weld.cluster.body);
  weld.cluster.body.wasHit = true;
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
  noteStartVelocity(mover);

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
  const held = bodyIds.some((id) => context.jointedIds.has(id)) ? jointsAroundHit(context.links, context.jointBodies, bodyIds) : undefined;
  if (held === undefined || held.rows.length === 0) {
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
  if (context.weldClusters.length === 0) {
    return contact;
  }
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
    memberA: sideA.member,
    memberB: sideB.member,
  };
}

function movingBodyIds(contacts: readonly SolverContact[]): string[] {
  return contacts.flatMap(({ bodyA, bodyB, memberA, memberB }) => [bodyA, bodyB, memberA, memberB].flatMap((body) => (body?.kind === "dynamic" ? [body.id] : [])));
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
  if (contacts.length === 0 && !settleJoints) {
    return;
  }
  // The same point can be solved again in a substep, and two members of a group can touch with points of one name; the
  // last push is the one kept.
  const mayRepeat = context.nextWarmStarts.pushes.length > 0 || context.weldClusters.length > 0;
  const entries = contacts.map((contact) => ({
    contact,
    aBefore: recordedVelocity(contact.memberA ?? contact.bodyA),
    bBefore: recordedVelocity(contact.memberB ?? contact.bodyB),
  }));

  // Sticky hits join first; they never bounce, so they are left out of the solve below.
  const loose: SolverContact[] = [];
  for (const entry of entries) {
    const contact = followWelds(entry.contact, context);
    entry.contact = contact;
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
      const saved = findPush(context.warmStarts, bodyA.id, bodyB.id, contact.feature);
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
  const joints = settleJoints ? context.links : [];
  const hitIds = settleJoints || context.jointedIds.size === 0 ? [] : movingBodyIds(bouncing);
  const hit = hitIds.some((id) => context.jointedIds.has(id)) ? jointsAroundHit(context.links, context.jointBodies, hitIds) : undefined;
  if (bouncing.length > 0 || joints.length > 0) {
    const hits = contactsOfHits(bouncing, impacts, context);
    for (const { bodyA, bodyB, memberA, memberB } of hits === undefined ? [] : bouncing) {
      for (const body of [bodyA, bodyB, memberA, memberB]) {
        if (body?.kind === "dynamic") {
          body.wasHit = true;
        }
      }
    }
    const jointRows = hit?.rows ?? startJointRows(joints);
    // What holds a hit body takes its share first, so a bounce is measured on the motion the joints allow.
    if (!settleJoints) {
      solveJointVelocities(jointRows);
      bouncing.forEach(refreshBounceTarget);
    }
    // A hit with no joint gets the shorter solve.
    const short = hits !== undefined && jointRows.length === 0;
    const losses = solveContactVelocities(bouncing, hits, jointRows.length === 0 ? undefined : () => solveJointVelocities(jointRows), short ? HIT_VELOCITY_ITERATIONS : undefined);
    hit?.finish();
    recordTensions(settleJoints ? context.joints : [], context.internalTimeStepSeconds);
    context.ropeLossJoules += ropeSnapLossJoules(jointRows);
    context.restitutionLossJoules += losses.restitutionJoules;
    context.frictionLossJoules += losses.frictionJoules;
    solveContactPositions(bouncing, joints.length === 0 ? undefined : () => solveJointPositions(joints), short ? HIT_POSITION_ITERATIONS : undefined);
  }
  afterSolve?.();

  for (const { contact, aBefore, bBefore } of entries) {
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
      pointMeters: contact.pointMeters,
      normal: contact.normal,
      normalImpulseNewtonSeconds: contact.accumulatedNormalImpulse + (contact.aimed?.normal ?? 0),
      tangentImpulseNewtonSeconds: contact.accumulatedTangentImpulse + (contact.aimed?.tangent ?? 0),
      bodyAVelocityBefore: aBefore,
      bodyBVelocityBefore: bBefore,
      bodyAVelocityAfter: recordedVelocity(reportA),
      bodyBVelocityAfter: recordedVelocity(reportB),
    });
    savePush(contact, mayRepeat, context);
  }
}

function savePush({ bodyA, bodyB, feature, accumulatedNormalImpulse, accumulatedTangentImpulse }: SolverContact, mayRepeat: boolean, { nextWarmStarts }: TickContext): void {
  const known = mayRepeat ? findPush(nextWarmStarts, bodyA.id, bodyB.id, feature) : undefined;
  if (known === undefined) {
    nextWarmStarts.pushes.push({ bodyAId: bodyA.id, bodyBId: bodyB.id, feature, normalImpulse: accumulatedNormalImpulse, tangentImpulse: accumulatedTangentImpulse });
  } else {
    known.normalImpulse = accumulatedNormalImpulse;
    known.tangentImpulse = accumulatedTangentImpulse;
  }
}

// When two balls hit, collect every ball pair touching at that moment, so a hit passed along a row of balls is solved together.
// Every pair found is noted as handled.
export function findTouchingCirclePairs({ pairs }: NearbyBalls, event: CirclePairEvent, handledPairs: Set<number>, context: TickContext): SolverContact[] {
  const restitutionSpeedThreshold = context.settings.restitutionSpeedThresholdMetersPerSecond;
  const contacts: SolverContact[] = [];

  // Balls are listed by name, so in every pair the first body is A. Balls not listed as near cannot be touching.
  for (const pair of pairs) {
    const first = pair.first.body;
    const second = pair.second.body;
    if (first.shape.kind !== "circle" || second.shape.kind !== "circle") {
      continue;
    }

    // Other pairs join only if they touch now; most are plainly too far apart.
    const isHitPair = first === event.bodyA && second === event.bodyB;
    const tolerance = contactToleranceMeters(first, second);
    const reachMeters = (first.shape.radiusMeters + second.shape.radiusMeters) * 1.000001 + tolerance;
    if (!isHitPair && (Math.abs(second.pose.positionMeters.x - first.pose.positionMeters.x) > reachMeters || Math.abs(second.pose.positionMeters.y - first.pose.positionMeters.y) > reachMeters)) {
      continue;
    }

    // The hit pair always takes part, with the exact point and normal from the sweep.
    const { clearanceMeters, pointMeters, normal } = circleCircleContactGeometry(movingCircleState(first), movingCircleState(second));
    if (isHitPair || clearanceMeters <= tolerance) {
      const at = isHitPair ? event.candidate : { pointMeters, normal };
      contacts.push(createSolverContact(first, second, at.pointMeters, at.normal, clearanceMeters, restitutionSpeedThreshold, "circle"));
      handledPairs.add(ballPairKey(pair.first, pair.second, context));
    }
  }

  return contacts;
}

// Whether a ball touches another body closely enough to be a contact.
export function ballTouches(ball: MutableBodyState, radiusMeters: number, other: MutableBodyState): boolean {
  const circle = { id: ball.id, radiusMeters, positionMeters: ball.pose.positionMeters };
  const { pose, shape } = other;
  const { clearanceMeters } = shape.kind === "circle" ? circleCircleContactGeometry(circle, { id: other.id, radiusMeters: shape.radiusMeters, positionMeters: pose.positionMeters }) : surfaceContactGeometry(circle, { pose, shape });
  // A box on a fixed circle is not swept, so like a box on a wall or track it touches within the margin.
  return !(clearanceMeters > (ball.kind === "static" && shape.kind === "box" ? CONTACT_MARGIN_METERS : contactToleranceMeters(ball, other)));
}

// Boxes are not swept, nor are the pairs that aimPressedPairs brought to touch, so at the end of a substep collect every
// touching point that has a moving box or such a pair in it. Welded bodies touch through findWeldedContacts instead.
export function findBoxContacts(neighbours: Neighbours, restitutionSpeedThreshold: number, movingBodiesCollide: boolean, pressedPairs: TickContext["pressedPairs"], groupOf: ReadonlyMap<string, WeldCluster>): SolverContact[] {
  const contacts: SolverContact[] = [];
  const { bodies, frames, pairs } = neighbours;

  for (const pair of pairs) {
    const first = bodies[pair.first]!;
    const second = bodies[pair.second]!;
    // Only pairs with a moving box or pressed together; other ball pairs and ball-wall pairs were already swept.
    const pressed = pressedPairs.size > 0 && (pressedPairs.get(bodyPairKey(first.id, second.id))?.size ?? 0) > 0;
    const hasMovingBox = (first.kind === "dynamic" && first.shape.kind === "box") || (second.kind === "dynamic" && second.shape.kind === "box");
    if ((!pressed && (!hasMovingBox || isApart(neighbours, pair))) || (!movingBodiesCollide && first.kind === "dynamic" && second.kind === "dynamic")) {
      continue;
    }
    if (groupOf.size > 0 && (groupOf.has(first.id) || groupOf.has(second.id))) {
      continue;
    }
    addContactsBetween(contacts, first, second, restitutionSpeedThreshold, !pressed, pressed ? CONTACT_MARGIN_METERS : undefined, frames[pair.first], frames[pair.second]);
  }

  return contacts;
}

// Every touching point between two bodies, with A the one whose name sorts first.
export function contactsBetween(first: MutableBodyState, second: MutableBodyState, restitutionSpeedThreshold: number, startKnown: boolean, ballReachMeters?: number): SolverContact[] {
  const contacts: SolverContact[] = [];
  const frameOf = ({ pose, shape }: MutableBodyState) => (shape.kind === "box" ? boxFrame({ pose, shape }) : undefined);
  addContactsBetween(contacts, first, second, restitutionSpeedThreshold, startKnown, ballReachMeters, frameOf(first), frameOf(second));
  return contacts;
}

function addContactsBetween(
  contacts: SolverContact[],
  first: MutableBodyState,
  second: MutableBodyState,
  restitutionSpeedThreshold: number,
  startKnown: boolean, // how they moved when the substep began says which face two boxes only graze
  ballReachMeters: number | undefined, // the widest gap at which a ball still counts, if not the contact tolerance
  firstFrame: BoxFrame | undefined,
  secondFrame: BoxFrame | undefined,
): void {
  // Two boxes (a wall is a box too): up to two touching points.
  if (firstFrame !== undefined && secondFrame !== undefined) {
    const contact = startKnown
      ? boxBoxContact(firstFrame, secondFrame, contactToleranceMeters(first, second), { x: first.startVelocityX, y: first.startVelocityY }, { x: second.startVelocityX, y: second.startVelocityY })
      : boxBoxContact(firstFrame, secondFrame, contactToleranceMeters(first, second));
    for (const point of contact?.points ?? []) {
      contacts.push(createSolverContact(first, second, point.pointMeters, contact!.normal, -contact!.depthMeters, restitutionSpeedThreshold, point.feature));
    }
    return;
  }

  // A box on a track or a fixed circle: one touching point at each corner on the line.
  const boxIsA = first.shape.kind === "box";
  const boxBody = boxIsA ? first : second;
  const curveBody = boxIsA ? second : first;
  const frame = boxIsA ? firstFrame : secondFrame;
  if (frame !== undefined && boxBody.kind === "dynamic" && boxBody.shape.kind === "box" && curveBody.kind === "static" && curveBody.shape.kind !== "box") {
    for (const corner of boxCurveContacts({ pose: boxBody.pose, shape: boxBody.shape }, frame, { pose: curveBody.pose, shape: curveBody.shape })) {
      // The normal points from the curve to the box; flip it when the box is A.
      const normal = boxIsA ? { x: -corner.normal.x, y: -corner.normal.y } : corner.normal;
      contacts.push(createSolverContact(first, second, corner.pointMeters, normal, corner.clearanceMeters, restitutionSpeedThreshold, corner.feature));
    }
    return;
  }

  // Two balls, one of them perhaps fixed: one touching point.
  if (first.shape.kind === "circle" && second.shape.kind === "circle") {
    const geometry = circleCircleContactGeometry(movingCircleState(first), movingCircleState(second));
    if (geometry.clearanceMeters <= (ballReachMeters ?? contactToleranceMeters(first, second))) {
      contacts.push(createSolverContact(first, second, geometry.pointMeters, geometry.normal, geometry.clearanceMeters, restitutionSpeedThreshold, "circle"));
    }
    return;
  }

  // A ball and a box: one touching point.
  const ball = first.shape.kind === "circle" ? first : second;
  const box = ball === first ? second : first;
  if (ball.shape.kind !== "circle" || box.shape.kind === "circle") {
    return;
  }
  const geometry = surfaceContactGeometry(movingCircleState(ball), { pose: box.pose, shape: box.shape });
  if (geometry.clearanceMeters <= (ballReachMeters ?? contactToleranceMeters(ball, box))) {
    // The geometry normal points from the box to the ball; flip it when the ball is A.
    const normal = ball === first ? { x: -geometry.normal.x, y: -geometry.normal.y } : geometry.normal;
    contacts.push(createSolverContact(first, second, geometry.pointMeters, normal, geometry.clearanceMeters, restitutionSpeedThreshold, "circle"));
  }
}

// Touching points between welded members and anything outside their group. Each is measured on the member
// (its material, shape and point speed), then handed to its group's body.
export function findWeldedContacts(neighbours: Neighbours, groupOf: ReadonlyMap<string, WeldCluster>, restitutionSpeedThreshold: number, movingBodiesCollide: boolean): SolverContact[] {
  const contacts: SolverContact[] = [];
  if (groupOf.size === 0) {
    return contacts;
  }

  const { bodies, frames, pairs } = neighbours;
  for (const pair of pairs) {
    const first = bodies[pair.first]!;
    const second = bodies[pair.second]!;
    const groupA = groupOf.get(first.id);
    const groupB = groupOf.get(second.id);
    if (groupA === groupB || (!movingBodiesCollide && first.kind === "dynamic" && second.kind === "dynamic") || isApart(neighbours, pair)) {
      continue;
    }

    const found: SolverContact[] = [];
    addContactsBetween(found, first, second, restitutionSpeedThreshold, false, undefined, frames[pair.first], frames[pair.second]);
    for (const contact of found) {
      const bodyA = groupA?.body ?? contact.bodyA;
      const bodyB = groupB?.body ?? contact.bodyB;
      contacts.push({
        ...contact,
        bodyA,
        bodyB,
        startPoseA: { positionMeters: { ...bodyA.pose.positionMeters }, angleRadians: bodyA.pose.angleRadians },
        startPoseB: { positionMeters: { ...bodyB.pose.positionMeters }, angleRadians: bodyB.pose.angleRadians },
        memberA: groupA === undefined || first.kind !== "dynamic" ? undefined : first,
        memberB: groupB === undefined || second.kind !== "dynamic" ? undefined : second,
      });
    }
  }

  return contacts;
}
