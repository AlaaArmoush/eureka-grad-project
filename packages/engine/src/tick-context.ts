// What one tick carries around while it runs: the settings it was started with, the running totals and records
// it builds up (events, contacts, losses, welds, joints), and small helpers for reading a body the same way
// everywhere. It exists so stepping, targets, hits and contact-solve can share one context without importing
// each other.
import type { ContactObservation, FieldRegion, SnapshotEvent, TargetTrigger, SinusoidalForceDefinition, Velocity, Vector2, WeldObservation } from "@eureka/contracts";
import type { MutableBodyState, MutableDynamicBody, MutableStaticBody } from "./body-state.js";
import { linkJoints, withGroupViews, type JointState, type LinkedJoint, type WeldCluster } from "./constraints.js";
import { type MovingCircleState, type PlacedSurface, type StaticContactCandidate } from "./geometry.js";
import type { Neighbours } from "./neighbours.js";
import type { FieldForce } from "./field-pushes.js";
import type { AimedPush } from "./solver.js";
import { type ForceInteraction, type RegionPush, type SmoothMotionStepResult } from "./mechanics.js";

export const EVENT_TIME_TOLERANCE_SECONDS = 1e-12;

export interface StepSettings {
  readonly fixedTimeStepSeconds: number;
  readonly substepCount: number;
  readonly atSubstepLimit: boolean; // the tick already runs at the most substeps it may be split into
  readonly gravityMetersPerSecondSquared: Vector2;
  readonly linearDragKilogramsPerSecond: number;
  readonly movingBodiesCollide: boolean; // D56
  readonly targets: readonly TargetTrigger[];
  readonly restitutionSpeedThresholdMetersPerSecond: number;
  readonly sinusoidalForces: readonly SinusoidalForceDefinition[]; // scheduled pushes
  readonly regions: readonly FieldRegion[];
}

// The pushes one contact gave in the last substep.
export interface SavedPush {
  readonly bodyAId: string;
  readonly bodyBId: string;
  readonly feature: string;
  normalImpulse: number;
  tangentImpulse: number;
}

// Contacts keep nearly the same order from one substep to the next, so a search starts just after the last one found.
export interface PushList {
  readonly pushes: readonly SavedPush[];
  next: number;
}

export function findPush(list: PushList, bodyAId: string, bodyBId: string, feature: string): SavedPush | undefined {
  const { pushes } = list;
  for (let step = 0; step < pushes.length; step += 1) {
    const place = (list.next + step) % pushes.length;
    const push = pushes[place]!;
    if (push.bodyBId === bodyBId && push.bodyAId === bodyAId && push.feature === feature) {
      list.next = place + 1;
      return push;
    }
  }
  return undefined;
}

