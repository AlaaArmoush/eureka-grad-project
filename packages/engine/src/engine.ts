// The engine the app talks to. It owns one run: the committed world, the queue of user commands and the
// running totals. Each tick it copies the world, applies the commands due now (commands.ts), lets stepping.ts
// simulate the copy, checks that a snapshot (snapshot.ts) can show it, and swaps the copy in only if every step
// succeeded, so a failure never leaves a half-updated world. It also handles reset, scene restarts and disposal.
import type { CollisionEnergyLosses, Command, NumericalProfile, RestartState, SceneDefinition, Snapshot, SnapshotEvent, ContactObservation, WeldObservation } from "@eureka/contracts";
import { describeBody } from "./body-state.js";
import { failure, type EngineFailure, type EngineResult, type EngineStatus } from "./diagnostics.js";
import { simulateTick, type RunningTotals } from "./stepping.js";
import type { StepSettings } from "./tick-context.js";
import { validateCommand, validateScene } from "./validation.js";
import { type WorldState, copyTarget, copyEnvironment, createWorld, copyWorld, layOutScene } from "./world.js";
import { ENGINE_BUILD, findSnapshotFailure, makeSnapshot, type SnapshotSource } from "./snapshot.js";
import { repeatedSleepingContacts, sleepLinks, updateSleep, wakeAll } from "./sleeping.js";
import { exportRunState, firstNonfinitePath, parseRunState } from "./restart.js";
import { makeEnergyLedger, startingTotals, storedEnergyJoules, type EnergyTotals } from "./energy.js";
import { referencedEntityIds, findReferenceFailure, defaultForceUsable, applyCommands, isUnfelt } from "./commands.js";

export interface CommandAcceptance {
  readonly sequence: number;
}

export interface AdvanceReceipt {
  readonly lastValidTick: number;
}

export interface Engine {
  enqueue(command: Command): EngineResult<CommandAcceptance>;
  advance(tickCount: number): EngineResult<AdvanceReceipt>;
  getSnapshot(): EngineResult<Snapshot>;
  copySnapshot(): EngineResult<Snapshot>;
  copyScene(): EngineResult<SceneDefinition>;
  setInitialScene(scene: SceneDefinition): EngineStatus;
  reset(): EngineStatus;
  dispose(): EngineStatus;
  exportRestartState(): EngineResult<RestartState>;
  restoreRestartState(state: RestartState): EngineStatus;
}

interface QueuedCommand {
  readonly command: Command;
  readonly sequence: number;
}

// A stiff spring reruns the tick with more substeps; past 64× it is softened to what they can follow, which bounds the work per tick.
const MAXIMUM_SUBSTEP_SPLIT = 64;

const NO_LOSSES: CollisionEnergyLosses = {
  restitutionLossJoules: 0,
  frictionLossJoules: 0,
  weldLossJoules: 0,
};

// 100 × the force scale, the cap a force interaction gets when it names none.
function defaultMaximumForce(scene: SceneDefinition): number {
  const scales = scene.numericalProfile.scales;
  let force = (100 * scales.massKilograms * scales.lengthMeters) / scales.timeSeconds ** 2;

  // Recover a representable default when only an intermediate product overflowed.
  if (!Number.isFinite(force) || force <= 0) {
    force = Math.exp(Math.log(100) + Math.log(scales.massKilograms) + Math.log(scales.lengthMeters) - 2 * Math.log(scales.timeSeconds));
  }

  return force;
}

// The tick may differ: the lab picks one that suits the scene before each run.
function sameProfileExceptTick(left: NumericalProfile, right: NumericalProfile): boolean {
  return (
    left.substeps === right.substeps &&
    left.restitutionSpeedThresholdMetersPerSecond ===
      right.restitutionSpeedThresholdMetersPerSecond &&
    left.scales.lengthMeters === right.scales.lengthMeters &&
    left.scales.massKilograms === right.scales.massKilograms &&
    left.scales.timeSeconds === right.scales.timeSeconds
  );
}

