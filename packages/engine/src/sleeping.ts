// Lets resting piles sleep. A body that stays below the sleep speeds for half a second is ready; touching bodies form an
// island, and an island sleeps only when every body in it is ready. A sleeping body keeps its pose, has no velocity, and
// is left out of stepping, contact search and solving until something awake comes near it, or an edit, a pull or a
// scheduled push touches the run, when it wakes along with everything it touches. Bodies joined by a rope, rod, spring or
// pin, and the members of a weld group, belong to one island, so they sleep and wake together. A body that a charge or
// planet acts on stays awake, and its island with it.
import type { ContactObservation } from "@eureka/contracts";
import { cannotMove, noteStartVelocity, type MutableBodyState, type MutableDynamicBody } from "./body-state.js";
import type { JointState, WeldCluster } from "./constraints.js";
import { boundsApart, boundsOf, type Bounds } from "./geometry.js";
import { kineticEnergy } from "./solver.js";
import { contactId, STILL_VELOCITY } from "./tick-context.js";

const SLEEP_SECONDS = 0.5;
// Measured on how far a body moved in the tick, because a resting body's velocity at the tick end carries a substep of gravity.
const SLEEP_LINEAR_METERS_PER_SECOND = 0.06;
const SLEEP_ANGULAR_RADIANS_PER_SECOND = 0.1;

// The bodies each body is joined to or welded with, by ID.
export type SleepLinks = ReadonlyMap<string, readonly string[]>;

function jointBodyIds(state: JointState): string[] {
  const { joint } = state;
  if (joint.kind === "pin") {
    return [joint.bodyId];
  }
  return joint.kind === "rope" && joint.pulley !== undefined ? [joint.bodyAId, joint.bodyBId, joint.pulley.bodyId] : [joint.bodyAId, joint.bodyBId];
}

export function sleepLinks(joints: readonly JointState[], weldClusters: readonly WeldCluster[]): SleepLinks {
  const links = new Map<string, string[]>();
  const join = (ids: readonly string[]) => {
    for (const id of ids) {
      links.set(id, [...(links.get(id) ?? []), ...ids.filter((other) => other !== id)]);
    }
  };
  for (const state of joints) {
    join(jointBodyIds(state));
  }
  for (const cluster of weldClusters) {
    join(cluster.members.map((member) => member.bodyId));
  }
  return links;
}

// The joints whose bodies are awake; a joint's bodies sleep together, so a sleeping body means a sleeping joint.
export function awakeJoints(joints: readonly JointState[], bodies: readonly MutableBodyState[]): readonly JointState[] {
  const asleep = new Set<string>();
  for (const body of bodies) {
    if (body.kind === "dynamic" && body.asleep) {
      asleep.add(body.id);
    }
  }
  return asleep.size === 0 ? joints : joints.filter((state) => !jointBodyIds(state).some((id) => asleep.has(id)));
}

// Weld groups whose members sleep are taken out of the list while they sleep, so stepping never meets them.
export function takeSleepingGroups(weldClusters: WeldCluster[], bodies: readonly MutableBodyState[]): WeldCluster[] {
  if (weldClusters.length === 0) {
    return [];
  }
  const asleep = new Set<string>();
  for (const body of bodies) {
    if (body.kind === "dynamic" && body.asleep) {
      asleep.add(body.id);
    }
  }
  if (asleep.size === 0) {
    return [];
  }
  const taken = weldClusters.filter((cluster) => cluster.members.every((member) => asleep.has(member.bodyId)));
  for (const cluster of taken) {
    weldClusters.splice(weldClusters.indexOf(cluster), 1);
  }
  return taken;
}

// Put groups back into the list, in the order it had. With bodies given, only the groups that have woken go back, and
// the ones still asleep are returned.
export function returnGroups(weldClusters: WeldCluster[], groups: readonly WeldCluster[], order: readonly string[], bodies?: readonly MutableBodyState[]): WeldCluster[] {
  if (groups.length === 0) {
    return [];
  }
  const asleep = new Set(bodies?.flatMap((body) => (body.kind === "dynamic" && body.asleep ? [body.id] : [])));
  const waking = bodies === undefined ? groups : groups.filter((group) => !group.members.every((member) => asleep.has(member.bodyId)));
  weldClusters.push(...waking);
  const place = (cluster: WeldCluster) => (order.includes(cluster.id) ? order.indexOf(cluster.id) : order.length);
  weldClusters.sort((left, right) => place(left) - place(right));
  return groups.filter((group) => !waking.includes(group));
}