export interface TickContext {
  readonly tick: number;
  readonly settings: StepSettings;
  readonly uniformPull: number; // m/s², the size of the scene's uniform gravity
  internalTimeStepSeconds: number; // the length of the step being run, shorter than the substep while a fast box is followed
  readonly staticSurfaces: readonly MutableStaticBody[];
  readonly placedSurfaces: readonly PlacedSurface[]; // one per static surface
  readonly tickEvents: SnapshotEvent[];
  readonly tickContacts: ContactObservation[];
  readonly interactions: readonly ForceInteraction[];
  userInteractionWorkJoules: number;
  warmStarts: PushList; // saved last substep
  nextWarmStarts: PushList & { readonly pushes: SavedPush[] }; // saved this substep
  restitutionLossJoules: number;
  frictionLossJoules: number;
  readonly weldClusters: WeldCluster[];
  readonly tickWelds: WeldObservation[];
  weldLossJoules: number;
  sinusoidalForceWorkJoules: number; // running work total by scheduled pushes
  dragLossJoules: number;
  springDampingLossJoules: number;
  hitPlaces: number; // how many bodies have a hitPlace so far
  springStiffnessScale: number; // below 1 when a spring is stiffer than this substep can follow
  ropeLossJoules: number;
  joints: readonly JointState[]; // the joints with awake bodies
  links: readonly LinkedJoint[]; // the same joints with their bodies among jointBodies
  jointedIds: ReadonlySet<string>; // the bodies those joints hold
  neighbours: Neighbours; // among sortedBodies
  bodies: readonly MutableBodyState[]; // the bodies awake now; sleepers are left out
  dynamicBodies: readonly MutableDynamicBody[]; // the moving ones of them
  sortedBodies: readonly MutableBodyState[]; // the same bodies, sorted by name
  jointBodies: readonly MutableBodyState[]; // the same bodies, welded members seen as their group (see refreshGroupViews)
  readonly points: readonly MutableDynamicBody[]; // moved by points.ts; no other list here holds them
  readonly ordinaryBodies: readonly MutableBodyState[]; // every body that is not a point, sleepers included
  readonly fieldSources: readonly MutableBodyState[]; // the charged bodies and planets, points included
  fieldForces: ReadonlyMap<string, FieldForce>; // on ordinary bodies when this substep began, by ID
  fieldAccelerations: Map<string, Vector2>; // the same for each body or welded group as it moves, beside uniform gravity
  pressedPairs: ReadonlyMap<string, ReadonlyMap<string, AimedPush>>; // the pushes aimPressedPairs gave, by pair and touching point
  pressedPulls: Map<string, Vector2>; // the part of fieldAccelerations that aimPressedPairs took over
  fastestFieldRate: number; // rad/s, of the quickest pair
  electricPulls: Map<string, number>; // m/s², how hard electric regions push each body or welded group in this substep
  fastestTurnRate: number; // rad/s, of the quickest turn in a magnetic region
  readonly regionForces: Map<string, { readonly force: Vector2; readonly fromMeters: Vector2 }>; // electric, by ID, and where the body was when it began
  fieldWorkJoules: number; // running work total of electric regions
  readonly pulledBodyIds: Set<string>; // bodies a charge, planet or region acted on in this tick, which must not sleep
  readonly pointReactions: Map<string, Vector2>; // impulse (N·s) the points gave each moving ordinary body in this substep, by ID
  supportedBoxIds: ReadonlySet<string>; // boxes at rest on something this substep
}

// Read the bodies again for joints and pushes after the welded groups changed.
export function refreshGroupViews(context: TickContext): void {
  context.jointBodies = withGroupViews(context.bodies, context.weldClusters);
  context.links = linkJoints(context.joints, context.jointBodies);
  context.jointedIds = new Set(context.links.flatMap(({ bodyIds }) => bodyIds));
}

export interface SelectedStaticContact {
  readonly candidate: StaticContactCandidate;
  readonly surface: MutableStaticBody;
  readonly place: number; // of the surface among the fixed ones
}

export interface MotionSegment {
  readonly segmentDurationSeconds: number;
  readonly segmentStartTimeSeconds: number;
  readonly positionAtTime: (timeSeconds: number) => Vector2;
  readonly maximumSpeedMetersPerSecond: number;
}

export function circleRadiusMeters(body: MutableBodyState): number {
  if (body.shape.kind !== "circle")
    throw new Error(
      "Internal error: a moving box reached circle-only contact code.",
    );
  return body.shape.radiusMeters;
}

// Give contact geometry only the circle fields it needs.
export function movingCircleState(body: MutableBodyState): MovingCircleState {
  return {
    id: body.id,
    radiusMeters: circleRadiusMeters(body),
    positionMeters: body.pose.positionMeters,
  };
}

// Uniform gravity and the pull of charges and planets on a body or welded group, as one acceleration for this substep.
export function gravityOn(body: MutableBodyState, context: TickContext): Vector2 {
  const uniform = context.settings.gravityMetersPerSecondSquared;
  const pull = context.fieldAccelerations.get(body.id);
  if (pull === undefined) {
    return uniform;
  }
  const given = context.pressedPulls.get(body.id);
  return { x: uniform.x + pull.x - (given?.x ?? 0), y: uniform.y + pull.y - (given?.y ?? 0) };
}

