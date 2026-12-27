// Supplies commands and portable renderer snapshots.
import type { OpticalElement, SceneText,
  Body,
  BoxShape,
  CircleShape,
  CommandPayload,
  ContactObservation,
  DynamicCircleBody,
  Joint,
  Material,
  Pose,
  Replay,
  ReplayCommand,
  RestartState,
  SceneDefinition,
  Snapshot,
  TargetEnteredEvent,
  TrackShape,
  Vector2,
  Velocity,
} from "@eureka/contracts";
// Supplies the headless engine boundary and typed results.
import {
  validateScene,
  type AdvanceReceipt,
  type Engine,
  type EngineResult,
  type EngineStatus,
} from "@eureka/engine";

import { closingSpeed, type RecordedCollision } from "./collision-readings.js";
import { fieldForces, type HandPull, type LabSnapshot } from "./free-body.js";
import { createSwingRecorder, type SwingRecord, type SwingRecorderState } from "./oscillation-readings.js";

// Supplies the pure scene changes
import {
  placeEntityInScene,
  pasteEntitiesInScene,
  transformEntityInScene,
  placementProblem,
  jointBodyIds,
  type CopiedGroup,
  type EntityTransform,
  type MoveEntityRequest,
  type PlacementRequest,
  type SceneDraftChange,
  type SceneGroupChange,
  type MovingBoxPlacementProperties,
  type ProjectilePlacementProperties,
  type RampPlacementProperties,
  type TrackProperties,
  type TrackReshape,
  type TargetPlacementProperties,
  type SpringProperties,
  type DriveProperties,
  updateDriveInScene,
  updateSpringInScene,
  updateRodLengthInScene,
  updateRopeLengthInScene,
  ropeLengthMeters,
  updateProjectileInScene,
  updateMovingBoxInScene,
  liftedOut,
  updateStaticBodyInScene,
  reshapeObjectInScene,
  reshapeTrackInScene,
  updateTrackInScene,
  updateTargetInScene,
  moveEntitiesInScene,
  deleteEntitiesFromScene,
  updateEnvironmentInScene,
  setBodyColorInScene
} from "./authoring.js";
import { editOpticInScene, fitOptics, isOpticKind, lightStep, setMirroredInScene, stepLight, withoutLostTargets, type LightStep } from "./optic-objects.js";
import { editFieldObject, holds, isFreeBall, isPlanet, sceneObjects, type EditorObject, type FieldEdit } from "./field-objects.js";
import { liftRiders } from "./lifting.js";
import { editTextInScene, typedText } from "./text-objects.js";
import { namedThings, renameInScene, typedName, withName } from "./names.js";
import { PULL_NEEDS_RUN } from "./lab-messages.js";
import { isSeen, runSceneOf, sizeInView, sizeOfFixed, sizesIn, sortBySize, type LabSize, type SizeOf, type ViewFrame } from "./sizes.js";
import type { CameraRequest } from "./store.js";
import { isTooLong, MOST_TICK_SPLITS, outgrowsTick, sceneTime, withFittingTick } from "./timescale.js";

// Upper bound on listed events and hits per run, so a long run with many bounces cannot grow the lists forever.
export const RUN_EVENT_LIMIT = 500;

const CONTINUING_CONTACT_GAP_TICKS = 6;

// The pull is a spring scaled by mass (k = m·ω², c = 2·m·ω), so every ball settles in about half a second.
const PULL_ANGULAR_FREQUENCY_RADIANS_PER_TICK = 1 / 6;
// Largest pull per kilogram, about ten times g.
const PULL_MAXIMUM_ACCELERATION_METERS_PER_SECOND_SQUARED = 100;
const POINTER_PULL_INTERACTION_ID = "pointer-pull";
// How many setup edits Undo can go back.
const HISTORY_LIMIT = 100;

// A restart state is kept at tick 0 and every 10 ticks for the last 3600 ticks of the run, so a seek replays at most 10 ticks. Longer
// spacing (a multiple of 10) keeps the restart states of a big scene within this many characters of their JSON.
const CHECKPOINT_TICKS = 10;
const CHECKPOINT_WINDOW_TICKS = 3600;
const CHECKPOINT_BUDGET_CHARACTERS = 16_000_000;
// Going forward, a restart state this many ticks ahead is worth restoring; closer than that, advancing is cheaper.
const FORWARD_JUMP_TICKS = 8;
// A long rewind replays in slices this long, so the page stays responsive.
const SEEK_SLICE_MILLISECONDS = 12;

// A tick on screen for longer than this is drawn in between. Few screens refresh in step with the ticks (75 Hz against 60 ticks a
// second shows every fourth tick twice), so only ticks shorter than any screen's refresh go without.
const LONGEST_UNDRAWN_TICK_SECONDS = 1 / 250;
// Pausing a run whose ticks are at most this long on screen lands on the tick itself, so every reading is one the engine worked out.
const LONGEST_FINISHED_TICK_SECONDS = 1 / 60;

// How long the slow message stays after the lab last fell behind.
const SLOW_NOTICE_MILLISECONDS = 1000;
// The lab has fallen behind once it has lost this much time; a run at 95% of real time or better makes up for what it loses.
const NOTICED_LOSS_SECONDS = 0.1;
const FORGIVEN_LOSS_SHARE = 0.05;

// The last contact of two bodies, and whether a hit is listed for the time they have been touching.
interface Touch {
  readonly timeSeconds: number;
  readonly isListed: boolean;
}

// A restart state with what the controller recorded up to the same tick.
interface Checkpoint {
  readonly state: RestartState;
  readonly events: TargetEnteredEvent[];
  readonly collisions: RecordedCollision[];
  readonly touches: Map<string, Touch>;
  readonly swings: SwingRecorderState;
  readonly spins: ReadonlyMap<string, number>;
  readonly spinRates: ReadonlyMap<string, number> | undefined;
  readonly handPull: HandPull | undefined;
}

// The run of a size out of view: where it stopped, its timeline, and what it held.
interface WaitingRun {
  readonly stopped: Checkpoint;
  readonly checkpoints: Map<number, Checkpoint>;
  readonly commands: ReplayCommand[];
  readonly commandCursor: number;
  readonly lastTick: number;
  readonly checkpointSpacing: number;
  readonly scene: SceneDefinition;
  readonly queuedForTick: number | null;
}

// Where the timeline stands; seek is set while a rewind or fast-forward is still replaying.
export interface TimelineState {
  readonly tick: number;
  readonly lastTick: number;
  // Where the picture stands, in ticks; between two while slow playback draws its way to the next.
  readonly position: number;
  readonly seek: { readonly fromTick: number; readonly toTick: number } | null;
}

// Fixed when a pull starts; moving the pointer only changes the target.
interface PullSettings {
  readonly bodyId: string;
  readonly localAnchorMeters: Vector2;
  readonly stiffnessNewtonsPerMeter: number;
  readonly dampingKilogramsPerSecond: number;
  readonly maximumForceNewtons: number;
}

// Expose playback information without exposing the mutable clock accumulator.
export interface PlaybackState {
  readonly playing: boolean;
  readonly unableToMaintainRealTimeSpeed: boolean;
  // The clock stands still because the timescale is far too long for what is running.
  readonly waiting: boolean;
  readonly droppedWallTimeSeconds: number;
  // Whether Undo and Redo would do something now.
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

// Describe browser scheduling and visibility without requiring a real browser in tests.
export interface PlaybackBrowser {
  // The callback gets the time of the frame it belongs to.
  requestFrame(callback: (timeMilliseconds: number) => void): number;
  cancelFrame(handle: number): void;
  isHidden(): boolean;
  subscribeVisibilityChange(listener: () => void): () => void;
  onFrameResult(result: EngineStatus): void;
}

// What the editor shows of the world. Never sent per frame: only after an accepted edit, an applied boundary or Reset.
export interface LabSceneView {
  // Authoritative world: the start at tick 0, the run's world after that.
  readonly scene: SceneDefinition;
  // What Reset restores.
  readonly start: SceneDefinition;
  // The world once this pause's queued edits apply, or null when nothing is queued.
  readonly preview: SceneDefinition | null;
  readonly queuedForTick: number | null;
  readonly startEdited: boolean;
  // The size whose clock the timeline shows, all sizes the scene has, and the size of each moving body.
  readonly size: LabSize;
  readonly sizes: readonly LabSize[];
  readonly sizeOf: SizeOf;
  // What that size's run contains; the whole scene when it has one size.
  readonly running: SceneDefinition;
}

// Mid-run only: launch the body from where it is with the new velocity, or turn it to the new angle. Without them it goes on as it was,
// and the edit also reaches a playing run.
export interface MotionEdit {
  readonly relaunch?: boolean;
  readonly turn?: boolean;
}

// What a drag on the canvas changes of a moving body.
export interface MotionChange {
  readonly massKilograms?: number;
  readonly velocityMetersPerSecond?: Vector2;
}

export interface LabController {
  // Pull a ball toward the pointer with a spring while the run plays.
  startPull(bodyId: string, localAnchorMeters: Vector2, targetPositionMeters: Vector2): EngineStatus;
  movePull(targetPositionMeters: Vector2): EngineStatus;
  endPull(): EngineStatus;
  play(): EngineStatus;
  pause(): void;
  advanceFrame(): EngineStatus;
  getPlaybackState(): PlaybackState;

  stepOnce(): EngineResult<AdvanceReceipt>;
  // Pause and go to a tick the run has reached; a long rewind replays in slices.
  seek(tick: number): EngineStatus;
  // The scrubbing has stopped: bring the panels up to the tick shown (until then only the canvas and the timeline follow).
  settleSeek(): void;
  // The camera has come to rest: run the size it shows and let the others wait where they are.
  followView(wanted?: LabSize): void;
  // The run so far as a replay record; null when there is none.
  currentRun(): Replay | null;
  copySnapshot(): EngineResult<Snapshot>;

  reset(): EngineStatus;
  // Preserve the view only when the host is replacing the authored scene.
  dispose(options?: { readonly preserveView?: boolean }): EngineStatus;

  copyScene(): SceneDefinition;
  // An explicit change of the start, such as a challenge value: ends the current run first.
  setStartingScene(scene: SceneDefinition): EngineResult<SceneDefinition>;
  updateEnvironment(environment: SceneDefinition["environment"]): EngineResult<SceneDefinition>;

  placeEntity(request: PlacementRequest): EngineResult<SceneDraftChange>;
  // Add copies of one or more objects with their centre at positionMeters, each with a new ID, as one edit.
  pasteEntities(copies: CopiedGroup, positionMeters: Vector2): EngineResult<SceneGroupChange>;
  // Rotate a body a quarter turn, level it, or mirror it left-right.
  transformEntity(entityId: string, transform: EntityTransform): EngineResult<SceneDraftChange>;
  updateProjectileProperties(
    projectileId: string,
    properties: ProjectilePlacementProperties,
    options?: MotionEdit,
  ): EngineResult<SceneDraftChange>;
  updateMovingBoxProperties(boxId: string, properties: MovingBoxPlacementProperties, options?: MotionEdit): EngineResult<SceneDraftChange>;
  // A new mass reaches a playing run; a new velocity pauses it and launches the body from where it is.
  editMotion(bodyId: string, change: MotionChange): EngineStatus;
  // The setup edits made while they are gathered are one Undo step.
  gatherEdits(gathering: boolean): void;
  updateStaticBodyProperties(
    bodyId: string,
    properties: RampPlacementProperties,
  ): EngineResult<SceneDraftChange>;

