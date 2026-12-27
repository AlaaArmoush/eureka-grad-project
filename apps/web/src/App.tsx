import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import { SHOWCASE_SCENE } from "./lab/showcase-scene.js";
import { copyEntities, groupCentre, type CopiedGroup, type EntityTransform, type MoveEntityRequest, type PlacementRequest, type TrackReshape } from "./lab/authoring";
import { isPoint, sceneObjects, type EditorObject } from "./lab/field-objects";
import { TextEditor } from "./lab/TextEditor";
import { trackLengthMeters } from "./lab/tracks";
import type { ContextMenuRequest } from "./lab/renderer";
import { screenToWorld } from "./lab/coordinates";
import { ObjectMenu, type MenuAction } from "./lab/ObjectMenu";
import { ObjectLibrary } from "./lab/ObjectLibrary";
import { HoverTips } from "./lab/HoverTips.js";
import {
  PendulumStand,
  Moon,
  Sun,
  ArrowLeft,
  ChevronRight,
  Layers,
  BookOpen,
  CircleHelp,
  FolderOpen,
  GraduationCap,
  Images,
  LayoutDashboard,
  Plus,
  Settings2,
  Trophy,
  UserRound,
  X,
  Play,
  Pause,
  SkipForward,
  RotateCcw,
  Undo2,
  Redo2,
  PanelLeft,
  NewPage,
  Expand,
  Shrink,
} from "./icons.js";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { CAMERA_ZOOM, DEFAULT_OVERLAYS, labStore, viewWidthMeters, type LabReadouts } from "./lab/store";
import { type LabController, type LabSceneView, type PlaybackState } from "./lab/controller.js";
import { SlowNotice, TimelineProvider, TimelineReadout, TimelineRuler, TimelineStepBack, TimescaleControl } from "./lab/Timeline.js";
import { useHoldRepeat } from "./lab/use-hold-repeat.js";
import { runCsv } from "./lab/run-csv.js";
// Describe operation results displayed by the playback controls.
import type { EngineStatus } from "@eureka/engine";
import { LabCanvas } from "./lab/LabCanvas";
import type { ChallengeDefinition, SceneDefinition, Vector2 } from "@eureka/contracts";
import "./App.css";
import { CanvasTools } from "./lab/CanvasTools.js";
import { SceneInspector } from "./lab/SceneInspector.js";
import { SceneOutline } from "./lab/SceneOutline.js";
import { MeasurementDrawer } from "./lab/MeasurementDrawer.js";
import { NO_MEASURE } from "./lab/measure-readings.js";
import { copyInitialSnapshot, prepareChallengeLoad, prepareDemonstrationLoad, type ChallengeLoad, type DemonstrationLoad, type DemonstrationSelection, type SceneLoad } from "./lab/demo-loading.js";
import { ChallengePanel } from "./lab/ChallengePanel.js";
import { useChallengeSession } from "./lab/useChallengeSession.js";
import { ReplaceSceneDialog } from "./lab/ReplaceSceneDialog.js";
import { CurriculumPage } from "./pages/CurriculumPage.js";
import { useDemonstrationCatalogue } from "./lab/demonstration-client.js";
import { ChallengesPage } from "./pages/ChallengesPage.js";
import { createWorkspaceNavigation, isTopicPage, TOPIC_TITLES, type TopicPage, type WorkspacePage } from "./navigation.js";
// Supplies learner-facing wording for engine and controller problems.
import { describeProblem, EMPTY_SCENE_HINT, FIELD_GUIDE, LAB_NOT_READY, RUN_STOPPED } from "./lab/lab-messages.js";
import { DEMONSTRATION_GUIDE_FIELDS } from "./lab/demonstrations.js";

const WORKSPACE_NAVIGATION = [
  {
    label: "Workspace", items: [
      { id: "dashboard", label: "Dashboard", Icon: LayoutDashboard },
      { id: "laboratory", label: "Physics lab", Icon: PendulumStand },
      { id: "experiments", label: "My experiments", Icon: FolderOpen },
    ]
  },
  {
    label: "Learn & teach", items: [
      { id: "curriculum", label: "Curriculum", Icon: BookOpen },
      { id: "challenges", label: "Challenges", Icon: Trophy },
      { id: "classes", label: "Classes", Icon: GraduationCap },
    ]
  },
  {
    label: "Discover", items: [
      { id: "gallery", label: "Community gallery", Icon: Images },
    ]
  },
] as const;

// A text of the usual size cannot be read below this many pixels per metre.
const MINIMUM_TEXT_SCALE = 10;
const THEME_KEY = "eureka-theme";

// The English letter or sign of a shortcut. On an Arabic, Greek or Russian keyboard the pressed key names another letter, so its place on the keyboard decides.
function shortcutKey(event: ReactKeyboardEvent): string {
  if (/^[\x20-\x7e]+$/.test(event.key)) {
    return event.key.toLowerCase();
  }

  return event.code === "Period" ? "." : event.code.replace(/^Key/, "").toLowerCase();
}

// A saved choice wins; otherwise the app starts light.
function initialTheme(): "light" | "dark" {
  try {
    const saved = localStorage.getItem(THEME_KEY);

    if (saved === "light" || saved === "dark") {
      return saved;
    }
  } catch {
    // Storage can be blocked; start light.
  }

  return "light";
}