export function wakeAll(bodies: readonly MutableBodyState[]): void {
  for (const body of bodies) {
    if (body.kind === "dynamic") {
      body.asleep = false;
      body.sleepSeconds = 0;
    }
  }
}

// The bodies a step works with: everything but the sleepers (the same list when nobody sleeps).
export function awakeBodies(bodies: readonly MutableBodyState[]): readonly MutableBodyState[] {
  return bodies.some((body) => body.kind === "dynamic" && body.asleep) ? bodies.filter((body) => body.kind !== "dynamic" || !body.asleep) : bodies;
}

// The bodies asleep, each with its bounds, which stay the same until it wakes.
export interface Sleeper {
  readonly body: MutableDynamicBody;
  readonly bounds: Bounds;
}

export function findSleepers(bodies: readonly MutableBodyState[]): Sleeper[] {
  return bodies.flatMap((body) => (body.kind === "dynamic" && body.asleep ? [{ body, bounds: boundsOf(body) }] : []));
}

function isNearAny(bounds: Bounds, others: readonly Bounds[], extraMeters: number): boolean {
  for (const other of others) {
    if (!boundsApart(other, bounds, extraMeters)) {
      return true;
    }
  }
  return false;
}

// Wake every sleeper an awake body could reach in this step, and then whatever touches a woken body. An awake body
// can leave at twice the fastest awake speed (a hit passes motion on), and gravity adds a little. Returns whether any woke.
export function wakeSleepersNear(sleepers: readonly Sleeper[], awake: readonly MutableDynamicBody[], durationSeconds: number, gravityMetersPerSecondSquared: number, links: SleepLinks): boolean {
  if (sleepers.length === 0 || awake.length === 0) {
    return false;
  }

  let fastest = 0;
  for (const { velocity, shape } of awake) {
    const reachMeters = shape.kind === "circle" ? shape.radiusMeters : Math.hypot(shape.widthMeters, shape.heightMeters) / 2;
    fastest = Math.max(fastest, Math.hypot(velocity.linearMetersPerSecond.x, velocity.linearMetersPerSecond.y) + Math.abs(velocity.angularRadiansPerSecond) * reachMeters);
  }
  let extraMeters = 2 * fastest * durationSeconds + gravityMetersPerSecondSquared * durationSeconds * durationSeconds;
  let frontier = awake.map(boundsOf);
  let waiting = sleepers;
  let woke = false;
  const wokenIds = new Set<string>();
  while (frontier.length > 0 && waiting.length > 0) {
    const next: Bounds[] = [];
    const rest: Sleeper[] = [];
    for (const sleeper of waiting) {
      const { body, bounds } = sleeper;
      if (isNearAny(bounds, frontier, extraMeters) || (wokenIds.size > 0 && (links.get(body.id) ?? []).some((id) => wokenIds.has(id)))) {
        body.asleep = false;
        body.sleepSeconds = 0;
        wokenIds.add(body.id);
        next.push(bounds);
      } else {
        rest.push(sleeper);
      }
    }
    woke = woke || next.length > 0;
    frontier = next;
    waiting = rest;
    extraMeters = 0;
  }
  return woke;
}

