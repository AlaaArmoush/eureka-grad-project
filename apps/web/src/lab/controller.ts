// Supplies commands and portable renderer snapshots.
import type {
  BoxShape,
  CircleShape,
  CommandPayload,
  DynamicCircleBody,
  Material,
  Pose,
  Replay,
  ReplayCommand,
  RestartState,
  SceneDefinition,
  Snapshot,
  SnapshotEvent,
  TrackShape,
  Vector2,
} from "@eureka/contracts";
// Supplies the headless engine boundary and typed results.
import {
  surfaceContactGeometry,
  validateScene,
  type AdvanceReceipt,
  type Engine,
  type EngineResult,
  type EngineStatus,
} from "@eureka/engine";

import type { RecordedCollision } from "./collision-readings.js";
import { createSwingRecorder, type SwingRecord, type SwingRecorderState } from "./oscillation-readings.js";

// Supplies the pure scene changes
import {
  placeEntityInScene,
  pasteEntitiesInScene,
  transformEntityInScene,
  placementProblem,
  jointBodyIds,
  type CopiedEntity,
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
  updateProjectileInScene,
  updateMovingBoxInScene,
  updateStaticBodyInScene,
  reshapeTrackInScene,
  updateTrackInScene,
  updateTargetInScene,
  moveEntitiesInScene,
  deleteEntitiesFromScene,
  updateEnvironmentInScene,
  setBodyColorInScene
} from "./authoring.js";
import { editFieldObject, isFixedSource, isFreeBall, isPlanet, sceneObjects, type FieldEdit } from "./field-objects.js";
import { PULL_NEEDS_RUN, tooFastText } from "./lab-messages.js";
import { outgrowsTick, sceneTime, suitedTimescale, timescaleOf, timescaleText, tooFastFor, watchedTime, withFittingTick, withHeld } from "./timescale.js";

// Upper bound on listed events per run, so a long run with many bounces cannot grow the list forever.
export const RUN_EVENT_LIMIT = 100;

const CONTINUING_CONTACT_GAP_TICKS = 6;

// Each try moves a sunk body four times as far as the last, from a billionth of its size to about a sixtieth.
const RAISE_TRIES = 13;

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

// A restart state with what the controller recorded up to the same tick.
interface Checkpoint {
  readonly state: RestartState;
  readonly events: SnapshotEvent[];
  readonly contactTimes: Map<string, number>;
  readonly collisions: RecordedCollision[];
  readonly impactTimes: Map<string, number>;
  readonly swings: SwingRecorderState;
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
  readonly droppedWallTimeSeconds: number;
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
  // Whether Undo and Redo have a starting scene to go back or forward to.
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  // The bodies the run holds still; the scenes above have them as they are when free.
  readonly heldBodyIds: readonly string[];
}

export interface LabController {
  queueRunEdit(payload: CommandPayload): EngineResult<{ readonly appliesAtTick: number }>;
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
  pasteEntities(copies: readonly CopiedEntity[], positionMeters: Vector2): EngineResult<SceneGroupChange>;
  // Rotate a body a quarter turn, level it, or mirror it left-right.
  transformEntity(entityId: string, transform: EntityTransform): EngineResult<SceneDraftChange>;
  updateProjectileProperties(
    projectileId: string,
    properties: ProjectilePlacementProperties,
    // Mid-run only: also relaunch the ball from where it is with the new launch velocity.
    options?: { readonly relaunch?: boolean },
  ): EngineResult<SceneDraftChange>;
  updateMovingBoxProperties(boxId: string, properties: MovingBoxPlacementProperties, options?: { readonly relaunch?: boolean }): EngineResult<SceneDraftChange>;
  updateStaticBodyProperties(
    bodyId: string,
    properties: RampPlacementProperties,
  ): EngineResult<SceneDraftChange>;

