// Moves points: particles and satellites, which feel fields, gravity, drag, pulls and scheduled pushes but never spin,
// rub or weld, and whose scenes can be far smaller or larger than the contact solver's fixed tolerances. Ordinary
// bodies have already moved when this runs, so points cross the same substep in as many shorter steps as they need
// (half push, drift, half push, with regions acting halfway through the drift), and each step ends exactly where a point first meets a surface or an opposite charge.
import type { Vector2 } from "@eureka/contracts";
import type { MutableBodyState, MutableDynamicBody, PointPath } from "./body-state.js";
import { placeWeldMembers } from "./constraints.js";
import { failure, type EngineFailure } from "./diagnostics.js";
import { centralForce, electricStrength, gravityStrength } from "./fields.js";
import { surfaceContactGeometry } from "./geometry.js";
import { recordSurfacePush } from "./hits.js";
import { crossRegions, interactionForce, sinusoidalImpulse, type RegionPush } from "./mechanics.js";
import { MAXIMUM_TURN_PER_STEP, readRegions } from "./region-pushes.js";
import { applyImpulseToBody, contactPointVelocity, denominatorAlong, impulseBodyOf } from "./solver.js";
import { recordTargetEntries, updateTargetMembership } from "./targets.js";
import { contactId, copyVelocity, type TickContext } from "./tick-context.js";
import { nearestOnTrack, trackLengthMeters } from "./track.js";

// The shortest step is the substep over this many.
const MAXIMUM_SPLIT = 64;
// How far a point may go round what pulls it in one step, in radians, before it takes shorter steps.
const STEP_RADIANS = 0.05;
// At the shortest step, opposite charges circling faster than this per step can no longer be followed and stay together.
const CAPTURE_RADIANS = 0.3;
// A point that keeps being hit with almost no time passing is wedged in a corner and waits for the next substep.
const MAXIMUM_STALLED_HITS = 8;
const STALLED_SHARE = 1e-4;
// A gap kept after a hit, a few rounding steps wide, so a point is always on a definite side of a surface.
const ROUNDING = 2 ** -50;

// An ordinary body as points meet it: it crosses the substep in a straight line.
interface Solid {
  readonly body: MutableBodyState;
  readonly startMeters: Vector2;
  readonly travelMeters: Vector2;
  readonly sizeMeters: number;
}

// One point and one ordinary body that push each other, can touch, or both.
interface Link {
  readonly solid: Solid;
  readonly strength: number;
  readonly attracted: boolean; // opposite charges: they stay together where they touch
  readonly solidToTouch: boolean;
  readonly reachMeters: number; // between the centres at touch, for a round body
  force: Vector2; // on the point, at the last look
}

// Points held together move as one: the leader carries the motion of all its members.
interface Mover {
  readonly body: MutableDynamicBody;
  readonly path: PointPath;
  readonly links: readonly Link[];
  leader: Mover;
  members: Mover[];
  massKilograms: number;
  anchor: Solid | undefined; // the ordinary body the group is held by
  force: { x: number; y: number };
  userForce: { x: number; y: number }; // the pulls' share of it
  scheduledForce: { x: number; y: number };
  acceleration: { x: number; y: number };
  region: RegionPush | undefined; // over the coming step
  crossing: RegionPush | undefined; // what a surface it rests on leaves of that
  pressing: number; // acceleration into the surface it rests on
  stalledHits: number;
  wedged: boolean;
}

interface PointPair {
  readonly a: Mover;
  readonly b: Mover;
  readonly strength: number;
  readonly reachMeters: number;
}

interface Gap {
  readonly clearanceMeters: number;
  readonly normal: Vector2; // toward the point
  readonly offsetMeters: Vector2; // from the other centre to the point
  readonly side: 1 | -1; // of a track's line
}

type Meeting = { readonly seconds: number } & ({ readonly mover: Mover; readonly link: Link; readonly side: 1 | -1 } | { readonly pair: PointPair });

interface PointStep {
  readonly context: TickContext;
  readonly movers: readonly Mover[];
  readonly pairs: readonly PointPair[];
  readonly startSeconds: number;
  readonly durationSeconds: number;
  elapsedSeconds: number;
}

const isFixedTo = (mover: Mover): boolean => mover.leader.anchor?.body.kind === "static";
const isFree = (mover: Mover): boolean => mover.leader.anchor === undefined;

// Where opposite charges stop being followable: r = (k/μ)^⅓·(h/0.3)^⅔.
function captureRadius(strength: number, massKilograms: number, finestSeconds: number): number {
  return Math.cbrt(-strength / massKilograms) * Math.cbrt((finestSeconds / CAPTURE_RADIANS) ** 2);
}

function linkTo(body: MutableDynamicBody, solid: Solid, finestSeconds: number, movingBodiesCollide: boolean): Link | undefined {
  const other = solid.body;
  const electric = electricStrength(body, other);
  const strength = electric + gravityStrength(body, other);
  const solidToTouch = other.kind === "static" || movingBodiesCollide;
  if (strength === 0 && !solidToTouch) {
    return undefined;
  }
  const attracted = electric < 0;
  const radii = body.shape.kind === "circle" && other.shape.kind === "circle" ? body.shape.radiusMeters + other.shape.radiusMeters : 0;
  const reducedMass = other.kind === "static" ? body.massKilograms : (body.massKilograms * other.massKilograms) / (body.massKilograms + other.massKilograms);
  return { solid, strength, attracted, solidToTouch, reachMeters: attracted ? Math.max(radii, captureRadius(electric, reducedMass, finestSeconds)) : radii, force: { x: 0, y: 0 } };
}