// Keep each run's state private, with public operations as sibling methods.
class EngineInstance implements Engine {
  // The committed start: Reset rebuilds the world from it.
  #scene: SceneDefinition;
  #defaultMaximumForceNewtons: number;
  #world: WorldState;
  #userInteractionWorkJoules = 0;
  #sinusoidalForceWorkJoules = 0; // work by scheduled pushes since start or Reset
  #collisionEnergyLosses = NO_LOSSES;
  #energyTotals: EnergyTotals;
  #currentEvents: SnapshotEvent[] = [];
  #currentContacts: ContactObservation[] = [];
  #currentWelds: WeldObservation[] = [];
  #tick = 0;
  #nextSequence = 0;
  #disposed = false;
  #pendingCommands: QueuedCommand[] = [];
  #acceptedCommandIds = new Set<string>();
  #borrowedSnapshot: Snapshot | undefined;

  constructor(scene: SceneDefinition) {
    this.#scene = structuredClone(scene);
    this.#defaultMaximumForceNewtons = defaultMaximumForce(scene);
    this.#world = createWorld(this.#scene);
    this.#energyTotals = startingTotals(this.#world, this.#finestSubstepSeconds);

    // Preserve detached calls and callbacks supported by the original public functions.
    this.enqueue = this.enqueue.bind(this);
    this.advance = this.advance.bind(this);
    this.getSnapshot = this.getSnapshot.bind(this);
    this.copySnapshot = this.copySnapshot.bind(this);
    this.copyScene = this.copyScene.bind(this);
    this.setInitialScene = this.setInitialScene.bind(this);
    this.reset = this.reset.bind(this);
    this.exportRestartState = this.exportRestartState.bind(this);
    this.restoreRestartState = this.restoreRestartState.bind(this);
    this.dispose = this.dispose.bind(this);
  }