  updateTrackProperties(trackId: string, properties: TrackProperties): EngineResult<SceneDraftChange>;
  reshapeTrack(trackId: string, change: TrackReshape): EngineResult<SceneDraftChange>;
  updateTargetProperties(
    targetId: string,
    properties: TargetPlacementProperties,
  ): EngineResult<SceneDraftChange>;
  // Joints and drives change only in the starting scene; null removes the drive.
  updateDrive(bodyId: string, properties: DriveProperties | null): EngineResult<SceneDraftChange>;
  updateSpringProperties(springId: string, properties: SpringProperties): EngineResult<SceneDraftChange>;
  updateRodLength(rodId: string, lengthMeters: number): EngineResult<SceneDraftChange>;
  // Display colour only: at the start it is an undoable setup edit; during a run it also applies while playing and sends no engine command.
  // The edits only charges, particles, planets and field regions have. Except for a point's launch and holding a ball, they also reach a playing run.
  editField(objectId: string, edit: FieldEdit, options?: { readonly relaunch?: boolean }): EngineResult<SceneDraftChange>;
  setBodyColor(bodyId: string, color: string | undefined): EngineResult<SceneDraftChange>;
  // Several objects move, or are deleted, as one edit and one Undo step.
  moveEntitiesWhilePaused(moves: readonly MoveEntityRequest[]): EngineResult<SceneGroupChange>;
  deleteEntities(entityIds: readonly string[]): EngineResult<SceneGroupChange>;
  // Step the starting scene back or forward through its tick-0 edits.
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
  readonly consumeRunEvents?: ((events: readonly SnapshotEvent[]) => void) | undefined;
  readonly consumeRunCollisions?: ((collisions: readonly RecordedCollision[]) => void) | undefined;
  // Each oscillating body's swing so far, sent with every readout.
  readonly consumeSwings?: ((swings: ReadonlyMap<string, SwingRecord>) => void) | undefined;
  // The timeline's position, sent with every readout and while a long seek replays.
  readonly consumeTimeline?: ((timeline: TimelineState) => void) | undefined;
  // The timeline position alone, sent every frame of a run.
  readonly consumePlayhead?: ((position: number) => void) | undefined;
  // The next snapshot lands after a seek ("seek") or the recorded future ahead has just been given up ("fork"), so trails must not treat it as a new run.
  readonly consumeRunBranch?: ((branch: "seek" | "fork") => void) | undefined;
  readonly releaseView: () => void;
  // The simulated time that passes in one second of watching, read every frame; 1 when missing.
  readonly timescaleSeconds?: (() => number) | undefined;
  readonly viewWidthMeters?: (() => number) | undefined;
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

// Turn one authoring edit into engine run commands. A ball's velocity changes only through an explicit relaunch.
function runCommandsFor(before: SceneDefinition, after: SceneDefinition, relaunchBodyId: string | undefined): CommandPayload[] {
  const payloads: CommandPayload[] = [];
  const previousEntities = new Map([...before.bodies, ...before.triggers].map((entity) => [entity.id, entity]));
  const nextEntities = [...after.bodies, ...after.triggers];
  const nextIds = new Set(nextEntities.map((entity) => entity.id));

  if (!same(before.environment, after.environment)) {
    payloads.push({ kind: "setEnvironment", environment: structuredClone(after.environment) });
  }

  if (!same(before.regions ?? [], after.regions ?? [])) {
    payloads.push({ kind: "setRegions", regions: structuredClone(after.regions ?? []) });
  }

  for (const [id, previous] of previousEntities) {
    // A ball that is held or let go becomes another kind of body.
    if (!nextIds.has(id) || nextEntities.some((entity) => entity.id === id && entity.kind !== previous.kind)) {
      payloads.push({ kind: "removeEntity", entityId: id });
    }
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

    const changes: { massKilograms?: number; momentOfInertiaKilogramMetersSquared?: number; material?: Material; pose?: Pose; shape?: CircleShape | BoxShape | TrackShape; chargeCoulombs?: number; attractingMassKilograms?: number } = {};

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

    if (entity.kind === "dynamic" && entity.id === relaunchBodyId) {
      payloads.push({ kind: "launchBody", bodyId: entity.id, positionMeters: { ...entity.pose.positionMeters }, velocity: structuredClone(entity.velocity) });
    }
  }

  return payloads;
}

// The scene as a start the engine accepts. In a run a body sinks a hair into what it rests on, which a start may not, so each such body
// is moved back out, by the least that will do. Undefined when that is not what is wrong.
function asStart(scene: SceneDefinition): SceneDefinition | undefined {
  const triesOf = new Map<string, number>();
  let raised = scene;

  for (;;) {
    const checked = validateScene(raised);

    if (checked.ok) {
      return raised;
    }

    const [problem] = checked.diagnostics;
    const sunk = raised.bodies.find((body) => body.id === problem?.entityId);
    const tries = triesOf.get(sunk?.id ?? "") ?? 0;

    if (problem?.code !== "INVALID_INITIAL_OVERLAP" || sunk?.kind !== "dynamic" || tries === RAISE_TRIES) {
      return undefined;
    }

    triesOf.set(sunk.id, tries + 1);
    const { positionMeters } = sunk.pose;
    const reach = sunk.shape.kind === "circle" ? sunk.shape.radiusMeters : Math.hypot(sunk.shape.widthMeters, sunk.shape.heightMeters) / 2;
    const distance = reach * 1e-9 * 4 ** tries;
    let { x, y } = positionMeters;

    for (const surface of raised.bodies) {
      const contact = surface.kind === "static" ? surfaceContactGeometry({ id: sunk.id, radiusMeters: reach, positionMeters }, surface) : undefined;

      if (contact !== undefined && contact.clearanceMeters < 0 && !validateScene({ ...scene, bodies: [sunk, surface], joints: [], sinusoidalForces: [], triggers: [], regions: [] }).ok) {
        x += distance * contact.normal.x;
        y += distance * contact.normal.y;
      }
    }

    raised = { ...raised, bodies: raised.bodies.map((body) => body.id === sunk.id ? { ...sunk, pose: { ...sunk.pose, positionMeters: { x, y } } } : body) };
  }
}

export function createLabController(options: LabControllerOptions): EngineResult<LabController> {
  const {
    engine, initialScene, consumeSnapshot, consumeBetween, consumeReadout, consumeTick, consumeScene, consumeRunEvents, consumeRunCollisions, consumeSwings, consumeTimeline, consumePlayhead, consumeRunBranch, releaseView,
    timescaleSeconds = () => 1,
    viewWidthMeters = () => 1,
    nowMilliseconds = () => performance.now(),
    playbackBrowser, onPlaybackChange,
  } = options;
  const currentEngine = engine;
  let start = structuredClone(initialScene);
  let world = structuredClone(initialScene);
  // Colours chosen during a run; the engine's own copy of the scene does not have them yet.
  const runColors = new Map<string, string | undefined>();
  let preview: SceneDefinition | null = null;
  let queuedForTick: number | null = null;
  // The bodies too fast for the timescale, which stay out of the run until Reset (see withHeld), and the timescale they were chosen for.
  let heldIds: ReadonlySet<string> = new Set();
  let heldForSeconds: number | null = null;
  let startEdited = false;
  let scenePublishDue = false;
  // The structure of the world the panels were last given.
  let shownStructureKey = "";
  // Starting scenes before each tick-0 edit (newest last), and the ones Undo stepped back from.
  const undoScenes: SceneDefinition[] = [];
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

  function withRunColors(scene: SceneDefinition): SceneDefinition {
    return [...runColors].reduce((painted, [bodyId, color]) => setBodyColorInScene(painted, bodyId, color).scene, scene);
  }

  // The engine's snapshot, with the held particles it was not given.
  function copySnapshot(): EngineResult<Snapshot> {
    const result = currentEngine.getSnapshot();

    if (!result.ok || heldIds.size === 0) {
      return result;
    }

    const given = new Set(result.value.bodies.map((body) => body.id));
    const left = start.bodies.filter(({ id }) => heldIds.has(id) && !given.has(id));
    return { ok: true, value: { ...result.value, bodies: [...result.value.bodies, ...left.map(({ id, pose }) => ({ id, pose, velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 } }))] } };
  }