function makeMover(body: MutableDynamicBody, path: PointPath, links: readonly Link[]): Mover {
  const mover: Omit<Mover, "leader" | "members"> = {
    body, path, links, massKilograms: body.massKilograms, anchor: undefined, region: undefined, crossing: undefined, pressing: 0, stalledHits: 0, wedged: false,
    force: { x: 0, y: 0 }, userForce: { x: 0, y: 0 }, scheduledForce: { x: 0, y: 0 }, acceleration: { x: 0, y: 0 },
  };
  const whole = mover as Mover;
  whole.leader = whole;
  whole.members = [whole];
  return whole;
}

// Follow each point to what holds it, so every group has one leader.
function groupMovers(movers: readonly Mover[], solids: readonly Solid[]): void {
  const byId = new Map(movers.map((mover) => [mover.body.id, mover]));
  for (const mover of movers) {
    mover.members = [];
    mover.massKilograms = 0;
  }
  for (const mover of movers) {
    let leader = mover;
    for (let next = byId.get(leader.path.hold?.byId ?? ""); next !== undefined; next = byId.get(leader.path.hold?.byId ?? "")) {
      leader = next;
    }
    mover.leader = leader;
    leader.members.push(mover);
    leader.massKilograms += mover.body.massKilograms;
    leader.anchor = leader.path.hold === undefined ? undefined : solids.find((solid) => solid.body.id === leader.path.hold?.byId);
    if (mover !== leader) {
      mover.body.velocity.linearMetersPerSecond = { ...leader.body.velocity.linearMetersPerSecond };
    }
  }
}

function solidOffset(step: PointStep, mover: Mover, solid: Solid, moved: Vector2, afterSeconds: number): Vector2 {
  const share = (step.elapsedSeconds + afterSeconds) / step.durationSeconds;
  const { startMeters, shiftMeters } = mover.path;
  return {
    x: startMeters.x - solid.startMeters.x + (shiftMeters.x + moved.x - solid.travelMeters.x * share),
    y: startMeters.y - solid.startMeters.y + (shiftMeters.y + moved.y - solid.travelMeters.y * share),
  };
}

function pairOffset({ a, b }: PointPair): Vector2 {
  return {
    x: a.path.startMeters.x - b.path.startMeters.x + (a.path.shiftMeters.x - b.path.shiftMeters.x),
    y: a.path.startMeters.y - b.path.startMeters.y + (a.path.shiftMeters.y - b.path.shiftMeters.y),
  };
}

function roundGap(offsetMeters: Vector2, reachMeters: number): Gap {
  const distance = Math.hypot(offsetMeters.x, offsetMeters.y);
  return { clearanceMeters: distance - reachMeters, normal: distance === 0 ? { x: 1, y: 0 } : { x: offsetMeters.x / distance, y: offsetMeters.y / distance }, offsetMeters, side: 1 };
}

// The gap to a body, measured from its centre so that no digits are lost far from the scene's zero.
function solidGap(mover: Mover, link: Link, offsetMeters: Vector2, knownSide?: 1 | -1): Gap {
  const { shape, pose: { angleRadians } } = link.solid.body;
  if (shape.kind === "circle") {
    return roundGap(offsetMeters, link.reachMeters);
  }
  const radiusMeters = mover.body.shape.kind === "circle" ? mover.body.shape.radiusMeters : 0;
  const pose = { positionMeters: { x: 0, y: 0 }, angleRadians };
  if (shape.kind === "box") {
    const { clearanceMeters, normal } = surfaceContactGeometry({ id: mover.body.id, radiusMeters, positionMeters: offsetMeters }, { pose, shape });
    return { clearanceMeters, normal, offsetMeters, side: 1 };
  }
  const near = nearestOnTrack({ pose, shape }, offsetMeters);
  const side = knownSide ?? (near.offsetMeters < 0 ? -1 : 1);
  if (near.pastEnd && near.distanceMeters > 0) {
    const fromEnd = { x: offsetMeters.x - near.pointMeters.x, y: offsetMeters.y - near.pointMeters.y };
    return { clearanceMeters: near.distanceMeters - radiusMeters, normal: { x: fromEnd.x / near.distanceMeters, y: fromEnd.y / near.distanceMeters }, offsetMeters, side };
  }
  return { clearanceMeters: side * near.offsetMeters - radiusMeters, normal: { x: side * near.leftNormal.x, y: side * near.leftNormal.y }, offsetMeters, side };
}

const keptGap = (link: Link, { offsetMeters }: Gap): number => ROUNDING * (Math.abs(offsetMeters.x) + Math.abs(offsetMeters.y) + link.solid.sizeMeters);

const NO_MOVE: Vector2 = { x: 0, y: 0 };

