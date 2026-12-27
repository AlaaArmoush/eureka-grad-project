import { useEffect, useLayoutEffect, useRef } from "react";
// Supplies the portable scene and snapshot records.
import type { SceneDefinition, Snapshot, TargetEnteredEvent } from "@eureka/contracts";
// Creates the headless physical-state owner for this mounted lab.
import { createEngine, type EngineStatus } from "@eureka/engine";
// Supplies typed placement and movement requests from Pixi to React.
import type { MoveEntityRequest, PlacementRequest, TrackReshape } from "./authoring.js";
import type { EditorObject } from "./field-objects.js";
import type { RecordedCollision } from "./collision-readings.js";
import type { SwingRecord } from "./oscillation-readings.js";
// Creates and types the lab lifetime coordinator.
import { createLabController, type LabController, type LabSceneView, type PlaybackBrowser, type PlaybackState } from "./controller.js";
// Owns the mounted renderer.
import { isOpticKind } from "./optic-objects.js";
import { mountLabRenderer, type ContextMenuRequest, type LabRenderer, type PullHandlers } from "./renderer.js";
// Names a failed tick so App can tell it apart from other rejected actions.
import { placementStep, PULL_FAILED, RUN_STOPPED } from "./lab-messages.js";
import { labStore, playheadStore, viewWidthMeters } from "./store.js";
import { useElementSize } from "./useElementSize.js";
import { useStore } from "zustand";

// Supply browser facilities and forward failures from scheduled playback.
function createPlaybackBrowser(
  onOperationResult: (context: string, result: EngineStatus) => void,
): PlaybackBrowser {
  return {
    requestFrame: (callback) => window.requestAnimationFrame(callback),
    cancelFrame: (handle) => window.cancelAnimationFrame(handle),
    isHidden: () => document.hidden,

    // The controller removes this listener when its lifetime ends.
    subscribeVisibilityChange: (listener) => {
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    },

    // The controller has already paused before reporting a failed tick.
    onFrameResult: (result) => {
      if (!result.ok) {
        onOperationResult(RUN_STOPPED, result);
      }
    },
  };
}

// The camera rests once it has stood still this long.
const VIEW_SETTLE_MILLISECONDS = 250;

// Seconds of watching between two readings during a run.
const READING_SECONDS = 0.25;

const WARM_UP_TICKS = 240;
let warmedUp = false;

// Browsers run code slowly the first few hundred times, which made a big scene stumble right after Run. A copy of the first scene
// runs unseen while the page is idle, so the engine is up to speed by then. Returns what stops it.
function warmUpEngine(scene: SceneDefinition, isPlaying: () => boolean): () => void {
  const copy = warmedUp || !("requestIdleCallback" in window) ? undefined : createEngine(scene);

  if (copy?.ok !== true) {
    return () => {};
  }

  let ticks = 0;
  const step = (deadline: IdleDeadline) => {
    do {
      ticks += copy.value.advance(1).ok ? 1 : WARM_UP_TICKS;
    } while (ticks < WARM_UP_TICKS && deadline.timeRemaining() > 4);

    if (ticks < WARM_UP_TICKS && !isPlaying()) {
      handle = window.requestIdleCallback(step);
    } else {
      warmedUp = true;
      copy.value.dispose();
    }
  };
  let handle = window.requestIdleCallback(step);

  return () => {
    window.cancelIdleCallback(handle);
    copy.value.dispose();
  };
}

interface LabCanvasProps {
  // The simulation source. Only a new source (opening a question or challenge) creates a new engine.
  source: SceneDefinition;
  setDisplayedSnapshot(snapshot: Snapshot): void;
  setRunEvents(events: readonly TargetEnteredEvent[]): void;
  setRunCollisions(collisions: readonly RecordedCollision[]): void;
  setSwings(swings: ReadonlyMap<string, SwingRecord>): void;
  setActiveController(controller: LabController | null): void;
  onSceneView(view: LabSceneView): void;
  onPlaybackChange(state: PlaybackState): void;
  onOperationResult(context: string, result: EngineStatus): void;
  onPlacementRequested(request: PlacementRequest): void;
  onMoveRequested(moves: readonly MoveEntityRequest[]): boolean;
  onDeleteRequested(entityIds: readonly string[]): boolean;
  onTrackReshape(entityId: string, change: TrackReshape): boolean;
  onContextMenuRequested(request: ContextMenuRequest): void;
  // A grip let go: the object with its new size or angle.
  onReshape(object: EditorObject): void;
  // Whether the mass and speed can be dragged on the canvas.
  canEditMotion: boolean;
  // A double-click on a text.
  onTextEditRequested(entityId: string): void;
  onTick?(snapshot: Snapshot): void;
}

