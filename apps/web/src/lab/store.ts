import { OVERLAY_KEYS, type ChallengeZone, type ContactObservation, type OverlayKey, type OverlaySwitches, type SceneDefinition, type Snapshot, type TargetEnteredEvent, type Vector2 } from "@eureka/contracts";
import type { CameraView } from "./coordinates.js";
import { SCENE_GRID, type GridFrame } from "./length-units.js";

// Supplies a framework-independent editor store.
import { createStore } from "zustand/vanilla";
import type { PlacementDefinition } from "./authoring.js";
import type { RecordedCollision } from "./collision-readings.js";
import { NO_MEASURE, type MeasureState } from "./measure-readings.js";
import { namedThings } from "./names.js";
import type { TimelineState } from "./controller.js";
import type { EnergyChannelId } from "./energy-readings.js";
import type { SwingRecord } from "./oscillation-readings.js";
import type { LabSize, SizeOf } from "./sizes.js";

// The scale of an ordinary scene, and the closest one a fit of it chooses.
export const CAMERA_ZOOM = { basePixelsPerMeter: 48 } as const;

// A camera move for the renderer to make: back to the whole scene, to one object, to a view whose grid squares have this size, or a few wheel notches closer (negative: farther).
export type CameraRequest =
  | { readonly kind: "fit" }
  | { readonly kind: "object"; readonly entityId: string }
  | { readonly kind: "square"; readonly stepMeters: number }
  | { readonly kind: "zoom"; readonly notches: number };

export type OverlayVisibility = OverlaySwitches;

// Every display switch's Inspector text and default; the Record type requires an entry per key.
export const OVERLAY_OPTIONS: Readonly<Record<OverlayKey, { readonly label: string; readonly description: string; readonly on: boolean }>> = {
  trail: { label: "Recorded trail", description: "The projectile's recorded positions.", on: true },
  velocity: { label: "Velocity vector", description: "Direction and magnitude of motion.", on: true },
  components: { label: "Vector components", description: "Horizontal and vertical velocity.", on: true },
  momentum: { label: "Momentum vector", description: "Mass × velocity of the selected body.", on: true },
  forces: { label: "Free-body forces", description: "The forces on the selected body: gravity, contacts, ropes, rods, springs, drive, fields, air resistance and your pull.", on: true },
  protractor: { label: "Protractor", description: "The selected pendulum's angle from vertical.", on: true },
  normals: { label: "Normals and angles", description: "Where light meets a surface: the normal and the angles to it.", on: false },
  virtualRays: { label: "Virtual rays", description: "Where light seems to come from, traced straight back.", on: false },
  events: { label: "Target entry", description: "Reported target-entry markers.", on: true },
  fieldArrows: { label: "Field arrows", description: "Which way charges and planets push and pull, darker where the field is stronger.", on: true },
  equipotentials: { label: "Equipotential lines", description: "Lines of equal potential around charges and planets.", on: true },
  grid: { label: "Coordinate grid", description: "World-space axes and metre divisions.", on: true },
  labels: { label: "Object labels", description: "Names and annotations in the scene.", on: false },
};

export const DEFAULT_OVERLAYS = Object.fromEntries(OVERLAY_KEYS.map((key) => [key, OVERLAY_OPTIONS[key].on])) as OverlayVisibility;

// A target object used as a challenge zone, and where the current attempt stands with it: red until reached, green once reached, amber when too close to call.
export interface ChallengeZoneView {
  readonly zone: ChallengeZone;
  readonly state: "waiting" | "reached" | "borderline" | "missed";
}

// What the open challenge draws over the scene, in world metres: its target zones, the live path and the ghost of the previous attempt.
export interface ChallengeOverlay {
  readonly zones: readonly ChallengeZoneView[];
  readonly live: readonly Vector2[];
  readonly ghosts: readonly (readonly Vector2[])[];
  // A Curriculum question's setup A paths, shown dashed beside setup B; missing outside a question.
  readonly references?: readonly (readonly Vector2[])[];
  // A challenge is open: nothing on the canvas can be edited.
  readonly locked?: true;
}