// Look at every push again with the points where they are now. Returns how fast the quickest pair turns or closes, in
// radians per second, which sets the length of the next step.
function measureForces(step: PointStep, sinceVelocitySeconds: number): number {
  const { context, movers, pairs } = step;
  const { settings } = context;
  let fastest = 0;
  const noteRate = (strength: number, massKilograms: number, offset: Vector2, velocityX: number, velocityY: number) => {
    const distance = Math.hypot(offset.x, offset.y);
    if (distance > 0) {
      fastest = Math.max(fastest, Math.sqrt(Math.abs(strength) / massKilograms / distance) / distance, Math.hypot(velocityX, velocityY) / distance);
    }
  };

  for (const mover of movers) {
    mover.force = { x: 0, y: 0 };
    mover.userForce = { x: 0, y: 0 };
  }
  for (const mover of movers) {
    const { leader, body } = mover;
    const velocity = leader.body.velocity.linearMetersPerSecond;
    const gravity = settings.gravityMetersPerSecondSquared;
    leader.force.x += body.massKilograms * gravity.x;
    leader.force.y += body.massKilograms * gravity.y;
    for (const link of mover.links) {
      const { solid, strength } = link;
      if (strength === 0 || solid === leader.anchor || (solid.body.kind === "static" && isFixedTo(mover))) {
        continue;
      }
      const offset = solidOffset(step, mover, solid, NO_MOVE, 0);
      link.force = centralForce(strength, offset);
      leader.force.x += link.force.x;
      leader.force.y += link.force.y;
      if (isFree(mover)) {
        noteRate(strength, leader.massKilograms, offset, velocity.x - solid.travelMeters.x / step.durationSeconds, velocity.y - solid.travelMeters.y / step.durationSeconds);
      }
    }
    if (isFree(mover) && context.interactions.length > 0) {
      const interactions = context.interactions.filter((interaction) => interaction.bodyId === body.id);
      const expected = { x: velocity.x + leader.acceleration.x * sinceVelocitySeconds, y: velocity.y + leader.acceleration.y * sinceVelocitySeconds };
      const pull = interactionForce({ interactions }, body.pose.positionMeters, body.pose.angleRadians, expected, 0);
      leader.userForce.x += pull.x;
      leader.userForce.y += pull.y;
      for (const { stiffnessNewtonsPerMeter, dampingKilogramsPerSecond } of interactions) {
        fastest = Math.max(fastest, Math.sqrt(stiffnessNewtonsPerMeter / leader.massKilograms), dampingKilogramsPerSecond / leader.massKilograms);
      }
    }
  }
  for (const pair of pairs) {
    const { a, b, strength } = pair;
    if (a.leader === b.leader || (isFixedTo(a) && isFixedTo(b))) {
      continue;
    }
    const offset = pairOffset(pair);
    const force = centralForce(strength, offset);
    a.leader.force.x += force.x;
    a.leader.force.y += force.y;
    b.leader.force.x -= force.x;
    b.leader.force.y -= force.y;
    const [velocityA, velocityB] = [a.leader.body.velocity.linearMetersPerSecond, b.leader.body.velocity.linearMetersPerSecond];
    const [massA, massB] = [isFree(a) ? a.leader.massKilograms : Infinity, isFree(b) ? b.leader.massKilograms : Infinity];
    if (isFree(a) || isFree(b)) {
      noteRate(strength, 1 / (1 / massA + 1 / massB), offset, velocityA.x - velocityB.x, velocityA.y - velocityB.y);
    }
  }
  return fastest;
}

// The link to the surface a group rests on, and the member that touches it.
function restOf(leader: Mover): { readonly member: Mover; readonly link: Link } | undefined {
  for (const member of leader.members) {
    const link = member.path.restingOnId === undefined ? undefined : member.links.find(({ solid }) => solid.body.id === member.path.restingOnId);
    if (link !== undefined) {
      return { member, link };
    }
  }
  return undefined;
}

function alongSurface(vector: Vector2, normal: Vector2): Vector2 {
  const outward = vector.x * normal.x + vector.y * normal.y;
  return { x: vector.x - outward * normal.x, y: vector.y - outward * normal.y };
}

// How hard everything, regions included, drives a group away from a surface.
function outwardAcceleration({ acceleration, region, body }: Mover, normal: Vector2): number {
  const { x, y } = body.velocity.linearMetersPerSecond;
  const [electric, turnRate] = [region?.acceleration ?? NO_MOVE, region?.turn.z ?? 0];
  return (acceleration.x + electric.x + turnRate * y) * normal.x + (acceleration.y + electric.y - turnRate * x) * normal.y;
}

// What the regions do to a group whose step of this length would drift with the velocity it has after its first push.
function regionOver(step: PointStep, leader: Mover, seconds: number): RegionPush | undefined {
  const { context } = step;
  const { path } = leader;
  const parts = leader.members.flatMap(({ body, path: { startMeters, shiftMeters } }) =>
    (body.chargeCoulombs ?? 0) === 0 ? [] : [{ id: body.id, chargeCoulombs: body.chargeCoulombs ?? 0, armMeters: { x: startMeters.x - path.startMeters.x + (shiftMeters.x - path.shiftMeters.x), y: startMeters.y - path.startMeters.y + (shiftMeters.y - path.shiftMeters.y) } }]);
  if (context.settings.regions.length === 0 || parts.length === 0) {
    return undefined;
  }
  const { x, y } = driftVelocity(step, leader, seconds);
  return readRegions(context, parts, { x: path.startMeters.x + (path.shiftMeters.x + (x * seconds) / 2), y: path.startMeters.y + (path.shiftMeters.y + (y * seconds) / 2) }, leader.massKilograms, 0);
}

// Read the regions for the coming step, shortened while one of them would turn a point too far in it.
function readStepRegions(step: PointStep, seconds: number, finestSeconds: number): number {
  let length = seconds;
  for (let look = 0; look < 2; look += 1) {
    let fastest = 0;
    for (const leader of step.movers) {
      leader.region = leader.leader === leader && !isFixedTo(leader) ? regionOver(step, leader, length) : undefined;
      fastest = Math.max(fastest, isFree(leader) ? Math.abs(leader.region?.turn.z ?? 0) : 0);
    }
    const parts = Math.ceil((length * fastest) / MAXIMUM_TURN_PER_STEP);
    if (parts <= 1 || length <= finestSeconds) {
      break;
    }
    length = Math.max(finestSeconds, length / parts);
  }
  return length;
}

// What the forces do to each free group.
function setAccelerations(step: PointStep): void {
  for (const leader of step.movers) {
    if (leader.leader !== leader || leader.anchor !== undefined || leader.wedged) {
      leader.acceleration = { x: 0, y: 0 };
      leader.crossing = undefined;
      continue;
    }
    const { force, userForce, scheduledForce, massKilograms } = leader;
    leader.acceleration = { x: (force.x + userForce.x + scheduledForce.x) / massKilograms, y: (force.y + userForce.y + scheduledForce.y) / massKilograms };
  }
}