export function LabCanvas(props: LabCanvasProps) {
  const source = props.source;
  const { ref: hostRef, size } = useElementSize<HTMLDivElement>();
  // Keep the same Pixi application across sources.
  const rendererRef = useRef<LabRenderer | null>(null);
  const controllerRef = useRef<LabController | null>(null);
  // The next step of a joint being placed, for screen readers; sighted users see it beside the pointer.
  const placementHint = useStore(labStore, (state) => placementStep(state.activeTool, true));
  // Callbacks are read at call time, so a new callback never recreates the engine.
  const latest = useRef(props);

  useLayoutEffect(() => {
    latest.current = props;
  });

  useLayoutEffect(() => {
    const host = hostRef.current;

    if (host === null) {
      return;
    }

    latest.current.setActiveController(null);

    const pullHandlers: PullHandlers = {
      start(bodyId, localAnchorMeters, targetMeters) {
        const controller = controllerRef.current;

        if (controller === null || !controller.getPlaybackState().playing) {
          return "notRunning";
        }

        const result = controller.startPull(bodyId, localAnchorMeters, targetMeters);

        if (!result.ok) {
          latest.current.onOperationResult(PULL_FAILED, result);
          return "rejected";
        }

        return "started";
      },
      move(targetMeters) {
        const result = controllerRef.current?.movePull(targetMeters);

        if (result !== undefined && !result.ok) {
          latest.current.onOperationResult(PULL_FAILED, result);
          return false;
        }

        return true;
      },
      release() {
        controllerRef.current?.endPull();
      },
      pause() {
        controllerRef.current?.pause();
      },
      isPlaying() {
        return controllerRef.current?.getPlaybackState().playing === true;
      },
    };

    function failSetup(result: EngineStatus): void {
      latest.current.onOperationResult("The lab couldn't open this scene", result);
      rendererRef.current?.dispose();
      rendererRef.current = null;
    }

    // One engine for this source; edits change it through the controller, never by replacing it.
    const engineResult = createEngine(source);

    if (!engineResult.ok) {
      failSetup(engineResult);
      return;
    }

    const engine = engineResult.value;
    const initialSnapshotResult = engine.getSnapshot();

    if (!initialSnapshotResult.ok) {
      engine.dispose();
      failSetup(initialSnapshotResult);
      return;
    }

    const initialViewSnapshot = initialSnapshotResult.value;

    // Create Pixi once, then hand it each new source without removing the canvas.
    const previousRenderer = rendererRef.current;
    const renderer = previousRenderer ?? mountLabRenderer(
      host,
      source,
      initialViewSnapshot,
      (request) => latest.current.onPlacementRequested(request),
      (moves) => latest.current.onMoveRequested(moves),
      (entityIds) => latest.current.onDeleteRequested(entityIds),
      (entityId, change) => latest.current.onTrackReshape(entityId, change),
      pullHandlers,
      (request) => latest.current.onContextMenuRequested(request),
      (object) => latest.current.onReshape(object),
      (entityId) => latest.current.onTextEditRequested(entityId),
      {
        isAllowed: () => latest.current.canEditMotion,
        begin(pauses) {
          if (pauses) {
            controllerRef.current?.pause();
          }
          controllerRef.current?.gatherEdits(true);
        },
        edit(bodyId, change) {
          const result = controllerRef.current?.editMotion(bodyId, change);

          if (result?.ok === false) {
            latest.current.onOperationResult("That change couldn't be made", result);
          }
        },
        end: () => controllerRef.current?.gatherEdits(false),
      },
    );

    rendererRef.current = renderer;

    if (previousRenderer !== null) {
      renderer.updateScene(source, initialViewSnapshot);
    }

    const controllerResult = createLabController({
      engine,
      initialScene: source,
      // Draw every tick directly while sending React only bounded readouts.
      consumeSnapshot: renderer.updateSnapshot,
      consumeBetween: renderer.updateBetween,
      consumeReadout: (snapshot) => {
        const { heldSnapshot, timescaleSeconds } = labStore.getState();
        const waited = heldSnapshot === null ? -1 : (snapshot.simulationTimeSeconds - heldSnapshot.simulationTimeSeconds) / timescaleSeconds;
        latest.current.setDisplayedSnapshot(snapshot);

        if (!pullHandlers.isPlaying() || waited < 0 || waited >= READING_SECONDS) {
          labStore.setState({ heldSnapshot: snapshot });
        }
      },
      consumeTick: (snapshot) => latest.current.onTick?.(snapshot),
      consumeScene: (view, snapshot) => {
        labStore.getState().showSize(view.size, view.sizes, view.sizeOf);
        renderer.updateWorld(view.scene, view.preview, snapshot);
        latest.current.onSceneView(view);
      },
      consumeRunEvents: (events) => {
        renderer.updateRunEvents(events);
        latest.current.setRunEvents(events);
      },
      consumeRunCollisions: (collisions) => latest.current.setRunCollisions(collisions),
      consumeSwings: (swings) => latest.current.setSwings(swings),
      consumeTimeline: (timeline) => labStore.getState().setTimeline(timeline),
      consumePlayhead: (position) => playheadStore.setState({ position }),
      viewWidthMeters: () => viewWidthMeters(labStore.getState()),
      viewFrame: () => {
        const state = labStore.getState();
        return { center: state.cameraCenterWorldMeters, widthMeters: viewWidthMeters(state), heightMeters: state.canvasHeightPixels / state.pixelsPerMeter };
      },
      requestCamera: (request) => labStore.getState().requestCamera(request),
      timescaleSeconds: () => labStore.getState().timescaleSeconds,
      consumeRunBranch: renderer.branchTrails,
      releaseView: renderer.dispose,
      playbackBrowser: createPlaybackBrowser((context, result) => latest.current.onOperationResult(context, result)),
      onPlaybackChange: (state) => latest.current.onPlaybackChange(state),
    });

    if (!controllerResult.ok) {
      engine.dispose();
      failSetup(controllerResult);
      return;
    }

    const controller = controllerResult.value;

    const setActiveController = latest.current.setActiveController;
    controllerRef.current = controller;
    setActiveController(controller);
    const stopWarmUp = warmUpEngine(source, () => controller.getPlaybackState().playing);
    let settling = 0;
    const stopFollowing = labStore.subscribe((state, previous) => {
      // Picking an object to add stops the run, so it lands in the moment shown. Light and text do not care when they are added.
      if (state.activeTool !== previous.activeTool && state.activeTool.kind === "place" && state.activeTool.entityKind !== "text" && !isOpticKind(state.activeTool.entityKind)) {
        controller.pause();
      }

      // A view that goes along with an object moves all the time, and only its zoom and its start and end count.
      if (state.pixelsPerMeter !== previous.pixelsPerMeter || state.followedId !== previous.followedId || (state.followedId === null && state.cameraCenterWorldMeters !== previous.cameraCenterWorldMeters)) {
        window.clearTimeout(settling);
        settling = window.setTimeout(() => {
          controller.followView(labStore.getState().askedSize ?? undefined);
          labStore.setState({ askedSize: null });
        }, VIEW_SETTLE_MILLISECONDS);
      }
    });

    return () => {
      stopFollowing();
      window.clearTimeout(settling);
      stopWarmUp();
      // Dispose first so any final playback report precedes clearing the toolbar.
      controller.dispose({ preserveView: true });
      controllerRef.current = null;
      setActiveController(null);
    };
  }, [source, hostRef]);

  useEffect(() => labStore.setState({ canvasWidthPixels: size.width, canvasHeightPixels: size.height }), [size.width, size.height]);

  // Release Pixi when this canvas host actually leaves the mounted lab.
  useEffect(() => {
    return () => {
      rendererRef.current?.dispose();
      rendererRef.current = null;
    };
  }, []);

  return (
    <>
      {/* Keep this host dedicated to Pixi. */}
      <div
        aria-label="Physics canvas. Enter places an object, Escape ends placement, Delete removes selection, arrow keys pan, Alt places or moves freely past surfaces."
        aria-keyshortcuts="Enter Escape Delete Backspace ArrowLeft ArrowRight ArrowUp ArrowDown"
        tabIndex={0}
        data-pixi-host
        ref={hostRef}
        role="group"
        style={{
          overflow: "hidden",
          width: "100%",
        }}
      />
      <p className="visually-hidden" role="status">{placementHint}</p>
    </>
  );
}