export function App() {
  const [theme, setTheme] = useState(initialTheme);

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  function toggleTheme(): void {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);

    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      // The theme still applies for this visit.
    }
  }

  // The first readout is the engine's own tick-zero state of the starting scene.
  const [readoutStore] = useState(() => {
    const result = copyInitialSnapshot(SHOWCASE_SCENE);

    if (!result.ok) {
      throw new Error("The starting projectile scene must be accepted by the engine.");
    }

    return createStore<LabReadouts>()(() => ({ snapshot: result.value, swings: new Map(), runEvents: [], collisions: [] }));
  });
  const atStart = useStore(readoutStore, (state) => state.snapshot.tick === 0);
  // The simulation source: only loading a question or challenge replaces it, and with it the engine.
  const [labSource, setLabSource] = useState<SceneDefinition>(() => structuredClone(SHOWCASE_SCENE));
  // What the editor shows: queued edits when there are any, otherwise the authoritative world.
  const [editableScene, setEditableScene] = useState<SceneDefinition>(labSource);
  // The part of it that the shown clock runs.
  const [runningScene, setRunningScene] = useState<SceneDefinition>(labSource);
  const [queuedForTick, setQueuedForTick] = useState<number | null>(null);
  // Open on the starting ball, so its arrows and readouts show before anything is clicked.
  // Selected before the first draw, so the object list does not take it for a pick.
  useState(() => {
    if (labStore.getState().selectedEntityId === null) {
      labStore.getState().selectEntity(SHOWCASE_SCENE.bodies[0].id);
    }
  });
  const [navigation] = useState(() => createWorkspaceNavigation(window));
  const activePage = useSyncExternalStore(navigation.subscribe, navigation.getSnapshot, navigation.getSnapshot);

  // The browser's Back and Forward change page too; a "try it" bubble never outlives the lab page.
  useEffect(() => {
    if (activePage !== "laboratory") {
      labStore.getState().setFieldGuide(null);
    }
  }, [activePage]);
  // The sidebar's Curriculum link returns to where the student left off, not to the topic list.
  const lastCurriculumPageRef = useRef<"curriculum" | TopicPage>("curriculum");

  if (activePage === "curriculum" || isTopicPage(activePage)) {
    lastCurriculumPageRef.current = activePage;
  }
  const [activeDemonstration, setActiveDemonstration] = useState<DemonstrationSelection | null>(null);
  // The Curriculum questions, loaded from the server once; the lab works without them.
  const demonstrationCatalogue = useDemonstrationCatalogue();
  const [pendingLoad, setPendingLoad] = useState<{ readonly title: string; apply(): void } | null>(null);
  // Whether the start was edited since this source was loaded, so loading another needs confirmation.
  const startEditedRef = useRef(false);
  const [sceneGeneration, setSceneGeneration] = useState(0);
  const controllerRef = useRef<LabController | null>(null);
  const applyChallengeScene = useCallback((scene: SceneDefinition): void => {
    controllerRef.current?.setStartingScene(scene);
  }, []);
  const challenge = useChallengeSession(applyChallengeScene, controllerRef);
  const handleSceneView = useCallback((view: LabSceneView): void => {
    startEditedRef.current = view.startEdited;
    labStore.getState().noteNames(view.start);
    labStore.getState().noteNames(view.preview ?? view.scene);
    setEditableScene(view.preview ?? view.scene);
    setRunningScene(view.running);
    setQueuedForTick(view.queuedForTick);
  }, []);
  const reportEngineFailure = challenge.onEngineFailure;
  const challengeActive = challenge.session !== null;
  // The open Curriculum question's title, shown in the breadcrumb; none for the learner's own scene or a challenge.
  const openQuestion = activeDemonstration === null || challengeActive || demonstrationCatalogue.catalogue.status !== "ready"
    ? undefined
    : demonstrationCatalogue.catalogue.demonstrations.find((demonstration) => demonstration.id === activeDemonstration.groupId);
  const openQuestionTitle = openQuestion?.title ?? null;
  const openQuestionTopic: TopicPage = openQuestion !== undefined && isTopicPage(openQuestion.topic) ? openQuestion.topic : "projectiles";
  const [sceneOutlineOpen, setSceneOutlineOpen] = useState(() => window.matchMedia("(min-width: 1101px)").matches);
  const [inspectorOpen, setInspectorOpen] = useState(() => window.matchMedia("(min-width: 901px)").matches);
  const [navigationOpen, setNavigationOpen] = useState(() => window.matchMedia("(min-width: 1280px)").matches);
  const [dockTab, setDockTab] = useState<"scene" | "objects">("scene");
  const outlineToggleRef = useRef<HTMLButtonElement>(null);
  const inspectorToggleRef = useRef<HTMLButtonElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  // Where the editor sat before expanding, so it can grow from that spot.
  const expandFromRef = useRef<DOMRect | null>(null);
  const labHeadingRef = useRef<HTMLHeadingElement>(null);
  const previousPageRef = useRef<WorkspacePage>(activePage);
  const [viewportExpanded, setViewportExpanded] = useState(false);
  const [viewportError, setViewportError] = useState<string | null>(null);

  function closeSceneOutline(): void {
    setSceneOutlineOpen(false);
    outlineToggleRef.current?.focus();
  }

  function toggleSceneOutline(): void {
    setSceneOutlineOpen((open) => !open);
    setDockTab("scene");
    if (!sceneOutlineOpen && window.matchMedia("(max-width: 900px)").matches) {
      setInspectorOpen(false);
    }
  }

  // Picking something on the canvas shows it in the list; placing an object leaves the library open for the next one.
  const pressedToSelectRef = useRef(false);

  function showPickedInList({ target }: ReactMouseEvent): void {
    if (pressedToSelectRef.current && target instanceof HTMLCanvasElement && labStore.getState().selectedEntityIds.length > 0) {
      setDockTab("scene");
    }
  }

  function openObjectLibrary(): void {
    setSceneOutlineOpen(true);
    setDockTab("objects");
    if (window.matchMedia("(max-width: 900px)").matches) {
      setInspectorOpen(false);
    }
  }

  const [renamingId, setRenamingId] = useState<string | null>(null);

  function startRename(entityId: string): void {
    setSceneOutlineOpen(true);
    setDockTab("scene");
    labStore.getState().selectEntity(entityId);
    setRenamingId(entityId);
  }

  function toggleInspector(): void {
    labStore.getState().setFieldGuide(null);
    setInspectorOpen((open) => !open);
    if (!inspectorOpen && window.matchMedia("(max-width: 900px)").matches) {
      setSceneOutlineOpen(false);
    }
  }

  function closeInspector(): void {
    labStore.getState().setFieldGuide(null);
    setInspectorOpen(false);
    inspectorToggleRef.current?.focus();
  }

  // Dragging a divider sets the size variables straight on the layout, so React does not re-render on every move.
  // dock moves that dock's inner edge (null: none); bottom moves the edge above the measurements.
  function startResize(event: ReactPointerEvent<HTMLDivElement>, dock: "scene" | "inspector" | null, bottom: boolean): void {
    const layout = viewportRef.current;
    if (layout === null || event.button !== 0) return;
    const handle = event.currentTarget;
    const variable = dock === "scene" ? "--scene-width" : "--inspector-width";
    // The narrowest widths the panels are designed for, which App.css starts them at; below them labels and fields overlap.
    const minimumWidth = dock === "scene" ? 208 : 264;
    const startWidth = parseFloat(getComputedStyle(layout).getPropertyValue(variable));
    // A window-fitted lab (same query as App.css) gives the canvas whatever the measurements leave; otherwise the canvas has its own height.
    const fitted = window.matchMedia("(min-width: 701px) and (min-height: 720px)").matches;
    const startCanvas = layout.querySelector(".canvas")?.getBoundingClientRect().height ?? 0;
    const drawer = layout.querySelector(".drawer-body");
    const startDrawer = drawer?.getBoundingClientRect().height ?? 0;
    const minimumDrawer = drawer === null ? 0 : parseFloat(getComputedStyle(drawer).getPropertyValue("--drawer-min-height"));
    const startX = event.clientX;
    const startY = event.clientY;
    handle.setPointerCapture(event.pointerId);
    layout.dataset.resizing = dock === null ? "row" : bottom ? "corner" : "column";
    const move = (moveEvent: PointerEvent): void => {
      if (dock !== null) {
        const draggedX = moveEvent.clientX - startX;
        const width = dock === "scene" ? startWidth + draggedX : startWidth - draggedX;
        layout.style.setProperty(variable, `${Math.min(Math.max(width, minimumWidth), 480)}px`);
      }
      if (bottom) {
        const draggedY = moveEvent.clientY - startY;
        if (fitted) {
          // The canvas keeps at least 320 px.
          layout.style.setProperty("--drawer-height", `${Math.max(Math.min(startDrawer - draggedY, startDrawer + startCanvas - 320), minimumDrawer)}px`);
        } else {
          layout.style.setProperty("--canvas-height", `${Math.min(Math.max(startCanvas + draggedY, 380), 1000)}px`);
        }
      }
    };
    const stop = (): void => {
      delete layout.dataset.resizing;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", stop);
      handle.removeEventListener("pointercancel", stop);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", stop);
    handle.addEventListener("pointercancel", stop);
  }

  // Expand the whole editor so its existing panels and canvas remain interactive.
  async function toggleViewportSize(): Promise<void> {
    const viewport = viewportRef.current;
    if (viewport === null) {
      return;
    }
    try {
      if (document.fullscreenElement === viewport) {
        await document.exitFullscreen();
      } else {
        expandFromRef.current = viewport.getBoundingClientRect();
        await viewport.requestFullscreen();
      }
    } catch {
      setViewportError("The viewport could not expand. You can still zoom and pan normally.");
    }
  }

  useEffect(() => {
    function handleFullscreenChange(): void {
      const viewport = viewportRef.current;
      const expanded = viewport !== null && document.fullscreenElement === viewport;
      setViewportExpanded(expanded);
      setViewportError(null);

      const from = expandFromRef.current;
      expandFromRef.current = null;

      // Reveal the full-size editor outward from where it sat; exiting needs no animation.
      if (expanded && from !== null && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        const to = viewport.getBoundingClientRect();
        const inset = [from.top - to.top, to.right - from.right, to.bottom - from.bottom, from.left - to.left].map((side) => `${Math.max(0, side)}px`).join(" ");
        viewport.animate([{ clipPath: `inset(${inset} round 12px)` }, { clipPath: "inset(0 round 0)" }], { duration: 320, easing: "cubic-bezier(.2, .7, .2, 1)" });
      }
    }
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, []);

  const selectedEntityId = useStore(
    labStore,
    (state) => state.selectedEntityId,
  );
  const selectedEntityIds = useStore(labStore, (state) => state.selectedEntityIds);
  const selectionNotice = useStore(labStore, (state) => state.selectionNotice);
  const placing = useStore(labStore, (state) => state.activeTool.kind === "place");

  // Hold the last reported playback metadata for HTML rendering.
  const [playbackState, setPlaybackState] = useState<PlaybackState | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);
  // Holding Step repeats it.
  const stepHold = useHoldRepeat(() => handlePlaybackAction("stepOnce"));
  const [labError, setLabError] = useState<string | null>(null);

  // Any mounted controller can run its scene on the real engine.
  const playbackReady = playbackState !== null;
  // Undo and Redo change the setup, or take back what was added during a run, so never while it plays or in a challenge.
  const historyAvailable = playbackReady && !challengeActive;

  // Keep the imperative handle and clear toolbar availability when it is released.
  const setActiveController = useCallback((controller: LabController | null) => {
    controllerRef.current = controller;

    if (controller === null) {
      setPlaybackState(null);
      setLabError(null);
    }
  }, []);

  // Display typed failures with enough context to distinguish their source.
  const reportLabResult = useCallback((context: string, result: EngineStatus | void): void => {
    if (result === undefined || result.ok) {
      setLabError(null);
      return;
    }

    // A failed tick during a challenge attempt makes that attempt unjudgeable.
    if (context === RUN_STOPPED) {
      reportEngineFailure();
    }

    // A short lead-in names what failed; the sentence after it says what to do.
    setLabError(`${context}. ${describeProblem(result.diagnostics, "Please try again.")}`);
  }, [reportEngineFailure]);

  function handleDemonstrationOpen(selection: DemonstrationSelection): void {
    const demonstrations = demonstrationCatalogue.catalogue.status === "ready" ? demonstrationCatalogue.catalogue.demonstrations : [];
    const result = prepareDemonstrationLoad(selection, demonstrations);

    if (!result.ok) {
      reportLabResult("Demonstration unavailable", result);
      return;
    }

    // Nothing to lose when the lab still holds the scene it loaded; otherwise ask inside the site.
    if (!startEditedRef.current) {
      applyDemonstration(result.value);
      return;
    }

    setPendingLoad({ title: result.value.title, apply: () => applyDemonstration(result.value) });
  }

  // An empty scene in the same lab, so Undo brings the old one back.
  function handleNewScene(): void {
    const controller = controllerRef.current;

    if (controller === null || challengeActive) {
      return;
    }

    const { id, seed, numericalProfile, schemaVersion, revision } = editableScene;
    const result = controller.setStartingScene({ schemaVersion, id, seed, numericalProfile, revision: revision + 1, environment: SHOWCASE_SCENE.environment, bodies: [], triggers: [] });
    reportLabResult("Couldn't make a new scene", result);

    if (result.ok) {
      setActiveDemonstration(null);
      const editor = labStore.getState();
      editor.selectEntity(null);
      editor.setActiveTool({ kind: "select" });
      editor.setFieldGuide(null);
      editor.setMeasure(NO_MEASURE);
      editor.setChallengeOverlay({ zones: [], live: [], ghosts: [] });
      // A question's own display choices end with it.
      labStore.setState({ maximumFitPixelsPerMeter: CAMERA_ZOOM.basePixelsPerMeter, timescaleSeconds: 1, timescales: {}, ...(activeDemonstration === null ? {} : { overlayVisibility: DEFAULT_OVERLAYS }) });
      editor.requestCamera({ kind: "fit" });
    }
  }

  function handleChallengeOpen(definition: ChallengeDefinition): void {
    const result = prepareChallengeLoad(definition);

    if (!result.ok) {
      reportLabResult("Challenge unavailable", result);
      return;
    }

    // Same rule as a demonstration: ask only when the lab holds changes.
    if (!startEditedRef.current) {
      applyChallenge(result.value);
      return;
    }

    setPendingLoad({ title: result.value.title, apply: () => applyChallenge(result.value) });
  }

  function applyLoad(loaded: SceneLoad): void {
    setPendingLoad(null);
    controllerRef.current?.pause();
    controllerRef.current = null;
    setPlaybackState(null);
    readoutStore.setState({ snapshot: loaded.initialSnapshot });
    labStore.setState({
      // A loaded scene opens with nothing selected, on the Environment panel; the learner picks what to inspect.
      selectedEntityId: null,
      selectedEntityIds: [],
      inspectorTab: "environment",
      selectionNotice: null,
      openSection: null,
      heldSnapshot: null,
      activeTool: { kind: "select" },
      // The canvas fits the new scene itself once it has drawn it, the same way the Fit button does.
      pendingCameraView: null,
      maximumFitPixelsPerMeter: Math.max(CAMERA_ZOOM.basePixelsPerMeter, loaded.camera.pixelsPerMeter),
      // A question or challenge that says nothing about these two was made with them off.
      overlayVisibility: { ...labStore.getState().overlayVisibility, momentum: false, forces: false, ...loaded.overlays },
      timescaleSeconds: loaded.timescaleSeconds,
      timescales: {},
      size: null,
      fieldGuide: null,
    });

    setSceneGeneration((generation) => generation + 1);
    setDockTab("scene");
    setLabError(null);
    startEditedRef.current = false;
    setLabSource(loaded.scene);
    setEditableScene(loaded.scene);
    setRunningScene(loaded.scene);
    setQueuedForTick(null);
    navigateTo("laboratory");
  }

  function applyDemonstration(loaded: DemonstrationLoad): void {
    challenge.end();
    setActiveDemonstration(loaded.selection);
    applyLoad(loaded);
    // Setup A's reference paths are drawn dashed and labelled; a challenge or the next load replaces them.
    labStore.getState().setChallengeOverlay({ zones: [], live: [], ghosts: [], references: loaded.referencePaths });

    // For a question that asks the learner to change one setting: open the inspector on its tab and show a "try it" bubble.
    const field = DEMONSTRATION_GUIDE_FIELDS[loaded.selection.groupId];

    if (field !== undefined) {
      setInspectorOpen(true);
      // A ball setting needs its ball selected so the field is on screen; scene settings need no selection.
      const guidedEntityId = field.tab === "properties" ? loaded.selectedEntityId : null;
      labStore.setState({ selectedEntityId: guidedEntityId, selectedEntityIds: guidedEntityId === null ? [] : [guidedEntityId], inspectorTab: field.tab, fieldGuide: { fieldName: field.fieldName, message: FIELD_GUIDE } });
    }
  }

  function applyChallenge(loaded: ChallengeLoad): void {
    challenge.begin(loaded);
    setInspectorOpen(true);
    applyLoad(loaded);
  }

  // Change page visibility without replacing authored data or mounted editor components.
  function navigateTo(page: WorkspacePage): void {
    controllerRef.current?.pause();

    const editor = labStore.getState();
    editor.setActiveTool({ ...editor.activeTool });
    // A "try it" bubble belongs to the page it was shown on.
    editor.setFieldGuide(null);

    navigation.navigate(page);

    if (window.matchMedia("(max-width: 1279px)").matches) {
      setNavigationOpen(false);
    }
  }

  useEffect(() => {
    // Browser Back/Forward must pause and cancel pointer previews just like sidebar navigation.
    controllerRef.current?.pause();
    const editor = labStore.getState();
    editor.setActiveTool({ ...editor.activeTool });
    // Move focus to the heading only when arriving from another page, never on the first load.
    if (activePage === "laboratory" && previousPageRef.current !== "laboratory") {
      labHeadingRef.current?.focus();
    }

    previousPageRef.current = activePage;
  }, [activePage]);

  // Run the requested operation through the mounted controller.
  function handlePlaybackAction(action: "play" | "pause" | "stepOnce" | "reset"): void {
    const controller = controllerRef.current;

    if (controller === null) {
      setLabError(LAB_NOT_READY);
      return;
    }

    const context = action === "stepOnce"
      ? RUN_STOPPED
      : "Couldn't do that";

    // A finished attempt is retried before Run, and a reset ends the attempt in progress.
    if (challengeActive && action === "play" && !challenge.beforeRun()) {
      return;
    }

    if (challengeActive && action === "reset") {
      challenge.resetAttempt();
    }

    reportLabResult(context, controller[action]());
  }

  const statusWord = playbackState === null ? "Unavailable" : playbackState.playing ? "Running" : atStart ? "Ready" : "Paused";
  const slowNotice = <SlowNotice scene={runningScene} shown={playbackState?.playing === true && playbackState.unableToMaintainRealTimeSpeed} />;

  function handleSeek(tick: number): void {
    const controller = controllerRef.current;

    if (controller !== null) {
      reportLabResult("Couldn't move the timeline", controller.seek(tick));
    }
  }

  // The whole run, replayed in an engine of its own, saved as a file.
  async function handleCsv(): Promise<void> {
    const replay = controllerRef.current?.currentRun() ?? null;

    if (replay === null) {
      return;
    }

    setExportingCsv(true);
    const result = await runCsv(replay, labStore.getState().objectNames);
    setExportingCsv(false);

    if (!result.ok) {
      reportLabResult("Couldn't make the CSV", result);
      return;
    }

    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([result.value], { type: "text/csv" }));
    link.download = `${replay.startScene.id}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  // Undo or redo a setup edit; a challenge's values are not part of that history.
  function handleHistory(direction: "undo" | "redo"): void {
    const controller = controllerRef.current;

    if (controller === null || challengeActive) {
      return;
    }

    const before = new Set([...sceneObjects(editableScene), ...(editableScene.joints ?? [])].map((entity) => entity.id));
    const result = controller[direction]();
    reportLabResult(direction === "undo" ? "Couldn't undo" : "Couldn't redo", result);

    // Objects brought back (an undone Delete, a redone placement) become the selection, without the joints that came with them.
    const isBack = ({ id }: { readonly id: string }) => !before.has(id);
    const objects = result.ok ? sceneObjects(result.value).filter(isBack) : [];
    const returned = result.ok && objects.length === 0 ? (result.value.joints ?? []).filter(isBack) : objects;

    if (returned.length > 0) {
      labStore.getState().selectEntities(returned.map(({ id }) => id));
      return;
    }

    // Undoing a placement removes the object, so it can no longer stay selected.
    const selectedId = labStore.getState().selectedEntityId;

    if (result.ok && selectedId !== null && ![...sceneObjects(result.value), ...(result.value.joints ?? [])].some((entity) => entity.id === selectedId)) {
      labStore.getState().selectEntity(null);
    }
  }

  // Lab shortcuts: Space runs or pauses, "." steps one tick, R resets, Ctrl+C/X/V copy, cut and paste the selected object, Ctrl+Z undoes, Ctrl+Y or Ctrl+Shift+Z redoes. Typing in a field is never intercepted, so a field keeps its own text undo.
  function handleLabShortcut(event: ReactKeyboardEvent<HTMLElement>): void {
    const target = event.target as HTMLElement;

    if (playbackState === null || event.altKey || target.closest("input, textarea, [role='combobox'], [contenteditable='true']") !== null) {
      return;
    }

    const key = shortcutKey(event);

    // Ctrl on Windows and Linux, Cmd on a Mac.
    if (event.ctrlKey || event.metaKey) {
      const redo = key === "y" || (key === "z" && event.shiftKey);

      if (key === "c" || key === "x" || key === "v") {
        handleClipboardKey(key, event);
        return;
      }

      if (key === "a") {
        event.preventDefault();
        labStore.getState().selectEntities([...sceneObjects(editableScene), ...(editableScene.joints ?? []).filter(({ kind }) => kind !== "pin")].map(({ id }) => id));
        return;
      }

      if (key !== "z" && key !== "y") {
        return;
      }

      event.preventDefault();

      // With nothing to step to, the key does nothing, as in other editors.
      if (redo ? playbackState.canRedo : playbackState.canUndo) {
        handleHistory(redo ? "redo" : "undo");
      }

      return;
    }

    if (key === "f2" && selectedEntityIds.length === 1 && selectedEntityIds[0] !== undefined && !challengeActive) {
      event.preventDefault();
      startRename(selectedEntityIds[0]);
      return;
    }

    // A focused button already answers Space itself.
    if (key === " " && target.closest("button") === null) {
      event.preventDefault();
      handlePlaybackAction(playbackState.playing ? "pause" : "play");
    } else if (key === ".") {
      handlePlaybackAction("stepOnce");
    } else if (key === "r") {
      handlePlaybackAction("reset");
    }
  }

  useEffect(() => {
    if (activePage !== "laboratory") {
      return;
    }
    function handleEscKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }

      const target = event.target;
      if (target instanceof HTMLElement) {
        if (
          target.matches("input, textarea, [role='combobox']") ||
          target.isContentEditable
        ) {
          return;
        }
      }

      const { activeTool, setActiveTool, selectEntity } = labStore.getState();

      // The first press puts down what is being placed.
      if (activeTool.kind === "place") {
        setActiveTool({ kind: "select" });
      } else {
        selectEntity(null);
      }
    }
    window.addEventListener("keydown", handleEscKey);
    return () => {
      window.removeEventListener("keydown", handleEscKey);
    };
  }, [activePage]);
  useEffect(() => {
    const exists = (id: string) =>
      sceneObjects(editableScene).some((object) => object.id === id) ||
      (editableScene.joints ?? []).some((joint) => joint.id === id);
    const remaining = selectedEntityIds.filter(exists);

    if (remaining.length < selectedEntityIds.length) {
      labStore.getState().selectEntities(remaining);
    }
  }, [editableScene, selectedEntityIds]);
  const handlePlacementRequested = useCallback((request: PlacementRequest) => {
    if (challengeActive) {
      setLabError("Locked by the challenge: objects cannot be added.");
      return;
    }

    const controller = controllerRef.current;

    if (controller === null) {
      setLabError(LAB_NOT_READY);
      return;
    }

    const placementResult = controller.placeEntity(request);

    if (!placementResult.ok) {
      reportLabResult("Couldn't place that", placementResult);
      return;
    }

    reportLabResult("Couldn't place that", placementResult);
    labStore.getState().selectEntity(placementResult.value.entityId);
    // Like most editors, one placement per pick: the next click selects instead of adding another object.
    labStore.getState().setActiveTool({ kind: "select" });

    if (request.entityKind === "text") {
      labStore.setState({ editedTextId: placementResult.value.entityId });
    }
  }, [reportLabResult, challengeActive]);
  const addText = useCallback(() => {
    const { cameraCenterWorldMeters, pixelsPerMeter, canvasWidthPixels, canvasHeightPixels, requestCamera } = labStore.getState();
    handlePlacementRequested({ entityKind: "text", positionMeters: cameraCenterWorldMeters, view: { widthMeters: canvasWidthPixels / pixelsPerMeter, heightMeters: canvasHeightPixels / pixelsPerMeter } });
    const added = labStore.getState().editedTextId;

    // Among atoms or planets it would be far too large or small to read.
    if (added !== null && (pixelsPerMeter < MINIMUM_TEXT_SCALE || pixelsPerMeter > canvasWidthPixels / 5)) {
      requestCamera({ kind: "object", entityId: added });
    }
  }, [handlePlacementRequested]);
  const editedTextId = useStore(labStore, (state) => state.editedTextId);
  const editedText = editableScene.texts?.find(({ id }) => id === editedTextId);

  // The press that asks for it still gives the canvas the focus, so typing begins when the button is let go.
  const handleTextEditRequested = useCallback((entityId: string): void => {
    if (!challengeActive) {
      window.addEventListener("pointerup", () => labStore.setState({ editedTextId: entityId }), { once: true });
    }
  }, [challengeActive]);

  function finishTextEdit(entityId: string, text: string | null, byKey: boolean): void {
    labStore.setState({ editedTextId: null });
    renameEntity(entityId, text);

    if (byKey) {
      canvasPageRef.current?.querySelector<HTMLElement>("[data-pixi-host]")?.focus({ preventScroll: true });
    }
  }
  const handleMoveRequested = useCallback(
    (moves: readonly MoveEntityRequest[]): boolean => {
      if (challengeActive) {
        setLabError("Locked by the challenge: objects cannot be moved.");
        return false;
      }

      const controller = controllerRef.current;

      if (controller === null) {
        setLabError(LAB_NOT_READY);
        return false;
      }

      const moveResult = controller.moveEntitiesWhilePaused(moves);

      if (!moveResult.ok) {
        reportLabResult("Couldn't move that", moveResult);
        return false;
      }

      reportLabResult("Couldn't move that", moveResult);

      // A group stays selected as it is; one object is picked, as before.
      if (moves.length === 1) {
        labStore.getState().selectEntity(moves[0]?.entityId ?? null);
      }

      return true;
    },
    [reportLabResult, challengeActive],
  );
  const handleTrackReshape = useCallback((entityId: string, change: TrackReshape): boolean => {
    if (challengeActive) {
      setLabError("Locked by the challenge: objects cannot be changed.");
      return false;
    }

    const result = controllerRef.current?.reshapeTrack(entityId, change);

    if (result === undefined) {
      setLabError(LAB_NOT_READY);
      return false;
    }

    reportLabResult("Couldn't reshape that", result);
    return result.ok;
  }, [reportLabResult, challengeActive]);
  const handleDeleteRequested = useCallback((entityIds: readonly string[]): boolean => {
    if (challengeActive) {
      setLabError("Locked by the challenge: objects cannot be deleted.");
      return false;
    }

    const controller = controllerRef.current;

    if (controller === null) {
      setLabError(LAB_NOT_READY);
      return false;
    }

    const deleteResult = controller.deleteEntities(entityIds);

    if (!deleteResult.ok) {
      reportLabResult("Couldn't delete that", deleteResult);
      return false;
    }

    reportLabResult("Couldn't delete that", deleteResult);
    labStore.getState().selectEntity(null);
    return true;
  }, [reportLabResult, challengeActive]);

  const handleReshape = useCallback((object: EditorObject) => {
    if (challengeActive) {
      setLabError("Locked by the challenge: objects cannot be changed.");
      return;
    }

    const result = controllerRef.current?.reshapeObject(object);

    if (result !== undefined) {
      reportLabResult("Couldn't change that", result);
    }
  }, [reportLabResult, challengeActive]);

  // The right-click menu of the canvas and the scene list, and what Copy or Cut last kept (for this page visit).
  const [objectMenu, setObjectMenu] = useState<ContextMenuRequest | null>(null);
  const [clipboard, setClipboard] = useState<CopiedGroup | null>(null);
  const closeObjectMenu = useCallback(() => setObjectMenu(null), []);

  function pasteCopy(copies: CopiedGroup, positionMeters: Vector2): void {
    const controller = controllerRef.current;

    if (controller === null) {
      setLabError(LAB_NOT_READY);
      return;
    }

    const result = controller.pasteEntities(copies, positionMeters);
    reportLabResult("Couldn't paste that", result);

    if (result.ok) {
      labStore.getState().selectEntities(result.value.entityIds);
    }
  }

  // A joint is copied only with all it joins; one left out is deselected, so the selection shows what was copied.
  function copyToClipboard(copies: CopiedGroup): void {
    const { selectedEntityIds: selected, selectEntities } = labStore.getState();
    const left = (editableScene.joints ?? []).filter(({ id }) => selected.includes(id) && !copies.joints.some((joint) => joint.id === id)).map(({ id }) => id);
    setClipboard(copies);

    if (left.length > 0) {
      selectEntities(selected.filter((id) => !left.includes(id)));
    }
  }

  function cutEntities(copies: CopiedGroup): void {
    if (handleDeleteRequested(copies.objects.map(({ id }) => id))) {
      setClipboard(copies);
    }
  }

  // The mouse's last spot over the canvas, in window pixels; null once it leaves.
  const canvasPointerRef = useRef<Vector2 | null>(null);
  const canvasPageRef = useRef<HTMLDivElement>(null);

  // Where Ctrl+V puts the copies: under the mouse on the canvas, otherwise beside the originals, clear of them in this view.
  function keyboardPasteMeters(copies: CopiedGroup): Vector2 {
    const pointer = canvasPointerRef.current;
    const canvas = canvasPageRef.current?.querySelector("canvas");

    if (pointer !== null && canvas !== null && canvas !== undefined) {
      const bounds = canvas.getBoundingClientRect();
      const { pixelsPerMeter, cameraCenterWorldMeters } = labStore.getState();
      return screenToWorld({ x: pointer.x - bounds.left, y: pointer.y - bounds.top }, { widthPixels: bounds.width, heightPixels: bounds.height, pixelsPerMeter, centerWorldMeters: cameraCenterWorldMeters });
    }

    const sizes = copies.objects.map(({ shape, pose }) => ({ x: pose.positionMeters.x, size: shape.kind === "circle" ? 2 * shape.radiusMeters : shape.kind === "box" ? Math.hypot(shape.widthMeters, shape.heightMeters) : trackLengthMeters(shape) }));
    const width = Math.max(...sizes.map(({ x, size }) => x + size / 2)) - Math.min(...sizes.map(({ x, size }) => x - size / 2));
    const centre = groupCentre(copies);
    return { x: centre.x + width + 0.05 * viewWidthMeters(labStore.getState()), y: centre.y };
  }

  // Ctrl+C, Ctrl+X and Ctrl+V act on the selected objects.
  function handleClipboardKey(key: "c" | "x" | "v", event: ReactKeyboardEvent<HTMLElement>): void {
    // Text the learner has highlighted keeps the browser's own copy and cut.
    if (key !== "v" && (window.getSelection()?.toString() ?? "") !== "") {
      return;
    }

    event.preventDefault();
    const copied = copyEntities(editableScene, labStore.getState().selectedEntityIds);

    if (key === "c" && copied.objects.length > 0) {
      copyToClipboard(copied);
    } else if (key === "x" && copied.objects.length > 0) {
      cutEntities(copied);
    } else if (key === "v" && clipboard !== null && !challengeActive) {
      pasteCopy(clipboard, keyboardPasteMeters(clipboard));
    }
  }

  function renameEntity(entityId: string, text: string | null): void {
    setRenamingId(null);
    const result = text === null ? undefined : controllerRef.current?.rename(entityId, text);

    if (result !== undefined) {
      reportLabResult("Couldn't rename that", result);
    }
  }

  function objectMenuActions(menu: ContextMenuRequest): MenuAction[] {
    // A menu opened on one of several selected objects acts on all of them.
    const picked = menu.entityId === null ? [] : selectedEntityIds.includes(menu.entityId) ? selectedEntityIds : [menu.entityId];
    const copied = copyEntities(editableScene, picked);
    const canEdit = playbackReady && !challengeActive;

    return [
      { label: "Rename", shortcut: "F2", disabled: picked.length !== 1 || challengeActive, run: () => startRename(picked[0] ?? "") },
      { label: "Cut", shortcut: "Ctrl+X", disabled: copied.objects.length === 0 || !canEdit, run: () => cutEntities(copied) },
      { label: "Copy", shortcut: "Ctrl+C", disabled: copied.objects.length === 0, run: () => copyToClipboard(copied) },
      { label: "Paste", shortcut: "Ctrl+V", disabled: clipboard === null || !canEdit, run: () => {
        if (clipboard !== null) {
          pasteCopy(clipboard, menu.positionMeters ?? keyboardPasteMeters(clipboard));
        }
      } },
      { label: "Delete", shortcut: "Del", danger: true, disabled: picked.length === 0 || !canEdit, run: () => {
        handleDeleteRequested(picked);
      } },
      ...transformLines(picked.length === 1 ? copied.objects[0] : undefined, canEdit),
    ];
  }

  // A target zone is a round sensor with no angle, and a region is always level, so they cannot be turned; nor can a point. A text can, but is never mirrored.
  function transformLines(entity: EditorObject | undefined, canEdit: boolean): MenuAction[] {
    const body = entity?.kind === "target" || entity?.kind === "region" || (entity !== undefined && isPoint(entity)) ? undefined : entity;
    const line = (label: string, transform: EntityTransform, extra = false): MenuAction => ({
      label,
      disabled: body === undefined || !canEdit || extra,
      groupStart: transform === "rotateClockwise",
      run: () => {
        const controller = controllerRef.current;

        if (body !== undefined && controller !== null) {
          reportLabResult("Couldn't turn that", controller.transformEntity(body.id, transform));
        }
      },
    });

    return [
      line("Rotate 90° CW", "rotateClockwise"),
      line("Rotate 90° CCW", "rotateCounterclockwise"),
      line("Reset angle to 0°", "resetAngle", body?.pose.angleRadians === 0),
      line("Flip horizontally", "flipHorizontal", body?.kind === "text"),
    ];
  }

  return (
    <div className={`eureka-app${navigationOpen ? " navigation-open" : ""}`}>
      <aside id="eureka-navigation" className="site-rail" aria-label="Eureka">
        <a className="brand" href="#/lab" aria-label="Eureka laboratory" onClick={(event) => {
          event.preventDefault();
          navigateTo("laboratory");
        }}>
          {/* The "!" is a falling ball at equal time steps. */}
          <img className="brand-word" src="/logo.svg" alt="" />
          <img className="brand-icon" src="/icon.svg" alt="" />
        </a>
        <button className="rail-close" type="button" aria-label="Close main navigation" onClick={() => setNavigationOpen(false)}><X size={17} /></button>
        <nav aria-label="Main navigation">
          {WORKSPACE_NAVIGATION.map((section) => (
            <div className="navigation-group" key={section.label}>
              <span className="rail-label">{section.label}</span>
              {section.items.map(({ id, label, Icon }) => id === "laboratory" || id === "curriculum" || id === "challenges" ? (
                <button
                  key={id}
                  className={`rail-link${activePage === id || (id === "curriculum" && isTopicPage(activePage)) ? " is-current" : ""}`}
                  type="button"
                  aria-current={activePage === id || (id === "curriculum" && isTopicPage(activePage)) ? "page" : undefined}
                  aria-label={label}
                  data-tip={label}
                  // From inside Curriculum the link goes to the topic list; from elsewhere it returns where you were.
                  onClick={() => navigateTo(id !== "curriculum" ? id : activePage === "curriculum" || isTopicPage(activePage) ? "curriculum" : lastCurriculumPageRef.current)}
                ><Icon size={18} /><span>{label}</span></button>
              ) : (
                <button key={id} className="rail-link" type="button" aria-label={label} data-tip={label} disabled><Icon size={18} /><span>{label}</span></button>
              ))}
            </div>
          ))}
        </nav>
        <div className="rail-bottom">
          <button className="rail-link" type="button" aria-label={theme === "dark" ? "Light mode" : "Dark mode"} data-tip={theme === "dark" ? "Light mode" : "Dark mode"} onClick={toggleTheme}>{theme === "dark" ? <Sun size={18} /> : <Moon size={18} />}<span>{theme === "dark" ? "Light mode" : "Dark mode"}</span></button>
          <button className="rail-link" type="button" aria-label="Help & guides" data-tip="Help & guides" disabled><CircleHelp size={18} /><span>Help & guides</span></button>
          <button className="rail-link" type="button" aria-label="Settings" data-tip="Settings" disabled><Settings2 size={18} /><span>Settings</span></button>
          <div className="rail-footer"><span className="guest-avatar"><UserRound size={17} /></span><span>Guest workspace<small>Local session</small></span></div>
        </div>
      </aside>
      <button className="navigation-backdrop" type="button" aria-label="Close navigation overlay" hidden={!navigationOpen} onClick={() => setNavigationOpen(false)} />
      <div className="workspace">
        <div className="workspace-topbar">
          <button className="tool-btn navigation-toggle" type="button" aria-label="Toggle main navigation" data-tip="Toggle main navigation" aria-expanded={navigationOpen} aria-controls="eureka-navigation" onClick={() => setNavigationOpen((open) => !open)}><PanelLeft size={18} /></button>
          <div className="workspace-breadcrumb">
            {activePage === "laboratory" ? (
              openQuestionTitle !== null
                ? <><button className="crumb-link" type="button" onClick={() => navigateTo("curriculum")}>Curriculum</button><ChevronRight size={12} /><button className="crumb-link" type="button" onClick={() => navigateTo(openQuestionTopic)}>{TOPIC_TITLES[openQuestionTopic]}</button><ChevronRight size={12} /><strong>{openQuestionTitle}</strong></>
                : <strong>Physics lab</strong>
            ) : activePage === "challenges" ? (
              <><span>Challenges</span><ChevronRight size={12} /><strong>Projectiles</strong></>
            ) : (
              isTopicPage(activePage)
                ? <><button className="crumb-link" type="button" onClick={() => navigateTo("curriculum")}>Curriculum</button><ChevronRight size={12} /><strong>{TOPIC_TITLES[activePage]}</strong></>
                : <span>Curriculum</span>
            )}
          </div>
          {/* The lab's page actions live in the top bar, so the canvas gets the vertical space. */}
          {activePage === "laboratory" && (
            <div className="topbar-actions">
              <button className="tool-btn" type="button" disabled={!playbackReady || challengeActive} onClick={handleNewScene}><NewPage size={14} />New scene</button>
              {activeDemonstration !== null && !challengeActive && (
                <button className="tool-btn" type="button" onClick={() => navigateTo(openQuestionTopic)}><ArrowLeft size={14} />Back to question</button>
              )}
            </div>
          )}
        </div>
        <CurriculumPage
          visible={activePage === "curriculum" || isTopicPage(activePage)}
          topicOpen={isTopicPage(activePage)}
          topic={isTopicPage(activePage) ? activePage : undefined}
          catalogue={demonstrationCatalogue.catalogue}
          onRetry={demonstrationCatalogue.retry}
          onOpenProjectiles={() => navigateTo("projectiles")}
          onOpenCollisions={() => navigateTo("collisions")}
          onOpenRotationFriction={() => navigateTo("rotationFriction")}
          onOpenOscillations={() => navigateTo("oscillations")}
          onOpenEnergyMeasurement={() => navigateTo("energyMeasurement")}
          onOpenFields={() => navigateTo("fields")}
          onOpenOptics={() => navigateTo("optics")}
          onShowTopics={() => navigateTo("curriculum")}
          error={labError}
          onOpen={handleDemonstrationOpen}
          onRestoreDemonstration={activeDemonstration === null ? null : () => handleDemonstrationOpen(activeDemonstration)}
          onReturnToLab={() => navigateTo("laboratory")}
        />
        <ChallengesPage visible={activePage === "challenges"} error={labError} onPlay={handleChallengeOpen} />
        <TimelineProvider tickSeconds={editableScene.numericalProfile.fixedTimeStepSeconds} disabled={!playbackReady || challengeActive} onSeek={handleSeek} onSettle={() => controllerRef.current?.settleSeek()}>
        <main id="laboratory" className="lab-shell" hidden={activePage !== "laboratory"} onKeyDown={handleLabShortcut}>
          {/* The breadcrumb already names the page; this heading is for screen readers and focus after navigation. */}
          <h1 ref={labHeadingRef} tabIndex={-1} className="visually-hidden">Physics lab</h1>
          {!viewportExpanded && slowNotice}
          <div ref={viewportRef} className={`lab-layout${sceneOutlineOpen ? " scene-open" : ""}${inspectorOpen ? "" : " inspector-closed"}`}>
            {viewportExpanded && slowNotice}
            {/* Scene, canvas and inspector share one row of the same height. */}
            <div className="lab-top">
              <aside id="editor-panels" className="scene-dock" aria-label="Scene and object library" hidden={!sceneOutlineOpen}>
                <div className="scene-dock-tabs" aria-label="Editor panels">
                  <button type="button" aria-pressed={dockTab === "scene"} onClick={() => setDockTab("scene")}><Layers size={13} />Scene</button>
                  <button type="button" aria-pressed={dockTab === "objects"} onClick={() => setDockTab("objects")}><Plus size={14} />Objects</button>
                  <button className="dock-close" type="button" aria-label="Close editor panels" onClick={closeSceneOutline}><X size={13} /></button>
                </div>
                <div className="scene-content" hidden={dockTab !== "scene"}>
                  <SceneOutline key={sceneGeneration} scene={editableScene} hasBegun={!atStart} selectedEntityIds={selectedEntityIds} shown={sceneOutlineOpen && dockTab === "scene"} renamingId={renamingId} onStartRename={challengeActive ? undefined : startRename} onRename={renameEntity} onDelete={handleDeleteRequested} onContextMenu={setObjectMenu} onClose={closeSceneOutline} />
                  <button className="add-object-button" type="button" onClick={openObjectLibrary}><Plus size={14} />Add an object</button>
                </div>
                <div className="object-library" aria-label="Object library" hidden={dockTab !== "objects"}>{challengeActive ? <p className="properties">Locked by the challenge: the scene cannot gain objects.</p> : <ObjectLibrary key={sceneGeneration} onAddText={addText} />}</div>
              </aside>
              {sceneOutlineOpen && <div className="dock-resizer scene-resizer" role="separator" aria-orientation="vertical" aria-label="Resize scene panel" onPointerDown={(event) => startResize(event, "scene", false)} />}
              {inspectorOpen && <div className="dock-resizer inspector-resizer" role="separator" aria-orientation="vertical" aria-label="Resize inspector" onPointerDown={(event) => startResize(event, "inspector", false)} />}
              {sceneOutlineOpen && <div className="dock-resizer scene-resizer resize-corner" aria-hidden="true" onPointerDown={(event) => startResize(event, "scene", true)} />}
              {inspectorOpen && <div className="dock-resizer inspector-resizer resize-corner" aria-hidden="true" onPointerDown={(event) => startResize(event, "inspector", true)} />}
              <div className="workbench-column">
                <div className="playback-bar">
                  {/* Each panel's button stands on its panel's side. */}
                  <div className="scene-actions">
                    <button
                      ref={outlineToggleRef}
                      className="tool-btn"
                      type="button"
                      aria-label="Scene"
                      data-tip="Scene objects"
                      aria-expanded={sceneOutlineOpen}
                      aria-controls="editor-panels"
                      onClick={toggleSceneOutline}
                    >
                      <Layers size={14} />
                    </button>
                    <button className="tool-btn add-object-toolbar" type="button" aria-label="Add an object" data-tip="Add an object" onClick={openObjectLibrary}><Plus size={14} /></button>
                  </div>
                  <div className="transport-controls">
                    <span className="playback-action" data-tip={playbackState?.playing ? "Pause (Space)" : "Run (Space)"}>
                      <button
                        className={`run-button${playbackState?.playing ? " is-running" : ""}`}
                        aria-label={playbackState?.playing ? "Pause" : "Play"} type="button"
                        disabled={playbackState?.playing !== true && !playbackReady}
                        onClick={() => handlePlaybackAction(playbackState?.playing ? "pause" : "play")}
                      >
                        {playbackState?.playing ? <Pause size={14} /> : <Play size={14} />}<span>{playbackState?.playing ? "Pause" : "Run"}</span>
                      </button>
                    </span>
                    <span className="playback-action" data-tip="Reset (R)">
                      <button
                        aria-label="Reset" type="button"
                        disabled={playbackState === null}
                        onClick={() => handlePlaybackAction("reset")}
                      >
                        <RotateCcw size={14} />
                      </button>
                    </span>
                    <span className="transport-divider" />
                    <TimelineStepBack />
                    <span className="playback-action" data-tip="Forward one tick (.)">
                      <button
                        aria-label="Forward one tick" type="button"
                        disabled={!playbackReady}
                        {...stepHold}
                        onClick={(event) => { if (event.detail === 0) { handlePlaybackAction("stepOnce"); } }}
                      >
                        <SkipForward size={14} />
                      </button>
                    </span>
                  </div>
                  <TimescaleControl scene={runningScene} />
                  <TimelineRuler playing={playbackState?.playing === true && !playbackState.waiting} />
                  <span className={`playback-status${playbackState?.playing ? " is-playing" : ""}`} role="status" aria-label={statusWord} data-tip={statusWord}>
                    <span className="status-dot" />
                  </span>
                  <TimelineReadout exporting={exportingCsv} onCsv={() => { void handleCsv(); }} />
                  <div className="viewport-actions">
                    {/* During a run only what was added: Reset is the way back for the rest. */}
                    <span className="playback-action" data-tip="Undo (Ctrl+Z)">
                      <button aria-label="Undo" type="button" disabled={playbackState?.canUndo !== true || !historyAvailable} onClick={() => handleHistory("undo")}>
                        <Undo2 size={14} />
                      </button>
                    </span>
                    <span className="playback-action" data-tip="Redo (Ctrl+Y)">
                      <button aria-label="Redo" type="button" disabled={playbackState?.canRedo !== true || !historyAvailable} onClick={() => handleHistory("redo")}>
                        <Redo2 size={14} />
                      </button>
                    </span>
                    <span className="transport-divider" />
                    <button
                      className="tool-btn"
                      type="button"
                      aria-label={viewportExpanded ? "Exit expanded viewport" : "Expand viewport"}
                      data-tip={viewportExpanded ? "Exit expanded viewport" : "Expand viewport"}
                      disabled={!document.fullscreenEnabled}
                      onClick={() => { void toggleViewportSize(); }}
                    >
                      {viewportExpanded ? <Shrink size={14} /> : <Expand size={14} />}
                    </button>
                    <button ref={inspectorToggleRef} className="tool-btn" type="button" aria-label="Toggle inspector" data-tip="Toggle inspector" aria-expanded={inspectorOpen} aria-controls="inspector-dock" onClick={toggleInspector}><Settings2 size={14} /></button>
                  </div>
                </div>
                {/* The canvas takes all the height the playback bar and the measurement drawer leave. */}
                <section className="canvas" aria-label="Scene viewport">
                  <div ref={canvasPageRef} className="canvas-page" onPointerDownCapture={() => { pressedToSelectRef.current = labStore.getState().activeTool.kind === "select"; }} onClick={showPickedInList} onPointerMove={(event) => { canvasPointerRef.current = { x: event.clientX, y: event.clientY }; }} onPointerLeave={() => { canvasPointerRef.current = null; }}>
                    <div className="canvas-heading">
                      <CanvasTools />
                    </div>
                    <LabCanvas
                      source={labSource}
                      onSceneView={handleSceneView}
                      setDisplayedSnapshot={(snapshot) => readoutStore.setState({ snapshot })} setActiveController={setActiveController} setRunEvents={(runEvents) => readoutStore.setState({ runEvents })} setRunCollisions={(collisions) => readoutStore.setState({ collisions })} setSwings={(swings) => readoutStore.setState({ swings })}
                      onPlaybackChange={setPlaybackState}
                      onTick={challenge.onTick}
                      onOperationResult={reportLabResult}
                      onPlacementRequested={handlePlacementRequested}
                      onMoveRequested={handleMoveRequested} onDeleteRequested={handleDeleteRequested} onTrackReshape={handleTrackReshape}
                      onContextMenuRequested={setObjectMenu}
                      onReshape={handleReshape}
                      canEditMotion={!challengeActive}
                      onTextEditRequested={handleTextEditRequested}
                    />
                    {editedText !== undefined && <TextEditor key={editedText.id} line={editedText} onDone={(text, byKey) => finishTextEdit(editedText.id, text, byKey)} />}
                    {/* An empty scene says what to do next instead of showing blank paper, until an object is picked and waits for its place. */}
                    {!placing && sceneObjects(editableScene).length === 0 && (
                      <div className="canvas-empty">
                        <p>{EMPTY_SCENE_HINT}</p>
                        <button type="button" className="tool-btn" onClick={openObjectLibrary}><Plus size={14} />Add an object</button>
                      </div>
                    )}
                    {/* Messages float over the paper so the canvas never changes size; the next successful action or the close button clears them. */}
                    {(selectionNotice !== null || labError !== null || viewportError !== null) && (
                      <div className="canvas-notices">
                        {selectionNotice !== null && <p className="canvas-notice" role="status">{selectionNotice}</p>}
                        {labError !== null && (
                          <p className="canvas-notice is-error" role="alert">
                            <span>{labError}</span>
                            <button type="button" aria-label="Dismiss message" data-tip="Dismiss" onClick={() => setLabError(null)}><X size={12} /></button>
                          </p>
                        )}
                        {viewportError !== null && (
                          <p className="canvas-notice is-error" role="alert">
                            <span>{viewportError}</span>
                            <button type="button" aria-label="Dismiss message" data-tip="Dismiss" onClick={() => setViewportError(null)}><X size={12} /></button>
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                </section>
              </div>
              <div id="inspector-dock" className="inspector-dock" hidden={!inspectorOpen}>
                {challenge.session === null
                  ? <SceneInspector key={sceneGeneration} onClose={closeInspector} controllerRef={controllerRef} readoutStore={readoutStore} editableScene={editableScene} queuedForTick={queuedForTick} selectedEntityId={selectedEntityId} selectedCount={selectedEntityIds.length} playing={playbackState?.playing ?? false} />
                  : <ChallengePanel session={challenge.session} playing={playbackState?.playing ?? false} canLaunch={playbackState !== null} onSetValue={challenge.setValue} onLaunch={() => handlePlaybackAction("play")} onRetry={challenge.retry} onShowSample={challenge.showSample} onExit={challenge.end} />}
              </div>
            </div>
            <div className="drawer-resizer" role="separator" aria-orientation="horizontal" aria-label="Resize measurements" onPointerDown={(event) => startResize(event, null, true)} />
            {/* Full width under all three columns; it grows with its contents and the page scrolls. */}
            {/* Inside the lab window, so it also shows when the lab is expanded to full screen. */}
            {objectMenu !== null && <ObjectMenu x={objectMenu.clientX} y={objectMenu.clientY} actions={objectMenuActions(objectMenu)} onClose={closeObjectMenu} />}
            <MeasurementDrawer key={sceneGeneration} readoutStore={readoutStore} scene={editableScene} editsQueued={queuedForTick !== null} running={runningScene} selectedEntityId={selectedEntityId} onRename={challengeActive ? undefined : renameEntity} />
          </div>
        </main>
        </TimelineProvider>
      </div>
      {pendingLoad !== null && (
        <ReplaceSceneDialog
          title={pendingLoad.title}
          onConfirm={pendingLoad.apply}
          onCancel={() => setPendingLoad(null)}
        />
      )}
      <HoverTips />
    </div>
  );
}