// Let the surface a group rests on take the part of every push that presses into it, and let go of one it is lifted off.
function setPressing(step: PointStep): void {
  for (const leader of step.movers) {
    if (leader.leader !== leader || leader.anchor !== undefined || leader.wedged) {
      continue;
    }
    leader.crossing = leader.region;
    leader.pressing = 0;
    const rest = restOf(leader);
    if (rest !== undefined) {
      const { normal } = solidGap(rest.member, rest.link, solidOffset(step, rest.member, rest.link.solid, NO_MOVE, 0));
      const outward = outwardAcceleration(leader, normal);
      if (outward > 0) {
        rest.member.path.restingOnId = undefined;
      } else {
        leader.pressing = -outward;
        leader.acceleration = alongSurface(leader.acceleration, normal);
        // On a surface a magnetic force only presses or lifts.
        leader.crossing = leader.region === undefined ? undefined : { ...leader.region, acceleration: alongSurface(leader.region.acceleration, normal), turn: { x: 0, y: 0, z: 0 } };
      }
    }
  }
}

function dragKept(step: PointStep, leader: Mover, seconds: number): number {
  const drag = step.context.settings.linearDragKilogramsPerSecond;
  return drag > 0 ? Math.exp((-drag * leader.members.length * seconds) / (2 * leader.massKilograms)) : 1;
}

// How far a group gets in a step of any length from here.
function moveAfter(step: PointStep, { leader }: Mover, seconds: number): Vector2 {
  if (leader.anchor !== undefined) {
    const { travelMeters } = leader.anchor;
    return { x: (travelMeters.x * seconds) / step.durationSeconds, y: (travelMeters.y * seconds) / step.durationSeconds };
  }
  if (leader.wedged) {
    return NO_MOVE;
  }
  return drift(leader, driftVelocity(step, leader, seconds), seconds).move;
}

// The velocity a group drifts with after the first half push of a step.
function driftVelocity(step: PointStep, leader: Mover, seconds: number): Vector2 {
  const kept = dragKept(step, leader, seconds);
  const { x, y } = leader.body.velocity.linearMetersPerSecond;
  return { x: x * kept + 0.5 * leader.acceleration.x * seconds, y: y * kept + 0.5 * leader.acceleration.y * seconds };
}

// The drift of one step, with what a region changes halfway.
function drift(leader: Mover, velocity: Vector2, seconds: number): { readonly move: Vector2; readonly velocity: Vector2 } {
  if (leader.crossing === undefined) {
    return { move: { x: velocity.x * seconds, y: velocity.y * seconds }, velocity };
  }
  const after = crossRegions(velocity, 0, leader.crossing, seconds).velocity;
  return { move: { x: 0.5 * (velocity.x + after.x) * seconds, y: 0.5 * (velocity.y + after.y) * seconds }, velocity: after };
}

// A group's velocity after a step of any length from here.
function velocityAfter(step: PointStep, { leader }: Mover, seconds: number): Vector2 {
  if (leader.crossing === undefined) {
    const { x, y } = leader.body.velocity.linearMetersPerSecond;
    return { x: x + leader.acceleration.x * seconds, y: y + leader.acceleration.y * seconds };
  }
  const { velocity } = drift(leader, driftVelocity(step, leader, seconds), seconds);
  return { x: velocity.x + 0.5 * leader.acceleration.x * seconds, y: velocity.y + 0.5 * leader.acceleration.y * seconds };
}

function speedBound({ leader }: Mover, seconds: number): number {
  const { x, y } = leader.body.velocity.linearMetersPerSecond;
  const speed = Math.hypot(x, y) + Math.hypot(leader.acceleration.x, leader.acceleration.y) * seconds;
  if (leader.crossing === undefined) {
    return speed;
  }
  const { acceleration, turn } = leader.crossing;
  return (speed + Math.hypot(acceleration.x, acceleration.y) * seconds) * (1 + Math.min(0.5, 0.5 * Math.abs(turn.z) * seconds));
}

interface MovingGap {
  readonly clearanceMeters: number;
  readonly rate: number; // how fast it opens
}

// The first moment a gap closes. Following the slope never passes the first touch of a round or flat surface on a
// straight path; when a bent path or a hollow surface makes it overshoot, the touch is between the last two looks.
function firstTouch(gapAfter: (seconds: number) => MovingGap, seconds: number): number | undefined {
  let time = 0;
  let gap = gapAfter(0);
  if (gap.clearanceMeters <= 0) {
    if (gap.rate < 0) {
      return 0;
    }
    const end = gapAfter(seconds).clearanceMeters;
    return end <= 0 && end <= gap.clearanceMeters ? 0 : undefined;
  }
  for (let look = 0; look < 40; look += 1) {
    const next = gap.rate < 0 ? Math.min(seconds, time - gap.clearanceMeters / gap.rate) : seconds;
    const ahead = gapAfter(next);
    if (ahead.clearanceMeters <= 0) {
      let [low, high] = [time, next];
      for (let halving = 0; halving < 50; halving += 1) {
        const middle = 0.5 * (low + high);
        if (gapAfter(middle).clearanceMeters > 0) {
          low = middle;
        } else {
          high = middle;
        }
      }
      return low;
    }
    if (next === seconds) {
      return undefined;
    }
    if (next - time <= 1e-12 * seconds) {
      return next;
    }
    time = next;
    gap = ahead;
  }
  return undefined;
}

