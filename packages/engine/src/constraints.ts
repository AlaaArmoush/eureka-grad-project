// Rules that tie bodies to each other instead of letting them only touch. A sticky hit welds bodies into one
// rigid group that from then on moves as a single body. A pin holds a body to a fixed point while it turns, and a
// rope pulls its ends together once stretched, optionally over a pulley whose inertia makes the two sides pull
// differently. A rod holds its ends at a fixed distance, pulling or pushing. Pins, ropes and rods are solved inside
// solver.ts's passes so they and the contacts agree. A spring is a force, not a rule: it pushes its ends before and
// after each drift.
import type { Joint, PinJoint, RodJoint, RodObservation, RopeJoint, RopeObservation, SpringJoint, Vector2 } from "@eureka/contracts";
import { cannotMove, type MutableBodyState, type MutableDynamicBody } from "./body-state.js";
import { momentOfInertia, type ForceInteraction } from "./mechanics.js";
import { applyImpulseToBody, contactPointVelocity, cross, denominatorAlong, impulseBodyOf, kineticEnergy, moveBody, speedAlong, VELOCITY_ITERATIONS } from "./solver.js";

export interface WeldResult {
  readonly massKilograms: number;
  readonly centerOfMassMeters: Vector2;
  readonly centerVelocityMetersPerSecond: Vector2;
  readonly angularRadiansPerSecond: number;
  readonly inertiaKilogramMetersSquared: number;
  readonly energyLossJoules: number;
}

export function weldBodies(bodies: readonly MutableDynamicBody[]): WeldResult {
  let totalMass = 0;
  let massTimesX = 0;
  let massTimesY = 0;
  let momentumX = 0;
  let momentumY = 0;

  for (const body of bodies) {
    const mass = body.massKilograms;
    totalMass += mass;
    massTimesX += mass * body.pose.positionMeters.x;
    massTimesY += mass * body.pose.positionMeters.y;
    momentumX += mass * body.velocity.linearMetersPerSecond.x;
    momentumY += mass * body.velocity.linearMetersPerSecond.y;
  }

  const center = { x: massTimesX / totalMass, y: massTimesY / totalMass };
  const centerVelocity = { x: momentumX / totalMass, y: momentumY / totalMass };

  let groupInertia = 0;
  let angularMomentum = 0;

  for (const body of bodies) {
    const mass = body.massKilograms;
    const ownInertia = momentOfInertia(
      mass,
      body.shape,
      body.declaredMomentOfInertiaKilogramMetersSquared,
    );

    const arm = {
      x: body.pose.positionMeters.x - center.x,
      y: body.pose.positionMeters.y - center.y,
    };

    const relativeVelocity = {
      x: body.velocity.linearMetersPerSecond.x - centerVelocity.x,
      y: body.velocity.linearMetersPerSecond.y - centerVelocity.y,
    };

    groupInertia += ownInertia + mass * (arm.x * arm.x + arm.y * arm.y);
    angularMomentum +=
      ownInertia * body.velocity.angularRadiansPerSecond +
      mass * cross(arm, relativeVelocity);
  }

  const spin = angularMomentum / groupInertia;
  const energyBefore = kineticEnergy(bodies);
  const energyAfter =
    0.5 * totalMass * (centerVelocity.x ** 2 + centerVelocity.y ** 2) +
    0.5 * groupInertia * spin ** 2;

  return {
    massKilograms: totalMass,
    centerOfMassMeters: center,
    centerVelocityMetersPerSecond: centerVelocity,
    angularRadiansPerSecond: spin,
    inertiaKilogramMetersSquared: groupInertia,
    energyLossJoules: energyBefore - energyAfter,
  };
}

// One body inside a weld group
export interface WeldMember {
  readonly bodyId: string;
  // Where the body sits from the group centre
  readonly offsetMeters: Vector2;
  // The body's own angle minus the group angle at weld time.
  readonly angleOffsetRadians: number;
}