// After a tick (before is the world as the tick started): count each awake body's calm time and put every island whose bodies are all ready to sleep. Returns
// the kinetic energy the sleepers lose by coming to rest, for the energy ledger.
export function updateSleep(bodies: readonly MutableBodyState[], before: readonly MutableBodyState[], contacts: readonly ContactObservation[], links: SleepLinks, weldClusters: readonly WeldCluster[], durationSeconds: number, pulledBodyIds: ReadonlySet<string>): number {
  // The list keeps its order unless a command added or removed a body.
  const poseBefore = (id: string, index: number) => (before[index]?.id === id ? before[index] : before.find((body) => body.id === id))?.pose;
  const movers: MutableDynamicBody[] = [];
  const indexOf = new Map<string, number>();
  for (const [index, body] of bodies.entries()) {
    if (body.kind !== "dynamic" || body.asleep || body.point) {
      continue;
    }
    const was = poseBefore(body.id, index);
    const calm = !pulledBodyIds.has(body.id) && was !== undefined && Math.hypot(body.pose.positionMeters.x - was.positionMeters.x, body.pose.positionMeters.y - was.positionMeters.y) < SLEEP_LINEAR_METERS_PER_SECOND * durationSeconds && Math.abs(body.pose.angleRadians - was.angleRadians) < SLEEP_ANGULAR_RADIANS_PER_SECOND * durationSeconds;
    body.sleepSeconds = calm ? body.sleepSeconds + durationSeconds : 0;
    indexOf.set(body.id, movers.length);
    movers.push(body);
  }

  const parent = movers.map((_, index) => index);
  const root = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]!]!;
      index = parent[index]!;
    }
    return index;
  };
  const touching = movers.map(cannotMove);
  for (const contact of contacts) {
    const first = indexOf.get(contact.bodyAId);
    const second = indexOf.get(contact.bodyBId);
    if (first !== undefined) {
      touching[first] = true;
    }
    if (second !== undefined) {
      touching[second] = true;
    }
    if (first !== undefined && second !== undefined) {
      parent[root(first)] = root(second);
    }
  }

  // Bodies joined by a joint or weld are one island, and count as held by it.
  for (const [id, partners] of links) {
    const first = indexOf.get(id);
    if (first === undefined) {
      continue;
    }
    touching[first] = true;
    for (const partner of partners) {
      const second = indexOf.get(partner);
      if (second !== undefined) {
        parent[root(first)] = root(second);
      }
    }
  }

  // A body is ready when it has been calm long enough and rests on something or is held.
  const islandReady = new Array<boolean>(movers.length).fill(true);
  movers.forEach((body, index) => {
    if (!touching[index] || body.sleepSeconds < SLEEP_SECONDS) {
      islandReady[root(index)] = false;
    }
  });

  let lostJoules = 0;
  movers.forEach((body, index) => {
    if (islandReady[root(index)]) {
      lostJoules += kineticEnergy([body]);
      body.velocity.linearMetersPerSecond = { x: 0, y: 0 };
      body.velocity.angularRadiansPerSecond = 0;
      noteStartVelocity(body);
      body.asleep = true;
    }
  });
  // A sleeping weld group stands still with its members.
  for (const cluster of weldClusters) {
    const member = indexOf.get(cluster.members[0]?.bodyId ?? "");
    if (member !== undefined && islandReady[root(member)]) {
      cluster.body.velocity.linearMetersPerSecond = { x: 0, y: 0 };
      cluster.body.velocity.angularRadiansPerSecond = 0;
      noteStartVelocity(cluster.body);
    }
  }
  return lostJoules;
}

// A sleeping body still carries what rests on it, so each tick repeats the last tick's contact records of every contact
// whose moving bodies are all asleep (asleepById lists the moving bodies), now at rest. A body not listed is fixed.
export function repeatedSleepingContacts(previous: readonly ContactObservation[], asleepById: ReadonlyMap<string, boolean>, tick: number, firstIndex: number, tickSeconds: number): ContactObservation[] {
  const repeated: ContactObservation[] = [];
  for (const contact of previous) {
    const aAsleep = asleepById.get(contact.bodyAId);
    const bAsleep = asleepById.get(contact.bodyBId);
    if (aAsleep !== false && bAsleep !== false && (aAsleep === true || bAsleep === true)) {
      const { bodyAId, bodyBId, pointMeters, normal, normalImpulseNewtonSeconds, tangentImpulseNewtonSeconds } = contact;
      repeated.push({ id: contactId(tick, firstIndex + repeated.length, bodyAId, bodyBId), tick, timeSeconds: contact.timeSeconds + tickSeconds, bodyAId, bodyBId, pointMeters, normal, normalImpulseNewtonSeconds, tangentImpulseNewtonSeconds, bodyAVelocityBefore: STILL_VELOCITY, bodyBVelocityBefore: STILL_VELOCITY, bodyAVelocityAfter: STILL_VELOCITY, bodyBVelocityAfter: STILL_VELOCITY });
    }
  }
  return repeated;
}