// The first surface or opposite charge any point meets within the step.
function findMeeting(step: PointStep, seconds: number): Meeting | undefined {
  let first: Meeting | undefined;
  for (const mover of step.movers) {
    if (!isFree(mover) || mover.leader.wedged) {
      continue;
    }
    const bound = speedBound(mover, seconds);
    for (const link of mover.links) {
      const { solid } = link;
      if ((!link.solidToTouch && !link.attracted) || mover.path.restingOnId === solid.body.id) {
        continue;
      }
      const solidVelocity = { x: solid.travelMeters.x / step.durationSeconds, y: solid.travelMeters.y / step.durationSeconds };
      const spin = solid.body.kind === "dynamic" ? solid.body.velocity.angularRadiansPerSecond : 0;
      const start = solidGap(mover, link, solidOffset(step, mover, solid, NO_MOVE, 0));
      if (start.clearanceMeters > (bound + Math.hypot(solidVelocity.x, solidVelocity.y)) * seconds) {
        continue;
      }
      const touch = firstTouch((after) => {
        const { clearanceMeters, normal, offsetMeters } = solidGap(mover, link, solidOffset(step, mover, solid, moveAfter(step, mover, after), after), start.side);
        const { x, y } = velocityAfter(step, mover, after);
        const rateX = x - solidVelocity.x + spin * offsetMeters.y;
        const rateY = y - solidVelocity.y - spin * offsetMeters.x;
        return { clearanceMeters, rate: rateX * normal.x + rateY * normal.y };
      }, seconds);
      if (touch !== undefined && (first === undefined || touch < first.seconds)) {
        first = { seconds: touch, mover, link, side: start.side };
      }
    }
  }
  for (const pair of step.pairs) {
    const { a, b, reachMeters } = pair;
    if (pair.strength >= 0 || a.leader === b.leader || (!isFree(a) && !isFree(b))) {
      continue;
    }
    const offset = pairOffset(pair);
    if (Math.hypot(offset.x, offset.y) - reachMeters > (speedBound(a, seconds) + speedBound(b, seconds)) * seconds) {
      continue;
    }
    const touch = firstTouch((after) => {
      const [moveA, moveB] = [moveAfter(step, a, after), moveAfter(step, b, after)];
      const { clearanceMeters, normal } = roundGap({ x: offset.x + (moveA.x - moveB.x), y: offset.y + (moveA.y - moveB.y) }, reachMeters);
      const [velocityA, velocityB] = [velocityAfter(step, a, after), velocityAfter(step, b, after)];
      const [rateX, rateY] = [velocityA.x - velocityB.x, velocityA.y - velocityB.y];
      return { clearanceMeters, rate: rateX * normal.x + rateY * normal.y };
    }, seconds);
    if (touch !== undefined && (first === undefined || touch < first.seconds)) {
      first = { seconds: touch, pair };
    }
  }
  return first;
}

function shiftGroup(leader: Mover, move: Vector2): void {
  for (const { path, body } of leader.members) {
    path.shiftMeters.x += move.x;
    path.shiftMeters.y += move.y;
    body.pose.positionMeters.x = path.startMeters.x + path.shiftMeters.x;
    body.pose.positionMeters.y = path.startMeters.y + path.shiftMeters.y;
  }
}

function rotated(vector: Vector2, angleRadians: number): Vector2 {
  const cosine = Math.cos(angleRadians);
  const sine = Math.sin(angleRadians);
  return { x: cosine * vector.x - sine * vector.y, y: sine * vector.x + cosine * vector.y };
}

function noteFieldWork(step: PointStep, { region, massKilograms }: Mover, move: Vector2): void {
  if (region !== undefined) {
    step.context.fieldWorkJoules += massKilograms * (region.acceleration.x * move.x + region.acceleration.y * move.y);
  }
}

// A group held by a moving body goes where that body carries it.
function followAnchor(step: PointStep, leader: Mover, anchor: Solid): void {
  const hold = leader.path.hold;
  if (hold === undefined || anchor.body.kind === "static") {
    return;
  }
  const arm = rotated(hold.offsetMeters, anchor.body.pose.angleRadians);
  const now = solidOffset(step, leader, anchor, NO_MOVE, 0);
  const move = { x: arm.x - now.x, y: arm.y - now.y };
  shiftGroup(leader, move);
  noteFieldWork(step, leader, move);
  const { linearMetersPerSecond: velocity, angularRadiansPerSecond: spin } = anchor.body.velocity;
  leader.body.velocity.linearMetersPerSecond = { x: velocity.x - spin * arm.y, y: velocity.y + spin * arm.x };
}

// Keep a resting group on its surface: a step along the tangent leaves a curved one by less than its weight brings back.
function settleOnRest(step: PointStep, leader: Mover, seconds: number): void {
  const rest = restOf(leader);
  if (rest === undefined) {
    return;
  }
  const gap = solidGap(rest.member, rest.link, solidOffset(step, rest.member, rest.link.solid, NO_MOVE, 0));
  const kept = keptGap(rest.link, gap);
  if (gap.clearanceMeters > 4 * kept + 0.5 * leader.pressing * seconds ** 2) {
    rest.member.path.restingOnId = undefined;
    return;
  }
  const { normal } = gap;
  shiftGroup(leader, { x: normal.x * (kept - gap.clearanceMeters), y: normal.y * (kept - gap.clearanceMeters) });
  // A smooth surface turns the motion without slowing it.
  const velocity = leader.body.velocity.linearMetersPerSecond;
  const outward = velocity.x * normal.x + velocity.y * normal.y;
  const along = { x: velocity.x - outward * normal.x, y: velocity.y - outward * normal.y };
  const alongSpeed = Math.hypot(along.x, along.y);
  const scale = alongSpeed > 0 ? Math.hypot(velocity.x, velocity.y) / alongSpeed : 0;
  leader.body.velocity.linearMetersPerSecond = { x: along.x * scale, y: along.y * scale };
}

