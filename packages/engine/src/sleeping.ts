// Lets resting piles sleep. A body that stays below the sleep speeds for half a second is ready; touching bodies form an
// island, and an island sleeps only when every body in it is ready. A sleeping body keeps its pose, has no velocity, and
// is left out of stepping, contact search and solving until something awake comes near it, or an edit, a pull or a
// scheduled push touches the run, when it wakes along with everything it touches. Bodies on a joint or in a weld group
// never sleep, so joints and groups always see all their bodies awake.
import type { ContactObservation, Vector2 } from "@eureka/contracts";
import type { MutableBodyState, MutableDynamicBody } from "./body-state.js";
import type { JointState, WeldCluster } from "./constraints.js";
import { boundsApart, boundsOf } from "./geometry.js";
import { kineticEnergy } from "./solver.js";
import { contactId, STILL_VELOCITY } from "./tick-context.js";

const SLEEP_SECONDS = 0.5;
// Measured on how far a body moved in the tick, because a resting body's velocity at the tick end carries a substep of gravity.
const SLEEP_LINEAR_METERS_PER_SECOND = 0.06;
const SLEEP_ANGULAR_RADIANS_PER_SECOND = 0.1;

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

function reachMeters(body: MutableDynamicBody): number {
  return body.shape.kind === "circle" ? body.shape.radiusMeters : Math.hypot(body.shape.widthMeters, body.shape.heightMeters) / 2;
}

// Wake every sleeper an awake body could reach in this step, and then whatever touches a woken body. An awake body
// can leave at twice the fastest awake speed (a hit passes motion on), and gravity adds a little. Returns whether any woke.
export function wakeSleepersNear(bodies: readonly MutableBodyState[], durationSeconds: number, gravity: Vector2): boolean {
  const sleepers: MutableDynamicBody[] = [];
  const awake: MutableDynamicBody[] = [];
  let fastest = 0;
  for (const body of bodies) {
    if (body.kind !== "dynamic") {
      continue;
    }
    if (body.asleep) {
      sleepers.push(body);
    } else {
      awake.push(body);
      fastest = Math.max(fastest, Math.hypot(body.velocity.linearMetersPerSecond.x, body.velocity.linearMetersPerSecond.y) + Math.abs(body.velocity.angularRadiansPerSecond) * reachMeters(body));
    }
  }
  if (sleepers.length === 0 || awake.length === 0) {
    return false;
  }

  let extraMeters = 2 * fastest * durationSeconds + Math.hypot(gravity.x, gravity.y) * durationSeconds * durationSeconds;
  let frontier = awake.map(boundsOf);
  let waiting = sleepers;
  let woke = false;
  while (frontier.length > 0 && waiting.length > 0) {
    const next: MutableDynamicBody[] = [];
    const rest: MutableDynamicBody[] = [];
    for (const sleeper of waiting) {
      const bounds = boundsOf(sleeper);
      if (frontier.some((other) => !boundsApart(other, bounds, extraMeters))) {
        sleeper.asleep = false;
        sleeper.sleepSeconds = 0;
        next.push(sleeper);
      } else {
        rest.push(sleeper);
      }
    }
    woke = woke || next.length > 0;
    frontier = next.map(boundsOf);
    waiting = rest;
    extraMeters = 0;
  }
  return woke;
}

// The bodies that stay awake: those on a joint or in a weld group.
function sleepBlockers(joints: readonly JointState[], weldClusters: readonly WeldCluster[]): Set<string> {
  const blocked = new Set<string>();
  for (const { joint } of joints) {
    if (joint.kind === "pin") {
      blocked.add(joint.bodyId);
      continue;
    }
    blocked.add(joint.bodyAId);
    blocked.add(joint.bodyBId);
    if (joint.kind === "rope" && joint.pulley !== undefined) {
      blocked.add(joint.pulley.bodyId);
    }
  }
  for (const cluster of weldClusters) {
    for (const member of cluster.members) {
      blocked.add(member.bodyId);
    }
  }
  return blocked;
}

// After a tick (before is the world as the tick started): count each awake body's calm time and put every island whose bodies are all ready to sleep. Returns
// the kinetic energy the sleepers lose by coming to rest, for the energy ledger.
export function updateSleep(bodies: readonly MutableBodyState[], before: readonly MutableBodyState[], contacts: readonly ContactObservation[], joints: readonly JointState[], weldClusters: readonly WeldCluster[], durationSeconds: number): number {
  const blocked = sleepBlockers(joints, weldClusters);
  const poseBefore = new Map(before.map((body) => [body.id, body.pose]));
  const movers: MutableDynamicBody[] = [];
  const indexOf = new Map<string, number>();
  for (const body of bodies) {
    if (body.kind !== "dynamic" || body.asleep) {
      continue;
    }
    const was = poseBefore.get(body.id);
    const calm = was !== undefined && Math.hypot(body.pose.positionMeters.x - was.positionMeters.x, body.pose.positionMeters.y - was.positionMeters.y) < SLEEP_LINEAR_METERS_PER_SECOND * durationSeconds && Math.abs(body.pose.angleRadians - was.angleRadians) < SLEEP_ANGULAR_RADIANS_PER_SECOND * durationSeconds;
    body.sleepSeconds = calm && !blocked.has(body.id) ? body.sleepSeconds + durationSeconds : 0;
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
  const touching = new Array<boolean>(movers.length).fill(false);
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

  // A body is ready when it has been calm long enough and rests on something.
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
      body.asleep = true;
    }
  });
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
      repeated.push({ ...contact, id: contactId(tick, firstIndex + repeated.length, contact.bodyAId, contact.bodyBId), tick, timeSeconds: contact.timeSeconds + tickSeconds, bodyAVelocityBefore: STILL_VELOCITY, bodyBVelocityBefore: STILL_VELOCITY, bodyAVelocityAfter: STILL_VELOCITY, bodyBVelocityAfter: STILL_VELOCITY });
    }
  }
  return repeated;
}
