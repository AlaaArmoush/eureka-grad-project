// Solves groups of touching bodies together and writes a record of each contact. It gathers the touching points
// (balls that just met, and at each substep end every box contact), welds a pair when a sticky hit calls for it,
// runs solver.ts with the joints included, and keeps each contact's push to start the next substep. Welded groups
// take part as single rigid bodies, moved and placed here.
import type { MutableBodyState, MutableDynamicBody } from "./body-state.js";
import { createWeldCluster, moveWeldCluster, placeWeldMembers, recordRopeTensions, solveJointPositions, solveJointVelocities, startJointRows, type WeldCluster } from "./constraints.js";
import { boxBoxContact, CONTACT_TOLERANCE_METERS, type BoxState, surfaceContactGeometry, circleCircleContactGeometry } from "./geometry.js";
import { createSolverContact, normalSpeedWith, solveContactPositions, solveContactVelocities, type SolverContact } from "./solver.js";
import { failure, type EngineFailure } from "./diagnostics.js";
import { type WarmStartImpulse, type TickContext, movingCircleState, STILL_VELOCITY, recordedVelocity, contactId } from "./tick-context.js";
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

// A real hit: the bodies were already closing faster than the contact tolerance per substep when it began.
function isImpact(contact: SolverContact, context: TickContext): boolean {
  const startA =
    context.substepStartVelocities.get(contact.bodyA.id) ?? STILL_VELOCITY;
  const startB =
    context.substepStartVelocities.get(contact.bodyB.id) ?? STILL_VELOCITY;
  return (
    normalSpeedWith(contact, startA, startB) <
    -CONTACT_TOLERANCE_METERS / context.internalTimeStepSeconds
  );
}

function shouldWeld(
  bodyA: MutableDynamicBody,
  bodyB: MutableDynamicBody,
  contact: SolverContact,
  context: TickContext,
): boolean {
  // D54: either sticky material welds.
  if (bodyA.material.sticky !== true && bodyB.material.sticky !== true) {
    return false;
  }

  const alreadyJoined = context.weldClusters.some((cluster) =>
    cluster.members.some(
      (member) => member.bodyId === bodyA.id || member.bodyId === bodyB.id,
    ),
  );
  if (alreadyJoined) {
    return false;
  }

  return isImpact(contact, context);
}

// Join the pair, store the group, add the loss, and save B's impulse
function weldAtContact(
  contact: SolverContact,
  bodyA: MutableDynamicBody,
  bodyB: MutableDynamicBody,
  timeSeconds: number,
  context: TickContext,
): void {
  const bBefore = bodyB.velocity.linearMetersPerSecond;
  const weld = createWeldCluster(bodyA, bodyB, timeSeconds);
  const bAfter = bodyB.velocity.linearMetersPerSecond;

  // Impulse on B is its momentum change: J = m (v_after − v_before).
  const impulseX = bodyB.massKilograms * (bAfter.x - bBefore.x);
  const impulseY = bodyB.massKilograms * (bAfter.y - bBefore.y);
  const normal = contact.normal;
  contact.accumulatedNormalImpulse = impulseX * normal.x + impulseY * normal.y;
  contact.accumulatedTangentImpulse =
    -impulseX * normal.y + impulseY * normal.x;

  context.weldClusters.push(weld.cluster);
  context.weldLossJoules += weld.energyLossJoules;
  context.tickWelds.push({
    id: `${weld.cluster.id}@${context.tick + 1}`,
    tick: context.tick + 1,
    timeSeconds,
    bodyAId: bodyA.id,
    bodyBId: bodyB.id,
    clusterId: weld.cluster.id,
    energyLossJoules: weld.energyLossJoules,
  });
}