// The opposite of what points feel from ordinary bodies, over half a step, and what a held group passes to its holder.
function noteReactions(step: PointStep, seconds: number): void {
  const add = (solid: Solid, x: number, y: number) => {
    if (solid.body.kind === "dynamic") {
      const total = step.context.pointReactions.get(solid.body.id) ?? { x: 0, y: 0 };
      step.context.pointReactions.set(solid.body.id, { x: total.x + x * seconds, y: total.y + y * seconds });
    }
  };
  for (const mover of step.movers) {
    for (const link of mover.links) {
      if (link.strength !== 0 && link.solid !== mover.leader.anchor) {
        add(link.solid, -link.force.x, -link.force.y);
      }
    }
    if (mover.anchor !== undefined) {
      const { x, y } = mover.body.velocity.linearMetersPerSecond;
      const [electric, turnRate] = [mover.region?.acceleration ?? NO_MOVE, mover.region?.turn.z ?? 0];
      add(mover.anchor, mover.force.x + mover.massKilograms * (electric.x + turnRate * y), mover.force.y + mover.massKilograms * (electric.y - turnRate * x));
    }
  }
}

function kick(step: PointStep, leader: Mover, seconds: number, beforeDrift: boolean): void {
  const velocity = leader.body.velocity.linearMetersPerSecond;
  const kept = dragKept(step, leader, seconds);
  const dragged = () => {
    step.context.dragLossJoules += 0.5 * leader.massKilograms * (1 - kept ** 2) * (velocity.x ** 2 + velocity.y ** 2);
    velocity.x *= kept;
    velocity.y *= kept;
  };
  if (beforeDrift) {
    dragged();
  }
  velocity.x += 0.5 * leader.acceleration.x * seconds;
  velocity.y += 0.5 * leader.acceleration.y * seconds;
  if (!beforeDrift) {
    dragged();
  }
}

// Move every group by one step: half push, drift, half push.
function takeStep(step: PointStep, seconds: number): void {
  const { context, movers } = step;
  const leaders = movers.filter((mover) => mover.leader === mover);
  const free = leaders.filter((leader) => leader.anchor === undefined && !leader.wedged);

  if (context.settings.targets.length > 0) {
    for (const mover of movers) {
      const { x, y } = mover.body.pose.positionMeters;
      const positionAtTime = (after: number) => {
        const move = moveAfter(step, mover, after);
        return { x: x + move.x, y: y + move.y };
      };
      recordTargetEntries(mover.body, { segmentDurationSeconds: seconds, segmentStartTimeSeconds: step.startSeconds + step.elapsedSeconds, positionAtTime, maximumSpeedMetersPerSecond: speedBound(mover, seconds) }, undefined, context);
    }
  }

  noteReactions(step, seconds / 2);
  const moves = free.map((leader) => {
    kick(step, leader, seconds, true);
    const { move, velocity } = drift(leader, { ...leader.body.velocity.linearMetersPerSecond }, seconds);
    leader.body.velocity.linearMetersPerSecond = velocity;
    shiftGroup(leader, move);
    noteFieldWork(step, leader, move);
    return { leader, move, pullBefore: leader.userForce };
  });
  step.elapsedSeconds += seconds;
  for (const leader of leaders) {
    if (leader.anchor !== undefined) {
      followAnchor(step, leader, leader.anchor);
    }
  }
  for (const leader of free) {
    settleOnRest(step, leader, seconds);
  }

  measureForces(step, seconds / 2);
  setAccelerations(step);
  setPressing(step);
  noteReactions(step, seconds / 2);
  for (const { leader, move, pullBefore } of moves) {
    kick(step, leader, seconds, false);
    context.userInteractionWorkJoules += 0.5 * ((pullBefore.x + leader.userForce.x) * move.x + (pullBefore.y + leader.userForce.y) * move.y);
    context.sinusoidalForceWorkJoules += leader.scheduledForce.x * move.x + leader.scheduledForce.y * move.y;
  }
  for (const { body } of movers) {
    updateTargetMembership(body, context.settings.targets);
  }
}

// An ordinary moving body as a push meets it: the group it is welded into, or itself, awake from now on.
function strike(body: MutableDynamicBody, context: TickContext) {
  const cluster = context.weldClusters.find(({ members }) => members.some((member) => member.bodyId === body.id));
  const target = cluster?.body ?? body;
  body.asleep = false;
  body.sleepSeconds = 0;
  body.wasHit = true;
  target.wasHit = true;
  return {
    target,
    push: (pointMeters: Vector2, impulse: Vector2) => {
      applyImpulseToBody(target, pointMeters, impulse);
      if (cluster !== undefined) {
        placeWeldMembers(cluster, context.bodies.filter((other): other is MutableDynamicBody => other.kind === "dynamic"));
      }
    },
  };
}

// Stop a group against what holds it from now on; the energy of their motion toward each other is weld loss.
function holdBySolid(mover: Mover, solid: Solid, offsetMeters: Vector2, context: TickContext): void {
  const { leader } = mover;
  const velocity = leader.body.velocity.linearMetersPerSecond;
  let along = { x: 0, y: 0 };
  let reducedMass = leader.massKilograms;
  if (solid.body.kind === "dynamic") {
    const { target, push } = strike(solid.body, context);
    along = { ...target.velocity.linearMetersPerSecond };
    reducedMass = (leader.massKilograms * target.massKilograms) / (leader.massKilograms + target.massKilograms);
    push(target.pose.positionMeters, { x: reducedMass * (velocity.x - along.x), y: reducedMass * (velocity.y - along.y) });
  }
  context.weldLossJoules += 0.5 * reducedMass * ((velocity.x - along.x) ** 2 + (velocity.y - along.y) ** 2);
  leader.body.velocity.linearMetersPerSecond = solid.body.kind === "dynamic" ? { ...solid.body.velocity.linearMetersPerSecond } : { x: 0, y: 0 };
  // The leader is what the body holds, so the offset is the leader's.
  const toLeader = { x: leader.body.pose.positionMeters.x - mover.body.pose.positionMeters.x, y: leader.body.pose.positionMeters.y - mover.body.pose.positionMeters.y };
  leader.path.hold = { byId: solid.body.id, offsetMeters: rotated({ x: offsetMeters.x + toLeader.x, y: offsetMeters.y + toLeader.y }, -solid.body.pose.angleRadians) };
  for (const { path } of leader.members) {
    path.restingOnId = undefined;
  }
}