  // The engine's scene as the lab shows it: with the held bodies as they are when free, their joints and drives, and the run's colours.
  function copyWorld(): EngineResult<SceneDefinition> {
    const result = currentEngine.copyScene();

    if (!result.ok || heldIds.size === 0) {
      return result.ok ? { ok: true, value: withRunColors(result.value) } : result;
    }

    const scene = result.value;
    const running = new Map(scene.bodies.map((body) => [body.id, body]));
    // In the order of the start, then what was added since.
    const bodies = [...new Set([...start.bodies.map(({ id }) => id), ...running.keys()])].flatMap((id) => (heldIds.has(id) ? start.bodies.find((body) => body.id === id) : running.get(id)) ?? []);
    const bodyIds = new Set(bodies.map((body) => body.id));
    const isShown = (ids: readonly string[]): boolean => ids.some((id) => heldIds.has(id)) && ids.every((id) => bodyIds.has(id));
    const joints = [...(scene.joints ?? []), ...(start.joints ?? []).filter((joint) => isShown(jointBodyIds(joint)))];
    const sinusoidalForces = [...(scene.sinusoidalForces ?? []), ...(start.sinusoidalForces ?? []).filter(({ bodyId }) => isShown([bodyId]))];
    return {
      ok: true,
      value: withRunColors({
        ...scene,
        bodies,
        ...(joints.length === 0 ? {} : { joints }),
        ...(sinusoidalForces.length === 0 ? {} : { sinusoidalForces }),
      }),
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
    return structuredClone({ scene: world, start, preview, queuedForTick, startEdited, canUndo: undoScenes.length > 0, canRedo: redoScenes.length > 0, heldBodyIds: [...heldIds] });
  }

  const initialSnapshot = copySnapshot();
  if (!initialSnapshot.ok) {
    return initialSnapshot;
  }

  const swingRecorder = createSwingRecorder();
  swingRecorder.observe(world, initialSnapshot.value);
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
  let pendingFrameHandle: number | null = null;
  let lastReportedPlaybackState: PlaybackState | undefined;
  // Track the last retained readout's browser timestamp.
  let lastReadoutTimeMilliseconds = Number.NEGATIVE_INFINITY;
  // The engine reports an event only on its own tick, so the run's events are kept here until Reset.
  let runEvents: SnapshotEvent[] = [];
  let activePull: PullSettings | null = null;
  // Last reported contact time for each ball–surface pair.
  let lastContactTimes = new Map<string, number>();

  function publishRunEvents(): void {
    consumeRunEvents?.(runEvents.slice());
  }

  // A ball resting or sliding on a surface keeps being reported; list only the first report of each contact.
  function recordRunEvents(snapshot: Snapshot): void {
    const newEvents: SnapshotEvent[] = [];

    for (const event of snapshot.events) {
      if (event.kind === "groundContact") {
        const pair = `${event.bodyId}:${event.surfaceBodyId}`;
        const previousTime = lastContactTimes.get(pair);
        lastContactTimes.set(pair, event.timeSeconds);

        // Reports this close together are the same contact continuing, not a new hit.
        if (previousTime !== undefined && event.timeSeconds - previousTime <= CONTINUING_CONTACT_GAP_TICKS * tickSeconds()) {
          continue;
        }
      }

      newEvents.push(event);
    }

    const room = RUN_EVENT_LIMIT - runEvents.length;

    if (newEvents.length === 0 || room <= 0) {
      return;
    }

    runEvents.push(...structuredClone(newEvents.slice(0, room)));
    publishRunEvents();
  }

  let runCollisions: RecordedCollision[] = [];
  let lastImpactTimes = new Map<string, number>();

  function publishRunCollisions(): void {
    consumeRunCollisions?.(runCollisions.slice());
  }

  // Objects resting together keep being reported; list only the first report of each impact.
  function recordRunCollisions(snapshot: Snapshot): void {
    let recorded = false;

    for (const contact of snapshot.contacts ?? []) {
      const pairKey = [contact.bodyAId, contact.bodyBId].sort().join(":");
      const previousTime = lastImpactTimes.get(pairKey);
      lastImpactTimes.set(pairKey, contact.timeSeconds);

      if (runCollisions.length >= RUN_EVENT_LIMIT || (previousTime !== undefined && contact.timeSeconds - previousTime <= CONTINUING_CONTACT_GAP_TICKS * tickSeconds())) {
        continue;
      }

      // Shared, not copied: snapshots never change and an edit replaces the world, so a recorded impact stays as it was.
      runCollisions.push({ contact, bodies: world.bodies, losses: snapshot.collisionEnergyLosses, stepSeconds: world.numericalProfile.fixedTimeStepSeconds });
      recorded = true;
    }

    if (recorded) {
      publishRunCollisions();
    }
  }

  // The run on the timeline: restart states with what was recorded up to them, and every command the run accepted, in order.
  const checkpoints = new Map<number, Checkpoint>();
  let recordedCommands: ReplayCommand[] = [];
  // How many of them the engine has been given; the rest are the recorded future, given when the run reaches their tick.
  let commandCursor = 0;
  let capturedCount = 0;
  let checkpointSpacing = CHECKPOINT_TICKS;
  let runTick = initialSnapshot.value.tick;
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

  function captureCheckpoint(): void {
    if (checkpoints.has(runTick)) {
      return;
    }

    const exported = currentEngine.exportRestartState();

    if (!exported.ok) {
      return;
    }

    // Recorded events and impacts are never changed once listed, so the lists are copied and their items shared.
    checkpoints.set(exported.value.tick, {
      state: exported.value,
      events: runEvents.slice(),
      contactTimes: new Map(lastContactTimes),
      collisions: runCollisions.slice(),
      impactTimes: new Map(lastImpactTimes),
      swings: swingRecorder.save(),
    });
    capturedCount += 1;

    // Re-measured now and then: a scene gains bodies and events.
    if (capturedCount % 16 === 1) {
      const windowCheckpoints = CHECKPOINT_WINDOW_TICKS / CHECKPOINT_TICKS;
      checkpointSpacing = Math.max(CHECKPOINT_TICKS, CHECKPOINT_TICKS * Math.ceil(windowCheckpoints * JSON.stringify(exported.value).length / CHECKPOINT_BUDGET_CHARACTERS));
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
  }

  function refreshWorld(): void {
    const sceneResult = copyWorld();

    if (sceneResult.ok) {
      world = sceneResult.value;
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

      edited ||= command.payload.kind !== "setForceInteraction" && command.payload.kind !== "endForceInteraction";
      commandCursor += 1;
    }

    return { ok: true, value: edited };
  }

  function seekingFailure(): EngineResult<never> {
    return { ok: false, diagnostics: [{ code: "OUT_OF_RANGE", path: "timeline", message: "Wait for the timeline to finish." }] };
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

  // Protect the starting scene from physical edits during an active run. A live edit may join a playing run once it has begun.
  function pausedAuthoringStatus(live = false): EngineStatus {
    settleSeek();
    showRealTick();
    const status = activeStatus();

    if (status.ok && seekJob !== null) {
      return seekingFailure();
    }

    if (!status.ok || !playing || (live && runTick > 0)) {
      return status;
    }

    return {
      ok: false,
      diagnostics: [{
        code: "OUT_OF_RANGE",
        path: "playback.playing",
        message: "Pause the run before changing the scene.",
      }],
    };
  }

  function getPlaybackState(): PlaybackState {
    return {
      playing,
      unableToMaintainRealTimeSpeed: slowUntilMilliseconds > lastFrameTimeMilliseconds,
      droppedWallTimeSeconds,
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
      previous.unableToMaintainRealTimeSpeed === next.unableToMaintainRealTimeSpeed;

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

  // A particle alone is timed by the view it is watched in, which is known only when the run starts.
  function fitTickToView(): void {
    if (runTick !== 0 || checkpoints.size > 0 || sceneTime(start) !== undefined) {
      return;
    }

    const fitted = withFittingTick(start, viewWidthMeters());

    if (fitted !== start && currentEngine.setInitialScene(fitted).ok) {
      start = structuredClone(fitted);
      world = structuredClone(fitted);
      scenePublishDue = true;
    }
  }

  // Decide what the run holds still: when it starts, and again when the timescale has changed since. A change to that ends the run as an
  // edit that needs another tick does, with the scene as it stands for a new start.
  function holdTooFast(): EngineStatus {
    const timescale = timescaleSeconds();
    const fresh = runTick === 0 && checkpoints.size === 0;

    if (!fresh && timescale === heldForSeconds) {
      return { ok: true };
    }

    const now = runTick === 0 ? { ok: true as const, value: start } : preview === null ? copyWorld() : { ok: true as const, value: preview };

    if (!now.ok) {
      return now;
    }

    const nextIds = tooFastFor(now.value, timescale);

    if (nextIds === undefined) {
      return { ok: false, diagnostics: [{ code: "OUT_OF_RANGE", path: "timescale", message: tooFastText(timescaleText(timescaleOf(timescale)), timescaleText(suitedTimescale(watchedTime(now.value, timescale) ?? 1))) }] };
    }

    heldForSeconds = timescale;

    if (nextIds.size === heldIds.size && [...nextIds].every((id) => heldIds.has(id))) {
      return { ok: true };
    }

    if (!fresh) {
      const ended = runTick === 0 ? reset() : restartFrom(now.value);

      if (ended === undefined || !ended.ok) {
        return ended ?? { ok: true };
      }
    }

    const running = withFittingTick(withHeld(start, nextIds), viewWidthMeters());
    const result = currentEngine.setInitialScene(running);

    if (result.ok) {
      heldIds = nextIds;
      world = { ...structuredClone(start), numericalProfile: running.numericalProfile };
      scenePublishDue = true;
    }

    return result;
  }

  function play(): EngineStatus {
    const status = activeStatus();

    if (!status.ok || playing) {
      return status;
    }

    if (seekJob !== null) {
      return seekingFailure();
    }

    settleSeek();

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

    const held = holdTooFast();

    if (!held.ok) {
      return held;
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
    recordRunEvents(snapshot);
    recordRunCollisions(snapshot);
    swingRecorder.observe(world, snapshot);
  }

  // record is false when the tick was already recorded, as at a restored restart state.
  function publishCurrentSnapshot(record = true): EngineStatus {
    const snapshotResult = copySnapshot();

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

  // Allow manual stepping only while playback is paused.
  function stepOnce(): EngineResult<AdvanceReceipt> {
    const status = activeStatus();

    if (!status.ok) {
      return status;
    }

    if (playing) {
      return {
        ok: false,
        diagnostics: [{
          code: "OUT_OF_RANGE",
          path: "playback.playing",
          message: "Pause the run before stepping.",
        }],
      };
    }

    if (seekJob !== null) {
      return seekingFailure();
    }

    settleSeek();

    // The engine has already run the tick that slow playback was drawing toward.
    if (showRealTick()) {
      return { ok: true, value: { lastValidTick: runTick } };
    }

    if (runTick === 0 && checkpoints.size === 0) {
      // One tick is never too fast, so a step also starts what Run would not.
      holdTooFast();
      fitTickToView();
    }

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

    // A run already under way goes on, only slower, when all of it is too fast for the new scale.
    if (timescaleSeconds() !== heldForSeconds) {
      holdTooFast();
      heldForSeconds = timescaleSeconds();

      if (!playing) {
        return play();
      }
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
    publishSeek(settleRequested);
    settleRequested = false;
    return { ok: true };
  }

  // Replay toward the target, in slices when the browser can schedule them.
  function runSeek(): EngineStatus {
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

      if (playbackBrowser !== undefined && nowMilliseconds() - startedMilliseconds > SEEK_SLICE_MILLISECONDS) {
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
      runEvents = point.events.slice();
      lastContactTimes = new Map(point.contactTimes);
      runCollisions = point.collisions.slice();
      lastImpactTimes = new Map(point.impactTimes);
      swingRecorder.load(point.swings);
      activePull = null;
      refreshWorld();
    }

    // Edits queued at the pause are no longer on the screen's world.
    const worldChanged = preview !== null;
    preview = null;
    queuedForTick = null;
    seekJob = { fromTick: runTick, toTick: target, recordLast: false, worldChanged };
    return runSeek();
  }

  function reset(): EngineStatus {
    const status = activeStatus();

    if (!status.ok) {
      return status;
    }

    pause();
    showRealTick();

    const resetResult = currentEngine.reset();

    if (!resetResult.ok) {
      return resetResult;
    }

    heldForSeconds = null;

    if (heldIds.size > 0) {
      heldIds = new Set();
      const freed = currentEngine.setInitialScene(start);

      if (!freed.ok) {
        return freed;
      }
    }

    // The engine's reset also removed the pull, the run's edits and its queued commands.
    endRun();
    activePull = null;
    world = structuredClone(start);
    preview = null;
    queuedForTick = null;
    scenePublishDue = true;
    runEvents = [];
    lastContactTimes = new Map();
    publishRunEvents();
    runCollisions = [];
    lastImpactTimes = new Map();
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

    // Anything recorded ahead of this tick stops being the future.
    if (tick < lastTick || commandCursor < recordedCommands.length) {
      forkRun();
    }

    recordedCommands.push({ acceptedAtTick: tick, command: structuredClone(command) });
    commandCursor = recordedCommands.length;
    return { ok: true, value: { appliesAtTick: tick } };
  }

  function queueRunEdit(payload: CommandPayload): EngineResult<{ readonly appliesAtTick: number }> {
    // A run can only change while paused, like every other edit.
    const status = pausedAuthoringStatus();

    if (!status.ok) {
      return status;
    }

    const snapshotResult = copySnapshot();

    if (!snapshotResult.ok) {
      return snapshotResult;
    }

    // At tick zero an edit belongs to the starting scene, which Reset must keep.
    if (snapshotResult.value.tick === 0) {
      return {
        ok: false,
        diagnostics: [{ code: "OUT_OF_RANGE", path: "playback.tick", message: "Press Step or Run first: before the run starts, edits change the starting scene." }],
      };
    }

    return enqueueAtCurrentTick(payload);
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

    if (ball.kind !== "dynamic" || heldIds.has(bodyId)) {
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
    let base = world;

    // Mid-run edits start from the paused state itself, or from the edits already queued at this pause.
    if (tick > 0) {
      const sceneResult = preview === null ? copyWorld() : { ok: true as const, value: preview };

      if (!sceneResult.ok) {
        return sceneResult;
      }

      base = withRunColors(sceneResult.value);
    }

    const built = build(base);

    if (!built.ok) {
      return built;
    }

    if (tick === 0) {
      const nextScene = withFittingTick(built.value.scene);

      // A real change records the old start for Undo and drops the undone ones; every edit raises the revision, so it is left out.
      const result = replaceStart(nextScene, () => {
        if (same({ ...start, revision: 0 }, { ...nextScene, revision: 0 })) {
          return;
        }

        rememberForUndo(start);
      });
      return result.ok ? { ok: true, value: { ...structuredClone(built.value), scene: structuredClone(nextScene) } } : result;
    }

    const nextScene = built.value.scene;

    if (base.bodies.some((body) => heldIds.has(body.id) && !same(body, nextScene.bodies.find(({ id }) => id === body.id)))) {
      return { ok: false, diagnostics: [{ code: "RUN_IN_PROGRESS", path: "bodies", message: "Press Reset to change or remove an object that is held." }] };
    }

    // Atoms removed from a room, or added to one, need another tick, and a run keeps the one it began with. So the run ends here and
    // the scene as it stands, with the edit, becomes the new start; Undo brings the old start back.
    if (outgrowsTick(withHeld(base, heldIds), withHeld(nextScene, heldIds), viewWidthMeters())) {
      const velocities = new Map(base.bodies.flatMap((body) => body.kind === "dynamic" && body.id !== relaunchBodyId ? [[body.id, body.velocity]] : []));
      const bodies = nextScene.bodies.map((body) => body.kind === "dynamic" ? { ...body, velocity: velocities.get(body.id) ?? body.velocity } : body);
      const wasPlaying = playing;
      const replaced = restartFrom({ ...nextScene, bodies });

      if (replaced?.ok === true && wasPlaying) {
        play();
      }

      // A scene the engine would refuse as a start goes on as an ordinary edit of the run.
      if (replaced !== undefined) {
        return replaced.ok ? { ok: true, value: { ...structuredClone(built.value), scene: structuredClone(start) } } : replaced;
      }
    }

    // The engine has no run command for pins and ropes, so they change only in the starting scene.
    // A body removed mid-run may still take its own joints with it; the engine drops those itself.
    const keptJoints = (base.joints ?? []).filter((joint) => jointBodyIds(joint).every((id) => nextScene.bodies.some((body) => body.id === id)));

    if (!same(keptJoints, nextScene.joints ?? [])) {
      return { ok: false, diagnostics: [{ code: "RUN_IN_PROGRESS", path: "joints", message: "Press Reset to add, move or remove pins, ropes, rods, springs and pulleys." }] };
    }

    // Drives likewise; a removed body takes its own with it.
    const keptForces = (base.sinusoidalForces ?? []).filter((force) => nextScene.bodies.some((body) => body.id === force.bodyId));

    if (!same(keptForces, nextScene.sinusoidalForces ?? [])) {
      return { ok: false, diagnostics: [{ code: "RUN_IN_PROGRESS", path: "sinusoidalForces", message: "Press Reset to change a drive." }] };
    }

    const payloads = runCommandsFor(base, nextScene, relaunchBodyId);

    for (const payload of payloads) {
      const result = enqueueAtCurrentTick(payload);

      if (!result.ok) {
        return result;
      }

      // Even a partly queued edit changes the world at the boundary, so refresh it then.
      queuedForTick = tick;
    }

    if (payloads.length > 0) {
      preview = structuredClone(nextScene);
      rememberIds(nextScene);
      showScene(snapshotResult.value);
    }

    return { ok: true, value: structuredClone(built.value) };
  }

  function rememberForUndo(scene: SceneDefinition): void {
    undoScenes.push(scene);
    undoScenes.splice(0, undoScenes.length - HISTORY_LIMIT);
    redoScenes.length = 0;
  }

  // End the run and make the scene as it stands the new start; Undo brings the old one back. Undefined, with the run left as it is, when
  // the engine would refuse that start.
  function restartFrom(scene: SceneDefinition): EngineStatus | undefined {
    const snapshotResult = copySnapshot();

    if (!snapshotResult.ok) {
      return snapshotResult;
    }

    // A drive's times count from the new zero. One under way starts its swing again, because a drive cannot start before zero.
    const { simulationTimeSeconds } = snapshotResult.value;
    const sinusoidalForces = scene.sinusoidalForces?.map((force) => ({ ...force, startTimeSeconds: Math.max(0, force.startTimeSeconds - simulationTimeSeconds), endTimeSeconds: force.endTimeSeconds - simulationTimeSeconds })).filter((force) => force.endTimeSeconds > 0);
    const newStart = asStart(withFittingTick({ ...scene, ...(sinusoidalForces === undefined ? {} : { sinusoidalForces }) }, viewWidthMeters()));

    if (newStart === undefined) {
      return undefined;
    }

    const oldStart = start;
    const ended = reset();
    return ended.ok ? replaceStart(newStart, () => rememberForUndo(oldStart)) : ended;
  }

  // Make nextScene the start at tick 0; recordHistory runs once the engine has accepted it, before the scene is published.
  function replaceStart(nextScene: SceneDefinition, recordHistory: () => void): EngineStatus {
    const result = currentEngine.setInitialScene(nextScene);

    if (!result.ok) {
      return result;
    }

    recordHistory();
    endRun();
    heldIds = new Set();
    heldForSeconds = null;
    runColors.clear();
    start = structuredClone(nextScene);
    world = structuredClone(nextScene);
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

  // Undo moves a start from undoScenes to the current one (the current going to redoScenes); Redo the other way.
  function stepHistory(from: SceneDefinition[], to: SceneDefinition[], nothingLeft: string): EngineResult<SceneDefinition> {
    const status = pausedAuthoringStatus();

    if (!status.ok) {
      return status;
    }

    const snapshotResult = copySnapshot();

    if (!snapshotResult.ok) {
      return snapshotResult;
    }

    // Only the setup has a history; a run's edits are undone by Reset.
    if (snapshotResult.value.tick > 0) {
      return { ok: false, diagnostics: [{ code: "RUN_IN_PROGRESS", path: "history", message: "Press Reset to undo or redo setup changes." }] };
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
    return result.ok ? { ok: true, value: structuredClone(restored) } : result;
  }

  function setStartingScene(scene: SceneDefinition): EngineResult<SceneDefinition> {
    const status = pausedAuthoringStatus();

    if (!status.ok) {
      return status;
    }

    const snapshotResult = copySnapshot();

    if (snapshotResult.ok && snapshotResult.value.tick > 0) {
      const resetStatus = reset();

      if (!resetStatus.ok) {
        return resetStatus;
      }
    }

    const result = applySceneEdit(() => ({ ok: true, value: { scene } }));
    return result.ok ? { ok: true, value: result.value.scene } : result;
  }

  function updateEnvironment(environment: SceneDefinition["environment"]): EngineResult<SceneDefinition> {
    const result = applySceneEdit((base) => ({ ok: true, value: { scene: updateEnvironmentInScene(base, environment) } }));
    return result.ok ? { ok: true, value: result.value.scene } : result;
  }

  function placeEntity(request: PlacementRequest): EngineResult<SceneDraftChange> {
    return applySceneEdit((base) => {
      const problem = placementProblem(base, request);

      if (problem !== null) {
        return { ok: false, diagnostics: [{ code: "OUT_OF_RANGE", path: "joints", message: problem }] };
      }

      return { ok: true, value: placeEntityInScene(base, request, usedIds) };
    });
  }

  function pasteEntities(copies: readonly CopiedEntity[], positionMeters: Vector2): EngineResult<SceneGroupChange> {
    return applySceneEdit((base) => ({ ok: true, value: pasteEntitiesInScene(base, copies, positionMeters, usedIds) }));
  }

  // Mid-run, a flip's mirrored velocity reaches the engine only as a relaunch from where the body is.
  function transformEntity(entityId: string, transform: EntityTransform): EngineResult<SceneDraftChange> {
    return applySceneEdit<SceneDraftChange>((base) => base.bodies.some((body) => body.id === entityId)
      ? { ok: true, value: transformEntityInScene(base, entityId, transform) }
      : missingEntity("entityId", entityId), transform === "flipHorizontal" ? entityId : undefined);
  }

  function updateProjectileProperties(
    projectileId: string,
    properties: ProjectilePlacementProperties,
    options: { readonly relaunch?: boolean } = {},
  ): EngineResult<SceneDraftChange> {
    if (!Number.isFinite(properties.launchSpeedMetersPerSecond) || properties.launchSpeedMetersPerSecond < 0) {
      return {
        ok: false,
        diagnostics: [{ code: "OUT_OF_RANGE", path: "properties.launchSpeedMetersPerSecond", message: "Launch speed must be a number of 0 or more.", entityId: projectileId }],
      };
    }

    return applySceneEdit<SceneDraftChange>((base) => {
      const selectedBody = base.bodies.find((body) => body.id === projectileId);

      if (selectedBody === undefined) {
        return missingEntity("projectileId", projectileId);
      }

      if (selectedBody.kind !== "dynamic" || selectedBody.shape.kind !== "circle") {
        return wrongKind("projectileId", projectileId, "These settings only apply to a ball.");
      }

      return { ok: true, value: updateProjectileInScene(base, projectileId, properties) };
    }, options.relaunch === true ? projectileId : undefined);
  }

  function updateMovingBoxProperties(
    boxId: string,
    properties: MovingBoxPlacementProperties,
    options: { readonly relaunch?: boolean } = {},
  ): EngineResult<SceneDraftChange> {
    return applySceneEdit<SceneDraftChange>((base) => {
      const selectedBody = base.bodies.find((body) => body.id === boxId);

      if (selectedBody === undefined) {
        return missingEntity("boxId", boxId);
      }

      if (selectedBody.kind !== "dynamic" || selectedBody.shape.kind !== "box") {
        return wrongKind("boxId", boxId, "These settings only apply to a moving box.");
      }

      return { ok: true, value: updateMovingBoxInScene(base, boxId, properties) };
    }, options.relaunch === true ? boxId : undefined);
  }

  function updateStaticBodyProperties(bodyId: string, properties: RampPlacementProperties): EngineResult<SceneDraftChange> {
    return applySceneEdit<SceneDraftChange>((base) => {
      const selectedBody = base.bodies.find((body) => body.id === bodyId);

      if (selectedBody === undefined) {
        return missingEntity("bodyId", bodyId);
      }

      if (selectedBody.kind !== "static") {
        return wrongKind("bodyId", bodyId, "These settings only apply to a platform, ramp or ground.");
      }

      return { ok: true, value: updateStaticBodyInScene(base, bodyId, properties) };
    });
  }

  function updateTrackProperties(trackId: string, properties: TrackProperties): EngineResult<SceneDraftChange> {
    return applySceneEdit<SceneDraftChange>((base) => base.bodies.some((body) => body.id === trackId && body.shape.kind === "track")
      ? { ok: true, value: updateTrackInScene(base, trackId, properties) }
      : missingEntity("trackId", trackId));
  }

  function reshapeTrack(trackId: string, change: TrackReshape): EngineResult<SceneDraftChange> {
    return applySceneEdit<SceneDraftChange>((base) => {
      const reshaped = reshapeTrackInScene(base, trackId, change);
      return reshaped === undefined ? { ok: false, diagnostics: [{ code: "OUT_OF_RANGE", path: "track", message: "That shape doesn't fit.", entityId: trackId }] } : { ok: true, value: reshaped };
    });
  }

  function updateTargetProperties(targetId: string, properties: TargetPlacementProperties): EngineResult<SceneDraftChange> {
    return applySceneEdit<SceneDraftChange>((base) => base.triggers.some((trigger) => trigger.id === targetId)
      ? { ok: true, value: updateTargetInScene(base, targetId, properties) }
      : missingEntity("targetId", targetId));
  }

  function updateDrive(bodyId: string, properties: DriveProperties | null): EngineResult<SceneDraftChange> {
    return applySceneEdit<SceneDraftChange>((base) => base.bodies.some((body) => body.id === bodyId && body.kind === "dynamic")
      ? { ok: true, value: updateDriveInScene(base, bodyId, properties) }
      : missingEntity("bodyId", bodyId));
  }

  function updateSpringProperties(springId: string, properties: SpringProperties): EngineResult<SceneDraftChange> {
    return applySceneEdit<SceneDraftChange>((base) => base.joints?.some((joint) => joint.id === springId && joint.kind === "spring")
      ? { ok: true, value: updateSpringInScene(base, springId, properties) }
      : missingEntity("springId", springId));
  }

  function updateRodLength(rodId: string, lengthMeters: number): EngineResult<SceneDraftChange> {
    if (!Number.isFinite(lengthMeters) || lengthMeters <= 0) {
      return { ok: false, diagnostics: [{ code: "OUT_OF_RANGE", path: "lengthMeters", message: "Length must be more than 0.", entityId: rodId }] };
    }

    return applySceneEdit<SceneDraftChange>((base) => base.joints?.some((joint) => joint.id === rodId && joint.kind === "rod")
      ? { ok: true, value: updateRodLengthInScene(base, rodId, lengthMeters) }
      : missingEntity("rodId", rodId));
  }

  function editField(objectId: string, edit: FieldEdit, options: { readonly relaunch?: boolean } = {}): EngineResult<SceneDraftChange> {
    return applySceneEdit<SceneDraftChange>((base) => {
      const object = sceneObjects(base).find((candidate) => candidate.id === objectId);

      if (object === undefined) {
        return missingEntity("objectId", objectId);
      }

      if (edit.kind === "held") {
        // During a run the engine would drop the joints of a body that changes kind.
        if (runTick > 0 && base.joints?.some((joint) => jointBodyIds(joint).includes(objectId))) {
          return { ok: false, diagnostics: [{ code: "RUN_IN_PROGRESS", path: "joints", message: "Press Reset to hold or let go of a joined ball." }] };
        }

        if (isFreeBall(object)) {
          heldBalls.set(objectId, object);
        }
      }

      return { ok: true, value: { scene: editFieldObject(base, objectId, edit.kind === "held" ? { ...edit, free: heldBalls.get(objectId) } : edit), entityId: objectId } };
    }, options.relaunch === true ? objectId : undefined, edit.kind !== "point" && edit.kind !== "held");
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

    if (!playing && snapshotResult.value.tick === 0) {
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
        return { ok: false, diagnostics: [{ code: "INVALID_INITIAL_OVERLAP", path: "joints", message: "Joined objects can't share one centre." }] };
      }

      return { ok: true, value: change };
    }, undefined, moves.every((move) => sceneObjects(world).some((object) => object.id === move.entityId && isFixedSource(object))));
  }

  function deleteEntities(entityIds: readonly string[]): EngineResult<SceneGroupChange> {
    const result = applySceneEdit<SceneGroupChange>((base) => {
      const missing = entityIds.find((entityId) => !hasEntity(base, entityId));
      return missing === undefined ? { ok: true, value: deleteEntitiesFromScene(base, entityIds) } : missingEntity("entityId", missing);
    });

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
      queueRunEdit,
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
      currentRun: runRecord,
      copySnapshot,
      reset,
      dispose,
      copyScene: () => structuredClone(world),
      setStartingScene,
      updateEnvironment,
      placeEntity,
      updateProjectileProperties,
      updateMovingBoxProperties,
      updateStaticBodyProperties,
      updateTrackProperties,
      reshapeTrack,
      updateTargetProperties,
      updateDrive,
      updateSpringProperties,
      updateRodLength,
      editField,
      setBodyColor,
      moveEntitiesWhilePaused,
      deleteEntities,
      pasteEntities,
      transformEntity,
      undo: () => stepHistory(undoScenes, redoScenes, "There is nothing to undo."),
      redo: () => stepHistory(redoScenes, undoScenes, "There is nothing to redo."),
    },
  };
}