// Solve a group of touching points together, then write one record per point with its total push and the motion before and after.
export function solveAndRecordContacts(
  contacts: SolverContact[],
  timeSeconds: number,
  context: TickContext,
  // Moves welded members to their group's new motion before the "after" values are read.
  afterSolve?: () => void,
  // Given at the substep end: the joints are solved with these contacts.
  jointBodies?: readonly MutableBodyState[],
): void {
  const entries = contacts.map((contact) => ({
    contact,
    aBefore: recordedVelocity(contact.memberA ?? contact.bodyA),
    bBefore: recordedVelocity(contact.memberB ?? contact.bodyB),
  }));

  // Sticky hits join first; they never bounce, so they are left out of the solve below.
  const bouncing: SolverContact[] = [];
  for (const contact of contacts) {
    const bodyA = contact.bodyA;
    const bodyB = contact.bodyB;
    if (
      bodyA.kind === "dynamic" &&
      bodyB.kind === "dynamic" &&
      contact.memberA === undefined &&
      contact.memberB === undefined &&
      shouldWeld(bodyA, bodyB, contact, context)
    ) {
      weldAtContact(contact, bodyA, bodyB, timeSeconds, context);
    } else {
      bouncing.push(contact);
    }
  }

  // Start each contact from last substep's push, if it was touching then.
  for (const contact of bouncing) {
    const saved = context.warmStarts.get(warmStartKey(contact));
    if (saved !== undefined) {
      contact.accumulatedNormalImpulse = saved.normalImpulse;
      contact.accumulatedTangentImpulse = saved.tangentImpulse;
    }
  }

  // One real hit makes the whole group's bounce loss physical, like a hit passed along a row of balls.
  const joints = jointBodies === undefined ? [] : context.joints;
  if (bouncing.length > 0 || joints.length > 0) {
    const isHit = bouncing.some((contact) => isImpact(contact, context));
    const jointRows = startJointRows(joints, jointBodies ?? []);
    const losses = solveContactVelocities(bouncing, isHit, () => solveJointVelocities(jointRows));
    recordRopeTensions(joints, context.internalTimeStepSeconds);
    context.restitutionLossJoules += losses.restitutionJoules;
    context.frictionLossJoules += losses.frictionJoules;
    solveContactPositions(bouncing, () => solveJointPositions(joints, jointBodies ?? []));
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
      pointMeters: { ...contact.pointMeters },
      normal: { ...contact.normal },
      normalImpulseNewtonSeconds: contact.accumulatedNormalImpulse,
      tangentImpulseNewtonSeconds: contact.accumulatedTangentImpulse,
      bodyAVelocityBefore: aBefore,
      bodyBVelocityBefore: bBefore,
      bodyAVelocityAfter: recordedVelocity(reportA),
      bodyBVelocityAfter: recordedVelocity(reportB),
    });
    context.nextWarmStarts.set(warmStartKey(contact), {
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

      // The gap between the two balls now.
      const geometry = circleCircleContactGeometry(
        movingCircleState(first),
        movingCircleState(second),
      );

      // The hit pair always takes part, with the exact point and normal from the sweep.
      if (first === event.bodyA && second === event.bodyB) {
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

      // Other pairs join only if they touch now.
      if (geometry.clearanceMeters <= CONTACT_TOLERANCE_METERS) {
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

// Boxes are not swept, so at the end of a substep collect every touching point that has a moving box in it.
export function findBoxContacts(
  bodies: readonly MutableBodyState[],
  restitutionSpeedThreshold: number,
  movingBodiesCollide: boolean,
): SolverContact[] {
  const contacts: SolverContact[] = [];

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
      if (!movingBodiesCollide && first.kind === "dynamic" && second.kind === "dynamic") {
        continue;
      }

      contacts.push(...contactsBetween(first, second, restitutionSpeedThreshold));
    }
  }

  return contacts;
}

// Every touching point between two bodies, with A the one whose name sorts first.
export function contactsBetween(
  first: MutableBodyState,
  second: MutableBodyState,
  restitutionSpeedThreshold: number,
): SolverContact[] {
  // Two boxes (a wall is a box too): up to two touching points.
  if (first.shape.kind === "box" && second.shape.kind === "box") {
    const firstBox: BoxState = { pose: first.pose, shape: first.shape };
    const secondBox: BoxState = { pose: second.pose, shape: second.shape };
    const contact = boxBoxContact(firstBox, secondBox);
    if (contact === undefined) {
      return [];
    }
    return contact.points.map((point) =>
      createSolverContact(first, second, point.pointMeters, contact.normal, -contact.depthMeters, restitutionSpeedThreshold, point.feature),
    );
  }

  // Two balls: one touching point.
  if (first.kind === "dynamic" && first.shape.kind === "circle" && second.kind === "dynamic" && second.shape.kind === "circle") {
    const geometry = circleCircleContactGeometry(movingCircleState(first), movingCircleState(second));
    return geometry.clearanceMeters > CONTACT_TOLERANCE_METERS
      ? []
      : [createSolverContact(first, second, geometry.pointMeters, geometry.normal, geometry.clearanceMeters, restitutionSpeedThreshold, "circle")];
  }

  // A ball and a box: one touching point.
  const ball = first.shape.kind === "circle" ? first : second;
  const box = ball === first ? second : first;
  if (ball.kind !== "dynamic" || box.shape.kind !== "box") {
    return [];
  }
  const geometry = surfaceContactGeometry(movingCircleState(ball), { pose: box.pose, shape: box.shape });
  if (geometry.clearanceMeters > CONTACT_TOLERANCE_METERS) {
    return [];
  }

  // The geometry normal points from the box to the ball; flip it when the ball is A.
  const normal = ball === first ? { x: -geometry.normal.x, y: -geometry.normal.y } : geometry.normal;
  return [createSolverContact(first, second, geometry.pointMeters, normal, geometry.clearanceMeters, restitutionSpeedThreshold, "circle")];
}

// IDs of every body already in a weld group
export function weldedBodyIds(clusters: readonly WeldCluster[]): Set<string> {
  const ids = new Set<string>();
  for (const cluster of clusters) {
    for (const member of cluster.members) {
      ids.add(member.bodyId);
    }
  }
  return ids;
}

// Move every group to the substep end and place its members; refuse what groups can't do yet
export function advanceWeldClusters(
  bodies: readonly MutableBodyState[],
  endTimeSeconds: number,
  context: TickContext,
): EngineFailure | undefined {
  if (context.weldClusters.length === 0) {
    return undefined;
  }
  const welded = weldedBodyIds(context.weldClusters);

  // groups feel only gravity for now
  if (context.settings.linearDragKilogramsPerSecond !== 0) {
    return failure(
      "UNSUPPORTED_SCENE_FEATURE",
      "environment.linearDragKilogramsPerSecond",
      "Welded groups do not yet support linear drag.",
    );
  }
  for (const interaction of context.interactions) {
    if (welded.has(interaction.bodyId)) {
      return failure(
        "UNSUPPORTED_SCENE_FEATURE",
        "",
        `Welded body "${interaction.bodyId}" cannot take a force interaction yet.`,
        interaction.bodyId,
      );
    }
  }

  const dynamicBodies = bodies.filter(
    (body): body is MutableDynamicBody => body.kind === "dynamic",
  );
  for (const cluster of context.weldClusters) {
    moveWeldCluster(
      cluster,
      endTimeSeconds,
      context.settings.gravityMetersPerSecondSquared,
    );
    placeWeldMembers(cluster, dynamicBodies);
  }

  return undefined;
}

// A group stands in the solver as one rigid body at its centre of mass, so a push on any member moves and turns the whole group.
export function clusterSolverBody(cluster: WeldCluster): MutableDynamicBody {
  return {
    id: cluster.id,
    kind: "dynamic",
    material: { restitution: 0 },
    shape: { kind: "circle", radiusMeters: 0 },
    massKilograms: cluster.massKilograms,
    declaredMomentOfInertiaKilogramMetersSquared: cluster.inertiaKilogramMetersSquared,
    pose: { positionMeters: { ...cluster.centerOfMassMeters }, angleRadians: cluster.angleRadians },
    velocity: { linearMetersPerSecond: { ...cluster.centerVelocityMetersPerSecond }, angularRadiansPerSecond: cluster.angularRadiansPerSecond },
    flight: { launchTick: 0, launchPositionXMeters: 0, firstContactTimeSeconds: undefined },
  };
}

// Touching points between welded members and anything outside their group. Each is measured on the member
// (its material, shape and point speed), then handed to its group's solver body.
export function findWeldedContacts(
  bodies: readonly MutableBodyState[],
  groupOf: ReadonlyMap<string, { readonly cluster: WeldCluster; readonly solverBody: MutableDynamicBody }>,
  restitutionSpeedThreshold: number,
  movingBodiesCollide: boolean,
): SolverContact[] {
  const contacts: SolverContact[] = [];
  const sorted = [...bodies].sort((left, right) => left.id.localeCompare(right.id));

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

      for (const contact of contactsBetween(first, second, restitutionSpeedThreshold)) {
        const bodyA = groupA?.solverBody ?? contact.bodyA;
        const bodyB = groupB?.solverBody ?? contact.bodyB;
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