// The most that charges and planets can bring one or two bodies together by (m/s²), a hair wide so that a pair they press
// together never counts as hitting.
export function fieldPullOn(context: TickContext, body: MutableBodyState, other?: MutableBodyState): number {
  if (context.fieldAccelerations.size === 0) {
    return 0;
  }
  const pull = context.fieldAccelerations.get(body.id);
  return (pull === undefined ? 0 : Math.hypot(pull.x, pull.y) * (1 + 1e-6)) + (other === undefined ? 0 : fieldPullOn(context, other));
}

// The most that electric regions can do the same. A magnetic force only turns, so it counts in none of these.
export function electricPullOn(context: TickContext, body: MutableBodyState, other?: MutableBodyState): number {
  if (context.electricPulls.size === 0) {
    return 0;
  }
  return (context.electricPulls.get(body.id) ?? 0) * (1 + 1e-6) + (other === undefined ? 0 : electricPullOn(context, other));
}

// All of it, with uniform gravity.
export function pullOn(context: TickContext, body: MutableBodyState, other?: MutableBodyState): number {
  return context.uniformPull + fieldPullOn(context, body, other) + electricPullOn(context, body, other);
}

// Below this speed a touch is a body settling on its support, not a hit: what the pull on it adds in this time, or what
// the contact tolerance hides.
export function restingSpeed(toleranceMeters: number, pullMetersPerSecondSquared: number, seconds: number): number {
  return Math.max(toleranceMeters / seconds, pullMetersPerSecondSquared * seconds);
}

// A wall never moves, so its velocity in a contact record is always zero.
export const STILL_VELOCITY: Velocity = {
  linearMetersPerSecond: { x: 0, y: 0 },
  angularRadiansPerSecond: 0,
};

// A copy of a moving body's velocity right now (a copy, so later changes don't alter the record).
export function copyVelocity(body: MutableDynamicBody): Velocity {
  return {
    linearMetersPerSecond: { ...body.velocity.linearMetersPerSecond },
    angularRadiansPerSecond: body.velocity.angularRadiansPerSecond,
  };
}

// The velocity to write in a record: moving bodies copy theirs, walls are still.
export function recordedVelocity(body: MutableBodyState): Velocity {
  return body.kind === "dynamic" ? copyVelocity(body) : STILL_VELOCITY;
}

// One readable, unique ID per contact record in a tick.
export function contactId(
  tickNumber: number,
  index: number,
  bodyAId: string,
  bodyBId: string,
): string {
  return `contact:${tickNumber}:${index}:${bodyAId}:${bodyBId}`;
}

// Return the two names in alphabetical order, so A is always the one that sorts first
export function orderedPair(firstId: string, secondId: string): string[] {
  if (
    firstId.localeCompare(secondId) <= 0
  ) // negative means firstId before secondId
  {
    return [firstId, secondId];
  } else {
    return [secondId, firstId];
  }
}

export function bodyPairKey(firstId: string, secondId: string): string {
  return JSON.stringify(orderedPair(firstId, secondId));
}

// The user forces that push one body during this substep, collected once.
export interface BodyForces {
  readonly interactions: readonly ForceInteraction[];
  // A box at rest on something takes its gravity after the drift, so the contact answers before it moves; a held body takes none.
  readonly gravityAfterDrift: boolean;
  readonly gravityMetersPerSecondSquared: Vector2; // see gravityOn
  readonly gravityPull: number; // its size
  readonly region: RegionPush | undefined; // read halfway through the time left
  readonly maximumInteractionAcceleration: number;
  readonly interactionDampingRate: number;
}

// How one body would move over the remaining time if nothing hit it.
export interface BodyMotionPlan {
  //WHERE it ends up (and its speed there) at the END of the remaining time
  // (undefined when gravity alone moves it: then the path is one formula, worked out where it is needed)
  readonly fullMotion: SmoothMotionStepResult | undefined;
  readonly positionAtTime: (timeSeconds: number) => Vector2;
  maximumSpeedMetersPerSecond: number;
  // Set when only gravity moves the body, so x(t) = x + (v + a·t/2)·t exactly.
  readonly constantAcceleration: Vector2 | undefined;
}