// The inspector's three panels; the store owns which one is showing so selection can bring the Properties panel forward.
export type InspectorTab = "properties" | "environment" | "display";

// A "try it" bubble shown once above one inspector field, by its input name; it fades out on its own.
export interface FieldGuide {
  readonly fieldName: string;
  readonly message: string;
}

// What the controller reports during a run, about ten times a second or when something happens, kept apart so only the panels that show it draw again.
export interface LabReadouts {
  readonly snapshot: Snapshot;
  // Each oscillating body's swing.
  readonly swings: ReadonlyMap<string, SwingRecord>;
  // The run's events and recorded impacts; they change only when one arrives or Reset clears them.
  readonly runEvents: readonly TargetEnteredEvent[];
  readonly collisions: readonly RecordedCollision[];
}

// The sections of Readouts that can be opened on the canvas.
export type SectionId = "velocity" | "rotation" | "momentum" | "energy" | "forces";

export interface LabEditorState {
  readonly cameraCenterWorldMeters: Vector2;
  readonly pixelsPerMeter: number;
  readonly canvasWidthPixels: number;
  readonly canvasHeightPixels: number;
  readonly cameraInitialized: boolean;
  // A new object for every request, so asking twice moves twice.
  readonly cameraRequest: CameraRequest | null;
  requestCamera(request: CameraRequest): void;
  // The moving object the view stays with; the renderer sets it, and anyone may clear it.
  readonly followedId: string | null;
  // Set by the renderer as the view and scene change.
  readonly grid: GridFrame;
  readonly pendingCameraView: CameraView | null;
  // The closest zoom a fit may choose; a question about small things sets its own.
  readonly maximumFitPixelsPerMeter: number;
  // The primary (last picked) object, which the single-object panels and overlays follow.
  readonly selectedEntityId: string | null;
  // Every selected object, the primary last.
  readonly selectedEntityIds: readonly string[];
  readonly selectionNotice: string | null;
  // The text being typed on the canvas.
  readonly editedTextId: string | null;
  readonly inspectedContact: ContactObservation | null;
  selectEntity(entityId: string | null, notice?: string): void;
  selectEntities(entityIds: readonly string[]): void;
  // The selected track's point (0 to count-1) whose handle is picked, for its corner radius and Delete.
  readonly selectedTrackPoint: number | null;
  selectTrackPoint(index: number | null): void;
  // The colour number the canvas gave each ball or box, so the lists show the same colour.
  readonly ballColours: ReadonlyMap<string, number>;
  // The names the learner gave, by ID. What a run took away keeps its name for the run's lists.
  readonly objectNames: ReadonlyMap<string, string>;
  noteNames(scene: SceneDefinition): void;
  readonly inspectorTab: InspectorTab;
  setInspectorTab(tab: InspectorTab): void;
  readonly fieldGuide: FieldGuide | null;
  setFieldGuide(guide: FieldGuide | null): void;
  readonly overlayVisibility: OverlayVisibility;
  readonly challengeOverlay: ChallengeOverlay;
  setChallengeOverlay(overlay: ChallengeOverlay): void;

  setCamera(centerWorldMeters: Vector2, pixelsPerMeter: number): void;
  setOverlayVisible(overlay: OverlayKey, visible: boolean): void;
  // The energies switched off in the Energy graph.
  readonly hiddenEnergies: readonly EnergyChannelId[];
  toggleEnergy(id: EnergyChannelId): void;

  // The section of Readouts that is shown on the canvas; without one, the arrows chosen under Display are.
  readonly openSection: SectionId | null;
  showSection(id: SectionId | null): void;
  // The moment whose numbers Readouts and the canvas both show: in a run each stands long enough to be read.
  readonly heldSnapshot: Snapshot | null;