// A rigid group of welded bodies
export interface WeldCluster {
  readonly id: string;
  readonly members: readonly WeldMember[];
  // The group as one rigid body at its centre of mass. Every push on a member lands here.
  readonly body: MutableDynamicBody;
  // The time the group's motion is brought up to; a weld inside a substep starts it there.
  poseTimeSeconds: number;
}
export interface NewWeld {
  readonly cluster: WeldCluster;
  readonly energyLossJoules: number;
}
// Join bodies that just hit. Parts are what moves as one (free bodies and the group bodies they hit); members
// are every real body that ends up in the new group.
export function createWeldCluster(
  parts: readonly MutableDynamicBody[],
  members: readonly MutableDynamicBody[],
  timeSeconds: number,
): NewWeld {
  //measure first the "before" values.
  const result = weldBodies(parts);
  const center = result.centerOfMassMeters;
  const centerVelocity = result.centerVelocityMetersPerSecond;
  const spin = result.angularRadiansPerSecond;

  //  every part now moves with the group: v = V + ω × r, and spins with ω.
  for (const part of parts) {
    const armX = part.pose.positionMeters.x - center.x;
    const armY = part.pose.positionMeters.y - center.y;
    part.velocity.linearMetersPerSecond = {
      x: centerVelocity.x - spin * armY,
      y: centerVelocity.y + spin * armX,
    };
    part.velocity.angularRadiansPerSecond = spin;
  }

  // a stable ID built from the sorted body IDs, the same on every run
  const id = "weld:" + members.map((body) => body.id).sort().join("+");
  return {
    cluster: {
      id,
      //  remember where each body sits in the group
      members: members.map((body) => ({
        bodyId: body.id,
        offsetMeters: { x: body.pose.positionMeters.x - center.x, y: body.pose.positionMeters.y - center.y },
        angleOffsetRadians: body.pose.angleRadians,
      })),
      body: {
        id,
        kind: "dynamic",
        material: { restitution: 0 },
        shape: { kind: "circle", radiusMeters: 0 },
        massKilograms: result.massKilograms,
        declaredMomentOfInertiaKilogramMetersSquared: result.inertiaKilogramMetersSquared,
        pose: { positionMeters: { ...center }, angleRadians: 0 },
        velocity: { linearMetersPerSecond: { ...centerVelocity }, angularRadiansPerSecond: spin },
        flight: { launchTick: 0, launchPositionXMeters: 0, firstContactTimeSeconds: undefined },
        sleepSeconds: 0,
        asleep: false,
      },
      poseTimeSeconds: timeSeconds,
    },
    energyLossJoules: result.energyLossJoules,
  };
}
// An edited launched or removed body breaks its group and every member moves on its own
export function breakWeldsWith(
  clusters: readonly WeldCluster[],
  bodyId: string,
): WeldCluster[] {
  return clusters.filter(
    (cluster) => !cluster.members.some((member) => member.bodyId === bodyId),
  );
}

// Turn a vector counter-clockwise by an angle.
export function rotate(vector: Vector2, angleRadians: number): Vector2 {
  const cosine = Math.cos(angleRadians);
  const sine = Math.sin(angleRadians);
  return {
    x: vector.x * cosine - vector.y * sine,
    y: vector.x * sine + vector.y * cosine,
  };
}

// Where a member sits when its group's centre is at `center`, turned to `angleRadians`.
export function memberPosition(member: WeldMember, center: Vector2, angleRadians: number): Vector2 {
  const arm = rotate(member.offsetMeters, angleRadians);
  return { x: center.x + arm.x, y: center.y + arm.y };
}