  updateTrackProperties(trackId: string, properties: TrackProperties): EngineResult<SceneDraftChange>;
  reshapeTrack(trackId: string, change: TrackReshape): EngineResult<SceneDraftChange>;
  // An object as its grips on the canvas left it: its size, place and angle as one edit. Only an optical element's reaches a playing run.
  reshapeObject(object: EditorObject): EngineResult<SceneDraftChange>;
  updateTargetProperties(
    targetId: string,
    properties: TargetPlacementProperties,
  ): EngineResult<SceneDraftChange>;
  // Null removes the drive.
  updateDrive(bodyId: string, properties: DriveProperties | null): EngineResult<SceneDraftChange>;
  updateSpringProperties(springId: string, properties: SpringProperties): EngineResult<SceneDraftChange>;
  // A new rod length moves its second body; a rope can only be as long as the way between its ends, or longer.
  updateJointLength(jointId: string, lengthMeters: number): EngineResult<SceneDraftChange>;
  // Display colour only: at the start it is an undoable setup edit; during a run it also applies while playing and sends no engine command.
  // The edits only charges, particles, planets and field regions have. Except for a point's launch and holding a ball, they also reach a playing run.
  editField(objectId: string, edit: FieldEdit, options?: MotionEdit): EngineResult<SceneDraftChange>;
  // An optical element's new values, and a ball's or box's mirror surface. Both also reach a playing run.
  editOptic(element: OpticalElement): EngineResult<SceneDraftChange>;
  setMirrored(bodyId: string, mirrored: boolean): EngineResult<SceneDraftChange>;
  // A text's new words and looks, which also change in a playing run.
  editText(line: SceneText): EngineResult<SceneDraftChange>;
  setBodyColor(bodyId: string, color: string | undefined): EngineResult<SceneDraftChange>;
  // Any object's name, at any time and as one Undo step; an empty text brings back the default one. The run is not touched.
  rename(entityId: string, text: string): EngineStatus;
  // Several objects move, or are deleted, as one edit and one Undo step.
  moveEntitiesWhilePaused(moves: readonly MoveEntityRequest[]): EngineResult<SceneGroupChange>;
  deleteEntities(entityIds: readonly string[]): EngineResult<SceneGroupChange>;
  // Step the starting scene back or forward through its tick-0 edits. During a run, undo takes away what was added last and redo puts it back.
  undo(): EngineResult<SceneDefinition>;
  redo(): EngineResult<SceneDefinition>;
}

export type SnapshotConsumer = (snapshot: Snapshot) => void;

// Group the run's owners and optional timing dependencies for one controller.
export interface LabControllerOptions {
  readonly engine: Engine;
  readonly initialScene: SceneDefinition;
  readonly consumeSnapshot: SnapshotConsumer;
  // The picture between two ticks, or back at the real one; not a new tick.
  readonly consumeBetween?: SnapshotConsumer | undefined;
  readonly consumeReadout?: SnapshotConsumer | undefined;
  readonly consumeTick?: SnapshotConsumer | undefined;
  readonly consumeScene?: ((view: LabSceneView, snapshot: Snapshot) => void) | undefined;
  readonly consumeRunEvents?: ((events: readonly TargetEnteredEvent[]) => void) | undefined;
  readonly consumeRunCollisions?: ((collisions: readonly RecordedCollision[]) => void) | undefined;
  // Each oscillating body's swing so far, sent with every readout.
  readonly consumeSwings?: ((swings: ReadonlyMap<string, SwingRecord>) => void) | undefined;
  // The timeline's position, sent with every readout and while a long seek replays.
  readonly consumeTimeline?: ((timeline: TimelineState) => void) | undefined;
  // The timeline position alone, sent every frame of a run.
  readonly consumePlayhead?: ((position: number) => void) | undefined;
  // The next snapshot lands after a seek ("seek") or the recorded future ahead has just been given up ("fork"), so trails must not treat it as a new run; or it belongs to another size's run ("size").
  readonly consumeRunBranch?: ((branch: "seek" | "fork" | "size") => void) | undefined;
  readonly releaseView: () => void;
  // The simulated time that passes in one second of watching, read every frame; 1 when missing.
  readonly timescaleSeconds?: (() => number) | undefined;
  readonly viewWidthMeters?: (() => number) | undefined;
  readonly viewFrame?: (() => ViewFrame) | undefined;
  readonly requestCamera?: ((request: CameraRequest) => void) | undefined;
  readonly nowMilliseconds?: (() => number) | undefined;
  readonly playbackBrowser?: PlaybackBrowser | undefined;
  readonly onPlaybackChange?: ((state: PlaybackState) => void) | undefined;
}

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

// The picture a share of the way from one tick to the next.
function snapshotBetween(from: Snapshot, to: Snapshot, share: number): Snapshot {
  const mix = (a: number, b: number): number => a + share * (b - a);
  const mixPoint = (a: Vector2, b: Vector2): Vector2 => ({ x: mix(a.x, b.x), y: mix(a.y, b.y) });
  // The straight mix of two directions is shorter than both, and would show a charge in a magnetic field losing speed.
  const mixVelocity = (a: Vector2, b: Vector2): Vector2 => {
    const mixed = mixPoint(a, b);
    const size = Math.hypot(mixed.x, mixed.y);
    const longer = size === 0 ? 1 : mix(Math.hypot(a.x, a.y), Math.hypot(b.x, b.y)) / size;
    return { x: mixed.x * longer, y: mixed.y * longer };
  };
  const mixAll = <T extends object>(a: T | undefined, b: T): T => Object.fromEntries(Object.entries(b).map(([key, value]: [string, number]) => [key, mix((a as Record<string, number> | undefined)?.[key] ?? 0, value)])) as T;
  const work = ({ userInteractionWorkJoules, sinusoidalForceWorkJoules, fieldWorkJoules }: Snapshot) => ({
    ...(userInteractionWorkJoules === undefined ? {} : { userInteractionWorkJoules }),
    ...(sinusoidalForceWorkJoules === undefined ? {} : { sinusoidalForceWorkJoules }),
    ...(fieldWorkJoules === undefined ? {} : { fieldWorkJoules }),
  });
  const earlier = new Map(from.bodies.map((body) => [body.id, body]));
  return {
    ...to,
    tick: from.tick,
    simulationTimeSeconds: mix(from.simulationTimeSeconds, to.simulationTimeSeconds),
    // The ledger moves with the bodies, or the energy graph would add up two different moments.
    ...(to.energy === undefined ? {} : { energy: mixAll(from.energy, to.energy) }),
    ...(to.collisionEnergyLosses === undefined ? {} : { collisionEnergyLosses: mixAll(from.collisionEnergyLosses, to.collisionEnergyLosses) }),
    ...mixAll(work(from), work(to)),
    bodies: to.bodies.map((body) => {
      const before = earlier.get(body.id) ?? body;
      return {
        id: body.id,
        pose: { positionMeters: mixPoint(before.pose.positionMeters, body.pose.positionMeters), angleRadians: mix(before.pose.angleRadians, body.pose.angleRadians) },
        velocity: { linearMetersPerSecond: mixVelocity(before.velocity.linearMetersPerSecond, body.velocity.linearMetersPerSecond), angularRadiansPerSecond: mix(before.velocity.angularRadiansPerSecond, body.velocity.angularRadiansPerSecond) },
      };
    }),
  };
}

// The scene with an object put in, in place of the one with its ID if there is one.
function withObject(scene: SceneDefinition, object: EditorObject): SceneDefinition {
  const put = <T extends { readonly id: string }>(list: readonly T[], item: T): T[] => list.some(({ id }) => id === item.id) ? list.map((old) => old.id === item.id ? item : old) : [...list, item];
  return object.kind === "text" ? { ...scene, texts: put(scene.texts ?? [], object.line) } : object.kind === "optic" ? { ...scene, optics: put(scene.optics ?? [], object.element) } : object.kind === "region" ? { ...scene, regions: put(scene.regions ?? [], object.region) } : object.kind === "target" ? { ...scene, triggers: put(scene.triggers, object) } : { ...scene, bodies: put(scene.bodies, object) };
}

const jointsOf = (scene: SceneDefinition): readonly Joint[] => scene.joints ?? [];

// A joint and the bodies it held, where they stood.
interface HeldJoint {
  readonly joint: Joint;
  readonly bodies: readonly Body[];
}

const heldJoint = (joint: Joint, scene: SceneDefinition): HeldJoint => ({ joint, bodies: scene.bodies.filter(({ id }) => jointBodyIds(joint).includes(id)) });

// A changed joint comes last in the engine; it keeps its place in the lists.
function inKnownOrder(scene: SceneDefinition, known: SceneDefinition): SceneDefinition {
  if (scene.joints === undefined) {
    return scene;
  }

  const places = new Map(jointsOf(known).map(({ id }, index) => [id, index]));
  return { ...scene, joints: [...scene.joints].sort((a, b) => (places.get(a.id) ?? Infinity) - (places.get(b.id) ?? Infinity) || 0) };
}

// Put a joint back, fitted to where its bodies stand now, as if they had been moved there by hand.
function withJoint(scene: SceneDefinition, { joint, bodies }: HeldJoint): SceneDefinition {
  const moves = bodies.flatMap(({ id, pose }) => {
    const now = scene.bodies.find((body) => body.id === id)?.pose.positionMeters;
    return now === undefined || same(now, pose.positionMeters) ? [] : [{ entityId: id, positionMeters: now }];
  });
  const [fitted = joint] = jointsOf(moveEntitiesInScene({ ...scene, bodies, joints: [joint] }, moves).scene);
  return { ...scene, joints: [...jointsOf(scene), fitted] };
}

// Give objects that are put back the pushes they had.
function withDrives(scene: SceneDefinition, drives: SceneDefinition["sinusoidalForces"] = []): SceneDefinition {
  return drives.length === 0 ? scene : { ...scene, sinusoidalForces: [...(scene.sinusoidalForces ?? []), ...drives] };
}

// Turn one authoring edit into engine run commands. A ball's velocity changes only through an explicit relaunch.
// `first` are the bodies lifted off a changed surface: each command is checked as it is queued, so they go before it.
function runCommandsFor(before: SceneDefinition, after: SceneDefinition, relaunchedIds: ReadonlySet<string | undefined>, first: ReadonlySet<string> = new Set()): CommandPayload[] {
  const payloads: CommandPayload[] = [];
  const previousEntities = new Map([...before.bodies, ...before.triggers].map((entity) => [entity.id, entity]));
  const nextEntities = [...after.bodies, ...after.triggers].sort((a, b) => Number(first.has(b.id)) - Number(first.has(a.id)));
  const nextIds = new Set(nextEntities.map((entity) => entity.id));

  if (!same(before.environment, after.environment)) {
    payloads.push({ kind: "setEnvironment", environment: structuredClone(after.environment) });
  }

  if (!same(before.regions ?? [], after.regions ?? [])) {
    payloads.push({ kind: "setRegions", regions: structuredClone(after.regions ?? []) });
  }

  // A ball that is held or let go becomes another kind of body.
  const replacedIds = new Set([...previousEntities].flatMap(([id, previous]) => !nextIds.has(id) || nextEntities.some((entity) => entity.id === id && entity.kind !== previous.kind) ? [id] : []));
  const isKept = (joint: Joint, others: readonly Joint[]): boolean => !jointBodyIds(joint).some((id) => replacedIds.has(id)) && others.some((other) => same(other, joint));
  const newPinIds = new Set([...jointsOf(before).filter((joint) => !isKept(joint, jointsOf(after))), ...jointsOf(after).filter((joint) => !isKept(joint, jointsOf(before)))].flatMap((joint) => joint.kind === "pin" ? [joint.bodyId] : []));
  // A changed joint is removed and added again, and so is a rope whose pulley's pin is. Ropes go before the pins they need.
  const redone = (joints: readonly Joint[], others: readonly Joint[]): Joint[] => joints.filter((joint) => !isKept(joint, others) || (joint.kind === "rope" && newPinIds.has(joint.pulley?.bodyId ?? ""))).sort((a, b) => Number(a.kind === "pin") - Number(b.kind === "pin"));

  for (const { id } of redone(jointsOf(before), jointsOf(after))) {
    payloads.push({ kind: "removeEntity", entityId: id });
  }

  for (const entityId of replacedIds) {
    payloads.push({ kind: "removeEntity", entityId });
  }

  for (const entity of nextEntities) {
    const previous = previousEntities.get(entity.id);

    if (previous === undefined || previous.kind !== entity.kind) {
      payloads.push({ kind: "addEntity", entity: structuredClone(entity) });
      continue;
    }

    if (entity.kind === "target" && previous.kind === "target") {
      const changes: { pose?: Pose; shape?: CircleShape } = {};

      if (!same(previous.pose, entity.pose)) {
        changes.pose = structuredClone(entity.pose);
      }

      if (!same(previous.shape, entity.shape)) {
        changes.shape = { ...entity.shape };
      }

      if (Object.keys(changes).length > 0) {
        payloads.push({ kind: "editTarget", targetId: entity.id, changes });
      }

      continue;
    }

    if (entity.kind === "target" || previous.kind === "target") {
      continue;
    }

    const changes: { massKilograms?: number; momentOfInertiaKilogramMetersSquared?: number; material?: Material; pose?: Pose; shape?: CircleShape | BoxShape | TrackShape; chargeCoulombs?: number; attractingMassKilograms?: number; mirrored?: boolean } = {};

    if (entity.kind === "dynamic" && previous.kind === "dynamic" && entity.massKilograms !== previous.massKilograms) {
      changes.massKilograms = entity.massKilograms;
    }

    if (entity.kind === "dynamic" && previous.kind === "dynamic" && entity.momentOfInertiaKilogramMetersSquared !== undefined && entity.momentOfInertiaKilogramMetersSquared !== previous.momentOfInertiaKilogramMetersSquared) {
      changes.momentOfInertiaKilogramMetersSquared = entity.momentOfInertiaKilogramMetersSquared;
    }

    if ((previous.chargeCoulombs ?? 0) !== (entity.chargeCoulombs ?? 0)) {
      changes.chargeCoulombs = entity.chargeCoulombs ?? 0;
    }

    if (isPlanet(entity) && isPlanet(previous) && entity.attractingMassKilograms !== undefined && entity.attractingMassKilograms !== previous.attractingMassKilograms) {
      changes.attractingMassKilograms = entity.attractingMassKilograms;
    }

    const mirrored = "mirrored" in entity && entity.mirrored === true;

    if (mirrored !== ("mirrored" in previous && previous.mirrored === true)) {
      changes.mirrored = mirrored;
    }

    if (!same(previous.material, entity.material)) {
      changes.material = { ...entity.material };
    }

    if (!same(previous.pose, entity.pose)) {
      changes.pose = structuredClone(entity.pose);
    }

    if (!same(previous.shape, entity.shape)) {
      changes.shape = { ...entity.shape };
    }

    if (Object.keys(changes).length > 0) {
      payloads.push({ kind: "editBody", bodyId: entity.id, changes });
    }

    if (entity.kind === "dynamic" && relaunchedIds.has(entity.id)) {
      payloads.push({ kind: "launchBody", bodyId: entity.id, positionMeters: { ...entity.pose.positionMeters }, velocity: structuredClone(entity.velocity) });
    }
  }

  for (const joint of redone(jointsOf(after), jointsOf(before)).reverse()) {
    payloads.push({ kind: "addJoint", joint: structuredClone(joint) });
  }

  // A removed or replaced body has already lost its push, and a held one takes none.
  const keptDrives = (before.sinusoidalForces ?? []).filter(({ bodyId }) => !replacedIds.has(bodyId));
  const drives = (after.sinusoidalForces ?? []).filter(({ bodyId }) => after.bodies.some((body) => body.id === bodyId && body.kind === "dynamic"));

  if (!same(keptDrives, drives)) {
    payloads.push({ kind: "setDrives", drives: structuredClone(drives) });
  }

  // After the objects, so that a light may name a target added by the same edit.
  if (!same(before.optics ?? [], after.optics ?? [])) {
    payloads.push({ kind: "setOptics", optics: structuredClone(after.optics ?? []) });
  }

  if (!same(before.texts ?? [], after.texts ?? [])) {
    payloads.push({ kind: "setTexts", texts: structuredClone(after.texts ?? []) });
  }

  return payloads;
}

// Lift out of the surfaces, by the hair a run leaves it inside them, whatever an edit places and whatever touches a surface it changes.
function withLifts(before: SceneDefinition, after: SceneDefinition, relaunchBodyId: string | undefined): { readonly scene: SceneDefinition; readonly lifted: ReadonlySet<string> } {
  const old = new Map(before.bodies.map((body) => [body.id, body]));
  const isPlaced = (body: Body): boolean => body.id === relaunchBodyId || !same([old.get(body.id)?.pose, old.get(body.id)?.shape], [body.pose, body.shape]);
  const surfaces = after.bodies.filter((body) => body.kind === "static");
  const changed = surfaces.filter(isPlaced);
  const hasGrown = changed.some((body) => old.has(body.id) && !same(old.get(body.id)?.shape, body.shape));
  const lifted = new Set(hasGrown ? after.bodies.flatMap((body) => body.kind === "dynamic" && isPlaced(body) ? [body.id] : []) : []);
  const bodies = after.bodies.map((body) => {
    if (body.kind !== "dynamic") {
      return body;
    }

    const was = old.get(body.id);

    if (!isPlaced(body)) {
      if (liftedOut(changed, body, body) === body) {
        return body;
      }

      lifted.add(body.id);
    }

    return liftedOut(surfaces, was?.kind === "dynamic" ? was : body, body);
  });
  return { scene: { ...after, bodies }, lifted };
}

interface Addition {
  readonly ids: readonly string[];
  readonly environment: SceneDefinition["environment"] | undefined;
}

// `inStart` says whether the starting scene has the object too, whose own history then holds the same step.
interface Rename {
  readonly renamedId: string;
  readonly from: string | undefined;
  readonly to: string | undefined;
  readonly inStart: boolean;
}

export function createLabController(options: LabControllerOptions): EngineResult<LabController> {
  const {
    engine, initialScene, consumeSnapshot, consumeBetween, consumeReadout, consumeTick, consumeScene, consumeRunEvents, consumeRunCollisions, consumeSwings, consumeTimeline, consumePlayhead, consumeRunBranch, releaseView,
    timescaleSeconds = () => 1,
    viewWidthMeters = () => 1,
    viewFrame,
    requestCamera,
    nowMilliseconds = () => performance.now(),
    playbackBrowser, onPlaybackChange,
  } = options;
  const currentEngine = engine;
  let start = structuredClone(initialScene);
  let world = structuredClone(initialScene);
  // Colours and names chosen during a run; the engine's own copy of the scene does not have them yet.
  const runColors = new Map<string, string | undefined>();
  const runNames = new Map<string, string | undefined>();
  let preview: SceneDefinition | null = null;
  let queuedForTick: number | null = null;
  let sizeOf = sortBySize(start);
  let size: LabSize = sizesIn(start, sizeOf)[0] ?? "room";
  // The scene the engine began the shown run with, and the runs of the other sizes that have begun.
  let runStart = start;
  const waitingRuns = new Map<LabSize, WaitingRun>();
  // The bodies the engine was not given, as they wait.
  let resting: Snapshot["bodies"] = [];
  // Whether the shown run still has the other sizes' things where they stood when it was recorded.
  let isBehind = false;
  let hasRestarted = false;
  // What was added or renamed while a run was under way, and every edit of light or text: each step for Undo, and every added object where it was put, for Undo after Reset.
  const runAdditions: (Addition | Rename | LightStep)[] = [];
  const addedObjects = new Map<string, EditorObject>();
  const addedJoints = new Map<string, HeldJoint>();
  // Steps Undo took back, for Redo; any other edit of the run drops them.
  const undoneAdditions: ({ readonly objects: readonly EditorObject[]; readonly joints: readonly HeldJoint[]; readonly drives: SceneDefinition["sinusoidalForces"]; readonly environment: SceneDefinition["environment"] | undefined } | Rename | LightStep)[] = [];
  let startEdited = false;
  let scenePublishDue = false;
  // The structure of the world the panels were last given.
  let shownStructureKey = "";
  // Starting scenes before each tick-0 edit (newest last), and the ones Undo stepped back from.
  const undoScenes: SceneDefinition[] = [];
  let gathered: "no" | "none yet" | "some" = "no";
  const redoScenes: SceneDefinition[] = [];
  // Balls as they were before "Held in place", so letting go gives back their mass.
  const heldBalls = new Map<string, DynamicCircleBody>();
  // Every ID this engine has held, so a new object never takes a removed object's ID.
  const usedIds = new Set<string>();
  rememberIds(initialScene);

  function rememberIds(scene: SceneDefinition): void {
    for (const entity of [...sceneObjects(scene), ...(scene.joints ?? [])]) {
      usedIds.add(entity.id);
    }
  }

  function withRunLooks(scene: SceneDefinition): SceneDefinition {
    const painted = [...runColors].reduce((next, [bodyId, color]) => setBodyColorInScene(next, bodyId, color).scene, scene);
    return [...runNames].reduce((next, [id, name]) => renameInScene(next, id, name), painted);
  }

  // Whether a run is under way at any size, also when an edit has just set its clock back to 0.
  function hasBegun(): boolean {
    return runTick > 0 || waitingRuns.size > 0 || hasRestarted;
  }

  function isSplit(scene: SceneDefinition, sizes: SizeOf): boolean {
    return waitingRuns.size > 0 || sizesIn(scene, sizes).length > 1;
  }

  // What the shown size's run holds of a scene.
  function runPart(scene: SceneDefinition, sizes = sizeOf): SceneDefinition {
    return isSplit(scene, sizes) ? runSceneOf(scene, sizes, size) : scene;
  }

  // Give the engine, standing at 0, the shown size's part of a scene.
  function startRun(scene: SceneDefinition): EngineStatus {
    const wanted = isSplit(scene, sizeOf) ? withFittingTick(runPart(scene)) : scene;
    const result = currentEngine.setInitialScene(wanted);

    if (result.ok) {
      isBehind = false;
      runStart = structuredClone(wanted);
      showWorld({ ...structuredClone(scene), numericalProfile: wanted.numericalProfile });
    }

    return result;
  }

  function showWorld(scene: SceneDefinition): void {
    world = scene;
    const given = currentEngine.getSnapshot();
    const ids = new Set(given.ok ? given.value.bodies.map((body) => body.id) : []);
    resting = !isSplit(world, sizeOf) ? [] : world.bodies.filter(({ id }) => !ids.has(id)).map((body) => ({ id: body.id, pose: body.pose, velocity: body.kind === "dynamic" ? body.velocity : { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 } }));
  }

  // The tick read last, how each spin changed on the way to it, and the pull it was made with.
  let latest: { readonly tick: number; readonly spins: ReadonlyMap<string, number> } | undefined;
  let spinRates: ReadonlyMap<string, number> | undefined;
  let handPull: HandPull | undefined;

  function noteTick({ tick, bodies }: Snapshot): void {
    if (latest?.tick === tick) {
      return;
    }

    const spins = new Map(bodies.map(({ id, velocity }) => [id, velocity.angularRadiansPerSecond]));
    // An edit that waited for this tick gave its bodies their spin before the tick ran.
    const before = latest?.tick !== tick - 1 ? undefined : preview === null ? latest.spins : new Map(preview.bodies.flatMap((body) => body.kind === "dynamic" ? [[body.id, body.velocity.angularRadiansPerSecond] as const] : []));
    const seconds = world.numericalProfile.fixedTimeStepSeconds;
    spinRates = before === undefined ? undefined : new Map([...spins].flatMap(([id, spin]) => {
      const was = before.get(id);
      return was === undefined ? [] : [[id, (spin - was) / seconds] as const];
    }));
    latest = { tick, spins };
  }

  function copySnapshot(): EngineResult<LabSnapshot> {
    const result = currentEngine.getSnapshot();

    if (!result.ok) {
      return result;
    }

    noteTick(result.value);
    return { ok: true, value: { ...result.value, spinRates, handPull, ...(resting.length === 0 ? {} : { bodies: [...result.value.bodies, ...resting] }) } };
  }

  function noteCommand(payload: CommandPayload): void {
    if (payload.kind === "setForceInteraction") {
      handPull = payload;
    } else if (payload.kind === "endForceInteraction") {
      handPull = undefined;
    }
  }

  // The whole scene as it stands: what runs from the engine, the rest as the lab last knew it.
  function copyWorld(): EngineResult<SceneDefinition> {
    const result = currentEngine.copyScene();
    const known = preview ?? world;

    if (!result.ok || !isSplit(known, sizeOf)) {
      return result.ok ? { ok: true, value: withRunLooks(inKnownOrder(result.value, known)) } : result;
    }

    const run = result.value;
    const running = new Map(run.bodies.map((body) => [body.id, body]));
    const knownRun = runPart(known);
    const wanted = new Set(knownRun.bodies.map(({ id }) => id));
    const knownIds = new Set(known.bodies.map(({ id }) => id));
    const bodies = known.bodies.flatMap((body) => (sizeOf.get(body.id) ?? size) !== size || isPlanet(body) || !wanted.has(body.id) ? [body] : running.get(body.id) ?? []);
    const regions = [...(known.regions ?? []).flatMap((region) => knownRun.regions?.includes(region) === true ? run.regions?.find(({ id }) => id === region.id) ?? [] : [region]), ...(run.regions ?? []).filter(({ id }) => known.regions?.some((region) => region.id === id) !== true)];
    const waits = (ids: readonly string[]): boolean => !ids.some((id) => sizeOf.get(id) === size);
    const joints = [...(run.joints ?? []), ...(known.joints ?? []).filter((joint) => waits(jointBodyIds(joint)))];
    const sinusoidalForces = [...(run.sinusoidalForces ?? []), ...(known.sinusoidalForces ?? []).filter(({ bodyId }) => waits([bodyId]))];
    return {
      ok: true,
      value: withRunLooks(inKnownOrder({
        ...run,
        ...(regions.length === 0 ? {} : { regions }),
        environment: size === "planet" ? { ...run.environment, gravityMetersPerSecondSquared: known.environment.gravityMetersPerSecondSquared } : run.environment,
        bodies: [...bodies, ...run.bodies.filter(({ id }) => !knownIds.has(id))],
        ...(joints.length === 0 ? {} : { joints }),
        ...(sinusoidalForces.length === 0 ? {} : { sinusoidalForces }),
      }, known)),
    };
  }

  // Only the parts of a scene that edits change; poses and velocities come from the snapshot.
  function structureKey(scene: SceneDefinition): string {
    return JSON.stringify({ ...scene, revision: 0, bodies: scene.bodies.map((body) => ({ ...body, pose: undefined, velocity: undefined })) });
  }

  function showScene(snapshot: Snapshot): void {
    shownStructureKey = structureKey(world);
    consumeScene?.(sceneView(), snapshot);
  }

  function sceneView(): LabSceneView {
    return structuredClone({ scene: world, start, preview, queuedForTick, startEdited, size, sizes: sizesIn(preview ?? world, sizeOf), sizeOf, running: { ...runPart(preview ?? world), numericalProfile: world.numericalProfile } });
  }

  let runTick = 0;

  if (isSplit(start, sizeOf)) {
    startRun(start);
  }

  const initialSnapshot = copySnapshot();
  if (!initialSnapshot.ok) {
    return initialSnapshot;
  }

  const swingRecorder = createSwingRecorder();
  swingRecorder.observe(runPart(world), initialSnapshot.value);
  showScene(initialSnapshot.value);
  consumeSnapshot(initialSnapshot.value);

  const tickSeconds = (): number => world.numericalProfile.fixedTimeStepSeconds;
  const maximumFrameElapsedSeconds = 0.25;
  // Ticks beyond the first stop once a frame has spent half the time since the last frame, between these limits, so a heavy
  // scene runs slower instead of freezing the page, and a slow frame still gets enough ticks to keep up.
  const minimumTickBudgetMilliseconds = 12;
  const maximumTickBudgetMilliseconds = 50;

  let disposed = false;
  let playing = false;
  // Ticks of watched time not run yet. In slow playback the engine is one tick ahead of the picture, and this is the picture's share of the way there.
  let ticksOwed = 0;
  // The tick slow playback is drawing away from.
  let drawnFrom: Snapshot | null = null;
  let lastFrameTimeMilliseconds = 0;
  // The lab counts as slow until this browser time.
  let slowUntilMilliseconds = 0;
  let droppedWallTimeSeconds = 0;
  let recentLossSeconds = 0;
  let waiting = false;
  let lastTimescaleSeconds = 0;
  let pendingFrameHandle: number | null = null;
  let lastReportedPlaybackState: PlaybackState | undefined;
  // Track the last retained readout's browser timestamp.
  let lastReadoutTimeMilliseconds = Number.NEGATIVE_INFINITY;
  // The engine reports an event only on its own tick, so the run's events are kept here until Reset.
  let runEvents: TargetEnteredEvent[] = [];
  let activePull: PullSettings | null = null;

  let publishedEventCount = 0;

  function publishRunEvents(): void {
    publishedEventCount = runEvents.length;
    consumeRunEvents?.(runEvents.slice());
  }

  // The hits come from the contacts, so the engine's own reports of a ball on a surface are left out.
  function recordRunEvents(snapshot: Snapshot): void {
    // A target's first entry is listed however full the list is: a light may turn on by it.
    const entries = snapshot.events.filter((event) => event.kind === "targetEntered")
      .filter((event, index) => index < roomLeft() || !runEvents.some(({ targetId }) => targetId === event.targetId));

    if (entries.length > 0) {
      runEvents.push(...structuredClone(entries));
      publishRunEvents();
    }
  }

  let runCollisions: RecordedCollision[] = [];
  let lastTouches = new Map<string, Touch>();

  // How many more events and hits the run may list.
  const roomLeft = (): number => Math.max(0, RUN_EVENT_LIMIT - runEvents.length - runCollisions.length);

  function publishRunCollisions(): void {
    consumeRunCollisions?.(runCollisions.slice());
  }

  // A hit comes together faster than the pull on the two gives in two steps of the engine. Two that already touch are judged by whole
  // ticks, as they jostle while they settle, and two just placed together by how they were launched.
  function isHit(contact: ContactObservation, snapshot: Snapshot, running: SceneDefinition, wereTouching: boolean): boolean {
    const { environment: { gravityMetersPerSecondSquared: gravity }, numericalProfile: { fixedTimeStepSeconds, substeps } } = running;
    const { tick, bodies } = snapshot;
    const { bodyAId, bodyBId, bodyAVelocityBefore, bodyBVelocityBefore } = contact;
    let pull = Math.hypot(gravity.x, gravity.y);

    if (closingSpeed(contact, snapshot, bodyAVelocityBefore, bodyBVelocityBefore) <= 2 * pull * fixedTimeStepSeconds / substeps) {
      return false;
    }

    const added = recordedCommands.flatMap(({ acceptedAtTick, command: { payload } }) => acceptedAtTick === tick - 1 && payload.kind === "addEntity" ? [payload.entity] : []);
    const placed = tick === 1 ? [...runStart.bodies, ...added] : added;

    if (!wereTouching && !placed.some(({ id }) => id === bodyAId || id === bodyBId)) {
      return true;
    }

    for (const body of running.bodies) {
      if (body.kind === "dynamic" && (body.id === bodyAId || body.id === bodyBId)) {
        pull += fieldForces(running, bodies, body).reduce((sum, { forceNewtons: { x, y } }) => sum + Math.hypot(x, y), 0) / body.massKilograms;
      }
    }

    const launchOf = (id: string, before: Velocity): Velocity => {
      const body = placed.find((item) => item.id === id);
      return body?.kind === "dynamic" ? { ...body.velocity, angularRadiansPerSecond: 0 } : before;
    };
    return closingSpeed(contact, snapshot, launchOf(bodyAId, bodyAVelocityBefore), launchOf(bodyBId, bodyBVelocityBefore)) > 2 * pull * fixedTimeStepSeconds;
  }

  // Objects resting together keep being reported; list only the first hit of each time they touch.
  function recordRunCollisions(snapshot: Snapshot, running: SceneDefinition): void {
    let recorded = false;

    for (const contact of snapshot.contacts ?? []) {
      // Two that came near without pushing on each other have not touched.
      if (contact.normalImpulseNewtonSeconds <= 0) {
        continue;
      }

      const pairKey = [contact.bodyAId, contact.bodyBId].sort().join(":");
      const last = lastTouches.get(pairKey);
      const wereTouching = last !== undefined && contact.timeSeconds - last.timeSeconds <= CONTINUING_CONTACT_GAP_TICKS * tickSeconds();
      const wasListed = wereTouching && last.isListed;
      const isNew = !wasListed && isHit(contact, snapshot, running, wereTouching);
      lastTouches.set(pairKey, { timeSeconds: contact.timeSeconds, isListed: wasListed || isNew });

      if (!isNew || roomLeft() <= 0) {
        continue;
      }

      // Shared, not copied: snapshots never change and an edit replaces the world, so a recorded impact stays as it was.
      const parting = Math.max(0, -closingSpeed(contact, snapshot, contact.bodyAVelocityAfter, contact.bodyBVelocityAfter));
      const bounce = parting / closingSpeed(contact, snapshot, contact.bodyAVelocityBefore, contact.bodyBVelocityBefore);
      runCollisions.push({ contact, bounce, bodies: world.bodies, losses: snapshot.collisionEnergyLosses, stepSeconds: world.numericalProfile.fixedTimeStepSeconds });
      recorded = true;
    }

    if (recorded) {
      publishRunCollisions();
    }
  }

  // The run on the timeline: restart states with what was recorded up to them, and every command the run accepted, in order.
  let checkpoints = new Map<number, Checkpoint>();
  let recordedCommands: ReplayCommand[] = [];
  // How many of them the engine has been given; the rest are the recorded future, given when the run reaches their tick.
  let commandCursor = 0;
  let capturedCount = 0;
  let checkpointSpacing = CHECKPOINT_TICKS;
  runTick = initialSnapshot.value.tick;
  // The furthest tick the run has reached.
  let lastTick = runTick;
  let seekJob: { readonly fromTick: number; readonly toTick: number; recordLast: boolean; worldChanged: boolean } | null = null;
  let seekFrame: number | null = null;
  let seekPublishDue = false;
  let settleRequested = false;

  function runRecord(): Replay | null {
    const first = checkpoints.get(0);
    return first === undefined ? null : { replayVersion: 1, engineBuild: first.state.engineBuild, startScene: structuredClone(first.state.startScene), commands: structuredClone(recordedCommands), lastTick };
  }

  function currentCheckpoint(): Checkpoint | undefined {
    const exported = currentEngine.exportRestartState();

    // Recorded events and impacts are never changed once listed, so the lists are copied and their items shared.
    return exported.ok ? {
      state: exported.value,
      events: runEvents.slice(),
      collisions: runCollisions.slice(),
      touches: new Map(lastTouches),
      swings: swingRecorder.save(),
      spins: latest?.spins ?? new Map(),
      spinRates,
      handPull,
    } : undefined;
  }

  function captureCheckpoint(): void {
    if (checkpoints.has(runTick)) {
      return;
    }

    const checkpoint = currentCheckpoint();

    if (checkpoint === undefined) {
      return;
    }

    checkpoints.set(checkpoint.state.tick, checkpoint);
    capturedCount += 1;

    // Re-measured now and then: a scene gains bodies and events.
    if (capturedCount % 16 === 1) {
      const windowCheckpoints = CHECKPOINT_WINDOW_TICKS / CHECKPOINT_TICKS;
      checkpointSpacing = Math.max(CHECKPOINT_TICKS, CHECKPOINT_TICKS * Math.ceil(windowCheckpoints * JSON.stringify(checkpoint.state).length / CHECKPOINT_BUDGET_CHARACTERS));
    }

    for (const tick of checkpoints.keys()) {
      if (tick !== 0 && tick < lastTick - CHECKPOINT_WINDOW_TICKS) {
        checkpoints.delete(tick);
      }
    }
  }

  // Before a run's first command or tick, while the engine still stands at its start.
  function beginRecording(): void {
    if (checkpoints.size === 0 && runTick === 0) {
      captureCheckpoint();
    }
  }

  function keepCheckpoint(): void {
    if (runTick > 0 && runTick % checkpointSpacing === 0) {
      captureCheckpoint();
    }
  }

  // The first edit or pull with a recorded future ahead: that future leaves the timeline.
  function forkRun(): void {
    recordedCommands = recordedCommands.slice(0, commandCursor);
    lastTick = runTick;

    for (const tick of checkpoints.keys()) {
      if (tick > runTick) {
        checkpoints.delete(tick);
      }
    }

    consumeRunBranch?.("fork");
    publishTimeline();
  }

  function cancelSeek(): void {
    if (seekFrame !== null) {
      playbackBrowser?.cancelFrame(seekFrame);
      seekFrame = null;
    }

    seekJob = null;
  }

  // Reset, or a changed start: the run leaves the timeline.
  function endRun(): void {
    checkpoints.clear();
    capturedCount = 0;
    checkpointSpacing = CHECKPOINT_TICKS;
    recordedCommands = [];
    commandCursor = 0;
    lastTick = 0;
    cancelSeek();
  }

  function position(): number {
    return drawnFrom === null ? runTick : drawnFrom.tick + Math.min(1, ticksOwed);
  }

  function timelineState(): TimelineState {
    return { tick: runTick, lastTick, position: position(), seek: seekJob === null ? null : { fromTick: seekJob.fromTick, toTick: seekJob.toTick } };
  }

  function publishTimeline(): void {
    consumeTimeline?.(timelineState());
    consumePlayhead?.(position());
    reportPlaybackChange();
  }

  function refreshWorld(): void {
    const sceneResult = copyWorld();

    if (sceneResult.ok) {
      showWorld(sceneResult.value);
    }
  }

  // Give the engine the recorded commands that were accepted at this tick; true when one of them changes the world.
  function feedRecordedCommands(): EngineResult<boolean> {
    let edited = false;

    while (commandCursor < recordedCommands.length && (recordedCommands[commandCursor]?.acceptedAtTick ?? Infinity) <= runTick) {
      const { command } = recordedCommands[commandCursor] as ReplayCommand;
      const result = currentEngine.enqueue(structuredClone(command));

      if (!result.ok) {
        return result;
      }

      noteCommand(command.payload);
      edited ||= command.payload.kind !== "setForceInteraction" && command.payload.kind !== "endForceInteraction";
      commandCursor += 1;
    }

    return { ok: true, value: edited };
  }

  function activeStatus(): EngineStatus {
    if (disposed) {
      return {
        ok: false,
        diagnostics: [{
          code: "DISPOSED_ENGINE",
          path: "controller",
          message: "The lab was closed. Open it again to continue.",
        }],
      };
    }

    return { ok: true };
  }

  // An edit pauses the run it changes. A live edit joins a playing run once it has begun.
  function pausedAuthoringStatus(live = false): EngineStatus {
    const status = activeStatus();

    if (!status.ok) {
      return status;
    }

    if (playing && !(live && runTick > 0)) {
      pause();
    }

    const sought = finishSeek();
    showRealTick();
    return sought;
  }

  function getPlaybackState(): PlaybackState {
    const there = preview ?? world;
    const canUndo = hasBegun() ? runAdditions.some((step) => "renamedId" in step || ("optics" in step ? stepLight(there, step, "from") !== null : step.ids.some((id) => hasEntity(there, id)))) : undoScenes.length > 0;
    return {
      playing,
      unableToMaintainRealTimeSpeed: waiting || slowUntilMilliseconds > lastFrameTimeMilliseconds,
      waiting,
      droppedWallTimeSeconds,
      canUndo,
      canRedo: (hasBegun() ? undoneAdditions : redoScenes).length > 0,
    };
  }

  // Report a fresh state only when one of the public playback values changes. The running total of dropped time changes every slow
  // frame and nothing displays it, so it alone does not count: reporting it re-rendered the page on every frame of a heavy scene.
  function reportPlaybackChange(): void {
    if (onPlaybackChange === undefined) {
      return;
    }

    const next = getPlaybackState();
    const previous = lastReportedPlaybackState;
    const unchanged = previous !== undefined &&
      previous.playing === next.playing &&
      previous.unableToMaintainRealTimeSpeed === next.unableToMaintainRealTimeSpeed &&
      previous.waiting === next.waiting &&
      previous.canUndo === next.canUndo &&
      previous.canRedo === next.canRedo;

    if (unchanged) {
      return;
    }

    lastReportedPlaybackState = next;
    onPlaybackChange(next);
  }

  function requestNextFrame(): void {
    if (playbackBrowser === undefined || !playing || disposed || pendingFrameHandle !== null) {
      return;
    }

    pendingFrameHandle = playbackBrowser.requestFrame(runScheduledFrame);
  }

  function runScheduledFrame(timeMilliseconds: number): void {
    pendingFrameHandle = null;

    if (!playing || disposed) {
      return;
    }

    const result = advanceFrame(timeMilliseconds);
    playbackBrowser?.onFrameResult(result);
    requestNextFrame();
  }

  function handleVisibilityChange(): void {
    if (playbackBrowser?.isHidden() === true) {
      pause();
    }
  }

  // Paused slow playback keeps its picture between two ticks; a step, a seek or an edit needs the tick the engine stands at.
  function showRealTick(): boolean {
    if (playing || drawnFrom === null) {
      return false;
    }

    drawnFrom = null;
    const snapshot = copySnapshot();

    if (snapshot.ok) {
      consumeBetween?.(snapshot.value);
    }

    publishReadout(true);
    return true;
  }

  function shownSnapshot(): EngineResult<Snapshot> {
    const result = copySnapshot();
    return drawnFrom === null || !result.ok ? result : { ok: true, value: snapshotBetween(drawnFrom, result.value, Math.min(1, ticksOwed)) };
  }

  function pause(): void {
    playing = false;
    lastFrameTimeMilliseconds = 0;

    if (pendingFrameHandle !== null && playbackBrowser !== undefined) {
      playbackBrowser.cancelFrame(pendingFrameHandle);
      pendingFrameHandle = null;
    }

    if (tickSeconds() / timescaleSeconds() <= LONGEST_FINISHED_TICK_SECONDS) {
      showRealTick();
    }

    // Show the exact paused state even if the normal readout interval has not elapsed.
    publishReadout(true);
    reportPlaybackChange();
  }

  // A particle with nothing near it is timed by the view it is watched in, which is known only when the run starts.
  function fitTickToView(): void {
    if (runTick !== 0 || checkpoints.size > 0 || (sceneTime(runStart) ?? Infinity) <= MOST_TICK_SPLITS * (sceneTime(runStart, viewWidthMeters()) ?? Infinity)) {
      return;
    }

    const fitted = withFittingTick(runStart, viewWidthMeters());

    if (fitted !== runStart && currentEngine.setInitialScene(fitted).ok) {
      runStart = fitted;
      start = hasBegun() || isSplit(start, sizeOf) ? start : structuredClone(fitted);
      showWorld({ ...world, numericalProfile: fitted.numericalProfile });
      scenePublishDue = true;
    }
  }

  // Stop the shown size's run where it is and go on with another's. Nothing about either run is lost or restarted.
  function showSize(next: LabSize): void {
    if (next === size || seekJob !== null) {
      return;
    }

    endPull();
    const now = preview === null ? copyWorld() : { ok: true as const, value: preview };
    const stopped = currentCheckpoint();
    const given = isBehind && preview === null ? currentEngine.copyScene() : undefined;

    if (!now.ok || stopped === undefined) {
      return;
    }

    const last = size;
    const run: WaitingRun | undefined = checkpoints.size === 0 ? undefined : { stopped, checkpoints, commands: recordedCommands, commandCursor, lastTick, checkpointSpacing, scene: given?.ok === true ? given.value : runPart(now.value), queuedForTick };
    const lastStart = runStart;
    const resumed = waitingRuns.get(next);
    waitingRuns.delete(next);

    if (run !== undefined) {
      waitingRuns.set(last, run);
    }

    size = next;
    let result: EngineStatus;

    if (resumed === undefined) {
      currentEngine.reset();
      result = startRun(now.value);
    } else {
      result = currentEngine.restoreRestartState(resumed.stopped.state);
      runStart = resumed.stopped.state.startScene;
      showWorld({ ...now.value, numericalProfile: runStart.numericalProfile });
    }

    // What the other size cannot start with, such as a satellite inside a wall, leaves the shown one running.
    if (!result.ok) {
      size = last;
      waitingRuns.delete(last);
      currentEngine.restoreRestartState(stopped.state);
      runStart = lastStart;
      showWorld({ ...now.value, numericalProfile: lastStart.numericalProfile });
      return;
    }

    checkpoints = resumed?.checkpoints ?? new Map();
    recordedCommands = resumed?.commands ?? [];
    commandCursor = resumed?.commandCursor ?? 0;
    capturedCount = checkpoints.size;
    checkpointSpacing = resumed?.checkpointSpacing ?? CHECKPOINT_TICKS;
    runTick = resumed?.stopped.state.tick ?? 0;
    lastTick = resumed?.lastTick ?? 0;
    showRecorded(resumed?.stopped);
    queuedForTick = resumed?.queuedForTick ?? null;
    preview = queuedForTick === null ? null : world;
    drawnFrom = null;
    ticksOwed = 0;

    // What was edited or has moved since then reaches the run as recorded commands. They would end the recording at this tick, so
    // a run that was scrubbed back goes on without them.
    isBehind = resumed !== undefined && runTick < lastTick;

    if (resumed !== undefined && !isBehind) {
      const waited = new Map(resumed.scene.bodies.map((body) => [body.id, body]));
      // Nothing moves while it waits, so another velocity is a launch.
      const launched = world.bodies.flatMap((body) => {
        const was = waited.get(body.id);
        return body.kind === "dynamic" && was?.kind === "dynamic" && !same(was.velocity, body.velocity) ? [body.id] : [];
      });

      for (const payload of runCommandsFor(resumed.scene, runPart(world), new Set(launched))) {
        if (enqueueAtCurrentTick(payload).ok) {
          queuedForTick = runTick;
          preview = world;
        }
      }
    }

    consumeRunBranch?.("size");
    scenePublishDue = true;
    publishCurrentSnapshot(resumed === undefined);
    publishRunEvents();
    publishRunCollisions();
    publishReadout(true);
  }

  // Take the recorded events, impacts and swings back to a restart state, or to none.
  function showRecorded(point: Checkpoint | undefined): void {
    runEvents = point?.events.slice() ?? [];
    runCollisions = point?.collisions.slice() ?? [];
    lastTouches = new Map(point?.touches);
    spinRates = point?.spinRates;
    handPull = point?.handPull;
    latest = point === undefined ? undefined : { tick: point.state.tick, spins: point.spins };

    if (point !== undefined) {
      swingRecorder.load(point.swings);
    }
  }

  // The room counts where it was built, or one ball that flew off would make it as wide as its flight; when that is out of view, where it is now.
  // `wanted` is a size just added to or asked for: of two that suit the view it is the one that runs.
  function followView(wanted?: LabSize): void {
    const now = preview === null ? copyWorld() : { ok: true as const, value: preview };

    if (disposed || viewFrame === undefined || !now.ok) {
      return;
    }

    const built = new Map(start.bodies.map((body) => [body.id, body]));
    const bodies = now.value.bodies.map((body) => sizeOf.get(body.id) === "room" ? built.get(body.id) ?? body : body);
    const present = wanted !== undefined && sizesIn(now.value, sizeOf).includes(wanted) ? wanted : size;
    const next = sizeInView({ ...now.value, bodies }, sizeOf, present, viewFrame());
    showSize(next === "room" ? next : sizeInView(now.value, sizeOf, present, viewFrame()));
  }

  function play(): EngineStatus {
    const status = activeStatus();

    if (!status.ok || playing) {
      return status;
    }

    const sought = finishSeek();

    if (!sought.ok) {
      return sought;
    }

    if (playbackBrowser?.isHidden() === true) {
      return {
        ok: false,
        diagnostics: [{
          code: "OUT_OF_RANGE",
          path: "playback.visibility",
          message: "Come back to this tab to start the run.",
        }],
      };
    }

    fitTickToView();
    ticksOwed = drawnFrom === null ? 0 : ticksOwed;
    lastFrameTimeMilliseconds = nowMilliseconds();
    slowUntilMilliseconds = 0;
    recentLossSeconds = 0;
    playing = true;
    reportPlaybackChange();
    requestNextFrame();

    return { ok: true };
  }

  function recordTick(snapshot: Snapshot): void {
    const running = runPart(world);
    recordRunEvents(snapshot);
    recordRunCollisions(snapshot, running);
    swingRecorder.observe(running, snapshot);
  }

  // record is false when the tick was already recorded, as at a restored restart state.
  function publishCurrentSnapshot(record = true): EngineStatus {
    let snapshotResult = copySnapshot();

    if (!snapshotResult.ok) {
      pause();
      return snapshotResult;
    }

    // Queued edits were applied at their boundary, so the authoritative world changed.
    if (queuedForTick !== null && snapshotResult.value.tick > queuedForTick) {
      refreshWorld();
      preview = null;
      queuedForTick = null;
      scenePublishDue = true;
      snapshotResult = copySnapshot();

      if (!snapshotResult.ok) {
        return snapshotResult;
      }
    }

    if (scenePublishDue) {
      scenePublishDue = false;
      showScene(snapshotResult.value);
    }

    runTick = snapshotResult.value.tick;
    lastTick = Math.max(lastTick, runTick);

    if (record) {
      recordTick(snapshotResult.value);
    }

    consumeSnapshot(snapshotResult.value);
    consumeTick?.(snapshotResult.value);
    return { ok: true };
  }

  // Send the latest accepted state to retained HTML consumers at a bounded rate.
  function publishReadout(force = false): void {
    if (consumeReadout === undefined || disposed) {
      return;
    }

    const now = nowMilliseconds();

    if (!force && now - lastReadoutTimeMilliseconds < 100) {
      return;
    }

    const result = shownSnapshot();

    if (!result.ok) {
      return;
    }

    lastReadoutTimeMilliseconds = now;
    consumeReadout(result.value);
    consumeSwings?.(swingRecorder.read());
    publishTimeline();
  }

  function advanceOneTick(): EngineResult<AdvanceReceipt> {
    beginRecording();
    const fed = feedRecordedCommands();

    if (!fed.ok) {
      pause();
      return fed;
    }

    const advanceResult = currentEngine.advance(1);

    if (!advanceResult.ok) {
      pause();
      return advanceResult;
    }

    // A recorded edit applied at this tick, so the world changed as it did the first time.
    if (fed.value) {
      refreshWorld();
      scenePublishDue = true;
    }

    const snapshotStatus = publishCurrentSnapshot();

    if (!snapshotStatus.ok) {
      return snapshotStatus;
    }

    keepCheckpoint();
    return advanceResult;
  }

  // A step pauses a playing run.
  function stepOnce(): EngineResult<AdvanceReceipt> {
    const status = activeStatus();

    if (!status.ok) {
      return status;
    }

    if (playing) {
      pause();
    }

    const sought = finishSeek();

    if (!sought.ok) {
      return sought;
    }

    // The engine has already run the tick that slow playback was drawing toward.
    if (showRealTick()) {
      return { ok: true, value: { lastValidTick: runTick } };
    }

    fitTickToView();

    // A paused step must update HTML immediately, regardless of the running cadence.
    const result = advanceOneTick();

    if (result.ok) {
      publishReadout(true);
    }

    return result;
  }

  // Convert elapsed browser time into a bounded number of whole engine ticks.
  function advanceFrame(currentTimeMilliseconds = nowMilliseconds()): EngineStatus {
    const status = activeStatus();

    if (!status.ok || !playing) {
      return status;
    }

    if (playbackBrowser?.isHidden() === true) {
      pause();
      return { ok: true };
    }

    // A new scale or size is judged afresh.
    if (timescaleSeconds() !== lastTimescaleSeconds) {
      lastTimescaleSeconds = timescaleSeconds();
      slowUntilMilliseconds = 0;
      recentLossSeconds = 0;
    }

    waiting = isTooLong(timescaleSeconds(), tickSeconds());

    if (waiting) {
      lastFrameTimeMilliseconds = currentTimeMilliseconds;
      reportPlaybackChange();
      return { ok: true };
    }

    const startedMilliseconds = nowMilliseconds();
    const elapsedWallSeconds = Math.max(
      0,
      (currentTimeMilliseconds - lastFrameTimeMilliseconds) / 1000,
    );
    lastFrameTimeMilliseconds = currentTimeMilliseconds;

    const acceptedWallSeconds = Math.min(elapsedWallSeconds, maximumFrameElapsedSeconds);
    const shownTickSeconds = tickSeconds() / timescaleSeconds();
    const drawsBetween = shownTickSeconds > LONGEST_UNDRAWN_TICK_SECONDS;

    // Back to a faster scale: the tick the engine is ahead by has been run already.
    if (!drawsBetween && drawnFrom !== null) {
      drawnFrom = null;
      ticksOwed -= 1;
    }

    ticksOwed += acceptedWallSeconds / shownTickSeconds;
    const wholeTicksDue = Math.max(0, Math.floor(ticksOwed));
    const ticksToRun = wholeTicksDue + (drawsBetween && drawnFrom === null ? 1 : 0);

    // Keep only the fraction of a tick.
    ticksOwed -= wholeTicksDue;

    // Publish each accepted tick and stop before another tick if playback is paused or the frame's tick time is used up.
    const tickBudgetMilliseconds = Math.min(maximumTickBudgetMilliseconds, Math.max(minimumTickBudgetMilliseconds, elapsedWallSeconds * 500));
    let ticksSkipped = 0;

    for (let ticksRun = 0; playing && ticksRun < ticksToRun; ticksRun += 1) {
      if (ticksRun > 0 && nowMilliseconds() - startedMilliseconds > tickBudgetMilliseconds) {
        ticksSkipped = ticksToRun - ticksRun;
        break;
      }

      const before = drawsBetween ? copySnapshot() : undefined;

      const advanceResult = advanceOneTick();

      if (!advanceResult.ok) {
        return advanceResult;
      }

      if (playing && before?.ok === true) {
        drawnFrom = before.value;
      }
    }

    const shown = drawnFrom === null ? undefined : shownSnapshot();

    if (shown?.ok === true) {
      consumeBetween?.(shown.value);
    }

    consumePlayhead?.(position());

    // Record discarded browser time, including whole ticks beyond this frame's budget.
    const droppedThisFrameSeconds =
      elapsedWallSeconds - acceptedWallSeconds + ticksSkipped * shownTickSeconds;

    droppedWallTimeSeconds += droppedThisFrameSeconds;

    recentLossSeconds = Math.max(0, recentLossSeconds - FORGIVEN_LOSS_SHARE * elapsedWallSeconds) + droppedThisFrameSeconds;

    // Held a moment, because the lab can fall behind and catch up many times a second.
    if (droppedThisFrameSeconds > 0 && recentLossSeconds > NOTICED_LOSS_SECONDS) {
      slowUntilMilliseconds = currentTimeMilliseconds + SLOW_NOTICE_MILLISECONDS;
    }

    // Publish the callback's latest tick rather than an intermediate catch-up tick.
    publishReadout();
    reportPlaybackChange();
    return { ok: true };
  }

  // The panels beside the canvas (readouts, events, graphs) are rebuilt by React, which is far dearer than a seek, so they wait for settleSeek.
  function publishSeek(settled: boolean): void {
    publishTimeline();

    if (!settled) {
      seekPublishDue = true;
      return;
    }

    seekPublishDue = false;
    publishRunEvents();
    publishRunCollisions();
    publishReadout(true);
  }

  // The scrubbing has stopped: bring the panels up to the tick shown.
  function settleSeek(): void {
    if (seekJob !== null) {
      settleRequested = true;
    } else if (seekPublishDue && !disposed) {
      publishSeek(true);
    }
  }

  // The run is at the target: the canvas shows it at once, the panels once the scrubbing settles.
  function landSeek(): EngineStatus {
    const job = seekJob;
    seekJob = null;
    consumeRunBranch?.("seek");
    const key = structureKey(world);
    scenePublishDue ||= job?.worldChanged === true || key !== shownStructureKey;
    shownStructureKey = key;
    const status = publishCurrentSnapshot(job?.recordLast === true);

    if (!status.ok) {
      return status;
    }

    keepCheckpoint();

    // The panels wait, but a light on the canvas cannot.
    if (runEvents.length !== publishedEventCount && world.optics?.some((element) => element.kind === "light" && element.turnsOnAt !== undefined) === true) {
      publishRunEvents();
    }

    publishSeek(settleRequested);
    settleRequested = false;
    return { ok: true };
  }

  // An edit, a step or Run during a seek brings the run to its target first.
  function finishSeek(): EngineStatus {
    settleSeek();

    if (seekFrame !== null) {
      playbackBrowser?.cancelFrame(seekFrame);
      seekFrame = null;
    }

    return runSeek(true);
  }

  // Replay toward the target, in slices when the browser can schedule them.
  function runSeek(atOnce = false): EngineStatus {
    const job = seekJob;

    if (job === null) {
      return { ok: true };
    }

    const startedMilliseconds = nowMilliseconds();

    while (runTick < job.toTick) {
      const fed = feedRecordedCommands();
      const advanced = fed.ok ? currentEngine.advance(1) : fed;
      const snapshot = advanced.ok ? copySnapshot() : advanced;

      if (!snapshot.ok) {
        landSeek();
        return snapshot;
      }

      runTick = snapshot.value.tick;

      if (fed.ok && fed.value) {
        refreshWorld();
        job.worldChanged = true;
      }

      if (runTick === job.toTick) {
        job.recordLast = true;
        break;
      }

      recordTick(snapshot.value);
      keepCheckpoint();

      if (!atOnce && playbackBrowser !== undefined && nowMilliseconds() - startedMilliseconds > SEEK_SLICE_MILLISECONDS) {
        publishTimeline();
        seekFrame = playbackBrowser.requestFrame(() => {
          seekFrame = null;
          playbackBrowser.onFrameResult(runSeek());
        });
        return { ok: true };
      }
    }

    return landSeek();
  }

  // Pause and go to a tick the run has reached.
  function seek(toTick: number): EngineStatus {
    const status = activeStatus();

    if (!status.ok) {
      return status;
    }

    if (!Number.isFinite(toTick)) {
      return { ok: false, diagnostics: [{ code: "NONFINITE_NUMBER", path: "timeline.tick", message: "Choose a tick on the timeline." }] };
    }

    if (checkpoints.size === 0) {
      return { ok: true };
    }

    if (playing) {
      pause();
    }

    showRealTick();
    cancelSeek();
    // Edits queued at the pause are no longer on the screen's world.
    const worldChanged = preview !== null;
    preview = null;
    queuedForTick = null;
    const target = Math.min(lastTick, Math.max(0, Math.round(toTick)));

    // The nearest restart state at or before the target, or tick 0 before the minute kept; used when it is behind the run or ahead of it.
    const nearest = Math.max(...[...checkpoints.keys()].filter((tick) => tick <= target));

    if (target < runTick || nearest - runTick > FORWARD_JUMP_TICKS) {
      const point = checkpoints.get(nearest) as Checkpoint;
      const result = currentEngine.restoreRestartState(point.state);

      if (!result.ok) {
        return result;
      }

      runTick = nearest;
      commandCursor = recordedCommands.findIndex((recorded) => recorded.acceptedAtTick >= nearest);
      commandCursor = commandCursor === -1 ? recordedCommands.length : commandCursor;
      showRecorded(point);
      activePull = null;
      refreshWorld();
    }

    seekJob = { fromTick: runTick, toTick: target, recordLast: false, worldChanged };
    return runSeek();
  }

  function sortStart(): void {
    sizeOf = sortBySize(start);
    const sizes = sizesIn(start, sizeOf);
    size = sizes.includes(size) ? size : sizes[0] ?? "room";
  }

  // The start with the objects Reset is about to take away, where they were put; one that overlaps something stays out.
  function lostAdditions(): SceneDefinition | null {
    const now = preview ?? world;
    const kept = new Set(sceneObjects(start).map(({ id }) => id));
    const lost = sceneObjects(now).flatMap(({ id }) => kept.has(id) ? [] : addedObjects.get(id) ?? []);
    const base = lost.some(isPlanet) ? { ...start, environment: now.environment } : start;
    const lostJoints = jointsOf(now).flatMap(({ id }) => jointsOf(start).some((joint) => joint.id === id) ? [] : addedJoints.get(id) ?? []);
    const steps = [...lost.map((object) => (scene: SceneDefinition) => withDrives(withObject(scene, object), now.sinusoidalForces?.filter(({ bodyId }) => bodyId === object.id))), ...lostJoints.map((held) => (scene: SceneDefinition) => withJoint(scene, held))];
    const restored = steps.reduce((scene, step) => {
      const next = step(scene);
      return validateScene(next).ok ? next : scene;
    }, base);
    return restored === base ? null : withFittingTick(restored);
  }

  function reset(): EngineStatus {
    const status = activeStatus();

    if (!status.ok) {
      return status;
    }

    pause();
    showRealTick();
    const lost = lostAdditions();

    const resetResult = currentEngine.reset();

    if (!resetResult.ok) {
      return resetResult;
    }

    // The engine's reset also removed the pull, the run's edits and its queued commands.
    endRun();
    activePull = null;
    handPull = undefined;
    preview = null;
    queuedForTick = null;
    waitingRuns.clear();
    runAdditions.length = 0;
    addedObjects.clear();
    addedJoints.clear();
    undoneAdditions.length = 0;
    runTick = 0;
    hasRestarted = false;
    sortStart();

    // The engine goes back to the start of the run it held last.
    if (same(runStart, start)) {
      showWorld(structuredClone(start));
    } else {
      const startResult = startRun(start);

      if (!startResult.ok) {
        return startResult;
      }
    }

    if (lost !== null) {
      rememberForUndo(lost);
    }

    scenePublishDue = true;
    runEvents = [];
    publishRunEvents();
    runCollisions = [];
    lastTouches = new Map();
    publishRunCollisions();

    droppedWallTimeSeconds = 0;
    slowUntilMilliseconds = 0;
    reportPlaybackChange();

    // Draw and retain the restored tick-zero state immediately.
    const snapshotStatus = publishCurrentSnapshot();

    if (snapshotStatus.ok) {
      publishReadout(true);
    }

    return snapshotStatus;
  }

  // What the camera last left because it was taken away.
  let leftId: string | undefined;

  // Reset, Undo and Redo move the camera only when they take away or bring back something and nothing is in view, and go back to what it left.
  function keepInSight<T extends EngineStatus>(change: () => T): T {
    const objectsNow = (): readonly EditorObject[] => {
      const now = preview === null ? copyWorld() : { ok: true as const, value: preview };
      return now.ok ? sceneObjects(now.value) : [];
    };
    const before = objectsNow();
    const result = change();
    reportPlaybackChange();

    if (!result.ok || viewFrame === undefined) {
      return result;
    }

    const after = objectsNow();
    const view = viewFrame();
    const scene = preview ?? world;
    const missingFrom = (objects: readonly EditorObject[]) => ({ id }: EditorObject): boolean => !objects.some((object) => object.id === id);
    const gone = before.filter(missingFrom(after));
    const back = after.filter(missingFrom(before));
    const returned = back.find(({ id }) => id === leftId);
    const fit = (wanted: LabSize): void => {
      if (sizesIn(preview ?? world, sizeOf).includes(wanted)) {
        showSize(wanted);
      }

      requestCamera?.({ kind: "fit" });
    };

    if (returned !== undefined) {
      leftId = undefined;
      fit(sizeOf.get(returned.id) ?? sizeOfFixed(returned));
    } else if (gone.length + back.length > 0 && after.length > 0 && !after.some((object) => isSeen(object, view, scene))) {
      leftId = (gone.find((object) => isSeen(object, view, scene)) ?? gone[0])?.id;
      fit("room");
    }

    return result;
  }

  // Release the engine and normally release its view as well.
  function dispose(options: { readonly preserveView?: boolean } = {}): EngineStatus {
    if (disposed) {
      return { ok: true };
    }

    // Suppress retained readouts before cleanup pauses the controller.
    disposed = true;
    pause();
    cancelSeek();
    removeVisibilityListener?.();

    if (options.preserveView !== true) {
      releaseView();
    }

    return currentEngine.dispose();
  }

  // Command IDs must be unique per engine run; a counter never repeats even after Reset.
  let nextCommandNumber = 1;

  // Queue a command for the current tick; the engine applies it before the next step.
  function enqueueAtCurrentTick(payload: CommandPayload): EngineResult<{ readonly appliesAtTick: number }> {
    const snapshotResult = copySnapshot();

    if (!snapshotResult.ok) {
      return snapshotResult;
    }

    const tick = snapshotResult.value.tick;
    const command = { commandVersion: 1 as const, id: `lab-command-${nextCommandNumber}`, targetTick: tick, payload };
    beginRecording();
    const result = currentEngine.enqueue(command);

    if (!result.ok) {
      return result;
    }

    nextCommandNumber += 1;
    noteCommand(command.payload);

    // Anything recorded ahead of this tick stops being the future.
    if (tick < lastTick || commandCursor < recordedCommands.length) {
      forkRun();
    }

    recordedCommands.push({ acceptedAtTick: tick, command: structuredClone(command) });
    commandCursor = recordedCommands.length;
    return { ok: true, value: { appliesAtTick: tick } };
  }

  // Whether the engine takes them all, so that an edit is never left half done; the run stays as it was.
  function tryCommands(payloads: readonly CommandPayload[]): EngineStatus {
    const saved = currentEngine.exportRestartState();

    if (!saved.ok) {
      return saved;
    }

    let result: EngineStatus = { ok: true };

    for (const [index, payload] of payloads.entries()) {
      const tried = currentEngine.enqueue({ commandVersion: 1, id: `lab-try-${index}`, targetTick: saved.value.tick, payload });

      if (!tried.ok) {
        result = tried;
        break;
      }
    }

    const restored = currentEngine.restoreRestartState(saved.value);
    return result.ok ? restored : result;
  }

  // Only a playing run can be pulled, so the starting scene is never changed.
  function startPull(bodyId: string, localAnchorMeters: Vector2, targetPositionMeters: Vector2): EngineStatus {
    const status = activeStatus();

    if (!status.ok) {
      return status;
    }

    if (!playing) {
      return { ok: false, diagnostics: [{ code: "OUT_OF_RANGE", path: "pull", message: PULL_NEEDS_RUN }] };
    }

    const ball = world.bodies.find((body) => body.id === bodyId);

    if (ball === undefined) {
      return { ok: false, diagnostics: [{ code: "UNKNOWN_ENTITY_ID", path: "pull.bodyId", message: `Body "${bodyId}" does not exist.`, entityId: bodyId }] };
    }

    if (ball.kind !== "dynamic" || (isSplit(world, sizeOf) && sizeOf.get(bodyId) !== size)) {
      return { ok: false, diagnostics: [{ code: "INVALID_BODY_KIND", path: "pull.bodyId", message: "Only a ball can be pulled.", entityId: bodyId }] };
    }

    const omega = PULL_ANGULAR_FREQUENCY_RADIANS_PER_TICK / tickSeconds();
    const isPoint = ball.shape.kind === "circle" && "point" in ball && ball.point === true;
    const pull: PullSettings = {
      bodyId,
      localAnchorMeters: { ...localAnchorMeters },
      stiffnessNewtonsPerMeter: ball.massKilograms * omega * omega,
      dampingKilogramsPerSecond: 2 * ball.massKilograms * omega,
      maximumForceNewtons: ball.massKilograms * (isPoint ? omega * omega * viewWidthMeters() : PULL_MAXIMUM_ACCELERATION_METERS_PER_SECOND_SQUARED),
    };
    const result = enqueueAtCurrentTick({ kind: "setForceInteraction", interactionId: POINTER_PULL_INTERACTION_ID, ...pull, targetPositionMeters: { ...targetPositionMeters } });

    if (!result.ok) {
      return result;
    }

    activePull = pull;
    return { ok: true };
  }

  // Sending the same interaction ID again replaces the old target.
  function movePull(targetPositionMeters: Vector2): EngineStatus {
    const status = activeStatus();

    if (!status.ok || activePull === null) {
      return status;
    }

    const result = enqueueAtCurrentTick({ kind: "setForceInteraction", interactionId: POINTER_PULL_INTERACTION_ID, ...activePull, targetPositionMeters: { ...targetPositionMeters } });
    return result.ok ? { ok: true } : result;
  }

  // Letting go removes the force; the ball keeps its velocity.
  function endPull(): EngineStatus {
    const status = activeStatus();

    if (!status.ok || activePull === null) {
      return status;
    }

    activePull = null;
    const result = enqueueAtCurrentTick({ kind: "endForceInteraction", interactionId: POINTER_PULL_INTERACTION_ID });
    return result.ok ? { ok: true } : result;
  }

  function missingEntity(path: string, entityId: string): EngineResult<never> {
    return { ok: false, diagnostics: [{ code: "UNKNOWN_ENTITY_ID", path, message: `"${entityId}" does not exist.`, entityId }] };
  }

  function wrongKind(path: string, entityId: string, message: string): EngineResult<never> {
    return { ok: false, diagnostics: [{ code: "INVALID_BODY_KIND", path, message, entityId }] };
  }

  // At tick 0 an edit replaces the start in the same engine; while paused mid-run it is queued for the next boundary.
  function applySceneEdit<T extends { readonly scene: SceneDefinition }>(
    build: (base: SceneDefinition) => EngineResult<T>,
    relaunchBodyId?: string,
    live = false,
  ): EngineResult<T> {
    const status = pausedAuthoringStatus(live);

    if (!status.ok) {
      return status;
    }

    const snapshotResult = copySnapshot();

    if (!snapshotResult.ok) {
      return snapshotResult;
    }

    const tick = snapshotResult.value.tick;
    const begun = hasBegun();
    let base = world;

    // Mid-run edits start from the paused state itself, or from the edits already queued at this pause.
    if (begun) {
      const sceneResult = preview === null ? copyWorld() : { ok: true as const, value: preview };

      if (!sceneResult.ok) {
        return sceneResult;
      }

      base = withRunLooks(sceneResult.value);
    }

    const asked = build(base);

    if (!asked.ok) {
      return asked;
    }

    const built = { ...asked, value: { ...asked.value, scene: withoutLostTargets(fitOptics(base, asked.value.scene)) } };

    if (coversRoom(base, built.value.scene)) {
      return { ok: false, diagnostics: [{ code: "OUT_OF_RANGE", path: "bodies", message: "A planet can't cover other objects." }] };
    }

    if (!begun) {
      const nextScene = withFittingTick(built.value.scene);

      // A real change records the old start for Undo and drops the undone ones; every edit raises the revision, so it is left out.
      const result = replaceStart(nextScene, () => {
        if (same({ ...start, revision: 0 }, { ...nextScene, revision: 0 })) {
          return;
        }

        if (gathered !== "some") {
          rememberForUndo(start);
        }

        if (gathered === "none yet") {
          gathered = "some";
        }
      });
      followView(addedSize(base, nextScene));
      return result.ok ? { ok: true, value: { ...structuredClone(built.value), scene: structuredClone(nextScene) } } : result;
    }

    const { scene: nextScene, lifted } = withLifts(base, built.value.scene, relaunchBodyId);
    const nextSizeOf: SizeOf = new Map([...sizeOf, ...sortBySize(nextScene, { scene: base, sizeOf })]);
    const nextSizes = sizesIn(nextScene, nextSizeOf);
    const isWhole = !isSplit(base, sizeOf) && nextSizes.length === 1;

    const baseRun = runPart(base);
    const lastSizeOf = sizeOf;
    sizeOf = nextSizeOf;

    if (isWhole) {
      size = nextSizes[0] ?? size;
    }

    // Atoms removed from a room, or added to one, need another tick, and a run keeps the one it began with. So this size's clock
    // goes back to 0, from where its things stand. What Reset restores stays as it was.
    let restartScene = nextScene;

    if (tick > 0 && outgrowsTick(baseRun, runPart(nextScene), viewWidthMeters())) {
      const velocities = new Map(base.bodies.flatMap((body) => body.kind === "dynamic" && body.id !== relaunchBodyId ? [[body.id, body.velocity]] : []));
      const bodies = nextScene.bodies.map((body) => body.kind === "dynamic" ? { ...body, velocity: velocities.get(body.id) ?? body.velocity } : body);
      // A drive's times count from the new zero. One under way starts its swing again, because a drive cannot start before zero.
      const passed = snapshotResult.value.simulationTimeSeconds;
      const sinusoidalForces = nextScene.sinusoidalForces?.map((force) => sizeOf.get(force.bodyId) !== size ? force : { ...force, startTimeSeconds: Math.max(0, force.startTimeSeconds - passed), endTimeSeconds: force.endTimeSeconds - passed }).filter((force) => force.endTimeSeconds > 0);
      restartScene = withFittingTick({ ...nextScene, bodies, ...(sinusoidalForces === undefined ? {} : { sinusoidalForces }) }, viewWidthMeters());
    }

    // A scene the engine would refuse as a start goes on as an ordinary edit of the run.
    const restarts = restartScene !== nextScene && validateScene(runPart(restartScene)).ok;

    if (restarts || (tick === 0 && !same(baseRun, runPart(nextScene)))) {
      const lastWorld = world;
      const stopped = restarts ? currentCheckpoint() : undefined;

      if (restarts) {
        currentEngine.reset();
      }

      const result = startRun(restarts ? restartScene : withFittingTick(nextScene, viewWidthMeters()));

      if (!result.ok) {
        sizeOf = lastSizeOf;

        if (stopped !== undefined) {
          currentEngine.restoreRestartState(stopped.state);
        }

        showWorld(lastWorld);
        return result;
      }

      endRun();
      showRecorded(undefined);
      preview = null;
      queuedForTick = null;
      runTick = 0;

      if (restarts) {
        hasRestarted = true;
        drawnFrom = null;
        ticksOwed = 0;
        consumeRunBranch?.("size");
        scenePublishDue = true;
        publishCurrentSnapshot();
        publishRunEvents();
        publishRunCollisions();
      }

      publishTimeline();
    }

    const payloads = tick === 0 || restarts ? [] : runCommandsFor(baseRun, runPart(nextScene), new Set([relaunchBodyId]), lifted);
    const tried = payloads.length > 1 ? tryCommands(payloads) : { ok: true as const };

    if (!tried.ok) {
      sizeOf = lastSizeOf;
      return tried;
    }

    for (const payload of payloads) {
      const result = enqueueAtCurrentTick(payload);

      if (!result.ok) {
        sizeOf = lastSizeOf;
        return result;
      }

      // Even a partly queued edit changes the world at the boundary, so refresh it then.
      queuedForTick = tick;
    }

    // Edits queued earlier at this pause stay in the preview with this one, also when it is of another size and queues nothing here.
    if (payloads.length > 0 || preview !== null) {
      preview = structuredClone(nextScene);
    } else if (!restarts) {
      showWorld({ ...structuredClone(nextScene), numericalProfile: world.numericalProfile });
    }

    noteRunEdit(base, nextScene);
    rememberIds(nextScene);
    const shown = copySnapshot();
    showScene(shown.ok ? shown.value : snapshotResult.value);
    publishReadout(true);
    followView(addedSize(base, nextScene));
    return { ok: true, value: structuredClone({ ...built.value, scene: nextScene }) };
  }

  // An edit that can make something larger: what stands on it is lifted.
  function applyGrowth(build: (base: SceneDefinition) => EngineResult<SceneDraftChange>, relaunchBodyId?: string, live = false): EngineResult<SceneDraftChange> {
    return applySceneEdit<SceneDraftChange>((base) => {
      const built = build(base);

      if (!built.ok) {
        return built;
      }

      const lifted = liftRiders(base, built.value.scene);
      return lifted.ok ? { ok: true, value: { ...built.value, scene: lifted.value } } : lifted;
    }, relaunchBodyId, live);
  }

  function addedSize(before: SceneDefinition, after: SceneDefinition): LabSize | undefined {
    const old = new Set(sceneObjects(before).map(({ id }) => id));
    const added = sceneObjects(after).find(({ id }) => !old.has(id));
    // A region put around a particle is part of its experiment.
    const holdsParticle = added?.kind === "region" && after.bodies.some((body) => sizeOf.get(body.id) === "atom" && holds(added.region, body.pose.positionMeters));
    // Light and text are at home in every size.
    return added === undefined || added.kind === "optic" || added.kind === "text" ? undefined : holdsParticle ? "atom" : sizeOf.get(added.id) ?? sizeOfFixed(added);
  }

  // Whether an edit put a planet over the middle of another moving object, which no engine sees when they run apart.
  function coversRoom(before: SceneDefinition, after: SceneDefinition): boolean {
    const old = new Map(before.bodies.map((body) => [body.id, body]));
    const planets = after.bodies.filter(isPlanet).filter((planet) => !same(old.get(planet.id), planet));
    return planets.some(({ pose, shape }) => after.bodies.some((body) => body.kind === "dynamic" && Math.hypot(body.pose.positionMeters.x - pose.positionMeters.x, body.pose.positionMeters.y - pose.positionMeters.y) < shape.radiusMeters));
  }

  // What an edit adds while a run is under way can be undone, also after Reset has removed it. So can any edit of light or text alone.
  function noteRunEdit(before: SceneDefinition, after: SceneDefinition): void {
    const old = new Map(sceneObjects(before).map((object) => [object.id, object]));
    const oldJoints = new Map(jointsOf(before).map((joint) => [joint.id, joint]));
    const added = [...sceneObjects(after).filter(({ id }) => !old.has(id)), ...jointsOf(after).filter(({ id }) => !oldJoints.has(id))].map(({ id }) => id);
    undoneAdditions.length = 0;

    for (const joint of jointsOf(after)) {
      if (!same(oldJoints.get(joint.id), joint) && (added.includes(joint.id) || addedJoints.has(joint.id))) {
        addedJoints.set(joint.id, structuredClone(heldJoint(joint, after)));
      }
    }

    for (const object of sceneObjects(after)) {
      if (!same(old.get(object.id), object) && (added.includes(object.id) || addedObjects.has(object.id))) {
        addedObjects.set(object.id, structuredClone(object));
      }
    }

    const light = lightStep(before, after);

    if (light !== null) {
      runAdditions.push(light);
    } else if (added.length > 0) {
      runAdditions.push({ ids: added, environment: same(before.environment, after.environment) ? undefined : before.environment });
    }

    startEdited ||= added.length > 0;
  }

  // Take back the last addition, or edit of light or text, made while a run was under way; the time stays.
  function undoAddition(): EngineResult<SceneDefinition> {
    for (let last = runAdditions.pop(); last !== undefined; last = runAdditions.pop()) {
      if ("renamedId" in last) {
        const renamed = stepRename(last, "from");

        if (renamed.ok) {
          undoneAdditions.push(last);
        } else {
          runAdditions.push(last);
        }

        return renamed;
      }

      if ("optics" in last) {
        if (stepLight(preview ?? world, last, "from") === null) {
          continue;
        }

        const kept = runAdditions.length;
        const undone = [...undoneAdditions];
        const result = applySceneEdit((base) => ({ ok: true, value: { scene: stepLight(base, last, "from") ?? base } }), undefined, true);

        if (!result.ok) {
          runAdditions.push(last);
          return result;
        }

        // Taking a step back is not itself a step.
        runAdditions.length = kept;
        undoneAdditions.push(...(hasBegun() ? [...undone, last] : []));
        reportPlaybackChange();
        return { ok: true, value: result.value.scene };
      }

      const { ids, environment } = last;
      const undone = [...undoneAdditions];
      let taken: Exclude<(typeof undone)[number], Rename | LightStep> = { objects: [], joints: [], drives: [], environment: undefined };
      const result = applySceneEdit((base) => {
        const there = ids.filter((id) => hasEntity(base, id));
        const { scene } = deleteEntitiesFromScene(base, there);
        const isGone = ({ id }: Joint): boolean => !jointsOf(scene).some((joint) => joint.id === id);
        taken = { objects: sceneObjects(base).filter(({ id }) => there.includes(id)), joints: jointsOf(base).filter(isGone).map((joint) => heldJoint(joint, base)), drives: base.sinusoidalForces?.filter(({ bodyId }) => there.includes(bodyId)), environment: environment === undefined ? undefined : base.environment };
        return { ok: true, value: { scene: environment === undefined || there.length === 0 ? scene : { ...scene, environment }, isUndone: there.length > 0 } };
      });

      if (!result.ok) {
        runAdditions.push(last);
        return result;
      }

      undoneAdditions.push(...(hasBegun() ? [...undone, ...(result.value.isUndone ? [taken] : [])] : []));

      if (result.value.isUndone) {
        const snapshot = copySnapshot();

        if (snapshot.ok) {
          showScene(snapshot.value);
        }

        return { ok: true, value: result.value.scene };
      }
    }

    return { ok: false, diagnostics: [{ code: "OUT_OF_RANGE", path: "history", message: "There is nothing to undo." }] };
  }

  // Put back what Undo took away last, as it was then.
  function redoAddition(): EngineResult<SceneDefinition> {
    const last = undoneAdditions.at(-1);

    if (last === undefined) {
      return { ok: false, diagnostics: [{ code: "OUT_OF_RANGE", path: "history", message: "There is nothing to redo." }] };
    }

    const left = undoneAdditions.slice(0, -1);

    if ("renamedId" in last) {
      const renamed = stepRename(last, "to");

      if (renamed.ok) {
        undoneAdditions.pop();
        runAdditions.push(last);
      }

      return renamed;
    }

    if ("optics" in last) {
      // The edit itself notes the step for Undo again.
      const result = applySceneEdit((base) => ({ ok: true, value: { scene: stepLight(base, last, "to") ?? base } }), undefined, true);

      if (!result.ok) {
        return result;
      }

      undoneAdditions.push(...(hasBegun() ? left : []));
      reportPlaybackChange();
      return { ok: true, value: result.value.scene };
    }

    const placed = last.objects.flatMap(({ id }) => addedObjects.get(id) ?? []);
    const tied = last.joints.flatMap(({ joint }) => addedJoints.get(joint.id) ?? []);
    const result = applySceneEdit((base) => {
      const scene = withDrives(last.joints.reduce(withJoint, last.objects.reduce(withObject, base)), last.drives);
      return { ok: true, value: { scene: last.environment === undefined ? scene : { ...scene, environment: last.environment } } };
    });

    if (!result.ok) {
      return result;
    }

    if (hasBegun()) {
      undoneAdditions.push(...left);
      // Undo after Reset brings an object back where it was first put, not where it had moved to.
      placed.forEach((object) => addedObjects.set(object.id, object));
      tied.forEach((held) => addedJoints.set(held.joint.id, held));
    }

    const snapshot = copySnapshot();

    if (snapshot.ok) {
      showScene(snapshot.value);
    }

    return { ok: true, value: result.value.scene };
  }

  function setName(id: string, name: string | undefined): void {
    runNames.set(id, name);
    start = renameInScene(start, id, name);
    world = renameInScene(world, id, name);
    preview = preview === null ? null : renameInScene(preview, id, name);
    const added = addedObjects.get(id);

    if (added !== undefined) {
      addedObjects.set(id, added.kind === "text" ? added : added.kind === "region" ? { ...added, region: withName(added.region, name) } : added.kind === "optic" ? { ...added, element: withName(added.element, name) } : withName(added, name));
    }

    const snapshot = shownSnapshot();

    if (snapshot.ok) {
      showScene(snapshot.value);
    }
  }

  // Undo or redo a name given during a run, in the starting scene's history as well, so that Reset keeps the same steps.
  function stepRename({ renamedId, inStart, ...names }: Rename, to: "from" | "to"): EngineResult<SceneDefinition> {
    const status = pausedAuthoringStatus(lightOnly([renamedId]));

    if (!status.ok) {
      return status;
    }

    if (inStart) {
      const [from, onto] = to === "from" ? [undoScenes, redoScenes] : [redoScenes, undoScenes];
      from.pop();
      onto.push(start);
    }

    setName(renamedId, names[to]);
    return { ok: true, value: structuredClone(preview ?? world) };
  }

  function rename(entityId: string, text: string): EngineStatus {
    const status = activeStatus();

    if (!status.ok) {
      return status;
    }

    const thing = namedThings(preview ?? world).find(({ id }) => id === entityId);

    if (thing === undefined) {
      return missingEntity("entityId", entityId);
    }

    const line = (preview ?? world).texts?.find(({ id }) => id === entityId);

    if (line !== undefined) {
      const typed = typedText(text, line.text);
      const result = typed === line.text ? status : editText({ ...line, text: typed });
      return result.ok ? { ok: true } : result;
    }

    const name = typedName(entityId, text);

    if (name === thing.name) {
      return { ok: true };
    }

    if (!playing && !hasBegun() && lastTick === 0) {
      const result = applySceneEdit((base) => ({ ok: true, value: { scene: { ...renameInScene(base, entityId, name), revision: base.revision + 1 } } }));
      return result.ok ? { ok: true } : result;
    }

    const inStart = hasEntity(start, entityId);

    if (inStart) {
      rememberForUndo(start);
    }

    undoneAdditions.length = 0;
    runAdditions.push({ renamedId: entityId, from: thing.name, to: name, inStart });
    startEdited = true;
    setName(entityId, name);
    reportPlaybackChange();
    return { ok: true };
  }

  function rememberForUndo(scene: SceneDefinition): void {
    undoScenes.push(scene);
    undoScenes.splice(0, undoScenes.length - HISTORY_LIMIT);
    redoScenes.length = 0;
  }

  // Make nextScene the start at tick 0; recordHistory runs once the engine has accepted it, before the scene is published.
  function replaceStart(nextScene: SceneDefinition, recordHistory: () => void): EngineStatus {
    const checked = validateScene(nextScene);

    if (!checked.ok) {
      return checked;
    }

    const last = { start, sizeOf, size, world };
    start = structuredClone(nextScene);
    sortStart();
    const result = startRun(start);

    if (!result.ok) {
      ({ start, sizeOf, size } = last);
      showWorld(last.world);
      return result;
    }

    const newStart = start;
    start = last.start;
    recordHistory();
    start = newStart;
    endRun();
    runAdditions.length = 0;
    addedObjects.clear();
    addedJoints.clear();
    undoneAdditions.length = 0;
    runColors.clear();
    runNames.clear();
    startEdited = true;
    rememberIds(nextScene);
    scenePublishDue = true;
    const publishStatus = publishCurrentSnapshot();

    if (!publishStatus.ok) {
      return publishStatus;
    }

    publishReadout(true);
    return { ok: true };
  }

  // Undo moves a start from undoScenes to the current one (the current going to redoScenes); Redo the other way. Only the setup has
  // this history; a run's other edits are undone by Reset.
  function stepHistory(from: SceneDefinition[], to: SceneDefinition[], nothingLeft: string): EngineResult<SceneDefinition> {
    const status = pausedAuthoringStatus();

    if (!status.ok) {
      return status;
    }

    const saved = from.at(-1);

    if (saved === undefined) {
      return { ok: false, diagnostics: [{ code: "OUT_OF_RANGE", path: "history", message: nothingLeft }] };
    }

    // The revision keeps counting up, so every restored start is new to the views keyed by it.
    const restored = { ...saved, revision: start.revision + 1 };
    const result = replaceStart(restored, () => {
      from.pop();
      to.push(start);
    });
    followView();
    return result.ok ? { ok: true, value: structuredClone(restored) } : result;
  }

  function setStartingScene(scene: SceneDefinition): EngineResult<SceneDefinition> {
    const status = pausedAuthoringStatus();

    if (!status.ok) {
      return status;
    }

    if (hasBegun()) {
      const resetStatus = reset();

      if (!resetStatus.ok) {
        return resetStatus;
      }
    }

    const result = applySceneEdit(() => ({ ok: true, value: { scene } }));
    return result.ok ? { ok: true, value: result.value.scene } : result;
  }

  function updateEnvironment(environment: SceneDefinition["environment"]): EngineResult<SceneDefinition> {
    const result = applySceneEdit((base) => ({ ok: true, value: { scene: updateEnvironmentInScene(base, environment) } }), undefined, true);
    return result.ok ? { ok: true, value: result.value.scene } : result;
  }

  // Edits of light and text alone leave a playing run playing.
  function lightOnly(ids: readonly string[]): boolean {
    const { optics = [], texts = [] } = preview ?? world;
    const unfelt = new Set([...optics, ...texts].map(({ id }) => id));
    return ids.length > 0 && ids.every((id) => unfelt.has(id));
  }

  function editOptic(element: OpticalElement): EngineResult<SceneDraftChange> {
    return applySceneEdit<SceneDraftChange>((base) => base.optics?.some(({ id }) => id === element.id) === true
      ? { ok: true, value: { scene: editOpticInScene(base, element), entityId: element.id } }
      : missingEntity("entityId", element.id), undefined, true);
  }

  function editText(line: SceneText): EngineResult<SceneDraftChange> {
    return applySceneEdit<SceneDraftChange>((base) => base.texts?.some(({ id }) => id === line.id) === true
      ? { ok: true, value: { scene: editTextInScene(base, line), entityId: line.id } }
      : missingEntity("entityId", line.id), undefined, true);
  }

  function setMirrored(bodyId: string, mirrored: boolean): EngineResult<SceneDraftChange> {
    return applySceneEdit<SceneDraftChange>((base) => base.bodies.some(({ id }) => id === bodyId)
      ? { ok: true, value: { scene: setMirroredInScene(base, bodyId, mirrored), entityId: bodyId } }
      : missingEntity("bodyId", bodyId), undefined, true);
  }

  function placeEntity(request: PlacementRequest): EngineResult<SceneDraftChange> {
    return applySceneEdit((base) => {
      const problem = placementProblem(base, request);

      if (problem !== null) {
        return { ok: false, diagnostics: [{ code: "OUT_OF_RANGE", path: "joints", message: problem }] };
      }

      return { ok: true, value: placeEntityInScene(base, request, usedIds) };
    }, undefined, request.entityKind === "text" || isOpticKind(request.entityKind));
  }

  function pasteEntities(copies: CopiedGroup, positionMeters: Vector2): EngineResult<SceneGroupChange> {
    return applySceneEdit((base) => ({ ok: true, value: pasteEntitiesInScene(base, copies, positionMeters, usedIds) }), undefined, copies.joints.length === 0 && copies.objects.every(({ kind }) => kind === "optic" || kind === "text"));
  }

  // Mid-run, a flip's mirrored velocity reaches the engine only as a relaunch from where the body is.
  function transformEntity(entityId: string, transform: EntityTransform): EngineResult<SceneDraftChange> {
    return applySceneEdit<SceneDraftChange>((base) => sceneObjects(base).some((object) => object.id === entityId)
      ? { ok: true, value: transformEntityInScene(base, entityId, transform) }
      : missingEntity("entityId", entityId), transform === "flipHorizontal" ? entityId : undefined, lightOnly([entityId]));
  }

  // The form may hold the angle and velocity from before the run, so during one they count only when they were changed.
  function keepMotion(base: SceneDefinition, change: SceneDraftChange, { relaunch = false, turn = false }: MotionEdit): SceneDraftChange {
    const before = base.bodies.find((body) => body.id === change.entityId);

    if (!hasBegun() || before?.kind !== "dynamic") {
      return change;
    }

    const bodies = change.scene.bodies.map((body) => {
      if (body.id !== before.id || body.kind !== "dynamic") {
        return body;
      }

      return { ...body, pose: turn ? body.pose : { ...body.pose, angleRadians: before.pose.angleRadians }, velocity: relaunch ? body.velocity : before.velocity };
    });
    return { ...change, scene: { ...change.scene, bodies } };
  }

  function editMotion(bodyId: string, { massKilograms, velocityMetersPerSecond }: MotionChange): EngineStatus {
    const result = applySceneEdit<{ readonly scene: SceneDefinition }>((base) => {
      const body = base.bodies.find(({ id }) => id === bodyId);

      if (body?.kind !== "dynamic") {
        return missingEntity("bodyId", bodyId);
      }

      const mass = massKilograms ?? body.massKilograms;
      const inertia = body.momentOfInertiaKilogramMetersSquared;
      const edited = {
        ...body,
        massKilograms: mass,
        // The same shape, so its inertia goes with its mass.
        ...(inertia === undefined ? {} : { momentOfInertiaKilogramMetersSquared: inertia * mass / body.massKilograms }),
        velocity: { ...body.velocity, linearMetersPerSecond: velocityMetersPerSecond ?? body.velocity.linearMetersPerSecond },
      };
      return { ok: true, value: { scene: { ...base, revision: base.revision + 1, bodies: base.bodies.map((other) => other.id === bodyId ? edited : other) } } };
    }, velocityMetersPerSecond === undefined ? undefined : bodyId, velocityMetersPerSecond === undefined);
    return result.ok ? { ok: true } : result;
  }

  const goesOn = ({ relaunch = false, turn = false }: MotionEdit): boolean => !relaunch && !turn;

  function updateProjectileProperties(
    projectileId: string,
    properties: ProjectilePlacementProperties,
    options: MotionEdit = {},
  ): EngineResult<SceneDraftChange> {
    if (!Number.isFinite(properties.launchSpeedMetersPerSecond) || properties.launchSpeedMetersPerSecond < 0) {
      return {
        ok: false,
        diagnostics: [{ code: "OUT_OF_RANGE", path: "properties.launchSpeedMetersPerSecond", message: "Launch speed must be a number of 0 or more.", entityId: projectileId }],
      };
    }

    return applyGrowth((base) => {
      const selectedBody = base.bodies.find((body) => body.id === projectileId);

      if (selectedBody === undefined) {
        return missingEntity("projectileId", projectileId);
      }

      if (selectedBody.kind !== "dynamic" || selectedBody.shape.kind !== "circle") {
        return wrongKind("projectileId", projectileId, "These settings only apply to a ball.");
      }

      return { ok: true, value: keepMotion(base, updateProjectileInScene(base, projectileId, properties), options) };
    }, options.relaunch === true ? projectileId : undefined, goesOn(options));
  }

  function updateMovingBoxProperties(
    boxId: string,
    properties: MovingBoxPlacementProperties,
    options: MotionEdit = {},
  ): EngineResult<SceneDraftChange> {
    return applyGrowth((base) => {
      const selectedBody = base.bodies.find((body) => body.id === boxId);

      if (selectedBody === undefined) {
        return missingEntity("boxId", boxId);
      }

      if (selectedBody.kind !== "dynamic" || selectedBody.shape.kind !== "box") {
        return wrongKind("boxId", boxId, "These settings only apply to a moving box.");
      }

      return { ok: true, value: keepMotion(base, updateMovingBoxInScene(base, boxId, properties), options) };
    }, options.relaunch === true ? boxId : undefined, goesOn(options));
  }

  function updateStaticBodyProperties(bodyId: string, properties: RampPlacementProperties): EngineResult<SceneDraftChange> {
    return applyGrowth((base) => {
      const selectedBody = base.bodies.find((body) => body.id === bodyId);

      if (selectedBody === undefined) {
        return missingEntity("bodyId", bodyId);
      }

      if (selectedBody.kind !== "static") {
        return wrongKind("bodyId", bodyId, "These settings only apply to a platform, ramp or ground.");
      }

      return { ok: true, value: updateStaticBodyInScene(base, bodyId, properties) };
    }, undefined, true);
  }

  function updateTrackProperties(trackId: string, properties: TrackProperties): EngineResult<SceneDraftChange> {
    return applySceneEdit<SceneDraftChange>((base) => base.bodies.some((body) => body.id === trackId && body.shape.kind === "track")
      ? { ok: true, value: updateTrackInScene(base, trackId, properties) }
      : missingEntity("trackId", trackId), undefined, true);
  }

  function reshapeTrack(trackId: string, change: TrackReshape): EngineResult<SceneDraftChange> {
    return applyGrowth((base) => {
      const reshaped = reshapeTrackInScene(base, trackId, change);
      return reshaped === undefined ? { ok: false, diagnostics: [{ code: "OUT_OF_RANGE", path: "track", message: "That shape doesn't fit.", entityId: trackId }] } : { ok: true, value: reshaped };
    }, undefined, true);
  }

  function reshapeObject(object: EditorObject): EngineResult<SceneDraftChange> {
    return object.kind === "optic" ? editOptic(object.element) : object.kind === "text" ? editText(object.line) : applyGrowth((base) => hasEntity(base, object.id)
      ? { ok: true, value: reshapeObjectInScene(base, object) }
      : missingEntity("entityId", object.id));
  }

  function updateTargetProperties(targetId: string, properties: TargetPlacementProperties): EngineResult<SceneDraftChange> {
    return applySceneEdit<SceneDraftChange>((base) => base.triggers.some((trigger) => trigger.id === targetId)
      ? { ok: true, value: updateTargetInScene(base, targetId, properties) }
      : missingEntity("targetId", targetId), undefined, true);
  }

  function updateDrive(bodyId: string, properties: DriveProperties | null): EngineResult<SceneDraftChange> {
    return applySceneEdit<SceneDraftChange>((base) => base.bodies.some((body) => body.id === bodyId && body.kind === "dynamic")
      ? { ok: true, value: updateDriveInScene(base, bodyId, properties) }
      : missingEntity("bodyId", bodyId), undefined, true);
  }

  function updateSpringProperties(springId: string, properties: SpringProperties): EngineResult<SceneDraftChange> {
    return applySceneEdit<SceneDraftChange>((base) => base.joints?.some((joint) => joint.id === springId && joint.kind === "spring")
      ? { ok: true, value: updateSpringInScene(base, springId, properties) }
      : missingEntity("springId", springId), undefined, true);
  }

  function updateJointLength(jointId: string, lengthMeters: number): EngineResult<SceneDraftChange> {
    const refused = (message: string): EngineResult<never> => ({ ok: false, diagnostics: [{ code: "OUT_OF_RANGE", path: "lengthMeters", message, entityId: jointId }] });

    if (!Number.isFinite(lengthMeters) || lengthMeters <= 0) {
      return refused("Length must be more than 0.");
    }

    return applySceneEdit<SceneDraftChange>((base) => {
      const joint = base.joints?.find((candidate) => candidate.id === jointId);

      if (joint?.kind === "rod") {
        return { ok: true, value: updateRodLengthInScene(base, jointId, lengthMeters) };
      }

      if (joint?.kind !== "rope") {
        return missingEntity("jointId", jointId);
      }

      // A rope too short to reach stops at the length that does.
      return { ok: true, value: updateRopeLengthInScene(base, jointId, Math.max(lengthMeters, ropeLengthMeters(base.bodies, joint) ?? 0)) };
    }, undefined, true);
  }

  function editField(objectId: string, edit: FieldEdit, options: MotionEdit = {}): EngineResult<SceneDraftChange> {
    return applyGrowth((base) => {
      const object = sceneObjects(base).find((candidate) => candidate.id === objectId);

      if (object === undefined) {
        return missingEntity("objectId", objectId);
      }

      if (edit.kind === "held") {
        if (isFreeBall(object)) {
          heldBalls.set(objectId, object);
        }
      }

      const change = { scene: editFieldObject(base, objectId, edit.kind === "held" ? { ...edit, free: heldBalls.get(objectId) } : edit), entityId: objectId };
      return { ok: true, value: edit.kind === "held" ? change : keepMotion(base, change, options) };
    }, options.relaunch === true ? objectId : undefined, goesOn(options) && edit.kind !== "held");
  }

  function setBodyColor(bodyId: string, color: string | undefined): EngineResult<SceneDraftChange> {
    const status = activeStatus();

    if (!status.ok) {
      return status;
    }

    if (!(preview ?? world).bodies.some((body) => body.id === bodyId)) {
      return missingEntity("bodyId", bodyId);
    }

    showRealTick();
    const snapshotResult = copySnapshot();

    if (!snapshotResult.ok) {
      return snapshotResult;
    }

    if (!playing && !hasBegun()) {
      return applySceneEdit<SceneDraftChange>((base) => ({ ok: true, value: setBodyColorInScene(base, bodyId, color) }));
    }

    runColors.set(bodyId, color);
    start = setBodyColorInScene(start, bodyId, color).scene;
    world = setBodyColorInScene(world, bodyId, color).scene;

    if (preview !== null) {
      preview = setBodyColorInScene(preview, bodyId, color).scene;
    }

    showScene(snapshotResult.value);
    return { ok: true, value: structuredClone(setBodyColorInScene(world, bodyId, color)) };
  }

  function hasEntity(scene: SceneDefinition, entityId: string): boolean {
    return sceneObjects(scene).some((object) => object.id === entityId) || (scene.joints ?? []).some((joint) => joint.id === entityId);
  }

  function moveEntitiesWhilePaused(moves: readonly MoveEntityRequest[]): EngineResult<SceneGroupChange> {
    return applySceneEdit<SceneGroupChange>((base) => {
      const missing = moves.find((move) => !hasEntity(base, move.entityId));

      if (missing !== undefined) {
        return missingEntity("entityId", missing.entityId);
      }

      const change = moveEntitiesInScene(base, moves);

      // Centre on centre, a rope or rod re-fits to no length; report the overlap behind it, not the length.
      if (change.scene.joints?.some((joint) => (joint.kind === "rope" || joint.kind === "rod") && joint.lengthMeters === 0)) {
        return { ok: false, diagnostics: [{ code: "OUT_OF_RANGE", path: "joints", message: "Joined objects can't share one centre." }] };
      }

      return { ok: true, value: change };
    }, undefined, lightOnly(moves.map(({ entityId }) => entityId)));
  }

  function deleteEntities(entityIds: readonly string[]): EngineResult<SceneGroupChange> {
    const result = applySceneEdit<SceneGroupChange>((base) => {
      const missing = entityIds.find((entityId) => !hasEntity(base, entityId));
      return missing === undefined ? { ok: true, value: deleteEntitiesFromScene(base, entityIds) } : missingEntity("entityId", missing);
    }, undefined, lightOnly(entityIds));

    // The engine ends a removed ball's pull; forget it here too.
    if (result.ok && activePull !== null && entityIds.includes(activePull.bodyId)) {
      activePull = null;
    }

    return result;
  }

  const removeVisibilityListener = playbackBrowser?.subscribeVisibilityChange(handleVisibilityChange);
  // Prime retained measurements before making the controller available to the toolbar.
  publishReadout(true);
  publishRunEvents();
  publishRunCollisions();
  reportPlaybackChange();

  return {
    ok: true,
    value: {
      startPull,
      movePull,
      endPull,
      play,
      pause,
      advanceFrame,
      getPlaybackState,
      stepOnce,
      seek,
      settleSeek,
      followView,
      currentRun: runRecord,
      copySnapshot: () => engine.copySnapshot(),
      reset: () => keepInSight(reset),
      dispose,
      copyScene: () => structuredClone(world),
      setStartingScene,
      updateEnvironment,
      placeEntity,
      updateProjectileProperties,
      updateMovingBoxProperties,
      editMotion,
      gatherEdits: (gathering) => { gathered = gathering ? "none yet" : "no"; },
      updateStaticBodyProperties,
      updateTrackProperties,
      reshapeTrack,
      reshapeObject,
      updateTargetProperties,
      updateDrive,
      updateSpringProperties,
      updateJointLength,
      editField,
      editOptic,
      editText,
      setMirrored,
      setBodyColor,
      rename,
      moveEntitiesWhilePaused,
      deleteEntities,
      pasteEntities,
      transformEntity,
      undo: () => keepInSight(() => hasBegun() ? undoAddition() : stepHistory(undoScenes, redoScenes, "There is nothing to undo.")),
      redo: () => keepInSight(() => hasBegun() ? redoAddition() : stepHistory(redoScenes, undoScenes, "There is nothing to redo.")),
    },
  };
}