  readonly activeTool: LabTool;
  setActiveTool(tool: LabTool): void;
  // The object of the Place tool was dragged out of the library and the button is still down.
  readonly carriesFromLibrary: boolean;

  // The ruler's dimensions: world coordinates only, never part of the scene, its commands or Undo.
  readonly measure: MeasureState;
  setMeasure(measure: MeasureState): void;

  // What the learner wrote in the Notes tab; it lasts as long as the page is open.
  readonly notes: string;
  setNotes(notes: string): void;

  // Where the run's timeline stands; only the Timeline control reads it, so it updates without a page render.
  readonly timeline: TimelineState;
  setTimeline(timeline: TimelineState): void;

  // What one timeline mark stands for, and so the simulated time that passes each second.
  readonly timescaleSeconds: number;
  setTimescale(timescaleSeconds: number): void;
  // The size whose clock the timeline shows, null until a new scene is open; all sizes the scene has; and the size of each moving body.
  readonly size: LabSize | null;
  readonly sizes: readonly LabSize[];
  readonly sizeOf: SizeOf;
  // The size just chosen from the menu, until the camera has arrived there.
  readonly askedSize: LabSize | null;
  // The timescale each other size was last watched at.
  readonly timescales: Readonly<Partial<Record<LabSize, number>>>;
  // A size out of view keeps its timescale; a room not seen before starts at 1 s and any other size at the present one.
  showSize(size: LabSize, sizes: readonly LabSize[], sizeOf: SizeOf): void;
}

export type LabTool =
  | { readonly kind: "select" }
  | { readonly kind: "pan" }
  | { readonly kind: "delete" }
  | { readonly kind: "ruler" }
  | ({ readonly kind: "place" } & PlacementDefinition);

export const viewWidthMeters = ({ canvasWidthPixels, pixelsPerMeter }: LabEditorState): number => canvasWidthPixels / pixelsPerMeter;