// Two opposite charges that met go on as one, with the momentum they had.
function holdTogether({ a, b }: PointPair, timeSeconds: number, context: TickContext): void {
  const heavier = !isFree(a) || (isFree(b) && a.leader.massKilograms >= b.leader.massKilograms) ? a.leader : b.leader;
  const lighter = heavier === a.leader ? b.leader : a.leader;
  const [kept, given] = [heavier.body.velocity.linearMetersPerSecond, lighter.body.velocity.linearMetersPerSecond];
  const share = isFree(heavier) ? lighter.massKilograms / (heavier.massKilograms + lighter.massKilograms) : 0;
  const [gapX, gapY] = [given.x - kept.x, given.y - kept.y];
  const [first, second] = a.body.id.localeCompare(b.body.id) < 0 ? [a, b] : [b, a];
  const [firstBefore, secondBefore] = [copyVelocity(first.leader.body), copyVelocity(second.leader.body)];
  context.weldLossJoules += 0.5 * lighter.massKilograms * (1 - share) * (gapX ** 2 + gapY ** 2);
  kept.x += share * gapX;
  kept.y += share * gapY;
  lighter.path.hold = { byId: heavier.body.id, offsetMeters: { x: 0, y: 0 } };

  // Recorded like two balls meeting.
  const [from, to] = [first.body.pose.positionMeters, second.body.pose.positionMeters];
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const normal = distance === 0 ? { x: 1, y: 0 } : { x: (to.x - from.x) / distance, y: (to.y - from.y) / distance };
  const pushShare = (lighter === second.leader ? -1 : 1) * lighter.massKilograms * (1 - share);
  const after = copyVelocity(heavier.body);
  context.tickContacts.push({
    id: contactId(context.tick + 1, context.tickContacts.length, first.body.id, second.body.id),
    tick: context.tick + 1,
    timeSeconds,
    bodyAId: first.body.id,
    bodyBId: second.body.id,
    pointMeters: { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 },
    normal,
    normalImpulseNewtonSeconds: pushShare * (gapX * normal.x + gapY * normal.y),
    tangentImpulseNewtonSeconds: pushShare * (gapY * normal.x - gapX * normal.y),
    bodyAVelocityBefore: firstBefore,
    bodyBVelocityBefore: secondBefore,
    bodyAVelocityAfter: after,
    bodyBVelocityAfter: copyVelocity(heavier.body),
  });
}

// Answer a point's touch with a surface: it stays on a sticky or oppositely charged one and bounces off any other. A
// fixed surface holds only when it is sticky itself, as it does balls.
function meetSolid(step: PointStep, mover: Mover, link: Link, side: 1 | -1, stepSeconds: number): void {
  const { context } = step;
  const { solid } = link;
  const { leader, body } = mover;
  const other = solid.body;
  const timeSeconds = step.startSeconds + step.elapsedSeconds;
  const before = copyVelocity(leader.body);
  const gap = solidGap(mover, link, solidOffset(step, mover, solid, NO_MOVE, 0), side);
  const { normal, offsetMeters } = gap;
  const radiusMeters = body.shape.kind === "circle" ? body.shape.radiusMeters : 0;
  const position = body.pose.positionMeters;
  const pointMeters = { x: position.x - normal.x * (gap.clearanceMeters + radiusMeters), y: position.y - normal.y * (gap.clearanceMeters + radiusMeters) };

  if (other.kind === "static") {
    body.flight = { ...body.flight, firstContactTimeSeconds: body.flight.firstContactTimeSeconds ?? timeSeconds };
    context.tickEvents.push({
      id: `groundContact:${context.tick + 1}:${context.tickEvents.length}:${body.id}:${other.id}`,
      kind: "groundContact",
      tick: context.tick + 1,
      timeSeconds,
      bodyId: body.id,
      surfaceBodyId: other.id,
      pointMeters: { ...pointMeters },
      normal: { ...normal },
    });
  }

  if (link.attracted || other.material.sticky === true || (other.kind === "dynamic" && body.material.sticky === true)) {
    holdBySolid(mover, solid, offsetMeters, context);
  } else {
    const kept = keptGap(link, gap);
    shiftGroup(leader, { x: normal.x * (kept - gap.clearanceMeters), y: normal.y * (kept - gap.clearanceMeters) });
    const velocity = leader.body.velocity.linearMetersPerSecond;
    const struck = other.kind === "dynamic" ? strike(other, context) : undefined;
    const surface = impulseBodyOf(struck?.target ?? other, pointMeters);
    const surfaceVelocity = contactPointVelocity(surface);
    const approach = (velocity.x - surfaceVelocity.x) * normal.x + (velocity.y - surfaceVelocity.y) * normal.y;
    if (approach < 0) {
      let rebound = -approach < context.settings.restitutionSpeedThresholdMetersPerSecond ? 0 : -Math.min(body.material.restitution, other.material.restitution) * approach;
      // A bounce that would be over within half a step is not a flight: the point rests there.
      const weight = -outwardAcceleration(leader, normal);
      if (other.kind === "static" && (rebound === 0 || rebound < 0.25 * weight * stepSeconds)) {
        rebound = 0;
        for (const member of leader.members) {
          member.path.restingOnId = undefined;
        }
        mover.path.restingOnId = other.id;
      }
      const free = { inverseMassPerKilogram: 1 / leader.massKilograms, inverseInertia: 0, linearVelocity: velocity, angularVelocity: 0, offsetMeters: { x: 0, y: 0 } };
      const impulse = (rebound - approach) / denominatorAlong(surface, free, normal);
      context.restitutionLossJoules += 0.5 * impulse * (-approach - rebound);
      velocity.x += (impulse * normal.x) / leader.massKilograms;
      velocity.y += (impulse * normal.y) / leader.massKilograms;
      struck?.push(pointMeters, { x: -impulse * normal.x, y: -impulse * normal.y });
    }
  }

  if (other.kind === "static") {
    const after = leader.body.velocity.linearMetersPerSecond;
    const impulse = leader.massKilograms * ((after.x - before.linearMetersPerSecond.x) * normal.x + (after.y - before.linearMetersPerSecond.y) * normal.y);
    body.velocity.linearMetersPerSecond = { ...after };
    recordSurfacePush(body, other.id, pointMeters, normal, timeSeconds, impulse, 0, before, body.id.localeCompare(other.id) < 0, context);
  }
}