  // Schedule a copied command without changing authoritative physical state.
  enqueue(command: Command): EngineResult<CommandAcceptance> {
    const disposedFailure = this.#rejectIfDisposed();

    if (disposedFailure !== undefined) {
      return disposedFailure;
    }

    const commandFailure = validateCommand(command);

    if (commandFailure !== undefined) {
      return commandFailure;
    }

    if (this.#acceptedCommandIds.has(command.id)) {
      return failure(
        "DUPLICATE_COMMAND_ID",
        "id",
        "Command ID has already been accepted.",
      );
    }

    if (command.targetTick < this.#tick) {
      return failure(
        "PAST_TARGET_TICK",
        "targetTick",
        "Command target tick is earlier than the current tick.",
      );
    }

    // A command for the current boundary is tried on a copy with the commands already due there.
    if (command.targetTick === this.#tick) {
      const projection = applyCommands(copyWorld(this.#world, true), [
        ...this.#dueCommands(),
        command,
      ], this.#defaultMaximumForceNewtons);

      if (!projection.ok) {
        return projection;
      }
    } else {
      const referenceFailure = findReferenceFailure(
        command.payload,
        this.#world,
        defaultForceUsable(this.#defaultMaximumForceNewtons),
      );

      if (referenceFailure !== undefined) {
        return referenceFailure;
      }
    }

    const queued = {
      command: structuredClone(command),
      sequence: this.#nextSequence,
    };
    this.#pendingCommands.push(queued);
    this.#pendingCommands.sort(
      (left, right) =>
        left.command.targetTick - right.command.targetTick ||
        left.sequence - right.sequence,
    );
    this.#acceptedCommandIds.add(command.id);
    this.#nextSequence += 1;

    return { ok: true, value: { sequence: queued.sequence } };
  }

  // Prepare, simulate, and commit one complete draft at a time.
  advance(tickCount: number): EngineResult<AdvanceReceipt> {
    const disposedFailure = this.#rejectIfDisposed();

    if (disposedFailure !== undefined) {
      return disposedFailure;
    }

    if (!Number.isSafeInteger(tickCount) || tickCount < 0) {
      return failure(
        "INVALID_ADVANCE_COUNT",
        "tickCount",
        "Tick count must be a nonnegative safe integer.",
      );
    }

    for (let stepIndex = 0; stepIndex < tickCount; stepIndex += 1) {
      // A spring too stiff for its substep reruns the tick from scratch with twice the substeps.
      const due = this.#dueCommands();
      const running: RunningTotals = { userInteractionWorkJoules: this.#userInteractionWorkJoules, sinusoidalForceWorkJoules: this.#sinusoidalForceWorkJoules, collisionEnergyLosses: this.#collisionEnergyLosses, energyLosses: this.#energyTotals };
      let split = 1;
      let draft: WorldState;
      let applied: EngineResult<ReadonlySet<string>>;
      let editedEnergyJoules: number;
      let step: ReturnType<typeof simulateTick>;
      while (true) {
        draft = copyWorld(this.#world, due.length > 0);
        applied = applyCommands(draft, due, this.#defaultMaximumForceNewtons);
        if (!applied.ok) {
          return applied;
        }
        // Every kind of command counts: the energy it adds or takes is the stored energy after minus before.
        editedEnergyJoules = due.length === 0 ? 0 : storedEnergyJoules(draft, this.#finestSubstepSeconds) - storedEnergyJoules(this.#world, this.#finestSubstepSeconds);

        // Edits, pulls and scheduled pushes act on any body, so nothing sleeps through them.
        if (due.some((command) => !isUnfelt(command.payload)) || draft.interactions.size > 0 || draft.sinusoidalForces.length > 0) {
          wakeAll(draft.bodies);
        }

        const settings = this.#stepSettings(draft);
        step = simulateTick(draft, this.#tick, { ...settings, substepCount: settings.substepCount * split, atSubstepLimit: split >= MAXIMUM_SUBSTEP_SPLIT }, running);
        if (step.ok || step.diagnostics[0]?.path !== "numericalProfile.substeps" || split >= MAXIMUM_SUBSTEP_SPLIT) {
          break;
        }
        split *= 2;
      }

      if (!step.ok) {
        return step;
      }

      // Piles at rest go to sleep; the energy they lose by stopping is booked as friction loss, so the ledger stays closed.
      let losses = step.value.collisionEnergyLosses;
      let contacts = step.value.contacts;
      if (draft.interactions.size === 0 && draft.sinusoidalForces.length === 0) {
        const asleepById = new Map<string, boolean>();
        for (const body of draft.bodies) {
          if (body.kind === "dynamic") {
            asleepById.set(body.id, body.asleep);
          }
        }
        const links = draft.weldClusters.length === 0 && draft.layout !== undefined ? draft.layout.jointLinks : sleepLinks(draft.joints, draft.weldClusters);
        contacts = [...contacts, ...repeatedSleepingContacts(this.#currentContacts, asleepById, this.#tick + 1, contacts.length, this.#scene.numericalProfile.fixedTimeStepSeconds)];
        const settledJoules = updateSleep(draft.bodies, this.#world.bodies, step.value.contacts, links, draft.weldClusters, this.#scene.numericalProfile.fixedTimeStepSeconds, step.value.pulledBodyIds);
        losses = { ...losses, frictionLossJoules: losses.frictionLossJoules + settledJoules };
      }

      const totals: EnergyTotals = { ...this.#energyTotals, ...step.value.energyLosses, editedEnergyJoules: this.#energyTotals.editedEnergyJoules + editedEnergyJoules };

      // Validate the observations before committing the proposed physical state.
      const { events, welds, userInteractionWorkJoules, sinusoidalForceWorkJoules } = step.value;
      const snapshotFailure = findSnapshotFailure(this.#snapshotSource({ world: draft, events, contacts, welds, tick: this.#tick + 1, losses, totals, userInteractionWorkJoules, sinusoidalForceWorkJoules }));

      if (snapshotFailure !== undefined) {
        return snapshotFailure;
      }

      // Only a successful tick replaces the authoritative state and its observations.
      draft.warmStarts = step.value.warmStarts;
      this.#world = draft;
      this.#collisionEnergyLosses = losses;
      this.#energyTotals = totals;
      this.#currentEvents = events;
      this.#currentContacts = contacts;
      this.#currentWelds = welds;
      this.#userInteractionWorkJoules = userInteractionWorkJoules;
      this.#sinusoidalForceWorkJoules = sinusoidalForceWorkJoules;

      const removedIds = applied.value;

      // Later commands for a removed entity have nothing left to act on.
      this.#pendingCommands = this.#pendingCommands.filter((queued) => {
        return (
          queued.command.targetTick !== this.#tick &&
          !referencedEntityIds(queued.command.payload).some((id) => removedIds.has(id))
        );
      });
      this.#tick += 1;
      this.#borrowedSnapshot = undefined;
    }

    return { ok: true, value: { lastValidTick: this.#tick } };
  }

  // Return the cached view until the next committed tick, reset, or disposal.
  getSnapshot(): EngineResult<Snapshot> {
    const disposedFailure = this.#rejectIfDisposed();

    if (disposedFailure !== undefined) {
      return disposedFailure;
    }

    if (this.#borrowedSnapshot === undefined) {
      const source = this.#snapshotSource({ world: this.#world, events: this.#currentEvents, contacts: this.#currentContacts, welds: this.#currentWelds, tick: this.#tick, losses: this.#collisionEnergyLosses, totals: this.#energyTotals, userInteractionWorkJoules: this.#userInteractionWorkJoules, sinusoidalForceWorkJoules: this.#sinusoidalForceWorkJoules });
      const snapshotFailure = findSnapshotFailure(source);

      if (snapshotFailure !== undefined) {
        return snapshotFailure;
      }

      this.#borrowedSnapshot = makeSnapshot(source, makeEnergyLedger(this.#world, this.#energyTotals, this.#collisionEnergyLosses, this.#userInteractionWorkJoules + this.#sinusoidalForceWorkJoules, this.#finestSubstepSeconds));
    }

    return { ok: true, value: this.#borrowedSnapshot };
  }

  // Give history consumers a copy that outlives the cached view.
  copySnapshot(): EngineResult<Snapshot> {
    const snapshotResult = this.getSnapshot();

    if (!snapshotResult.ok) {
      return snapshotResult;
    }

    return { ok: true, value: structuredClone(snapshotResult.value) };
  }

  copyScene(): EngineResult<SceneDefinition> {
    const disposedFailure = this.#rejectIfDisposed();

    if (disposedFailure !== undefined) {
      return disposedFailure;
    }

    return {
      ok: true,
      value: {
        schemaVersion: 1,
        id: this.#scene.id,
        revision: this.#scene.revision,
        seed: this.#scene.seed,
        numericalProfile: structuredClone(this.#scene.numericalProfile),
        environment: copyEnvironment(this.#world.environment),
        bodies: this.#world.bodies.map(describeBody),
        triggers: this.#world.targets.map(copyTarget),
        ...(this.#world.joints.length === 0 ? {} : { joints: this.#world.joints.map((state) => structuredClone(state.joint)) }),
        ...(this.#world.sinusoidalForces.length === 0 ? {} : { sinusoidalForces: structuredClone(this.#world.sinusoidalForces) }),
        ...(this.#world.regions.length === 0 ? {} : { regions: structuredClone(this.#world.regions) }),
        ...(this.#world.optics.length === 0 ? {} : { optics: structuredClone(this.#world.optics) }),
        ...(this.#world.texts.length === 0 ? {} : { texts: structuredClone(this.#world.texts) }),
      },
    };
  }

  setInitialScene(scene: SceneDefinition): EngineStatus {
    const disposedFailure = this.#rejectIfDisposed();

    if (disposedFailure !== undefined) {
      return disposedFailure;
    }

    if (this.#tick !== 0 || this.#pendingCommands.length > 0) {
      return failure(
        "RUN_IN_PROGRESS",
        "tick",
        "The starting scene can change only at tick 0 with no queued commands; reset first.",
      );
    }

    const validation = validateScene(scene);

    if (!validation.ok) {
      return validation;
    }

    if (scene.id !== this.#scene.id) {
      return failure(
        "SOURCE_CHANGED",
        "id",
        "A different scene needs a new engine.",
      );
    }

    if (scene.seed !== this.#scene.seed) {
      return failure(
        "SOURCE_CHANGED",
        "seed",
        "A different seed needs a new engine.",
      );
    }

    if (!sameProfileExceptTick(scene.numericalProfile, this.#scene.numericalProfile)) {
      return failure(
        "SOURCE_CHANGED",
        "numericalProfile",
        "A different numerical profile needs a new engine.",
      );
    }

    this.#scene = structuredClone(scene);
    this.#restart();
    return { ok: true };
  }

  // Restore the start and clear all command and physical history.
  reset(): EngineStatus {
    const disposedFailure = this.#rejectIfDisposed();

    if (disposedFailure !== undefined) {
      return disposedFailure;
    }

    this.#restart();
    return { ok: true };
  }

  // Write everything the next tick reads as plain JSON, without changing the run.
  exportRestartState(): EngineResult<RestartState> {
    const disposedFailure = this.#rejectIfDisposed();

    if (disposedFailure !== undefined) {
      return disposedFailure;
    }

    return {
      ok: true,
      value: {
        checkpointVersion: 1,
        engineBuild: ENGINE_BUILD,
        tick: this.#tick,
        startScene: structuredClone(this.#scene),
        nextSequence: this.#nextSequence,
        usedCommandIds: [...this.#acceptedCommandIds].sort(),
        pendingCommands: this.#pendingCommands.map((queued) => ({ sequence: queued.sequence, command: structuredClone(queued.command) })),
        world: exportRunState({
          world: this.#world,
          userInteractionWorkJoules: this.#userInteractionWorkJoules,
          sinusoidalForceWorkJoules: this.#sinusoidalForceWorkJoules,
          collisionEnergyLosses: this.#collisionEnergyLosses,
          energyTotals: this.#energyTotals,
          events: this.#currentEvents,
          contacts: this.#currentContacts,
          welds: this.#currentWelds,
        }),
      },
    };
  }

  // Replace the whole run with a state this build wrote, even into an engine made from another scene.
  // Everything is checked and rebuilt first, so a refusal leaves the run as it was.
  restoreRestartState(state: RestartState): EngineStatus {
    const disposedFailure = this.#rejectIfDisposed();

    if (disposedFailure !== undefined) {
      return disposedFailure;
    }

    if (state.checkpointVersion !== 1) {
      return failure("UNSUPPORTED_RESTART_STATE", "checkpointVersion", "Only restart state version 1 can be restored.");
    }

    if (state.engineBuild !== ENGINE_BUILD) {
      return failure("UNSUPPORTED_RESTART_STATE", "engineBuild", `This engine is build ${ENGINE_BUILD}; the state is from build ${String(state.engineBuild)}.`);
    }

    for (const [path, value] of [["tick", state.tick], ["nextSequence", state.nextSequence]] as const) {
      if (!Number.isFinite(value)) {
        return failure("NONFINITE_NUMBER", path, `${path} must be finite.`);
      }
      if (!Number.isSafeInteger(value) || value < 0) {
        return failure("INVALID_INTEGER", path, `${path} must be a nonnegative safe integer.`);
      }
    }

    const nonfinitePath = firstNonfinitePath(state.world, "world");

    if (nonfinitePath !== undefined) {
      return failure("NONFINITE_NUMBER", nonfinitePath, "The restart state holds a number that is not finite.");
    }

    const scene = structuredClone(state.startScene);
    const validation = validateScene(scene);

    if (!validation.ok) {
      return validation;
    }

    const run = parseRunState(state.world);

    if (!run.ok) {
      return run;
    }

    const defaultForce = defaultMaximumForce(scene);
    const pending: QueuedCommand[] = [];
    // Those due now may build on each other, so each is tried after the ones before it, as when it was queued.
    const tryDueCommand = (command: Command): EngineFailure | undefined => {
      const projection = applyCommands(copyWorld(run.value.world, true), [...pending.map((queued) => queued.command).filter(({ targetTick }) => targetTick === state.tick), command], defaultForce);
      return projection.ok ? undefined : projection;
    };

    for (const [index, queued] of state.pendingCommands.entries()) {
      const command = structuredClone(queued.command);
      const commandPath = `pendingCommands[${index}].command`;
      const commandFailure =
        validateCommand(command) ??
        (command.targetTick < state.tick ? failure("PAST_TARGET_TICK", "targetTick", "Command target tick is earlier than the restored tick.") : undefined) ??
        (command.targetTick === state.tick ? tryDueCommand(command) : findReferenceFailure(command.payload, run.value.world, defaultForceUsable(defaultForce)));

      if (commandFailure !== undefined) {
        return { ok: false, diagnostics: commandFailure.diagnostics.map((diagnostic) => ({ ...diagnostic, path: `${commandPath}.${diagnostic.path}` })) };
      }

      pending.push({ command, sequence: queued.sequence });
    }

    this.#scene = scene;
    this.#defaultMaximumForceNewtons = defaultForce;
    this.#world = run.value.world;
    this.#userInteractionWorkJoules = run.value.userInteractionWorkJoules;
    this.#sinusoidalForceWorkJoules = run.value.sinusoidalForceWorkJoules;
    this.#collisionEnergyLosses = run.value.collisionEnergyLosses;
    this.#energyTotals = run.value.energyTotals;
    this.#currentEvents = run.value.events;
    this.#currentContacts = run.value.contacts;
    this.#currentWelds = run.value.welds;
    this.#tick = state.tick;
    this.#nextSequence = state.nextSequence;
    this.#pendingCommands = pending;
    this.#acceptedCommandIds = new Set(state.usedCommandIds);
    this.#borrowedSnapshot = undefined;
    return { ok: true };
  }

  // Release the run once and reject later operations through the public result type.
  dispose(): EngineStatus {
    if (this.#disposed) {
      return { ok: true };
    }

    this.#disposed = true;
    this.#pendingCommands = [];
    this.#world.interactions.clear();
    this.#world.warmStarts = [];
    this.#world.weldClusters = [];
    this.#world.joints = [];
    this.#acceptedCommandIds.clear();
    this.#currentEvents = [];
    this.#currentContacts = [];
    this.#currentWelds = [];
    this.#borrowedSnapshot = undefined;

    return { ok: true };
  }

  // The shortest substep a tick is ever run at; a spring too stiff for it is softened.
  get #finestSubstepSeconds(): number {
    const profile = this.#scene.numericalProfile;
    return profile.fixedTimeStepSeconds / (profile.substeps * MAXIMUM_SUBSTEP_SPLIT);
  }

  #restart(): void {
    this.#world = createWorld(this.#scene);
    this.#energyTotals = startingTotals(this.#world, this.#finestSubstepSeconds);
    this.#currentEvents = [];
    this.#currentContacts = [];
    this.#currentWelds = [];
    this.#tick = 0;
    this.#nextSequence = 0;
    this.#pendingCommands = [];
    this.#userInteractionWorkJoules = 0;
    this.#sinusoidalForceWorkJoules = 0;
    this.#collisionEnergyLosses = NO_LOSSES;
    this.#acceptedCommandIds = new Set<string>();
    this.#borrowedSnapshot = undefined;
  }

  #snapshotSource({ world, losses, totals, ...records }: Pick<SnapshotSource, "events" | "contacts" | "welds" | "tick" | "userInteractionWorkJoules" | "sinusoidalForceWorkJoules"> & { readonly world: WorldState; readonly losses: CollisionEnergyLosses; readonly totals: EnergyTotals }): SnapshotSource {
    world.layout ??= layOutScene(world);
    return { ...records, bodies: world.bodies, bodyOrder: world.layout.bodyOrder, weldClusters: world.weldClusters, joints: world.joints, collisionEnergyLosses: losses, fieldWorkJoules: totals.fieldWorkJoules, fixedTimeStepSeconds: this.#scene.numericalProfile.fixedTimeStepSeconds };
  }

  #dueCommands(): Command[] {
    return this.#pendingCommands
      .filter((queued) => queued.command.targetTick === this.#tick)
      .map((queued) => queued.command);
  }

  #stepSettings(world: WorldState): StepSettings {
    const profile = this.#scene.numericalProfile;
    // Omitted cutoff : 0.01 × velocity scale (length / time); 0 turns the cutoff off.
    const defaultThreshold =
      0.01 * (profile.scales.lengthMeters / profile.scales.timeSeconds);
    return {
      fixedTimeStepSeconds: this.#scene.numericalProfile.fixedTimeStepSeconds,
      substepCount: this.#scene.numericalProfile.substeps,
      atSubstepLimit: false,
      gravityMetersPerSecondSquared:
        world.environment.gravityMetersPerSecondSquared,
      linearDragKilogramsPerSecond:
        world.environment.linearDragKilogramsPerSecond,
      movingBodiesCollide: world.environment.movingBodiesCollide ?? true,
      targets: (world.layout ??= layOutScene(world)).targets,
      restitutionSpeedThresholdMetersPerSecond:
        profile.restitutionSpeedThresholdMetersPerSecond ?? defaultThreshold,
      sinusoidalForces: world.sinusoidalForces,
      regions: world.regions,
    };
  }

  // Keep disposed checks consistent across every public operation.
  #rejectIfDisposed(): EngineFailure | undefined {
    if (!this.#disposed) {
      return undefined;
    }

    return failure("DISPOSED_ENGINE", "", "The engine has been disposed.");
  }
}

// Validate before construction so callers receive the existing typed creation result.
export function createEngine(scene: SceneDefinition): EngineResult<Engine> {
  const validation = validateScene(scene);

  if (!validation.ok) {
    return validation;
  }

  return { ok: true, value: new EngineInstance(scene) };
}