// Put every member where its group says it is, moving with it.
export function placeWeldMembers(
  cluster: WeldCluster,
  bodies: readonly MutableDynamicBody[],
): void {
  const { pose, velocity } = cluster.body;
  const center = pose.positionMeters;
  const spin = velocity.angularRadiansPerSecond;

  for (const member of cluster.members) {
    const body = bodies.find((candidate) => candidate.id === member.bodyId);
    if (body === undefined) {
      continue;
    }

    const arm = rotate(member.offsetMeters, pose.angleRadians);
    body.pose.positionMeters = memberPosition(member, center, pose.angleRadians);
    body.pose.angleRadians = pose.angleRadians + member.angleOffsetRadians;
    body.velocity.linearMetersPerSecond = {
      x: velocity.linearMetersPerSecond.x - spin * arm.y,
      y: velocity.linearMetersPerSecond.y + spin * arm.x,
    };
    body.velocity.angularRadiansPerSecond = spin;
  }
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

// The group a body belongs to, if any, as a member's stand-in sees it.
function groupOfBody(body: MutableBodyState): MutableDynamicBody | undefined {
  return body.kind === "dynamic" ? body.weldGroup : undefined;
}

// The bodies as joints and pushes read them: a welded member keeps its own place but moves with its group and takes
// the group's mass and inertia, so a push on it is a push on the whole group.
export function withGroupViews(bodies: readonly MutableBodyState[], clusters: readonly WeldCluster[]): MutableBodyState[] {
  const views = new Map<string, MutableDynamicBody>();
  for (const cluster of clusters) {
    for (const place of cluster.members) {
      const member = bodies.find((body) => body.id === place.bodyId);
      if (member?.kind === "dynamic") {
        views.set(member.id, memberView(member, cluster.body, place));
      }
    }
  }
  return bodies.map((body) => views.get(body.id) ?? body);
}

function memberView(member: MutableDynamicBody, group: MutableDynamicBody, place: WeldMember): MutableDynamicBody {
  const arm = () => rotate(place.offsetMeters, group.pose.angleRadians);
  return {
    ...member,
    massKilograms: group.massKilograms,
    declaredMomentOfInertiaKilogramMetersSquared: group.declaredMomentOfInertiaKilogramMetersSquared,
    weldGroup: group,
    get pose() {
      const { x, y } = arm();
      return { positionMeters: { x: group.pose.positionMeters.x + x, y: group.pose.positionMeters.y + y }, angleRadians: group.pose.angleRadians + place.angleOffsetRadians };
    },
    get velocity() {
      const { x, y } = arm();
      const spin = group.velocity.angularRadiansPerSecond;
      return { linearMetersPerSecond: { x: group.velocity.linearMetersPerSecond.x - spin * y, y: group.velocity.linearMetersPerSecond.y + spin * x }, angularRadiansPerSecond: spin };
    },
  };
}

// The pulls on a group's members as pulls on the group: each anchor measured from the group's centre in the group's frame.
export function groupInteractions(cluster: WeldCluster, interactions: readonly ForceInteraction[]): ForceInteraction[] {
  return interactions.flatMap((interaction) => {
    const member = cluster.members.find((candidate) => candidate.bodyId === interaction.bodyId);
    if (member === undefined) {
      return [];
    }
    const anchor = rotate(interaction.localAnchorMeters, member.angleOffsetRadians);
    return [{ ...interaction, bodyId: cluster.id, localAnchorMeters: { x: member.offsetMeters.x + anchor.x, y: member.offsetMeters.y + anchor.y } }];
  });
}

type Matrix3 = readonly (readonly number[])[];

function multiply(left: Matrix3, right: Matrix3): number[][] {
  return left.map((row) => [0, 1, 2].map((column) => row.reduce((sum, value, index) => sum + value * (right[index]?.[column] ?? 0), 0)));
}

// e^X for a small 3×3 matrix: halve X until it is tiny, sum its first terms, square back.
function exponential(matrix: Matrix3): number[][] {
  const norm = Math.max(...matrix.map((row) => row.reduce((sum, value) => sum + Math.abs(value), 0)));
  const halvings = norm > 0.1 ? Math.ceil(Math.log2(norm / 0.1)) : 0;
  const small = matrix.map((row) => row.map((value) => value / 2 ** halvings));
  let term: number[][] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  let sum = term;
  for (let power = 1; power <= 6; power += 1) {
    term = multiply(term, small).map((row) => row.map((value) => value / power));
    sum = sum.map((row, index) => row.map((value, column) => value + (term[index]?.[column] ?? 0)));
  }
  for (let count = 0; count < halvings; count += 1) {
    sum = multiply(sum, sum);
  }
  return sum;
}

// The group's velocity and spin after `seconds` of drag −b·v on every member (b per member). With S the sum of the
// members' arms from the centre and Q the sum of their squares, the drag on the group is b·[n, 0, −Sy; 0, n, Sx;
// −Sy, Sx, Q] on (Vx, Vy, ω), which couples spin and drift unless the members balance about the centre.
export function dragGroupMotion(
  cluster: WeldCluster,
  angleRadians: number,
  velocity: Vector2,
  spin: number,
  dragKilogramsPerSecond: number,
  seconds: number,
): { velocityMetersPerSecond: Vector2; angularRadiansPerSecond: number } {
  let sumX = 0;
  let sumY = 0;
  let sumSquares = 0;
  for (const member of cluster.members) {
    const arm = rotate(member.offsetMeters, angleRadians);
    sumX += arm.x;
    sumY += arm.y;
    sumSquares += arm.x * arm.x + arm.y * arm.y;
  }
  const rate = (dragKilogramsPerSecond * seconds) / cluster.body.massKilograms;
  const spinRate = (dragKilogramsPerSecond * seconds) / (cluster.body.declaredMomentOfInertiaKilogramMetersSquared ?? 1);
  const count = cluster.members.length;
  const decay = exponential([
    [-rate * count, 0, rate * sumY],
    [0, -rate * count, -rate * sumX],
    [spinRate * sumY, -spinRate * sumX, -spinRate * sumSquares],
  ]);
  const state = [velocity.x, velocity.y, spin];
  const next = decay.map((row) => row.reduce((sum, value, index) => sum + value * (state[index] ?? 0), 0));
  return { velocityMetersPerSecond: { x: next[0] ?? 0, y: next[1] ?? 0 }, angularRadiansPerSecond: next[2] ?? 0 };
}

// A joint during a run; impulses carry over to start the next substep.
export interface PinState {
  readonly kind: "pin";
  readonly joint: PinJoint;
  readonly localAnchorMeters: Vector2; // the anchor in the body's own frame
  impulse: Vector2;
}

export interface RopeState {
  readonly kind: "rope";
  readonly joint: RopeJoint;
  // With a pulley: rope on A's side while the pulley is at its start angle.
  readonly sideAStartMeters: number;
  readonly pulleyStartAngleRadians: number;
  pieceImpulses: number[]; // A's side first
  hitImpulses: number[]; // one-off pulls this substep gave to hits on the bodies it holds; counted in the tension, never replayed
  slackAtStart: boolean[]; // per piece: slack before this substep's drift, so going taut now is a snap
  aimedImpulse: number; // given before the drift; counts toward this substep's tension
  tensionANewtons: number;
  tensionBNewtons: number;
}

export interface RodState {
  readonly kind: "rod";
  readonly joint: RodJoint;
  pieceImpulses: number[]; // one piece; positive pulls, negative pushes
  hitImpulses: number[]; // as for a rope
  aimedImpulse: number; // as for a rope
  tensionNewtons: number;
}

export interface SpringState {
  readonly kind: "spring";
  readonly joint: SpringJoint;
}

export type JointState = PinState | RopeState | RodState | SpringState;

// The parts that never change are shared.
export function copyJointState(state: JointState): JointState {
  switch (state.kind) {
    case "pin":
      return { ...state, impulse: { ...state.impulse } };
    case "rope":
      return { ...state, pieceImpulses: [...state.pieceImpulses], hitImpulses: [...state.hitImpulses], slackAtStart: [...state.slackAtStart] };
    case "rod":
      return { ...state, pieceImpulses: [...state.pieceImpulses], hitImpulses: [...state.hitImpulses] };
    case "spring":
      return state;
  }
}

type BodyLookup = ReadonlyMap<string, MutableBodyState>;

// A straight run of rope that pulls point1 and point2 together once longer than restMeters.
interface RopePiece {
  readonly body1: MutableBodyState;
  readonly point1: Vector2;
  readonly body2: MutableBodyState;
  readonly point2: Vector2;
  readonly direction: Vector2; // unit, point1 to point2
  readonly lengthMeters: number;
  readonly restMeters: number;
}

interface PulleyGeometry {
  readonly tangentA: Vector2;
  readonly tangentB: Vector2;
  readonly wrapMeters: number; // arc in contact with the pulley
}

// A rope shorter than this past its rest length still counts as taut.
const ROPE_SLACK_TOLERANCE_METERS = 1e-6;

function subtract(a: Vector2, b: Vector2): Vector2 {
  return { x: a.x - b.x, y: a.y - b.y };
}

function scale(v: Vector2, factor: number): Vector2 {
  return { x: v.x * factor, y: v.y * factor };
}

// Where the rope leaves the pulley toward A and toward B, and the arc between.
function pulleyGeometry(pulley: MutableBodyState, radius: number, wrap: RopeJoint["pulley"], pointA: Vector2, pointB: Vector2): PulleyGeometry | undefined {
  const centre = pulley.pose.positionMeters;
  const turn = wrap?.wrap === "clockwise" ? -1 : 1;
  const tangentAngle = (point: Vector2, side: number): number | undefined => {
    const offset = subtract(point, centre);
    const distance = Math.hypot(offset.x, offset.y);
    return distance <= radius ? undefined : Math.atan2(offset.y, offset.x) + side * turn * Math.acos(radius / distance);
  };
  const angleA = tangentAngle(pointA, 1);
  const angleB = tangentAngle(pointB, -1);
  if (angleA === undefined || angleB === undefined) {
    return undefined;
  }
  const at = (angle: number) => ({ x: centre.x + radius * Math.cos(angle), y: centre.y + radius * Math.sin(angle) });
  const arc = (((turn * (angleB - angleA)) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return { tangentA: at(angleA), tangentB: at(angleB), wrapMeters: radius * arc };
}

function piece(body1: MutableBodyState, point1: Vector2, body2: MutableBodyState, point2: Vector2, restMeters: number): RopePiece | undefined {
  const offset = subtract(point2, point1);
  const lengthMeters = Math.hypot(offset.x, offset.y);
  // Two points of one welded group, or of bodies that cannot move, never move against each other, so a line between them holds nothing.
  const group = groupOfBody(body1);
  if (lengthMeters <= ROPE_SLACK_TOLERANCE_METERS || (group !== undefined && group === groupOfBody(body2)) || (cannotMove(body1) && cannotMove(body2))) {
    return undefined;
  }
  return { body1, point1, body2, point2, direction: scale(offset, 1 / lengthMeters), lengthMeters, restMeters };
}

function pulleyRadius(pulley: MutableBodyState): number {
  return pulley.shape.kind === "circle" ? pulley.shape.radiusMeters : 0;
}

// The straight pieces of a rope or rod at the current poses: one, or one per side of a pulley.
function ropePieces(state: RopeState | RodState, bodies: BodyLookup): (RopePiece | undefined)[] {
  const { joint } = state;
  const bodyA = bodies.get(joint.bodyAId);
  const bodyB = bodies.get(joint.bodyBId);
  if (bodyA === undefined || bodyB === undefined) {
    return [];
  }
  const pointA = bodyA.pose.positionMeters;
  const pointB = bodyB.pose.positionMeters;
  if (state.kind === "rod" || joint.kind === "rod" || joint.pulley === undefined) {
    return [piece(bodyA, pointA, bodyB, pointB, joint.lengthMeters)];
  }

  const pulley = bodies.get(joint.pulley.bodyId);
  const geometry = pulley === undefined ? undefined : pulleyGeometry(pulley, pulleyRadius(pulley), joint.pulley, pointA, pointB);
  if (pulley === undefined || geometry === undefined) {
    return [];
  }

  // Turning the pulley feeds rope from one side to the other without slipping.
  const centre = pulley.pose.positionMeters;
  const sideA = piece(pulley, geometry.tangentA, bodyA, pointA, 0);
  const fed = sideA === undefined ? 0 : cross(subtract(geometry.tangentA, centre), sideA.direction) * (pulley.pose.angleRadians - state.pulleyStartAngleRadians);
  const restA = state.sideAStartMeters + fed;
  const restB = joint.lengthMeters - geometry.wrapMeters - restA;
  return [
    sideA === undefined ? undefined : { ...sideA, restMeters: restA },
    piece(pulley, geometry.tangentB, bodyB, pointB, restB),
  ];
}

function createJointState(joint: Joint, bodies: BodyLookup): JointState | undefined {
  if (joint.kind === "pin") {
    const body = bodies.get(joint.bodyId);
    if (body === undefined) {
      return undefined;
    }
    const offset = subtract(joint.anchorMeters, body.pose.positionMeters);
    return { kind: "pin", joint, localAnchorMeters: rotate(offset, -body.pose.angleRadians), impulse: { x: 0, y: 0 } };
  }
  if (!jointBodyIds(joint).every((id) => bodies.has(id))) {
    return undefined;
  }
  if (joint.kind === "spring") {
    return { kind: "spring", joint };
  }
  if (joint.kind === "rod") {
    return { kind: "rod", joint, pieceImpulses: [0], hitImpulses: [0], aimedImpulse: 0, tensionNewtons: 0 };
  }

  const pulleyAngle = joint.pulley === undefined ? 0 : bodies.get(joint.pulley.bodyId)?.pose.angleRadians ?? 0;
  const state: RopeState = { kind: "rope", joint, sideAStartMeters: 0, pulleyStartAngleRadians: pulleyAngle, pieceImpulses: [0, 0], hitImpulses: [0, 0], slackAtStart: [false, false], aimedImpulse: 0, tensionANewtons: 0, tensionBNewtons: 0 };
  const [sideA, sideB] = ropePieces(state, bodies);
  if (joint.pulley === undefined || sideA === undefined || sideB === undefined) {
    return state;
  }

  // With side A's rest at zero, side B's rest is the rope left after the wrap; any slack is shared.
  const slack = sideB.restMeters - sideA.lengthMeters - sideB.lengthMeters;
  return { ...state, sideAStartMeters: sideA.lengthMeters + slack / 2 };
}

// Joint states for a run, from the current poses; joints whose bodies are gone are dropped.
export function createJointStates(joints: readonly Joint[], bodies: readonly MutableBodyState[]): JointState[] {
  const lookup = new Map(bodies.map((body) => [body.id, body]));
  return joints.flatMap((joint) => createJointState(joint, lookup) ?? []);
}

export function jointBodyIds(joint: Joint): string[] {
  if (joint.kind === "pin") {
    return [joint.bodyId];
  }
  return [joint.bodyAId, joint.bodyBId, ...(joint.kind === "rope" && joint.pulley !== undefined ? [joint.pulley.bodyId] : [])];
}

// An edited, launched or removed body restarts its joints from the new poses.
export function restartJointsWith(states: readonly JointState[], bodies: readonly MutableBodyState[], bodyId: string): JointState[] {
  const lookup = new Map(bodies.map((body) => [body.id, body]));
  return states.flatMap((state) => (jointBodyIds(state.joint).includes(bodyId) ? createJointState(state.joint, lookup) ?? [] : [state]));
}

// The rows one substep solves, with geometry fixed at the start of the velocity solve.
export type JointRow =
  | { readonly kind: "pin"; readonly state: PinState; readonly body: MutableBodyState; readonly pointMeters: Vector2 }
  | { readonly kind: "length"; readonly state: RopeState | RodState; readonly pieces: (RopePiece | undefined)[]; readonly stretchSpeedsBefore: number[] };

function pinPoint(state: PinState, body: MutableBodyState): Vector2 {
  const arm = rotate(state.localAnchorMeters, body.pose.angleRadians);
  return { x: body.pose.positionMeters.x + arm.x, y: body.pose.positionMeters.y + arm.y };
}

// A slack piece drops out and forgets its impulse. In the middle of a substep a rope that began it taut still counts as
// taut (holdTaut), because the straight path its end takes cuts inside the circle it really follows.
function tautPieces(state: RopeState, bodies: BodyLookup, holdTaut = false): (RopePiece | undefined)[] {
  return ropePieces(state, bodies).map((candidate, index) => {
    if (candidate !== undefined && (candidate.lengthMeters >= candidate.restMeters - ROPE_SLACK_TOLERANCE_METERS || (holdTaut && state.slackAtStart[index] === false))) {
      return candidate;
    }
    state.pieceImpulses[index] = 0;
    return undefined;
  });
}

function stretchSpeedOf(piece: RopePiece): number {
  return speedAlong(impulseBodyOf(piece.body1, piece.point1), impulseBodyOf(piece.body2, piece.point2), piece.direction);
}

// Mark each rope piece that is slack now, before the substep moves anything.
export function noteSlackPieces(states: readonly JointState[], bodies: readonly MutableBodyState[]): void {
  if (states.length === 0) {
    return;
  }
  const lookup = new Map(bodies.map((body) => [body.id, body]));
  for (const state of states) {
    if (state.kind === "rope") {
      state.slackAtStart = [0, 1].map((index) => {
        const candidate = ropePieces(state, lookup)[index];
        return candidate === undefined || candidate.lengthMeters < candidate.restMeters - ROPE_SLACK_TOLERANCE_METERS;
      });
    }
  }
}

function jointRowsOf(states: readonly JointState[], bodies: BodyLookup, holdTaut = false): JointRow[] {
  return states.flatMap((state): JointRow[] => {
    if (state.kind === "pin") {
      const body = bodies.get(state.joint.bodyId);
      return body === undefined ? [] : [{ kind: "pin", state, body, pointMeters: pinPoint(state, body) }];
    }
    if (state.kind === "spring") {
      return [];
    }
    const pieces = state.kind === "rope" ? tautPieces(state, bodies, holdTaut) : ropePieces(state, bodies);
    return [{ kind: "length", state, pieces, stretchSpeedsBefore: pieces.map((rope) => (rope === undefined ? 0 : stretchSpeedOf(rope))) }];
  });
}

function pullPiece(rope: RopePiece, impulse: number): void {
  applyImpulseToBody(rope.body1, rope.point1, scale(rope.direction, impulse));
  applyImpulseToBody(rope.body2, rope.point2, scale(rope.direction, -impulse));
}

// Build the rows and give back last substep's impulses.
export function startJointRows(states: readonly JointState[], bodies: readonly MutableBodyState[]): JointRow[] {
  if (states.length === 0) {
    return [];
  }
  const rows = jointRowsOf(states, new Map(bodies.map((body) => [body.id, body])));
  for (const row of rows) {
    if (row.kind === "pin") {
      applyImpulseToBody(row.body, row.pointMeters, row.state.impulse);
    } else {
      row.pieces.forEach((rope, index) => {
        if (rope !== undefined) {
          pullPiece(rope, row.state.pieceImpulses[index] ?? 0);
        }
      });
    }
  }
  return rows;
}

// The joints a hit on these bodies reaches: those holding a hit body, then those holding the bodies they hold in
// turn (a pulley and its pin, a second ball on a rod). A hit is instantaneous, so they answer with one-off impulses
// that start from zero (a rope may only add pull); what they gave is kept in the real joints' hit impulses, which the
// tension reports once, and is never replayed as a warm start. Springs push by force and are left out.
export interface HitJoints {
  readonly rows: JointRow[];
  readonly finish: () => void;
}

export function jointsAroundHit(states: readonly JointState[], bodies: readonly MutableBodyState[], hitBodyIds: Iterable<string>): HitJoints {
  if (states.length === 0) {
    return { rows: [], finish: () => undefined };
  }

  const lookup = new Map(bodies.map((body) => [body.id, body]));
  const reached = new Set(hitBodyIds);
  const chosen: JointState[] = [];
  for (let grew = true; grew; ) {
    grew = false;
    for (const state of states) {
      const ids = jointBodyIds(state.joint);
      if (state.kind === "spring" || chosen.includes(state) || !ids.some((id) => reached.has(id))) {
        continue;
      }
      chosen.push(state);
      grew = true;
      for (const id of ids) {
        const held = lookup.get(id);
        if (held?.kind !== "dynamic") {
          continue;
        }
        reached.add(id);
        // A welded group is hit as a whole, so what holds any of its members answers too.
        for (const other of bodies) {
          if (held.weldGroup !== undefined && groupOfBody(other) === held.weldGroup) {
            reached.add(other.id);
          }
        }
      }
    }
  }
  const fresh = chosen.map((state): JointState => {
    const copy = copyJointState(state);
    if (copy.kind === "pin") {
      copy.impulse = { x: 0, y: 0 };
    } else if (copy.kind !== "spring") {
      copy.pieceImpulses = copy.pieceImpulses.map(() => 0);
    }
    return copy;
  });
  return {
    rows: jointRowsOf(fresh, lookup, true),
    finish: () =>
      chosen.forEach((state, index) => {
        const copy = fresh[index];
        if (state.kind !== "spring" && state.kind !== "pin" && copy !== undefined && copy.kind === state.kind) {
          state.hitImpulses = state.hitImpulses.map((total, piece) => total + ((copy as RopeState | RodState).pieceImpulses[piece] ?? 0));
        }
      }),
  };
}

// Energy the solve took from rope pieces that went from slack to taut in this substep: the pull times the
// average stretch speed it acted on. A rope already taut holds its length without net work, so it counts nothing.
export function ropeSnapLossJoules(rows: readonly JointRow[]): number {
  let lostJoules = 0;
  for (const row of rows) {
    if (row.kind !== "length" || row.state.kind !== "rope") {
      continue;
    }
    const { state } = row;
    row.pieces.forEach((rope, index) => {
      if (rope !== undefined && state.slackAtStart[index] === true) {
        lostJoules += (state.pieceImpulses[index] ?? 0) * 0.5 * ((row.stretchSpeedsBefore[index] ?? 0) + stretchSpeedOf(rope));
      }
    });
  }
  return lostJoules;
}

// Inverse of the 2×2 effective mass at a point: K = (1/m)·1 + (1/I)·[ry², −rx·ry; −rx·ry, rx²].
function solvePointMass(body: MutableBodyState, pointMeters: Vector2, target: Vector2): Vector2 {
  const side = impulseBodyOf(body, pointMeters);
  const { x: rx, y: ry } = side.offsetMeters;
  const k11 = side.inverseMassPerKilogram + ry * ry * side.inverseInertia;
  const k12 = -rx * ry * side.inverseInertia;
  const k22 = side.inverseMassPerKilogram + rx * rx * side.inverseInertia;
  const determinant = k11 * k22 - k12 * k12;
  if (determinant <= 0) {
    return { x: 0, y: 0 };
  }
  return { x: (k22 * target.x - k12 * target.y) / determinant, y: (k11 * target.y - k12 * target.x) / determinant };
}

// One pass: a pin stops its point moving; a taut rope stops stretching but never pushes; a rod stops both ways.
export function solveJointVelocities(rows: readonly JointRow[]): void {
  for (const row of rows) {
    if (row.kind === "pin") {
      const pointVelocity = contactPointVelocity(impulseBodyOf(row.body, row.pointMeters));
      const change = solvePointMass(row.body, row.pointMeters, scale(pointVelocity, -1));
      row.state.impulse = { x: row.state.impulse.x + change.x, y: row.state.impulse.y + change.y };
      applyImpulseToBody(row.body, row.pointMeters, change);
      continue;
    }
    row.pieces.forEach((rope, index) => {
      if (rope === undefined) {
        return;
      }
      const one = impulseBodyOf(rope.body1, rope.point1);
      const two = impulseBodyOf(rope.body2, rope.point2);
      const stretchSpeed = speedAlong(one, two, rope.direction);
      const previous = row.state.pieceImpulses[index] ?? 0;
      const total = Math.max(previous + stretchSpeed / denominatorAlong(one, two, rope.direction), row.state.kind === "rope" ? 0 : -Infinity);
      row.state.pieceImpulses[index] = total;
      pullPiece(rope, total - previous);
    });
  }
}

// One pass: move pinned points back onto their anchors, and stretched ropes and stretched or squeezed rods back to length.
export function solveJointPositions(states: readonly JointState[], lookup: BodyLookup): void {
  for (const state of states) {
    if (state.kind === "pin") {
      const body = lookup.get(state.joint.bodyId);
      if (body !== undefined) {
        const point = pinPoint(state, body);
        moveBody(body, point, solvePointMass(body, point, subtract(state.joint.anchorMeters, point)));
      }
      continue;
    }
    if (state.kind === "spring") {
      continue;
    }
    for (const rope of ropePieces(state, lookup)) {
      const stretch = rope === undefined ? 0 : rope.lengthMeters - rope.restMeters;
      if (rope === undefined || (state.kind === "rope" && stretch <= 0)) {
        continue;
      }
      const size = stretch / denominatorAlong(impulseBodyOf(rope.body1, rope.point1), impulseBodyOf(rope.body2, rope.point2), rope.direction);
      moveBody(rope.body1, rope.point1, scale(rope.direction, size));
      moveBody(rope.body2, rope.point2, scale(rope.direction, -size));
    }
  }
}

// The largest Σ/m at one end of a spring plus Σ/m at the other, over every spring on each end.
// With stiffness it bounds the fastest vibration, ω²; with damping, the fastest decay rate.
export function maximumSpringRate(springs: readonly SpringJoint[], bodies: readonly MutableBodyState[], strength: (spring: SpringJoint) => number): number {
  const ratePerBody = new Map<string, number>();
  for (const body of bodies) {
    const inverseMass = body.kind === "dynamic" ? 1 / body.massKilograms : 0;
    const total = springs.reduce((sum, spring) => sum + (spring.bodyAId === body.id || spring.bodyBId === body.id ? strength(spring) : 0), 0);
    ratePerBody.set(body.id, total * inverseMass);
  }
  return Math.max(0, ...springs.map((spring) => (ratePerBody.get(spring.bodyAId) ?? 0) + (ratePerBody.get(spring.bodyBId) ?? 0)));
}

// The most a spring may turn in one substep and stay accurate to about 0.5% (the period error is about (ω·h)²/24).
export const MAXIMUM_SPRING_PHASE_PER_SUBSTEP = Math.sqrt(24 * 0.005);

// How much of their stiffness the springs keep when even the finest substep is too long for them: 1 if none is lowered.
export function springStiffnessScale(springs: readonly SpringJoint[], bodies: readonly MutableBodyState[], substepSeconds: number): number {
  const phase = Math.sqrt(maximumSpringRate(springs, bodies, (spring) => spring.stiffnessNewtonsPerMeter)) * substepSeconds;
  return phase > MAXIMUM_SPRING_PHASE_PER_SUBSTEP ? (MAXIMUM_SPRING_PHASE_PER_SUBSTEP / phase) ** 2 : 1;
}

// Push both ends for part of a substep. Before the drift damping comes first, after it last, so the two halves mirror each other.
// Gives back the energy the damping took.
export function applySprings(springs: readonly SpringJoint[], bodies: readonly MutableBodyState[], seconds: number, beforeDrift: boolean, stiffnessScale: number): number {
  if (springs.length === 0) {
    return 0;
  }
  const lookup = new Map(bodies.map((body) => [body.id, body]));
  const lines = springs.flatMap((spring) => {
    const bodyA = lookup.get(spring.bodyAId);
    const bodyB = lookup.get(spring.bodyBId);
    const line = bodyA === undefined || bodyB === undefined ? undefined : piece(bodyA, bodyA.pose.positionMeters, bodyB, bodyB.pose.positionMeters, spring.restLengthMeters);
    return line === undefined ? [] : [{ spring, line }];
  });
  // J = k(d − L0)·t
  const pull = () => lines.forEach(({ spring, line }) => pullPiece(line, stiffnessScale * spring.stiffnessNewtonsPerMeter * (line.lengthMeters - line.restMeters) * seconds));

  if (!beforeDrift) {
    pull();
    lines.reverse();
  }
  let lostJoules = 0;
  for (const { spring, line } of lines) {
    const one = impulseBodyOf(line.body1, line.point1);
    const two = impulseBodyOf(line.body2, line.point2);
    const inverseMass = denominatorAlong(one, two, line.direction);
    // Exact for damping alone: the stretch speed shrinks by e^(−c·t·(1/mA + 1/mB)).
    const lostShare = -Math.expm1(-spring.dampingNewtonSecondsPerMeter * seconds * inverseMass);
    const stretchSpeed = speedAlong(one, two, line.direction);
    const impulse = stretchSpeed * lostShare / inverseMass;
    pullPiece(line, impulse);
    // The push times the average stretch speed it acted on: speed goes from s to s(1 − lostShare).
    lostJoules += impulse * stretchSpeed * (1 - lostShare / 2);
  }
  if (beforeDrift) {
    pull();
  }
  return lostJoules;
}

// Give each rod and taut rope, before the drift, the impulse that keeps its length through the drift (RATTLE). Pulling
// the ends back only afterwards would cut the corner of a swing each substep and lose energy. Ropes over a pulley are
// left to the solve after the drift. endPositions: where free flight ends.
export function aimLengths(states: readonly (RopeState | RodState)[], bodies: readonly MutableBodyState[], endPositions: Map<string, Vector2>, seconds: number): void {
  const lookup = new Map(bodies.map((body) => [body.id, body]));
  const lines = states.flatMap((state) => {
    const [line] = state.kind === "rope" ? tautPieces(state, lookup) : ropePieces(state, lookup);
    if (line === undefined) {
      return [];
    }
    const one = impulseBodyOf(line.body1, line.point1);
    const two = impulseBodyOf(line.body2, line.point2);
    // A pull on a welded member moves and turns its whole group, so every member's end moves with it.
    const mates = bodies.filter((body) => body.kind === "dynamic" && body.weldGroup !== undefined && (body.weldGroup === groupOfBody(line.body1) || body.weldGroup === groupOfBody(line.body2)));
    return [{ state, line, mates, inverse1: one.inverseMassPerKilogram, inverse2: two.inverseMassPerKilogram, denominator: denominatorAlong(one, two, line.direction), targetMeters: state.kind === "rope" ? Math.max(line.lengthMeters, line.restMeters) : line.lengthMeters, total: 0 }];
  });

  for (let pass = 0; pass < VELOCITY_ITERATIONS; pass += 1) {
    for (const row of lines) {
      const { state, line, mates } = row;
      const end1 = endPositions.get(line.body1.id) ?? line.point1;
      const end2 = endPositions.get(line.body2.id) ?? line.point2;
      const offset = subtract(end2, end1);
      const endLength = Math.hypot(offset.x, offset.y);
      const along = endLength === 0 ? 0 : (offset.x * line.direction.x + offset.y * line.direction.y) / endLength;
      // Turned too far in one substep for this pull to help; the solve after the drift handles it.
      if (along < 0.5) {
        continue;
      }
      const wanted = row.total + (endLength - row.targetMeters) / (seconds * along * row.denominator);
      const total = state.kind === "rope" ? Math.max(wanted, 0) : wanted;
      const impulse = total - row.total;
      row.total = total;
      const before = mates.map((mate) => mate.velocity.linearMetersPerSecond);
      pullPiece(line, impulse);
      mates.forEach((mate, index) => {
        const from = endPositions.get(mate.id) ?? mate.pose.positionMeters;
        const [was, now] = [before[index] ?? { x: 0, y: 0 }, mate.velocity.linearMetersPerSecond];
        endPositions.set(mate.id, { x: from.x + (now.x - was.x) * seconds, y: from.y + (now.y - was.y) * seconds });
      });
      if (!mates.includes(line.body1)) {
        const move1 = scale(line.direction, impulse * row.inverse1 * seconds);
        endPositions.set(line.body1.id, { x: end1.x + move1.x, y: end1.y + move1.y });
      }
      if (!mates.includes(line.body2)) {
        const move2 = scale(line.direction, -impulse * row.inverse2 * seconds);
        endPositions.set(line.body2.id, { x: end2.x + move2.x, y: end2.y + move2.y });
      }
    }
  }
  for (const { state, total } of lines) {
    state.aimedImpulse = total;
  }
}

// Tension = impulse ÷ substep time; without a pulley both ends feel the same pull.
export function recordTensions(states: readonly JointState[], substepSeconds: number): void {
  for (const state of states) {
    if (state.kind !== "rope" && state.kind !== "rod") {
      continue;
    }
    const [sideA = 0, sideB = 0] = state.pieceImpulses;
    const [hitA = 0, hitB = 0] = state.hitImpulses;
    const tension = (state.aimedImpulse + sideA + hitA) / substepSeconds;
    state.aimedImpulse = 0;
    state.hitImpulses = state.hitImpulses.map(() => 0);
    if (state.kind === "rod") {
      state.tensionNewtons = tension;
      continue;
    }
    state.tensionANewtons = tension;
    state.tensionBNewtons = state.joint.pulley === undefined ? tension : (sideB + hitB) / substepSeconds;
  }
}

export function observeRods(states: readonly JointState[]): RodObservation[] {
  return states
    .flatMap((state) => (state.kind === "rod" ? [{ rodId: state.joint.id, tensionNewtons: state.tensionNewtons }] : []))
    .sort((left, right) => left.rodId.localeCompare(right.rodId));
}

export function observeRopes(states: readonly JointState[]): RopeObservation[] {
  return states
    .flatMap((state) => (state.kind === "rope" ? [{ ropeId: state.joint.id, tensionANewtons: state.tensionANewtons, tensionBNewtons: state.tensionBNewtons }] : []))
    .sort((left, right) => left.ropeId.localeCompare(right.ropeId));
}