// Share editor state outside React; keep it across canvas remounts.
export const labStore = createStore<LabEditorState>()((set) => ({
  cameraCenterWorldMeters: {
    x: 5,
    y: 0,
  },
  // Startup framing may reduce this scale; later resizing preserves zoom.
  pixelsPerMeter: CAMERA_ZOOM.basePixelsPerMeter,
  canvasWidthPixels: 0,
  canvasHeightPixels: 0,
  cameraInitialized: false,
  cameraRequest: null,
  followedId: null,
  requestCamera: (request) => set({ cameraRequest: { ...request }, pendingCameraView: null }),
  grid: SCENE_GRID,
  pendingCameraView: null,
  maximumFitPixelsPerMeter: CAMERA_ZOOM.basePixelsPerMeter,
  selectedEntityId: null,
  selectedEntityIds: [],
  selectionNotice: null,
  editedTextId: null,
  selectedTrackPoint: null,
  selectTrackPoint: (selectedTrackPoint) => {
    set({ selectedTrackPoint });
  },
  inspectedContact: null,
  inspectorTab: "environment",
  setInspectorTab: (inspectorTab) => {
    set({ inspectorTab });
  },
  fieldGuide: null,
  setFieldGuide: (fieldGuide) => {
    set({ fieldGuide });
  },
  overlayVisibility: DEFAULT_OVERLAYS,

  challengeOverlay: { zones: [], live: [], ghosts: [] },
  setChallengeOverlay: (challengeOverlay) => {
    set({ challengeOverlay });
  },

  // Keep display choices across authored edits and canvas remounts.
  setOverlayVisible: (overlay, visible) => {
    set((state) => ({
      overlayVisibility: { ...state.overlayVisibility, [overlay]: visible },
    }));
  },

  hiddenEnergies: [],
  toggleEnergy: (id) => {
    set((state) => ({
      hiddenEnergies: state.hiddenEnergies.includes(id) ? state.hiddenEnergies.filter((hidden) => hidden !== id) : [...state.hiddenEnergies, id],
    }));
  },

  openSection: null,
  showSection: (openSection) => {
    set({ openSection });
  },
  heldSnapshot: null,

  setCamera: (cameraCenterWorldMeters, pixelsPerMeter) => {
    if (
      !Number.isFinite(cameraCenterWorldMeters.x) ||
      !Number.isFinite(cameraCenterWorldMeters.y) ||
      !Number.isFinite(pixelsPerMeter) ||
      pixelsPerMeter <= 0
    ) {
      throw new RangeError(
        "Camera center must be finite and scale must be positive.",
      );
    }

    // Copy the point so later caller changes cannot move the stored camera.
    set({
      cameraCenterWorldMeters: {
        ...cameraCenterWorldMeters,
      },
      pixelsPerMeter,
      cameraInitialized: true,
      pendingCameraView: null,
    });
  },

  // Choosing a different object shows its properties; deselecting moves an empty Properties panel to Environment.
  selectEntity: (selectedEntityId, notice) => {
    set((state) => ({
      selectedEntityId,
      selectedEntityIds: selectedEntityId === null ? [] : [selectedEntityId],
      selectionNotice: notice ?? null,
      ...(selectedEntityId !== state.selectedEntityId ? { selectedTrackPoint: null } : {}),
      ...(selectedEntityId !== null && selectedEntityId !== state.selectedEntityId ? { inspectorTab: "properties" as const } : {}),
      // With nothing selected the Properties panel is empty, so show the scene's environment instead.
      ...(selectedEntityId === null && state.inspectorTab === "properties" ? { inspectorTab: "environment" as const } : {}),
    }));
  },

  // Several objects at once; the last is the primary.
  selectEntities: (entityIds) => {
    const primary = entityIds.at(-1) ?? null;
    set((state) => ({
      selectedEntityId: primary,
      selectedEntityIds: [...entityIds],
      selectionNotice: null,
      selectedTrackPoint: null,
      ...(primary !== null && primary !== state.selectedEntityId ? { inspectorTab: "properties" as const } : {}),
      ...(primary === null && state.inspectorTab === "properties" ? { inspectorTab: "environment" as const } : {}),
    }));
  },

  ballColours: new Map(),
  objectNames: new Map(),
  noteNames: (scene) => {
    set(({ objectNames }) => {
      const changed = namedThings(scene).filter(({ id, name }) => objectNames.get(id) !== name);

      if (changed.length === 0) {
        return {};
      }

      const names = new Map(objectNames);
      changed.forEach(({ id, name }) => name === undefined ? names.delete(id) : names.set(id, name));
      return { objectNames: names };
    });
  },

  activeTool: { kind: "select" },
  carriesFromLibrary: false,

  // A hint belongs to the tool that gave it.
  setActiveTool: (activeTool) => {
    set({ activeTool, selectionNotice: null });
  },

  measure: NO_MEASURE,
  setMeasure: (measure) => {
    set({ measure });
  },

  notes: "",
  setNotes: (notes) => {
    set({ notes });
  },

  timeline: { tick: 0, lastTick: 0, position: 0, seek: null },
  setTimeline: (timeline) => {
    set({ timeline });
  },

  timescaleSeconds: 1,
  setTimescale: (timescaleSeconds) => {
    set({ timescaleSeconds });
  },
  size: null,
  sizes: [],
  sizeOf: new Map(),
  askedSize: null,
  timescales: {},
  showSize: (size, sizes, sizeOf) => {
    set((state) => state.size === null || state.size === size ? { size, sizes, sizeOf } : {
      size, sizes, sizeOf,
      timescales: { ...state.timescales, [state.size]: state.timescaleSeconds },
      timescaleSeconds: state.timescales[size] ?? (size === "room" ? 1 : state.timescaleSeconds),
    });
  },
}));

// The timeline position in ticks, every frame of a run. It has a store of its own because only the ruler follows it, and everything
// that reads labStore would otherwise be asked again on every frame.
export const playheadStore = createStore<{ readonly position: number }>()(() => ({ position: 0 }));