// The mean of each scheduled push over the coming step.
function setScheduledForces(step: PointStep, seconds: number): void {
  const { sinusoidalForces } = step.context.settings;
  if (sinusoidalForces.length === 0) {
    return;
  }
  const from = step.startSeconds + step.elapsedSeconds;
  for (const mover of step.movers) {
    mover.scheduledForce = { x: 0, y: 0 };
  }
  for (const force of sinusoidalForces) {
    const leader = step.movers.find((mover) => mover.body.id === force.bodyId)?.leader;
    if (leader !== undefined) {
      const impulse = sinusoidalImpulse(force, from, from + seconds);
      leader.scheduledForce.x += impulse.x / seconds;
      leader.scheduledForce.y += impulse.y / seconds;
    }
  }
}

// Move the points through a substep the ordinary bodies have just crossed, from the places given to where they are now.
export function advancePoints(context: TickContext, startPositions: ReadonlyMap<string, Vector2>, startSeconds: number, durationSeconds: number): EngineFailure | undefined {
  const { settings } = context;
  context.pointReactions.clear();
  const solids = context.ordinaryBodies.map((body): Solid => {
    const { x, y } = body.pose.positionMeters;
    const startMeters = startPositions.get(body.id) ?? { x, y };
    const { shape } = body;
    const sizeMeters = shape.kind === "circle" ? shape.radiusMeters : shape.kind === "box" ? shape.widthMeters + shape.heightMeters : trackLengthMeters(shape);
    return { body, startMeters, travelMeters: { x: x - startMeters.x, y: y - startMeters.y }, sizeMeters };
  });
  const captureSeconds = settings.fixedTimeStepSeconds / (settings.substepCount * MAXIMUM_SPLIT);
  const movers = context.points.flatMap((body) => (body.path === undefined ? [] : [makeMover(body, body.path, solids.flatMap((solid) => linkTo(body, solid, captureSeconds, settings.movingBodiesCollide) ?? []))]));
  groupMovers(movers, solids);
  const pairs = movers.flatMap((a, index) => movers.slice(index + 1).flatMap((b): PointPair[] => {
    const strength = electricStrength(a.body, b.body);
    const radii = (a.body.shape.kind === "circle" ? a.body.shape.radiusMeters : 0) + (b.body.shape.kind === "circle" ? b.body.shape.radiusMeters : 0);
    const reducedMass = (a.body.massKilograms * b.body.massKilograms) / (a.body.massKilograms + b.body.massKilograms);
    return strength === 0 ? [] : [{ a, b, strength, reachMeters: strength < 0 ? Math.max(radii, captureRadius(strength, reducedMass, captureSeconds)) : radii }];
  }));

  const step: PointStep = { context, movers, pairs, startSeconds, durationSeconds, elapsedSeconds: 0 };
  const finestSeconds = durationSeconds / MAXIMUM_SPLIT;
  while (step.elapsedSeconds < durationSeconds) {
    const remainingSeconds = durationSeconds - step.elapsedSeconds;
    const rate = measureForces(step, 0);
    let seconds = Math.max(finestSeconds, remainingSeconds / Math.max(1, Math.ceil((remainingSeconds * rate) / STEP_RADIANS)));
    if (remainingSeconds - seconds < 0.5 * finestSeconds) {
      seconds = remainingSeconds;
    }
    setScheduledForces(step, seconds);
    setAccelerations(step);
    if (settings.regions.length > 0) {
      seconds = readStepRegions(step, seconds, finestSeconds);
    }
    setPressing(step);

    const meeting = findMeeting(step, seconds);
    takeStep(step, meeting?.seconds ?? seconds);
    if (meeting === undefined) {
      if (seconds === remainingSeconds) {
        break;
      }
      continue;
    }
    if ("pair" in meeting) {
      holdTogether(meeting.pair, step.startSeconds + step.elapsedSeconds, context);
      groupMovers(movers, solids);
      continue;
    }
    const { mover, link, side } = meeting;
    meetSolid(step, mover, link, side, seconds);
    groupMovers(movers, solids);
    const { leader } = mover;
    if (meeting.seconds < STALLED_SHARE * durationSeconds && leader.anchor === undefined) {
      leader.stalledHits += 1;
      if (leader.stalledHits > MAXIMUM_STALLED_HITS) {
        const velocity = leader.body.velocity.linearMetersPerSecond;
        context.restitutionLossJoules += 0.5 * leader.massKilograms * (velocity.x ** 2 + velocity.y ** 2);
        leader.body.velocity.linearMetersPerSecond = { x: 0, y: 0 };
        leader.wedged = true;
      }
    }
  }

  for (const { body, leader } of movers) {
    const { x, y } = leader.body.velocity.linearMetersPerSecond;
    body.velocity.linearMetersPerSecond = { x, y };
    if (!Number.isFinite(body.pose.positionMeters.x + body.pose.positionMeters.y + x + y)) {
      return failure("NONFINITE_STATE", "", `Advancing tick ${context.tick + 1} produced a nonfinite value.`, body.id);
    }
  }
  return undefined;
}
