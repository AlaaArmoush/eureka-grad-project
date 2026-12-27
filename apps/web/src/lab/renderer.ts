import type { OpticalElement, Body, DynamicBody, DynamicCircleBody, Joint, RopeJoint, SceneDefinition, Snapshot, SnapshotEvent, StaticBoxBody, Vector2 } from "@eureka/contracts";

import { createOpticsLayer } from "./optics-layer.js";
import { editOpticInScene, fitOptics, litScene, opticObject } from "./optic-objects.js";
import { opticOutline } from "./art/optics.js";
import {
  Application,
  Bounds,
  Circle,
  Container,
  Graphics,
  type FederatedPointerEvent,
} from "pixi.js";
import {
  clipLine,
  fitCameraView,
  screenToWorld,
  worldToScreen,
  type ViewportTransform,
} from "./coordinates.js";

import { CAMERA_ZOOM, labStore, type CameraRequest, type LabEditorState } from "./store.js";
import { ballGrowth, entitiesInRect, findBodyAt, isAxle, isPulley, jointBodyIds, oncePerScene, placeEntityInScene, reshapeObjectInScene, reshapeTrackBody, ropeLengthMeters, ropeOverPulley, type MoveEntityRequest, type PlacementRequest, type TrackReshape } from "./authoring.js";
import { createCameraMotion, type CameraPose } from "./camera-motion.js";
import { liftRiders } from "./lifting.js";
import { hasGravity, isByRegion, isEveryday, isHeldBy, isParticle, isPlanet, isPoint, isSatellite, regionObject, sceneObjects, ROOM_REACH_METERS, type EditorObject } from "./field-objects.js";
import { FAMILIAR_SIZES, familiarStepMeters, gridStepMeters, gridUnit, measureText, readoutText, sceneHasFields, sizeText, speedMeasure } from "./length-units.js";
import { bodyTone, circleReachPixels, particleDetail, satelliteDetail } from "./materials.js";
import { freeBodyFor, type FreeBodyForce } from "./free-body.js";
import { placementStep } from "./lab-messages.js";
import { displacementOf, findOscillators } from "./oscillation-readings.js";
import { BACKDROP_COLORS, createBackdrop } from "./backdrop.js";
import { cursorCss, type CursorName } from "./cursors.js";
import { clearDrawing, createNotebookGrid, notebookLabel, tintLabel, sameValues, type LabelBox } from "./sketchbook.js";
import { createArrowLabels, Quantity } from "./arrow-labels.js";
import { createEquationOverlay, type DrawnForce, type MotionHandlers } from "./equation-overlay.js";
import { equationTexts, forceText, type EquationTexts } from "./equations.js";
import { arrowPieces, dashPieces, guidePieces, handlePieces, noteShare, noteSize, noteText, noteWeight, protractorPieces, ringSize, rightAngle, spinPieces, type ArrowKind } from "./art/notes.js";
import { circle, rect, type Point } from "./art/geometry.js";
import { inksAt, lineTone, lookAt, type Inks } from "./art/palette.js";
import { measuredFont, textObject } from "./text-objects.js";
import { line, paintPieces } from "./art/pieces.js";
import { createJointLayer, type Eye, type JointShape, type JointView } from "./joint-layer.js";
import { axlePieces, placingPieces, pullPieces } from "./art/joints.js";
import { axleRadius } from "./art/objects.js";
import { createEntityVisual, type Pinned } from "./entity-visuals.js";
import { createShadowLayer, planetUnderfoot } from "./shadow-layer.js";
import { nearestSegment, trackLinePixels, trackWorldPoints, type TrackPoints } from "./tracks.js";
import { createFieldOverlay } from "./field-overlay.js";
import { createMeasureOverlay } from "./measure-overlay.js";
import { canTurn, CORNERS, gripAngle, gripPlace, gripsOf, placeInWorld, resized, sizesOf, turnedBy, turnedTo, type Grip } from "./resizing.js";
import { createSnapping, holdObject, settleSize, type HeldObject } from "./snapping.js";
import { groupsOf, isGroundPlane, ownScene, roomsOf, SIZE_NAMES, sizeOfFixed, widestViewMeters, type ViewFrame } from "./sizes.js";
import { createTrailLayer, firstPointAfter, type Trail, type TrailPoint } from "./trail-layer.js";
import { arrivalOf, arrivalView, clampScale, gridZeroMeters, objectView, spanView, squareScale, squareView } from "./view-targets.js";

// A level static box this wide is a ground plane: it gives the scene its height, never its width.

// The lengths of the arrows beside a body for notes of size 1: only times noteSize are they pixels. Per m/s and per N·s, and the shortest,
// since a stub shows no direction. In a free-body diagram the largest force has its own length and the others are in proportion.
const ARROW_LENGTHS = { perMeterPerSecond: 8, perNewtonSecond: 8, shortest: 50, longest: 140, largestForce: 80, largestOpenedForce: 105 } as const;
// How far beside the velocity arrow the momentum arrow runs.
const MOMENTUM_SHIFT = 14;
// A point's notes shrink with its orbit or its field region once that is drawn narrower than this.
const SURROUNDINGS_PIXELS = 400;
// A particle's own picture shrinks with it from this width on. About as wide as an atom is.
const PARTICLE_ROOM_PIXELS = 500;
const ATOM_METERS = 1e-10;
const SMALL_BODY_PIXELS = 40;
// The numbers of a body drawn smaller than this stand in a list beside it.
const LISTED_BODY_PIXELS = 15;
// An object drawn smaller than this is a mere dot.
const DOT_BODY_PIXELS = 3;
// A component shorter than this is all arrowhead.
const SHORTEST_COMPONENT_PIXELS = 10;
// Dash and gap lengths of a Curriculum question's setup A path.

// What a fitted scene keeps free: beside and above it, under its ground, and for the canvas tools in the upper right corner.
const FIT_SIDE_PIXELS = 28;
const FIT_GROUND_PIXELS = 66;
const TOOLS_WIDTH_PIXELS = 350;
const TOOLS_HEIGHT_PIXELS = 64;
const SCALE_BAR_PIXELS = 170;

// A drag shorter than this is a click; the selection rectangle's dashes (right-to-left drags, which select what they touch).
const MARQUEE_MINIMUM_PIXELS = 4;
// How near a press must be to a grip.
const GRIP_REACH_PIXELS = 11;
// How far a grip stands out from a side this many pixels from the middle: on the selection's line, and clear of a small object.
const gripOutPixels = (half: number): number => Math.max(5, Math.min(12, 45 - half));
// The grip that turns an object stands this far from it.
const TURN_STEM_PIXELS = 30;
// The grips of the selected object show while the pointer is on it or this near, which takes in the grips themselves.
const GRIPS_NEAR_PIXELS = 52;
// Turning goes in whole degrees, and this near to level, upright or halfway it goes there.
const EVEN_TURN_DEGREES = 3;
// How firmly an object is drawn while it is held on a surface before it is placed, or in the hand inside another.
const HELD_ALPHA = 0.8;

// The symbol and subscript written at the tip of each free-body arrow.
const FORCE_SYMBOLS: Record<FreeBodyForce["kind"], readonly [string, string?]> = { gravity: ["W"], normal: ["N"], friction: ["f"], tension: ["T"], spring: ["F", "s"], drive: ["F"], electric: ["F", "e"], magnetic: ["F", "b"], planet: ["F", "g"], drag: ["F", "d"], pull: ["F", "p"] };

// Used only when there is no ground below the ball to land on.
export const IDEAL_PREDICTION_DURATION_SECONDS = 2;

// Below these a resting body's solver jitter would make arrows flip direction every frame, so none is drawn.
const RESTING_SPEED_METERS_PER_SECOND = 0.01;
const RESTING_SPIN_RADIANS_PER_SECOND = 0.1;
// Below this a body settling against others changes direction every few ticks, so in a run its arrow turns instead of jumping.
const SETTLING_SPEED_METERS_PER_SECOND = 0.5;

// A flight's trail stays whole this long after it has ended, then fades out over the second number.
const TRAIL_AFTER_FLIGHT_TICKS = 45;
const TRAIL_FADE_TICKS = 45;
// After a flight the trail follows a touch this long, so a bounce or a short ride joins it to the next flight.
const TRAIL_TOUCH_TICKS = 90;
// The dots on a trail are smaller behind a body drawn smaller than this.
const TRAIL_DOTS_BODY_PIXELS = 10;
// One notch of the wheel zooms by 15%.
const ZOOM_PER_NOTCH = 1.15;
// A trackpad pinch sends ctrl with small pixel steps; these many make the view grow as the fingers spread.
const PINCH_NOTCH_PIXELS = 100 * Math.log(ZOOM_PER_NOTCH);
const NOTCH_PIXELS = 100;
const NOTCH_LINES = 3;
// An ordinary scene smaller than this is a dot at its usual scale, so a fit goes closer.
const SMALL_SCENE_METERS = 0.1;
// The narrowest view a fit chooses: a lone electron has no size of its own.
const SMALLEST_FIT_METERS = 50e-12;
const DOUBLE_CLICK_MILLISECONDS = 400;
const DOUBLE_CLICK_PIXELS = 8;
// Memory bound for very long runs: keep at most this many recorded ticks (one minute at 60 Hz).
const MAXIMUM_TRAIL_SAMPLES = 3600;
// Points are kept this far behind the furthest tick, so a rewind still has the minute it draws.
const RETAINED_TRAIL_TICKS = 4 * MAXIMUM_TRAIL_SAMPLES;
// A body adds a trail point once it has moved this far, or a thousandth of its radius when that is less.
const TRAIL_MINIMUM_STEP_METERS = 1e-4;
// A body on a joint keeps only a tail, a short one on a pulley's rope: its swinging paths soon tangle into loops.
const SWINGING_TRAIL_TICKS = 150;
const PULLEY_TRAIL_TICKS = 60;
// During a run the numbers beside the arrows change as often as those in the panels: each new text is a new picture to make.
const READING_MILLISECONDS = 100;
// Those that move along with a body change less often, or they cannot be read.
const ARROW_READING_MILLISECONDS = 250;

// A joint whose ends moved less than this since it was drawn looks the same.
const SEEN_MOVE_PIXELS = 0.01;

// Also frees each child's drawing data and caption style.
const ITEM_DESTROY_OPTIONS = { children: true, context: true, style: true };

interface RenderItem {
  readonly kind: "body" | "target" | "region" | "optic" | "text";
  // Changes only when the object must be redrawn from scratch.
  readonly visualKey: string;
  readonly graphic: Container;
  // Replaced, never changed in place: it may be a snapshot's own.
  positionMeters: Vector2;
  angleRadians: number;
  readonly entityId: string;
  readonly updateAppearance: ReturnType<typeof createEntityVisual>["update"];
}

// The path of a body through the air, and on along what it lands on until it takes off again or has touched too long. What
// slides, rolls or rests without having flown leaves none.
interface Flight {
  readonly startTick: number;
  readonly points: TrailPoint[];
  // The tick the body was first farther from the start than it is wide; until then it hides the path itself.
  seenTick: number;
  // When it landed, and when it last left what it landed on; Infinity until then.
  landTick: number;
  leaveTick: number;
  // Infinity while it goes on.
  endTick: number;
}

interface DragState {
  readonly entityId: string;
  readonly pointerId: number; //prevent another pointer from finishing the drag
  readonly acceptedPositionMeters: Vector2; //restores the object after cancellation
  readonly pointerOffsetMeters: Vector2; // Preserves the exact point where the object was grabbed.
  // The other selected objects, which move by the same shift.
  readonly companions: readonly { readonly entityId: string; readonly acceptedPositionMeters: Vector2 }[];
  readonly acceptedAngleRadians: number;
  readonly startPixels: Vector2;
  pointerPixels: Vector2;
  // Null until the pointer has moved far enough for a drag.
  held: HeldObject | null;
  // Where glass last fitted on its way, when it is dragged.
  fittedMeters?: Vector2;
}

// A selection rectangle being dragged on empty canvas; `base` is what stays selected when the drag adds to it.
interface Marquee {
  readonly pointerId: number;
  readonly startPixels: Vector2;
  currentPixels: Vector2;
  readonly base: readonly string[];
}

// During a run, dragging a ball pulls it with a spring instead of moving it.
interface PullState {
  readonly entityId: string;
  readonly pointerId: number;
  readonly localAnchorMeters: Vector2; // Grab point, relative to the ball.
  targetMeters: Vector2; // Current pointer position.
}

// Implemented by LabCanvas; the renderer only reports pointer positions.
// A right-click on the canvas: the object under the pointer (null on empty paper), where to open the menu, and the point in metres.
export interface ContextMenuRequest {
  readonly entityId: string | null;
  readonly clientX: number;
  readonly clientY: number;
  // Null when it was asked for outside the canvas.
  readonly positionMeters: Vector2 | null;
}

export interface PullHandlers {
  // "notRunning" when the run has stopped since the press.
  start(bodyId: string, localAnchorMeters: Vector2, targetMeters: Vector2): "started" | "notRunning" | "rejected";
  move(targetMeters: Vector2): boolean;
  release(): void;
  pause(): void;
  isPlaying(): boolean;
}

// A grip being dragged; `grip` is null for the one that turns.
interface GripDrag {
  readonly pointerId: number;
  readonly grip: Grip | null;
  // The scene and the object as they were at the press.
  readonly scene: SceneDefinition;
  readonly start: EditorObject;
  readonly startPixels: Vector2;
  // From the place the grip stands for to the pointer, and to the grip as it is drawn.
  readonly heldPixels: Vector2;
  readonly outPixels: Vector2;
  // Where the turning grip stands, along the object's axes.
  readonly turnSide: Vector2;
  readonly startDegrees: number;
  object: EditorObject;
}

interface PanState {
  readonly pointerId: number;
  readonly buttonMask: number;
  readonly startPixels: Vector2;
  readonly cameraCenterWorldMeters: Vector2;
  readonly pixelsPerMeter: number;
}
export interface LabRenderer {
  updateSnapshot(snapshot: Snapshot): void;
  // The picture between two ticks: moves the bodies without recording a tick.
  updateBetween(snapshot: Snapshot): void;
  updateRunEvents(events: readonly SnapshotEvent[]): void;
  // Replace an authored scene without replacing the mounted canvas.
  // A new simulation source: redraw everything and fit the view.
  updateScene(scene: SceneDefinition, snapshot: Snapshot): void;
  // The same source after an edit, boundary or Reset: keep unchanged graphics and the trail.
  updateWorld(scene: SceneDefinition, preview: SceneDefinition | null, snapshot: Snapshot): void;
  // The next snapshot is a seek landing (not a Reset), or the recorded future ahead has just been given up for a new one.
  branchTrails(branch: "seek" | "fork" | "size"): void;
  dispose(): void;
}

// One display layer: a graphic on the stage and how to redraw it each frame. Adding an overlay means adding one entry to a list.
interface Overlay {
  readonly graphic: Container;
  draw(viewport: ViewportTransform, state: LabEditorState): void;
}

function visualKey(entity: EditorObject, colourIndex: number, pulley: Pinned): string {
  return JSON.stringify(entity.kind === "text" ? [entity.kind, { ...entity.line, positionMeters: undefined, angleRadians: undefined }] : entity.kind === "optic" ? [entity.kind, { ...entity.element, centerMeters: undefined, angleRadians: undefined }] : entity.kind === "dynamic"
    ? [entity.kind, entity.name, entity.shape, entity.massKilograms, entity.momentOfInertiaKilogramMetersSquared, entity.material, entity.color, colourIndex, pulley, entity.chargeCoulombs, isPoint(entity), "mirrored" in entity]
    : entity.kind === "static" ? [entity.kind, entity.name, entity.shape, entity.material, entity.color, entity.chargeCoulombs, "attractingMassKilograms" in entity, "mirrored" in entity] : entity.kind === "region" ? [entity.kind, { ...entity.region, centerMeters: undefined }] : [entity.kind, entity.name, entity.shape]);
}

// A ball pinned at its centre is drawn as a pulley where a rope runs over it, and as a wheel otherwise.
function isPulleyEntity(scene: SceneDefinition, entity: EditorObject): Pinned {
  if (entity.kind === "target" || entity.kind === "region" || entity.kind === "optic" || entity.kind === "text" || !isPulley(scene, entity)) {
    return false;
  }

  return (scene.joints ?? []).some((joint) => joint.kind === "rope" && joint.pulley?.bodyId === entity.id) ? "pulley" : "wheel";
}

function createRenderItem(entity: EditorObject, pose: Body["pose"], colourIndex: number, pulley: Pinned, gravity: () => boolean, isTaken: (x: number, y: number, particle: Container) => boolean): RenderItem {
  const visual = createEntityVisual(entity, gravity, colourIndex, pulley, isTaken);
  return {
    kind: entity.kind === "target" || entity.kind === "region" || entity.kind === "optic" || entity.kind === "text" ? entity.kind : "body",
    visualKey: visualKey(entity, colourIndex, pulley),
    graphic: visual.graphic,
    positionMeters: { ...pose.positionMeters },
    angleRadians: pose.angleRadians,
    entityId: entity.id,
    updateAppearance: visual.update,
  };
}

// Ideal time for the ball's centre to come down onto the highest ground below it.
// Solves y0 + vy·t − g·t²/2 = yLand: t = (vy + √(vy² + 2·g·(y0 − yLand))) / g.
function idealLandingTimeSeconds(scene: SceneDefinition, projectile: DynamicCircleBody): number {
  const g = -scene.environment.gravityMetersPerSecondSquared.y;
  const startY = projectile.pose.positionMeters.y;
  const vy = projectile.velocity.linearMetersPerSecond.y;
  let landingY: number | undefined;

  for (const body of scene.bodies) {
    if (!isGroundPlane(body)) {
      continue;
    }

    // The centre stops one radius above the ground's top.
    const centreY = body.pose.positionMeters.y + body.shape.heightMeters / 2 + projectile.shape.radiusMeters;

    if (centreY <= startY && (landingY === undefined || centreY > landingY)) {
      landingY = centreY;
    }
  }

  if (landingY === undefined || g <= 0) {
    return IDEAL_PREDICTION_DURATION_SECONDS;
  }

  return (vy + Math.sqrt(vy * vy + 2 * g * (startY - landingY))) / g;
}

// Ideal position at time t from the starting conditions: x = x0 + vx·t + gx·t²/2, and the same for y.
function idealPositionMeters(scene: SceneDefinition, projectile: DynamicCircleBody, timeSeconds: number): Vector2 {
  const position = projectile.pose.positionMeters;
  const velocity = projectile.velocity.linearMetersPerSecond;
  const gravity = scene.environment.gravityMetersPerSecondSquared;
  const halfTimeSquared = 0.5 * timeSeconds * timeSeconds;

  return {
    x: position.x + velocity.x * timeSeconds + gravity.x * halfTimeSquared,
    y: position.y + velocity.y * timeSeconds + gravity.y * halfTimeSquared,
  };
}

// Shortest distance from a point to the segment a–b.
function distanceToSegment(point: Vector2, a: Vector2, b: Vector2): number {
  const abX = b.x - a.x;
  const abY = b.y - a.y;
  const lengthSquared = abX * abX + abY * abY;
  // How far along a–b the closest point is, from 0 (at a) to 1 (at b).
  const along = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * abX + (point.y - a.y) * abY) / lengthSquared));

  return Math.hypot(point.x - (a.x + along * abX), point.y - (a.y + along * abY));
}

function drawArrow(graphic: Graphics, start: Vector2, tip: Vector2, color: number, halo: number, kind: ArrowKind, size: number, alpha = 1): void {
  paintPieces(graphic, arrowPieces([start.x, start.y], [tip.x, tip.y], color, halo, kind, size, alpha));
}

export function mountLabRenderer(
  host: HTMLElement,
  scene: SceneDefinition,
  snapshot: Snapshot,
  onPlacementRequested: (request: PlacementRequest) => void,
  onMoveRequested: (moves: readonly MoveEntityRequest[]) => boolean,
  onDeleteRequested: (entityIds: readonly string[]) => boolean,
  onTrackReshape: (entityId: string, change: TrackReshape) => boolean,
  pullHandlers: PullHandlers,
  onContextMenuRequested: (request: ContextMenuRequest) => void,
  onReshape: (object: EditorObject) => void,
  onTextEditRequested: (entityId: string) => void,
  motionHandlers: MotionHandlers,
): LabRenderer {
  // Keep an owned snapshot for later camera and selection redraws.
  // Keep the accepted scene available to drawing and selection.
  let currentScene = structuredClone(scene);
  // The world once queued edits apply; while paused it is drawn in place of the run's world.
  let previewScene: SceneDefinition | null = null;
  const bodiesOf = oncePerScene((scene) => new Map(scene.bodies.map((body) => [body.id, body])));
  const oscillatorsOf = oncePerScene(findOscillators);
  // How wide what each point and particle moves in is: its field region, or its way round the nearest planet or particle; for a particle
  // on its own as much as an atom, or a metre of the room it is in. With it the radius of that planet, 0 where there is none.
  const surroundingsOf = oncePerScene((scene) => new Map(scene.bodies.filter((body) => isPoint(body) || isParticle(body)).map((point) => {
    const awayFrom = ({ pose: { positionMeters: { x, y } } }: Body) => Math.hypot(x - point.pose.positionMeters.x, y - point.pose.positionMeters.y);
    const regions = (scene.regions ?? []).filter((region) => isByRegion(point, region)).map(({ widthMeters }) => widthMeters);
    const [centre] = scene.bodies.filter((other) => other !== point && (isSatellite(point) ? isPlanet(other) : isParticle(other))).sort((a, b) => awayFrom(a) - awayFrom(b));
    const own = isSatellite(point) ? Infinity : scene.bodies.some((body) => isEveryday(body) && awayFrom(body) <= ROOM_REACH_METERS) ? 1 : ATOM_METERS;
    return [point.id, {
      widthMeters: regions.length > 0 ? Math.max(...regions) : centre === undefined ? own : Math.max(ATOM_METERS, 2 * awayFrom(centre)),
      planetRadiusMeters: centre !== undefined && isPlanet(centre) ? centre.shape.radiusMeters : 0,
    }];
  })));
  const widestViewsOf = oncePerScene((scene) => new Map(scene.bodies.filter(isParticle).map((particle) => [particle.id, widestViewMeters(particle, scene)])));
  let currentSnapshot = structuredClone(snapshot);
  // A ball keeps its colour for the whole source, even when other balls are removed.
  labStore.setState({ ballColours: new Map() });
  const application = new Application();
  let disposed = false;
  let initialized = false;
  //                          id(for renderer), item
  const renderItems = new Map<string, RenderItem>();
  let unsubscribeFromStore: (() => void) | undefined;
  // Each moving body's flights, recorded from the ticks this renderer is given to draw. The last one goes on.
  let trails = new Map<string, Flight[]>();
  let trailStartTick = 0;
  // The furthest tick recorded, and the tick being shown: a rewind lowers the second and keeps the first, so running on repeats the path.
  let latestTrailTick: number | null = null;
  let shownTrailTick: number | null = null;
  let trailSeeking = false;
  // Trails are rebuilt only when the run or the zoom changes.
  let trailsDirty = true;
  let trailScale = 0;
  let trailZero: Vector2 | null = null;
  let renderFrame: number | null = null;

  // At most one minute back from the tick shown.
  function firstKeptTick(): number {
    return Math.max(trailStartTick, (shownTrailTick ?? 0) - MAXIMUM_TRAIL_SAMPLES + 1);
  }

  const trailLayer = createTrailLayer();
  const trailGraphic = trailLayer.graphic;
  const challengePathGraphic = new Graphics({ label: "challenge-paths", eventMode: "none" });
  const referenceLabel = notebookLabel("Setup A", undefined, 16);
  referenceLabel.anchor.set(0.5, 1);
  const challengePathLayer = new Container({ eventMode: "none", children: [challengePathGraphic, referenceLabel] });
  let challengePathsFor: readonly unknown[] = [];
  const velocityGraphic = new Graphics({ label: "selected-projectile-velocity", eventMode: "none" });
  const velocityLabel = new Quantity("v");
  const componentsGraphic = new Graphics({ label: "selected-projectile-velocity-components", eventMode: "none" });
  const launchGraphic = new Graphics({ label: "launch-arrows", alpha: 0.8, eventMode: "none" });
  const pullGraphic = new Graphics({ label: "pointer-pull-spring", eventMode: "none" });
  const marqueeGraphic = new Graphics({ label: "selection-rectangle", eventMode: "none" });
  const jointArt = createJointLayer(() => application.renderer);
  // Each joint in drawing order, with what its drawing was last made for.
  let jointDrawings: { readonly joint: Joint; readonly view: JointView; place: readonly number[] }[] = [];
  let drawnJoints: SceneDefinition["joints"];
  const protractorGraphic = new Graphics();
  const protractorReading = new Quantity("θ");
  const protractorLayer = new Container({ eventMode: "none", children: [protractorGraphic, protractorReading] });
  const vectorGraphic = new Graphics({ eventMode: "none" });
  const momentumLabel = new Quantity("p");
  const spinLabel = new Quantity("ω");
  const normalLabel = new Quantity("n");
  const forceGraphic = new Graphics({ eventMode: "none" });
  const forceLabels = Object.fromEntries(Object.entries(FORCE_SYMBOLS).map(([kind, [symbol, below]]) => [kind, new Quantity(symbol, below)])) as Record<FreeBodyForce["kind"], Quantity>;
  // They sit above all the arrows, so an arrow that crosses a label passes behind its text.
  const arrowLabels = createArrowLabels([velocityLabel, ...Object.values(forceLabels), momentumLabel, spinLabel, normalLabel]);
  // The selected body's velocity as its arrows show it this frame.
  let shownVelocity: ReturnType<typeof arrowLabels.steady>;
  // Its forces as they are drawn this frame.
  let drawnForces: DrawnForce[] = [];
  // On which side of the velocity arrow the momentum runs.
  let momentumSide = 1;
  const shadowLayer = createShadowLayer();
  // Light comes from above where things fall down the screen.
  const isLit = () => hasGravity(shownScene()) || planetUnderfoot(shownScene(), getViewport()) !== undefined;
  // Scene objects sit between the paths below them and the arrows above them.
  const bodyLayer = new Container({ label: "bodies", isRenderGroup: true });
  const equationOverlay = createEquationOverlay(host, requestRender, motionHandlers);
  // Field regions lie under the paths and everything in them.
  const regionLayer = new Container();
  // Texts are written on the backdrop, behind the paths and everything that moves.
  const textLayer = new Container();
  // Optical devices stand over the bodies, so a mirror or sensor lying on a face is seen.
  const opticLayer = new Container();
  const opticsLayer = createOpticsLayer();
  // One handle per point of the selected track, reused between selections.
  const trackHandleLayer = new Container();
  const trackHandles: Graphics[] = [];
  let panState: PanState | null = null;
  let dragState: DragState | null = null;
  // A ball or box pressed while the scene runs: it goes on moving, and is pulled once the pointer moves.
  let pressedBody: { readonly item: RenderItem; readonly pointerId: number; readonly startPixels: Vector2; readonly localAnchorMeters: Vector2 } | null = null;
  let marquee: Marquee | null = null;
  let pullState: PullState | null = null;
  // A track point being dragged, and the scene with the track as it would look, until the pointer is let go.
  let trackHandleDrag: { readonly entityId: string; readonly index: number; readonly pointerId: number; preview: Body | null } | null = null;
  let trackDragScene: SceneDefinition | null = null;
  let gripDrag: GripDrag | null = null;
  // Where the pointer is over the canvas, and whether that shows the grips.
  let pointerAt: Vector2 | null = null;
  let showsGrips = false;
  // Square grips that resize the selected object, reused between selections, and a round one on a short stem that turns it.
  const sizeGripLayer = new Container();
  const sizeGrips: Graphics[] = [];
  let shownGrips: readonly Grip[] = [];
  const rotateStem = new Graphics({ eventMode: "none" });
  const rotateGrip = new Graphics({ eventMode: "static" });
  rotateGrip.hitArea = new Circle(0, 0, 13);
  let stemFor: readonly unknown[] = [];
  const rotateReading = notebookLabel("", undefined, 16);
  rotateReading.anchor.set(0.5);
  const rotateLayer = new Container({ children: [rotateStem, rotateGrip] });
  const gripLayer = new Container({ children: [rotateLayer, sizeGripLayer, rotateReading] });
  // The last press on an object or on empty paper (null), to tell a double-click from two single ones.
  let lastPress: { readonly entityId: string | null; readonly time: number; readonly x: number; readonly y: number } | null = null;
  // A newly loaded scene is fitted on the next draw.
  let fitPending = false;
  // The camera the last fit chose; while it is unchanged, the view refits when the canvas changes size.
  let fittedCamera: CameraPose | null = null;
  let movingCamera = false;
  // When each reading last changed and whose it was; one held back is written by a later frame, at the latest the first after a pause.
  const lastReadings = new Map<{ text: string }, { readonly of: string | null; readonly at: number }>();
  let readingDue = false;
  // The targets entered in this run, so they stay coloured after that tick.
  let enteredTargetIds: ReadonlySet<string> = new Set();
  const background = new Graphics();
  background.eventMode = "static";
  let backgroundWidth = 0;
  let backgroundHeight = 0;
  const notebook = createNotebookGrid();
  // Everything that belongs to the scene and not to the page, so a jump can fade it.
  const view = new Container();
  // The object the view stays with, where it was in the last frame and the time shown then.
  let followed: { readonly entityId: string; readonly at: Vector2; readonly seconds: number; readonly pulled: boolean } | null = null;
  // While an object is followed, a camera motion counts from it, so a travel arrives where the object has got to.
  const cameraMotion = createCameraMotion({
    camera: () => {
      const { cameraCenterWorldMeters: { x, y }, pixelsPerMeter } = labStore.getState();
      const { x: fromX, y: fromY } = followed?.at ?? { x: 0, y: 0 };
      return { center: { x: x - fromX, y: y - fromY }, pixelsPerMeter };
    },
    setCamera: ({ center, pixelsPerMeter }) => {
      const { x, y } = followed?.at ?? { x: 0, y: 0 };
      placeCamera({ x: center.x + x, y: center.y + y }, pixelsPerMeter);
    },
    setAppearance: (alpha, scale) => {
      const { width, height } = application.screen;
      view.alpha = alpha;
      view.scale.set(scale);
      view.position.set(width / 2 * (1 - scale), height / 2 * (1 - scale));
    },
  });
  let backdrop: ReturnType<typeof createBackdrop> | undefined;
  // The pointers in use, so the one under a still mouse is changed when they do.
  let shownCursors = "";
  // Draw before paint so a resized canvas is never shown blank.
  const resizeObserver = new ResizeObserver(() => {
    measureHost();
    drawFrame();
  });
  // Kept, because asking for it during a frame makes the browser lay the page out there and then.
  let hostSize = { width: 0, height: 0 };

  function measureHost(): void {
    hostSize = { width: host.clientWidth, height: host.clientHeight };
  }

  function getViewport(): ViewportTransform {
    const editorState = labStore.getState();

    return {
      widthPixels: application.screen.width,
      heightPixels: application.screen.height,
      pixelsPerMeter: editorState.pixelsPerMeter,
      centerWorldMeters: editorState.cameraCenterWorldMeters,
    };
  }

  function viewSize(): { readonly widthMeters: number; readonly heightMeters: number } {
    const { widthPixels, heightPixels, pixelsPerMeter } = getViewport();
    return { widthMeters: widthPixels / pixelsPerMeter, heightMeters: heightPixels / pixelsPerMeter };
  }

  // The scene with every object where it is drawn now.
  function placedScene(): SceneDefinition {
    const scene = shownScene();
    return { ...scene, bodies: scene.bodies.map((body): Body => {
      const { positionMeters, angleRadians } = renderItems.get(body.id) ?? body.pose;
      return { ...body, pose: { positionMeters, angleRadians } };
    }) };
  }

  // A camera change that is not the learner's.
  function placeCamera(center: Vector2, pixelsPerMeter: number): void {
    movingCamera = true;
    labStore.getState().setCamera(center, pixelsPerMeter);
    movingCamera = false;
  }

  function follow(entityId: string | null): void {
    const item = entityId === null ? undefined : renderItems.get(entityId);
    cameraMotion.stop();
    followed = item === undefined ? null : { entityId: item.entityId, at: item.positionMeters, seconds: currentSnapshot.simulationTimeSeconds, pulled: false };

    if (labStore.getState().followedId !== (followed?.entityId ?? null)) {
      labStore.setState({ followedId: followed?.entityId ?? null });
    }
  }

  // Take the view along as far as the followed object moved with time. An edit, or the pointer that holds the object, leaves the view where it is.
  function keepFollowing(): void {
    if (followed === null) {
      return;
    }

    const { entityId, at, seconds, pulled } = followed;
    const item = renderItems.get(entityId);

    if (item === undefined) {
      follow(null);
      return;
    }

    const isPulled = pullState?.entityId === entityId;
    const { simulationTimeSeconds } = currentSnapshot;
    const { x, y } = item.positionMeters;

    if (!isPulled && dragState === null && previewScene === null && simulationTimeSeconds !== seconds && (x !== at.x || y !== at.y)) {
      const { cameraCenterWorldMeters: center, pixelsPerMeter } = labStore.getState();
      placeCamera({ x: center.x + x - at.x, y: center.y + y - at.y }, pixelsPerMeter);
    }

    followed = { entityId, at: { x, y }, seconds: simulationTimeSeconds, pulled: isPulled };

    if (pulled && !isPulled) {
      cameraMotion.travel({ center: { x: 0, y: 0 }, pixelsPerMeter: labStore.getState().pixelsPerMeter }, Math.hypot(application.screen.width, application.screen.height));
    }
  }

  function travelTo(target: CameraPose): void {
    follow(null);
    cameraMotion.travel(target, Math.hypot(application.screen.width, application.screen.height));
    requestRender();
  }

  function jumpTo(target: CameraPose): void {
    follow(null);
    cameraMotion.jump(target);
    requestRender();
  }

  function travelToScene(): void {
    const target = sceneView();
    fittedCamera = target;
    travelTo(target);
  }

  function travelToObject(entityId: string): void {
    const scene = placedScene();
    const entity = sceneObjects(scene).find((candidate) => candidate.id === entityId);

    if (entity !== undefined) {
      const target = objectView(entity, entity.pose.positionMeters, getViewport());

      if (entity.kind !== "dynamic") {
        travelTo(target);
        return;
      }

      follow(entityId);
      cameraMotion.travel({ center: { x: 0, y: 0 }, pixelsPerMeter: target.pixelsPerMeter }, Math.hypot(application.screen.width, application.screen.height));
      requestRender();
      return;
    }

    // A spring or rod is as long as its two ends are apart.
    const joint = scene.joints?.find((candidate) => candidate.id === entityId);

    if (joint?.kind === "pin") {
      travelToObject(joint.bodyId);
      return;
    }

    const [a, b] = joint === undefined ? [] : [joint.bodyAId, joint.bodyBId].map((id) => renderItems.get(id)?.positionMeters);

    if (a !== undefined && b !== undefined) {
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      travelTo(spanView({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, length > 0 ? length : 1, getViewport()));
    }
  }

  // Remembers a press and reports whether it is the second of a double-click on the same thing.
  function isDoublePress(entityId: string | null, event: FederatedPointerEvent): boolean {
    const last = lastPress;
    const time = performance.now();
    const second = last !== null && last.entityId === entityId && time - last.time < DOUBLE_CLICK_MILLISECONDS && Math.hypot(event.global.x - last.x, event.global.y - last.y) < DOUBLE_CLICK_PIXELS;
    lastPress = second ? null : { entityId, time, x: event.global.x, y: event.global.y };
    return second;
  }

  // Both pan gestures share one camera origin and leave the selected tool unchanged.
  function stopPan(): void {
    panState = null;
    host.classList.remove("is-panning");

    if (initialized && !disposed) {
      requestRender();
    }
  }

  function finishPan(event: FederatedPointerEvent): void {
    if (panState?.pointerId === event.pointerId &&
      (event.type === "pointercancel" || (event.buttons & panState.buttonMask) === 0)) {
      stopPan();
    }
  }

  // Cancel temporary pointer work when the browser loses focus.
  function cancelInteractions(): void {
    isAltHeld = false;
    marquee = null;
    stopPan();
    measureOverlay.pointerUp();
    cancelActiveDrag();
  }

  // Reserve middle-click on this canvas for panning rather than browser autoscroll or paste.
  function preventMiddleMouseDefault(event: MouseEvent): void {
    if (event.button === 1) {
      event.preventDefault();
    }
  }

  // A body drawn as a dot is picked anywhere on the dot, by its centre.
  function dottedCentre(point: Vector2): Vector2 | undefined {
    const { pixelsPerMeter } = labStore.getState();
    return placedScene().bodies.find((body) => {
      const { shape, pose } = body;
      const reach = shape.kind === "circle" ? bodyReachPixels(body.id, getViewport()) : 0;
      return shape.kind === "circle" && reach > shape.radiusMeters * pixelsPerMeter && Math.hypot(point.x - pose.positionMeters.x, point.y - pose.positionMeters.y) * pixelsPerMeter <= reach;
    })?.pose.positionMeters;
  }

  function placeObjectAt(pointMeters: Vector2, held: HeldObject | null = null): void {
    const tool = labStore.getState().activeTool;

    if (tool.kind !== "place") {
      return;
    }

    const positionMeters = "firstBodyId" in tool || tool.entityKind === "pin" ? dottedCentre(pointMeters) ?? pointMeters : pointMeters;

    // The first click of a rope, spring or rod only remembers body A; the second click places it.
    if ("firstBodyId" in tool && tool.firstBodyId === null) {
      const body = findBodyAt(sceneAsDrawn(), positionMeters);

      if (body === undefined) {
        labStore.getState().selectEntity(null);
        return;
      }

      labStore.getState().setActiveTool({ ...tool, firstBodyId: body.id });
      labStore.getState().selectEntity(body.id);
      return;
    }

    // Between the two ends, a click on a pulley picks the pulley the rope runs over.
    if (tool.entityKind === "rope" && tool.pulleyId === null) {
      const body = findBodyAt(sceneAsDrawn(), positionMeters);

      if (body !== undefined && body.id !== tool.firstBodyId && isPulley(sceneAsDrawn(), body)) {
        labStore.getState().setActiveTool({ ...tool, pulleyId: body.id });
        labStore.getState().selectEntity(body.id);
        return;
      }
    }

    onPlacementRequested({ ...tool, positionMeters: { ...held?.positionMeters ?? positionMeters }, angleRadians: held?.angleRadians ?? 0, view: viewSize() });

    // A placed joint has already switched to Select; a refused one starts again from its first end.
    if ("firstBodyId" in tool && labStore.getState().activeTool.kind === "place") {
      labStore.getState().setActiveTool(tool.entityKind === "rope" ? { ...tool, firstBodyId: null, pulleyId: null } : { ...tool, firstBodyId: null });
      labStore.getState().selectEntity(labStore.getState().selectedEntityId);
    }
  }

  function placeAtPointer(event: FederatedPointerEvent): void {
    previewPointerPixels = { x: event.global.x, y: event.global.y };
    placeObjectAt(screenToWorld(event.global, getViewport()), aimPlacement(getViewport())?.held);
  }

  // Right-click selects the object under the pointer and asks for its menu instead of the browser's.
  function handleContextMenu(event: MouseEvent): void {
    event.preventDefault();

    if (!initialized || panState !== null || dragState !== null) {
      return;
    }

    const bounds = application.canvas.getBoundingClientRect();
    const point = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    // Pixi's own hit test, so a rotated box or a ring hidden under another object is found the same way a click finds it.
    const hit = application.renderer.events.rootBoundary.hitTest(point.x, point.y);
    const item = [...renderItems.values()].find((candidate) => candidate.graphic === hit);

    const isHandle = hit === rotateGrip || sizeGrips.some((grip) => grip === hit) || trackHandles.some((handle) => handle === hit);
    const entityId = isHandle ? labStore.getState().selectedEntityId : jointOver(point, item)?.id ?? item?.entityId ?? null;

    if (entityId !== null && !labStore.getState().selectedEntityIds.includes(entityId)) {
      labStore.getState().selectEntity(entityId);
    }

    onContextMenuRequested({ entityId, clientX: event.clientX, clientY: event.clientY, positionMeters: screenToWorld(point, getViewport()) });
  }

  function handleCanvasKey(event: KeyboardEvent): void {
    if (event.altKey || event.ctrlKey || event.metaKey || disposed) {
      return;
    }

    const state = labStore.getState();

    if (event.key === "Escape" && (gripDrag !== null || trackHandleDrag !== null || dragState !== null)) {
      event.preventDefault();
      cancelActiveDrag();
      return;
    }

    if (event.key === "Escape" && measureOverlay.escape()) {
      event.preventDefault();
      return;
    }

    if ((event.key === "Delete" || event.key === "Backspace") && measureOverlay.deleteSelected()) {
      event.preventDefault();
      return;
    }

    if (event.key === "Escape" && state.activeTool.kind === "place") {
      event.preventDefault();
      state.setActiveTool({ kind: "select" });
      return;
    }

    if (event.key === "Enter" && state.activeTool.kind === "place") {
      event.preventDefault();

      if (!event.repeat) {
        placeObjectAt(state.cameraCenterWorldMeters);
      }

      return;
    }

    if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();

      if (!event.repeat && state.selectedEntityId !== null) {
        const track = editableTrack(state.selectedEntityId);

        // A picked point of a track with a point to spare goes alone; otherwise the whole selection goes.
        if (track !== undefined && state.selectedTrackPoint !== null && track.geometry.points.length > 2) {
          if (onTrackReshape(state.selectedEntityId, { kind: "remove", index: state.selectedTrackPoint })) {
            state.selectTrackPoint(null);
          }
        } else {
          onDeleteRequested(state.selectedEntityIds);
        }
      }

      return;
    }

    const x = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    const y = event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : 0;

    if (x !== 0 || y !== 0) {
      event.preventDefault();
      stopPan();
      cancelActiveDrag();
      cameraMotion.stop();
      const { pixelsPerMeter, cameraCenterWorldMeters } = labStore.getState();
      const distanceMeters = 120 / pixelsPerMeter;
      state.setCamera({
        x: cameraCenterWorldMeters.x + x * distanceMeters,
        y: cameraCenterWorldMeters.y + y * distanceMeters,
      }, pixelsPerMeter);
    }
  }

  // Use the same selected dynamic body for every projectile-only overlay.
  function colourIndex(entityId: string): number {
    const { ballColours } = labStore.getState();
    const index = ballColours.get(entityId);

    if (index !== undefined) {
      return index;
    }

    labStore.setState({ ballColours: new Map(ballColours).set(entityId, ballColours.size) });
    return ballColours.size;
  }

  function shownScene(): SceneDefinition {
    return trackDragScene ?? previewScene ?? currentScene;
  }

  // The shown scene with every body where a run has taken it.
  function sceneAsDrawn(): SceneDefinition {
    const scene = shownScene();
    return { ...scene, bodies: scene.bodies.map((body) => {
      const item = renderItems.get(body.id);
      return item === undefined ? body : { ...body, pose: { positionMeters: item.positionMeters, angleRadians: item.angleRadians } };
    }) };
  }

  // The optics where they were last drawn elsewhere than the scene has them, during a drag.
  let movedOptics: { readonly from: readonly OpticalElement[]; readonly list: readonly OpticalElement[] } | null = null;

  // What light is followed through: everything where it is drawn now. The list of optics stays the same one while none of them
  // moves, so light is not followed again for nothing.
  function sceneAsLit(): SceneDefinition {
    const scene = shownScene();

    if (scene.optics === undefined) {
      return scene;
    }

    const from = scene.optics;
    const moved = from.map((element) => {
      const item = renderItems.get(element.id);
      return item === undefined || (item.positionMeters.x === element.centerMeters.x && item.positionMeters.y === element.centerMeters.y && item.angleRadians === element.angleRadians) ? element : { ...element, centerMeters: item.positionMeters, angleRadians: item.angleRadians };
    });

    if (moved.every((element, index) => element === from[index])) {
      return sceneAsDrawn();
    }

    const same = movedOptics?.from === from && moved.every((element, index) => {
      const last = movedOptics?.list[index];
      return last !== undefined && last.centerMeters.x === element.centerMeters.x && last.centerMeters.y === element.centerMeters.y && last.angleRadians === element.angleRadians;
    });

    if (!same) {
      movedOptics = { from, list: moved };
    }

    return { ...sceneAsDrawn(), optics: movedOptics?.list ?? moved };
  }

  // A body of the shown scene by its ID.
  function shownBody(entityId: string | null): Body | undefined {
    return entityId === null ? undefined : bodiesOf(shownScene()).get(entityId);
  }

  // The selected body, when it is one that moves.
  function selectedDynamic(entityId: string | null): DynamicBody | undefined {
    const body = shownBody(entityId);
    return body?.kind === "dynamic" ? body : undefined;
  }

  // Bodies stand where the snapshot puts them, unless a paused edit moved them.
  function shownPose(entity: EditorObject): Body["pose"] | undefined {
    return previewScene !== null || (gripDrag !== null && gripDrag.start.kind !== "optic") || entity.kind === "target" || entity.kind === "region" || entity.kind === "optic" || entity.kind === "text" || entity.id === trackHandleDrag?.entityId ? entity.pose : currentSnapshot.bodies.find((body) => body.id === entity.id)?.pose;
  }

  // Every body draws its own trail in its own colour, selected or not.
  function redrawTrails(viewport: ViewportTransform, state: LabEditorState): void {
    trailGraphic.visible = state.overlayVisibility.trail;
    const { unit, zeroMeters } = state.grid;
    // Trails are drawn in the grid's unit from its zero, so panning only moves the graphic.
    const scale = viewport.pixelsPerMeter * unit.meters;
    const zero = worldToScreen(zeroMeters, viewport);
    trailGraphic.position.set(zero.x, zero.y);
    trailGraphic.scale.set(scale, -scale);

    if (!trailGraphic.visible) {
      trailsDirty = true;
      return;
    }

    if (!trailsDirty && trailScale === scale && trailZero === zeroMeters) {
      return;
    }

    trailsDirty = false;
    trailScale = scale;
    trailZero = zeroMeters;
    const { tick } = currentSnapshot;
    const { tailTicks } = trailFactsOf(currentScene);
    const inks = inksAt(viewport.pixelsPerMeter);

    trailLayer.draw(currentScene.bodies.flatMap((body) => (trails.get(body.id) ?? []).flatMap(({ startTick, points, seenTick, endTick }): Trail[] => {
      const alpha = Math.min(1, 1 - (tick - endTick - TRAIL_AFTER_FLIGHT_TICKS) / TRAIL_FADE_TICKS);

      if (body.kind !== "dynamic" || tick < seenTick || alpha <= 0 || drawnShare(body.id, viewport) === 0) {
        return [];
      }

      // Start at the body's position at oldestTick: its last point at or before that tick.
      const oldestTick = Math.max(firstKeptTick(), tick - (tailTicks.get(body.id) ?? Infinity));
      const from = Math.max(0, firstPointAfter(points, Math.min(oldestTick, tick)) - 1);
      return [{ id: `${body.id} ${startTick}`, points, from, to: firstPointAfter(points, tick), color: lineTone(bodyTone(body, colourIndex(body.id)), inks), halo: inks.halo, alpha, dots: Math.min(1, bodyReachPixels(body.id, viewport) / TRAIL_DOTS_BODY_PIXELS) }];
    })), { unitMeters: unit.meters, zeroMeters, width: 2 / scale, haloWidth: 4 / scale, pixelsPerUnit: scale });
  }

  // Draw the challenge's ghost of the previous attempt faintly and the current attempt's path solid, from the shared store.
  function redrawChallengePaths(viewport: ViewportTransform, state: LabEditorState): void {
    challengePathGraphic.visible = state.overlayVisibility.trail;
    const { live, ghosts, references = [] } = state.challengeOverlay;
    const { centerWorldMeters, pixelsPerMeter, widthPixels, heightPixels } = viewport;
    const inputs = [state.challengeOverlay, live.length, centerWorldMeters.x, centerWorldMeters.y, pixelsPerMeter, widthPixels, heightPixels, state.overlayVisibility.trail, shownScene()];

    if (sameValues(inputs, challengePathsFor)) {
      return;
    }

    challengePathsFor = inputs;
    clearDrawing(challengePathGraphic);
    referenceLabel.visible = false;
    const inks = inksAt(pixelsPerMeter);
    const onScreen = (points: readonly Vector2[]): Point[] => points.map((point) => {
      const { x, y } = worldToScreen(point, viewport);
      return [x, y];
    });
    const solid = (points: readonly Vector2[], color: number, width: number, alpha = 1) => paintPieces(challengePathGraphic, [line(onScreen(points), color, width, { alpha })]);

    for (const ghost of ghosts) {
      solid(ghost, inks.path, 2, 0.32);
    }

    solid(live, inks.halo, 7);
    solid(live, inks.path, 3.6);
    const targets = sceneObjects(shownScene()).flatMap((entity) => entity.kind === "target" ? [{ ...entity.pose.positionMeters, radiusMeters: entity.shape.radiusMeters }] : []);

    // Setup A's paths: dashed, so they never read as a trail of the run on screen. They stop at the target they lead to.
    const stopped = references.map((reference) => {
      const reached = reference.findIndex((point) => targets.some((target) => Math.hypot(point.x - target.x, point.y - target.y) <= target.radiusMeters));
      return reached < 0 ? reference : reference.slice(0, reached + 1);
    });

    for (const reference of stopped) {
      for (const [index, point] of reference.entries()) {
        const previous = reference[index - 1];
        const [from, to] = previous === undefined ? [] : clipLine([worldToScreen(previous, viewport), worldToScreen(point, viewport)], viewport)[0] ?? [];

        if (from !== undefined && to !== undefined) {
          paintPieces(challengePathGraphic, [line([[from.x, from.y], [to.x, to.y]], inks.halo, 5.6)]);
        }
      }
    }

    for (const reference of stopped) {
      const shown = reference.flatMap((point) => {
        const screen = worldToScreen(point, viewport);
        return screen.x > -widthPixels && screen.x < 2 * widthPixels && screen.y > -heightPixels && screen.y < 2 * heightPixels ? [[screen.x, screen.y] as const] : [];
      });
      paintPieces(challengePathGraphic, guidePieces(shown, inks.path, inks.halo, 2.2, 9, 7).slice(1));
    }

    const labelled = [...stopped].sort((a, b) => b.length - a.length)[0]?.at(-1);

    if (labelled !== undefined && state.overlayVisibility.trail) {
      const end = worldToScreen(labelled, viewport);
      tintLabel(referenceLabel, inks.ink, inks.halo);
      referenceLabel.position.set(end.x, end.y - 10);
      referenceLabel.visible = true;
    }
  }

  // How large a particle is drawn, against its size at closer views: smaller as the room around it shrinks to a dot, then 0. Others are 1.
  function drawnShare(entityId: string, { widthPixels, pixelsPerMeter }: ViewportTransform): number {
    const viewsLeft = (widestViewsOf(shownScene()).get(entityId) ?? Infinity) * pixelsPerMeter / widthPixels;
    return viewsLeft < 1 ? 0 : Math.min(1, 0.4 + 0.6 * Math.log10(viewsLeft));
  }

  // How much of its picture a particle or satellite shows: it shrinks to a dot with what it moves in.
  function drawnDetail(body: EditorObject, { pixelsPerMeter }: Pick<ViewportTransform, "pixelsPerMeter">): number {
    const surroundings = surroundingsOf(shownScene()).get(body.id);
    return isSatellite(body) ? satelliteDetail((surroundings?.planetRadiusMeters ?? 0) * pixelsPerMeter)
      : particleDetail(pixelsPerMeter) * Math.min(1, (surroundings?.widthMeters ?? Infinity) * pixelsPerMeter / PARTICLE_ROOM_PIXELS);
  }

  function detailOfItem({ entityId }: RenderItem, viewport: ViewportTransform): number {
    const body = shownBody(entityId);
    return body === undefined ? 1 : drawnDetail(body, viewport);
  }

  const reachMetersOf = ({ shape }: Body): number => shape.kind === "circle" ? shape.radiusMeters : shape.kind === "box" ? Math.hypot(shape.widthMeters, shape.heightMeters) / 2 : 0;

  // How large a body's arrows, marks and numbers are: art/notes.ts has the rule. A point's do not follow its picture, which can be a dot.
  function notesSize(entityId: string | null, viewport: ViewportTransform): number {
    const body = shownBody(entityId);
    const { widthPixels, heightPixels, pixelsPerMeter } = viewport;
    const canvasPixels = Math.min(widthPixels, heightPixels);

    if (body === undefined) {
      return 0;
    }

    if (isPoint(body)) {
      return drawnShare(body.id, viewport) * Math.min(1, (surroundingsOf(shownScene()).get(body.id)?.widthMeters ?? Infinity) * pixelsPerMeter / SURROUNDINGS_PIXELS);
    }

    return noteSize(reachMetersOf(body) * pixelsPerMeter, pixelsPerMeter, canvasPixels);
  }

  // Whether a click here belongs to another object than a particle near it: one drawn here, or a nearer particle.
  function isTaken(x: number, y: number, particle: Container): boolean {
    const away = Math.hypot(x - particle.x, y - particle.y);
    return [...renderItems.values()].some(({ entityId, kind, graphic }) => {
      const body = shownBody(entityId);
      return graphic !== particle && kind !== "region" && kind !== "optic" && kind !== "text" && (body !== undefined && isParticle(body) ? Math.hypot(x - graphic.x, y - graphic.y) < away : graphic.hitArea?.contains(x - graphic.x, y - graphic.y) === true);
    });
  }

  // Whether a body's own clock waits because another size is in view.
  function waits(entityId: string): boolean {
    const { size, sizes, sizeOf } = labStore.getState();
    return sizes.length > 1 && sizeOf.get(entityId) !== size;
  }

  // The length of a velocity arrow, or of one like it, from its natural length.
  function motionArrowPixels(natural: number, size: number, { widthPixels, heightPixels }: ViewportTransform): number {
    return Math.min(0.35 * Math.min(widthPixels, heightPixels), size * Math.max(ARROW_LENGTHS.shortest, Math.min(ARROW_LENGTHS.longest, natural)));
  }

  // Settles what the arrows and labels of the selected body start from in this frame.
  function beginArrows(viewport: ViewportTransform, { selectedEntityId }: LabEditorState): void {
    arrowLabels.begin({ playing: pullHandlers.isPlaying(), bodyId: selectedEntityId, tick: currentSnapshot.tick, textPixels: noteText(notesSize(selectedEntityId, viewport)) });
    const selected = selectedDynamic(selectedEntityId);
    const velocity = (selected !== undefined && previewScene !== null ? selected : currentSnapshot.bodies.find((body) => body.id === selected?.id))?.velocity.linearMetersPerSecond;
    const speed = velocity === undefined ? 0 : Math.hypot(velocity.x, velocity.y);
    shownVelocity = arrowLabels.steady("velocity", speed >= RESTING_SPEED_METERS_PER_SECOND ? velocity : undefined, speed < SETTLING_SPEED_METERS_PER_SECOND);
  }

  // The selected ball's or box's velocity arrow on screen, from its authoritative snapshot; undefined when it has none.
  function selectedVelocityArrow(viewport: ViewportTransform, state: LabEditorState): { start: Vector2; tip: Vector2; label: string } | undefined {
    const selectedBody = selectedDynamic(state.selectedEntityId);
    const snapshotBody = selectedBody === undefined ? undefined : previewScene !== null ? selectedBody : currentSnapshot.bodies.find((body) => body.id === selectedBody.id);

    if (selectedBody === undefined || snapshotBody === undefined || waits(selectedBody.id) || shownVelocity === undefined) {
      return undefined;
    }

    const velocity = shownVelocity.shown;
    const speed = Math.hypot(velocity.x, velocity.y);
    const lengthPixels = motionArrowPixels(speed * ARROW_LENGTHS.perMeterPerSecond, notesSize(selectedBody.id, viewport), viewport);
    // Screen y points down, so the velocity's y is flipped.
    const start = arrowStart(selectedBody, renderItems.get(selectedBody.id)?.positionMeters ?? snapshotBody.pose.positionMeters, velocity, viewport);
    const tip = { x: start.x + (velocity.x / speed) * lengthPixels, y: start.y - (velocity.y / speed) * lengthPixels };
    const { text, unit } = speedMeasure(Math.hypot(shownVelocity.exact.x, shownVelocity.exact.y), isSatellite(selectedBody), 2, state.grid.hasFields);
    return { start, tip, label: `${text} ${unit}` };
  }

  // Arrows start at the body's centre, but outside a charge's sign and a satellite's wings, so they never cover them.
  function startsOutside(body: DynamicBody): boolean {
    return (body.shape.kind === "circle" && (body.chargeCoulombs ?? 0) !== 0) || isPoint(body);
  }

  function arrowStart(body: DynamicBody, positionMeters: Vector2, velocity: Vector2, viewport: ViewportTransform): Vector2 {
    const centre = worldToScreen(positionMeters, viewport);
    const gap = startsOutside(body) ? bodyReachPixels(body.id, viewport) + 2 : 0;
    const speed = Math.hypot(velocity.x, velocity.y);
    return gap === 0 || speed === 0 ? centre : { x: centre.x + velocity.x / speed * gap, y: centre.y - velocity.y / speed * gap };
  }

  // How much of the arrows of the Display settings shows on the selected body: an opened section takes their place, except beside a contact.
  function usualShare(): number {
    const { openSection, inspectedContact } = labStore.getState();
    return openSection !== null && inspectedContact === null ? 0 : 1 - Math.max(...Object.values(equationOverlay.shares));
  }

  function redrawSelectedVelocity(viewport: ViewportTransform, state: LabEditorState): void {
    clearDrawing(velocityGraphic);
    const arrow = state.overlayVisibility.velocity && usualShare() > 0 ? selectedVelocityArrow(viewport, state) : undefined;

    if (arrow !== undefined) {
      const inks = inksAt(viewport.pixelsPerMeter);
      drawArrow(velocityGraphic, arrow.start, arrow.tip, inks.velocity, inks.halo, "velocity", notesSize(state.selectedEntityId, viewport), usualShare());
      velocityLabel.colour(inks.velocity, { text: inks.ink, halo: inks.halo });
      velocityLabel.setSubscript(currentSnapshot.tick === 0 ? "0" : "");
      labelArrow(velocityLabel, arrow.label, arrow.start, arrow.tip, bodyReachPixels(state.selectedEntityId, viewport));
    }
  }

  // The horizontal and vertical parts of the displayed velocity arrow.
  function redrawVelocityComponents(viewport: ViewportTransform, state: LabEditorState): void {
    clearDrawing(componentsGraphic);
    const size = notesSize(state.selectedEntityId, viewport);
    const alpha = noteShare(size, "extras") * usualShare();
    const arrow = state.overlayVisibility.components && alpha > 0 ? selectedVelocityArrow(viewport, state) : undefined;

    if (arrow !== undefined) {
      // Tip to tail, so the vertical one stands clear of the forces that start at the body. A velocity along an axis is its own component.
      const corner = { x: arrow.tip.x, y: arrow.start.y };

      if (hasComponents(arrow.start, arrow.tip)) {
        const inks = inksAt(viewport.pixelsPerMeter);
        paintPieces(componentsGraphic, rightAngle([corner.x, corner.y], Math.sign(corner.x - arrow.start.x), Math.sign(arrow.tip.y - corner.y), inks.velocity, inks.halo, size, alpha));
        drawArrow(componentsGraphic, arrow.start, corner, inks.velocity, inks.halo, "component", size, alpha);
        drawArrow(componentsGraphic, corner, arrow.tip, inks.velocity, inks.halo, "component", size, alpha);
      }
    }
  }

  function hasComponents(start: Vector2, tip: Vector2): boolean {
    return Math.abs(tip.x - start.x) > SHORTEST_COMPONENT_PIXELS && Math.abs(tip.y - start.y) > SHORTEST_COMPONENT_PIXELS;
  }

  // A line from the grab point on the ball to the pointer while a pull is held.
  function redrawPull(viewport: ViewportTransform): void {
    clearDrawing(pullGraphic);
    const pull = pullState;
    const item = pull === null ? undefined : renderItems.get(pull.entityId);

    if (pull === null || item === undefined) {
      return;
    }

    // Rotate the grab point with the ball, as the engine does.
    const cosine = Math.cos(item.angleRadians);
    const sine = Math.sin(item.angleRadians);
    const anchor = worldToScreen({
      x: item.positionMeters.x + cosine * pull.localAnchorMeters.x - sine * pull.localAnchorMeters.y,
      y: item.positionMeters.y + sine * pull.localAnchorMeters.x + cosine * pull.localAnchorMeters.y,
    }, viewport);
    const pointer = worldToScreen(pull.targetMeters, viewport);
    const ways = clipLine([anchor, pointer], viewport).map((way) => way.map(({ x, y }) => [x, y] as const));
    paintPieces(pullGraphic, pullPieces([anchor.x, anchor.y], [pointer.x, pointer.y], ways, inksAt(viewport.pixelsPerMeter)));
  }

  // Before the first tick, each ball shows a faint arrow along its launch velocity in its own colour,
  // so the scene says what will happen. The selected ball already has its full velocity arrow.
  function redrawLaunchArrows(viewport: ViewportTransform, { selectedEntityId, overlayVisibility }: LabEditorState): void {
    clearDrawing(launchGraphic);

    if (currentSnapshot.tick !== 0 || !overlayVisibility.velocity) {
      return;
    }

    const balls = currentScene.bodies.filter((body) => body.kind === "dynamic");

    for (const ball of balls) {
      const velocity = ball.velocity.linearMetersPerSecond;
      const speed = Math.hypot(velocity.x, velocity.y);

      // An atom's arrows would stand in a room that has its own clock.
      if (ball.id === selectedEntityId || speed === 0 || (isParticle(ball) && waits(ball.id))) {
        continue;
      }

      const size = notesSize(ball.id, viewport);
      const lengthPixels = motionArrowPixels(speed * ARROW_LENGTHS.perMeterPerSecond, size, viewport);
      const start = arrowStart(ball, ball.pose.positionMeters, velocity, viewport);
      // Screen y points down, so the velocity's y is flipped.
      const tip = { x: start.x + velocity.x / speed * lengthPixels, y: start.y - velocity.y / speed * lengthPixels };
      const inks = inksAt(viewport.pixelsPerMeter);
      drawArrow(launchGraphic, start, tip, lineTone(bodyTone(ball, colourIndex(ball.id)), inks), inks.halo, "velocity", size);
    }
  }

  // A push pin holds each pivot. Ropes, springs and rods join two centres; a rope sags while shorter than its length.
  function redrawJoints(viewport: ViewportTransform, { selectedEntityIds }: LabEditorState): void {
    const { joints } = shownScene();

    if (joints !== drawnJoints) {
      drawnJoints = joints;
      jointDrawings.forEach(({ view }) => view.destroy());
      // Pins go on top of what they hold.
      jointDrawings = [...(joints ?? []).filter(({ kind }) => kind !== "pin"), ...(joints ?? []).filter(({ kind }) => kind === "pin")].map((joint) => ({ joint, view: jointArt.createView(), place: [] }));

      if (jointDrawings.length > 0) {
        jointArt.layer.addChild(...jointDrawings.map(({ view }) => view.root));
      }
    }

    for (const drawing of jointDrawings) {
      const { joint, view } = drawing;
      const selected = selectedEntityIds.includes(joint.id);
      const place = jointPlace(joint, viewport, selected);

      // Most joints hang still most of the time.
      if (place.length !== drawing.place.length || place.some((value, index) => Math.abs(value - (drawing.place[index] ?? 0)) > SEEN_MOVE_PIXELS)) {
        drawing.place = place;
        view.show(jointShape(joint, viewport, selected), inksAt(viewport.pixelsPerMeter), viewport);
      }
    }
  }

  // Everything a joint's drawing depends on, in pixels; shorter when a body it holds is gone.
  function jointPlace(joint: Joint, viewport: ViewportTransform, selected: boolean): number[] {
    const held = joint.kind === "pin" ? [joint.bodyId] : [joint.bodyAId, joint.bodyBId, ...(joint.kind === "rope" && joint.pulley !== undefined ? [joint.pulley.bodyId] : [])];
    const place = [viewport.widthPixels, viewport.heightPixels, viewport.pixelsPerMeter, Number(selected)];

    if (joint.kind === "pin") {
      const pivot = worldToScreen(pinAnchor(joint), viewport);
      place.push(pivot.x, pivot.y);
    }

    for (const id of held) {
      const item = renderItems.get(id);

      if (item !== undefined) {
        const at = worldToScreen(item.positionMeters, viewport);
        // Widths, rings and pins follow the size a body is drawn at.
        place.push(at.x, at.y, bodyReachPixels(id, viewport));
      }
    }

    // A nearly taut rope dips visibly for a move too small to see, and an edited pulley can be larger where it stands.
    if (joint.kind === "rope") {
      const pulley = joint.pulley === undefined ? undefined : shownBody(joint.pulley.bodyId);
      place.push(ropeSagPixels(joint, viewport), pulley?.shape.kind === "circle" ? pulley.shape.radiusMeters * viewport.pixelsPerMeter : 0);
    }

    return place;
  }

  // A rope of length L hung between points d apart dips about ½√(L² − d²) in the middle.
  function ropeSagPixels({ bodyAId, bodyBId, lengthMeters }: RopeJoint, viewport: ViewportTransform): number {
    const a = renderItems.get(bodyAId)?.positionMeters;
    const b = renderItems.get(bodyBId)?.positionMeters;
    const distanceMeters = a === undefined || b === undefined ? Infinity : Math.hypot(b.x - a.x, b.y - a.y);
    return distanceMeters < lengthMeters ? Math.sqrt(lengthMeters ** 2 - distanceMeters ** 2) / 2 * viewport.pixelsPerMeter : 0;
  }

  // While its body is dragged, the pin moves with the preview; the scene catches up on release.
  function pinAnchor(joint: Extract<Joint, { kind: "pin" }>): Vector2 {
    const body = renderItems.get(joint.bodyId);
    return dragState !== null && dragState.entityId === joint.bodyId && body !== undefined ? {
      x: joint.anchorMeters.x + body.positionMeters.x - dragState.acceptedPositionMeters.x,
      y: joint.anchorMeters.y + body.positionMeters.y - dragState.acceptedPositionMeters.y,
    } : joint.anchorMeters;
  }

  function jointShape(joint: Joint, viewport: ViewportTransform, selected: boolean): JointShape | null {
    if (joint.kind === "pin") {
      const reach = bodyReachPixels(joint.bodyId, viewport);
      const body = renderItems.get(joint.bodyId);
      const pivot = worldToScreen(pinAnchor(joint), viewport);
      const centre = body === undefined ? null : worldToScreen(body.positionMeters, viewport);
      const axle = isAxle(shownScene(), joint);
      return {
        kind: "pin", ring: selected ? ringSize(reach) : 0, pivot,
        centre: axle || centre === null || Math.hypot(centre.x - pivot.x, centre.y - pivot.y) <= 1 ? null : centre,
        axleRadius: axle ? axleRadiusPixels(shownBody(joint.bodyId), viewport) : null,
        // A smaller pin in a body drawn small or thin.
        size: Math.min(1, Math.max(thicknessPixels(shownBody(joint.bodyId), viewport) / 24, Math.min(0.35, reach / 40))),
      };
    }

    const path = jointLine(joint, viewport);

    if (path === undefined) {
      return null;
    }

    const reaches = [joint.bodyAId, joint.bodyBId].map((id) => bodyReachPixels(id, viewport));
    return tiedShape(joint.kind, path, selected, reaches, [0, 1], joint.kind === "spring" ? joint.restLengthMeters * viewport.pixelsPerMeter : undefined);
  }

  // How thick a rope, spring or rod is beside bodies that reach this far, with rings at the ends tied to one (`tied`). In half pixels, so
  // that one drawing serves many zooms.
  function tiedShape(kind: "rope" | "spring" | "rod", path: readonly Vector2[], selected: boolean, reaches: readonly number[], tied: readonly number[], restPixels = Infinity): JointShape {
    // A track has no size of its own here.
    const smallest = Math.min(...reaches.map((reach) => reach || Infinity));
    const ring = selected ? ringSize(smallest) : 0;
    const share = (of: number, least: number, most: number): number => Math.max(least, Math.min(most, Math.round(2 * of * smallest) / 2));
    const ends = [path[0], path.at(-1)];
    const eyes = tied.flatMap((end): Eye[] => {
      const [at, reach] = [ends[end], reaches[end] ?? 0];
      return at === undefined || reach < 6 ? [] : [{ at, radius: Math.min(6, Math.round(0.4 * reach) / 2) }];
    });

    if (kind === "spring") {
      // A spring drawn short has fewer turns, the same however it is pressed.
      return { kind, path, ring, eyes, turns: Math.max(3, Math.min(9, Math.round(restPixels / 6))), half: share(0.75, 1.5, 13) };
    }

    return { kind, path, ring, eyes, width: kind === "rod" ? share(0.55, 1.5, 11) : share(0.2, 1, 6) };
  }

  function thicknessPixels(body: Body | undefined, { pixelsPerMeter }: ViewportTransform): number {
    const shape = body?.shape;
    return shape?.kind === "circle" ? 2 * shape.radiusMeters * pixelsPerMeter : shape?.kind === "box" ? Math.min(shape.widthMeters, shape.heightMeters) * pixelsPerMeter : Infinity;
  }

  function axleRadiusPixels(pulley: Body | undefined, viewport: ViewportTransform): number {
    const radius = pulley?.shape.kind === "circle" ? pulley.shape.radiusMeters * viewport.pixelsPerMeter : 0;
    return axleRadius(radius);
  }

  // Where a rope, spring or rod runs on screen; undefined while something it holds is gone.
  function jointLine(joint: Exclude<Joint, { kind: "pin" }>, viewport: ViewportTransform): Vector2[] | undefined {
    const [aMeters, bMeters] = [renderItems.get(joint.bodyAId)?.positionMeters, renderItems.get(joint.bodyBId)?.positionMeters];

    if (aMeters === undefined || bMeters === undefined) {
      return undefined;
    }

    const [a, b] = [worldToScreen(aMeters, viewport), worldToScreen(bMeters, viewport)];

    if (joint.kind !== "rope") {
      return [a, b];
    }

    if (joint.pulley === undefined) {
      return hangingLine(a, b, joint.lengthMeters * viewport.pixelsPerMeter);
    }

    const line = ropeLineOverPulley(aMeters, bMeters, joint.pulley.bodyId, joint.pulley.wrap, viewport);
    const slackPixels = ropeSlackMeters(joint) * viewport.pixelsPerMeter / 2;
    const [from, to] = [line?.[1], line?.at(-2)];

    // What is spare hangs half on each side.
    return line === undefined || from === undefined || to === undefined || slackPixels === 0 ? line
      : [...hangingLine(a, from, Math.hypot(from.x - a.x, from.y - a.y) + slackPixels), ...line.slice(1, -1), ...hangingLine(to, b, Math.hypot(b.x - to.x, b.y - to.y) + slackPixels)];
  }

  // How much longer a rope over a pulley is than its way; 0 while it is taut but for the solver's rounding.
  function ropeSlackMeters(rope: RopeJoint): number {
    const placed = shownScene().bodies.flatMap((body) => { const item = renderItems.get(body.id); return item === undefined || !jointBodyIds(rope).includes(body.id) ? [] : [{ ...body, pose: { ...body.pose, positionMeters: item.positionMeters } }]; });
    const slack = rope.lengthMeters - (ropeLengthMeters(placed, rope) ?? rope.lengthMeters);
    return slack > 1e-3 * rope.lengthMeters ? slack : 0;
  }

  // A line of this length hung between two points, sagging as ropeSagPixels says.
  function hangingLine(a: Vector2, b: Vector2, lengthPixels: number): Vector2[] {
    const sagPixels = Math.sqrt(Math.max(0, lengthPixels ** 2 - (b.x - a.x) ** 2 - (b.y - a.y) ** 2)) / 2;
    return Array.from({ length: 65 }, (_, index) => {
      const share = index / 64;
      return { x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share + 4 * sagPixels * share * (1 - share) };
    });
  }

  function ropeLineOverPulley(aMeters: Vector2, bMeters: Vector2, pulleyId: string, wrap: "clockwise" | "counterclockwise", viewport: ViewportTransform): Vector2[] | undefined {
    const centre = renderItems.get(pulleyId)?.positionMeters;
    const pulley = shownBody(pulleyId);
    const radius = pulley?.shape.kind === "circle" ? pulley.shape.radiusMeters : 0;
    const path = centre === undefined ? undefined : ropeOverPulley(centre, radius, wrap, aMeters, bMeters);

    if (centre === undefined || path === undefined) {
      return undefined;
    }

    const turn = path.angleB - path.angleA;
    const swept = wrap === "clockwise" ? -((-turn % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI)) : (turn % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    const rim = Array.from({ length: 65 }, (_, index) => {
      const angle = path.angleA + swept * index / 64;
      return worldToScreen({ x: centre.x + radius * Math.cos(angle), y: centre.y + radius * Math.sin(angle) }, viewport);
    });
    return [worldToScreen(aMeters, viewport), ...rim, worldToScreen(bMeters, viewport)];
  }

  // A protractor at the fixed end of the selected pendulum (or of its rod), 0° where it hangs at rest. It follows a drag,
  // so a starting angle can be set by eye. A faint half-circle scale, the swept angle in colour, and its value.
  function redrawProtractor(viewport: ViewportTransform, { selectedEntityId, overlayVisibility }: LabEditorState): void {
    clearDrawing(protractorGraphic);
    protractorLayer.visible = false;

    const oscillator = overlayVisibility.protractor && selectedEntityId !== null
      ? oscillatorsOf(shownScene()).find((candidate) => candidate.bodyId === selectedEntityId || candidate.jointId === selectedEntityId)
      : undefined;
    const body = renderItems.get(oscillator?.bodyId ?? "");
    const anchor = oscillator === undefined ? undefined : renderItems.get(oscillator.anchorBodyId);

    if (oscillator?.kind !== "pendulum" || body === undefined || anchor === undefined) {
      return;
    }

    const angle = displacementOf({ ...oscillator, anchorMeters: anchor.positionMeters }, body.positionMeters);
    const pivot = worldToScreen(anchor.positionMeters, viewport);
    const bob = worldToScreen(body.positionMeters, viewport);
    const radius = Math.min(80, 0.45 * Math.hypot(bob.x - pivot.x, bob.y - pivot.y));
    const { down } = oscillator;

    // The screen point at an angle from rest, positive to the right; screen y points down.
    function at(radians: number, distance: number): Vector2 {
      return {
        x: pivot.x + distance * (Math.cos(radians) * down.x - Math.sin(radians) * down.y),
        y: pivot.y - distance * (Math.cos(radians) * down.y + Math.sin(radians) * down.x),
      };
    }

    const degrees = angle * 180 / Math.PI;
    const inks = inksAt(viewport.pixelsPerMeter);
    paintPieces(protractorGraphic, protractorPieces((turn, distance) => {
      const point = at(turn * Math.PI / 180, distance);
      return [point.x, point.y];
    }, radius, degrees, inks));

    const shown = degrees.toFixed(1);
    protractorReading.colour(inks.path, { text: inks.ink, halo: inks.halo });
    setReading(protractorReading, `${Number(shown) === 0 ? "0.0" : shown.replace("-", "−")}°`);
    const holder = shownBody(oscillator.anchorBodyId);
    const halfHeightMeters = holder?.shape.kind === "box" ? (Math.abs(holder.shape.widthMeters * Math.sin(anchor.angleRadians)) + Math.abs(holder.shape.heightMeters * Math.cos(anchor.angleRadians))) / 2 : 0;
    // On the side the rod is not: above the fixed body, or below the scale once the ball is higher than the pivot.
    protractorReading.alpha = Math.max(0, Math.min(1, (radius - 14) / 8));
    const below = at(0, radius + 30);
    const place = Math.abs(degrees) > 90 ? below : { x: pivot.x, y: pivot.y - halfHeightMeters * viewport.pixelsPerMeter - 16 };
    protractorReading.position.set(place.x, place.y);
    protractorLayer.visible = true;
  }

  // Free-body arrows from the centre of the selected moving body, one per force, labelled with symbol and size. Opened they are longer, and
  // whatever is open has its numbers written by the overlay.
  function redrawForces(viewport: ViewportTransform, { selectedEntityId, overlayVisibility, openSection, sizeOf, grid: { hasFields } }: LabEditorState): void {
    clearDrawing(forceGraphic);
    drawnForces = [];
    const item = selectedEntityId === null ? undefined : renderItems.get(selectedEntityId);
    const body = selectedDynamic(selectedEntityId);
    const opened = equationOverlay.shares.forces;
    const alpha = overlayVisibility.forces ? Math.max(opened, usualShare()) : opened;

    if ((alpha === 0 && openSection !== "forces") || item === undefined || body === undefined || waits(body.id)) {
      return;
    }

    const centre = worldToScreen(item.positionMeters, viewport);
    const { forces } = freeBodyFor(ownScene(shownScene(), sizeOf, body.id), currentSnapshot, body, previewScene === null);
    // An opened number stands as long as those in Readouts.
    const held = opened === 0 || heldSnapshot() === currentSnapshot ? forces : heldReading(body).freeBody().forces;
    const newtonsOf = ({ forceNewtons: { x, y } }: FreeBodyForce): number => Math.hypot(x, y);
    const largestHeld = Math.max(...held.map(newtonsOf));
    const bodyReach = bodyReachPixels(body.id, viewport);
    const gap = startsOutside(body) ? bodyReach + 2 : 0;
    const notes = notesSize(body.id, viewport);

    const exactLargest = Math.max(...forces.map(newtonsOf));
    // A force that would read 0.00 N, such as tension with no rope, has no arrow.
    const leastNewtons = hasFields ? exactLargest * 1e-3 : 0.005;
    const arrows = forces.flatMap((force) => {
      const { kind, forceNewtons } = force;
      const size = newtonsOf(force);
      const arrow = arrowLabels.steady(kind, size === 0 || size < leastNewtons ? undefined : forceNewtons, true);
      return arrow === undefined ? [] : [{ kind, shown: arrow.shown, shownNewtons: Math.hypot(arrow.shown.x, arrow.shown.y), size: Math.hypot(arrow.exact.x, arrow.exact.y) }];
    });
    const { largestForce, largestOpenedForce, shortest } = ARROW_LENGTHS;
    const longest = notes * largestForce;
    const largestPixels = longest + opened * Math.max(0, Math.min(notes * largestOpenedForce, 0.35 * Math.min(viewport.widthPixels, viewport.heightPixels)) - longest);
    const pixelsPerNewton = largestPixels / Math.max(...arrows.map(({ shownNewtons }) => shownNewtons));

    // The shorter of two in one direction lies on the longer.
    for (const { kind, shown, shownNewtons, size } of arrows.sort((a, b) => b.shownNewtons - a.shownNewtons)) {
      // Screen y points down, so the force's y is flipped.
      const along = { x: shown.x / shownNewtons, y: -shown.y / shownNewtons };
      const start = { x: centre.x + along.x * gap, y: centre.y + along.y * gap };
      // Opened they are true to scale, however short.
      const lengthPixels = Math.max((1 - opened) * shortest * notes, shownNewtons * pixelsPerNewton);
      const tip = { x: start.x + along.x * lengthPixels, y: start.y + along.y * lengthPixels };
      const inks = inksAt(viewport.pixelsPerMeter);
      const color = inks[kind === "planet" ? "gravity" : kind];
      drawArrow(forceGraphic, start, tip, color, inks.halo, "force", notes, alpha);
      forceLabels[kind].colour(color, { text: inks.ink, halo: inks.halo });
      labelArrow(forceLabels[kind], `${forceText(size, exactLargest, hasFields)} N`, start, tip, bodyReach - gap);
      const heldForce = held.find((other) => other.kind === kind);
      drawnForces.push({ kind, symbol: FORCE_SYMBOLS[kind], color, start, tip, text: forceText(heldForce === undefined ? size : newtonsOf(heldForce), largestHeld, hasFields) });
    }
  }

  // The moment whose numbers Readouts shows.
  function heldSnapshot(): Snapshot {
    return pullHandlers.isPlaying() ? labStore.getState().heldSnapshot ?? currentSnapshot : currentSnapshot;
  }

  let reading: { readonly of: readonly unknown[]; readonly hasWeight: boolean; readonly texts: EquationTexts; freeBody(): ReturnType<typeof freeBodyFor> } | undefined;

  // The numbers of the selected body at that moment. Beside a planet a weight is not one g.
  function heldReading(body: DynamicBody): NonNullable<typeof reading> {
    const snapshot = heldSnapshot();
    const of = [snapshot, shownScene(), body];

    if (reading === undefined || of.some((part, index) => part !== reading?.of[index])) {
      const { sizeOf, grid: { hasFields } } = labStore.getState();
      const scene = ownScene(shownScene(), sizeOf, body.id);
      const gravity = scene.environment.gravityMetersPerSecondSquared;
      const { velocity } = (previewScene !== null ? undefined : snapshot.bodies.find(({ id }) => id === body.id)) ?? body;
      const { x, y } = velocity.linearMetersPerSecond;
      const kilometers = (value: number) => speedMeasure(value, true, 4, hasFields).text.replace("-", "−");
      let freeBody: ReturnType<typeof freeBodyFor> | undefined;
      reading = {
        of, hasWeight: (gravity.x !== 0 || gravity.y !== 0) && !scene.bodies.some(isPlanet),
        texts: { ...equationTexts(body, velocity, gravity), ...(isSatellite(body) && { v: kilometers(Math.hypot(x, y)), vx: kilometers(x), vy: kilometers(y) }) },
        freeBody: () => freeBody ??= freeBodyFor(scene, snapshot, body, previewScene === null),
      };
    }
    return reading;
  }

  // The pin ring, rope, spring or rod under a screen point, checked in pixels so it is easy to hit at any zoom.
  function jointAt(pointPixels: Vector2, viewport: ViewportTransform): string | undefined {
    const joints = shownScene().joints ?? [];

    // Pins first: their rings sit on top of ropes and bodies.
    for (const joint of joints) {
      if (joint.kind === "pin") {
        const pivot = worldToScreen(joint.anchorMeters, viewport);

        if (Math.hypot(pointPixels.x - pivot.x, pointPixels.y - pivot.y) <= 9) {
          return joint.id;
        }
      }
    }

    for (const joint of joints) {
      const line = joint.kind === "pin" ? undefined : jointLine(joint, viewport);
      // A spring's zigzag is wider than a line.
      const reachPixels = joint.kind === "spring" ? 10 : 6;

      if (line?.some((from, index) => distanceToSegment(pointPixels, from, line[index + 1] ?? from) <= reachPixels) === true) {
        return joint.id;
      }
    }

    return undefined;
  }

  // The joint a press on an object or on paper picks: over a body only a pin's ring, and never a pulley's own pin.
  function jointOver(pointPixels: Vector2, item: RenderItem | undefined): Joint | undefined {
    const scene = shownScene();
    const jointId = jointAt(pointPixels, getViewport());
    const joint = scene.joints?.find((candidate) => candidate.id === jointId);
    return joint === undefined || isAxle(scene, joint) || (item !== undefined && item.kind !== "region" && joint.kind !== "pin") ? undefined : joint;
  }

  function setReading(label: { text: string }, text: string, everyMilliseconds = READING_MILLISECONDS): void {
    if (label.text === text) {
      return;
    }

    const { selectedEntityId } = labStore.getState();
    const now = performance.now();
    const last = lastReadings.get(label);

    if (last !== undefined && last.of === selectedEntityId && now - last.at < everyMilliseconds && pullHandlers.isPlaying()) {
      readingDue = true;
      return;
    }

    lastReadings.set(label, { of: selectedEntityId, at: now });
    label.text = text;
  }

  function labelArrow(label: Quantity, text: string, start: Vector2, tip: Vector2, reach: number): void {
    setReading(label, text, ARROW_READING_MILLISECONDS);
    arrowLabels.add(label, { start, tip, reach });
  }

  // How far a body reaches from its centre, in pixels: its radius, or half a box's diagonal.
  function bodyReachPixels(entityId: string | null, viewport: ViewportTransform): number {
    const body = shownBody(entityId);

    if (body === undefined) {
      return 0;
    }

    const { shape } = body;
    return shape.kind === "circle" ? circleReachPixels(body, shape.radiusMeters, viewport.pixelsPerMeter, drawnDetail(body, viewport), drawnShare(body.id, viewport)) : reachMetersOf(body) * viewport.pixelsPerMeter;
  }

  function placeArrowLabels(viewport: ViewportTransform, { selectedEntityId, inspectedContact }: LabEditorState): void {
    const { layer } = arrowLabels;
    layer.alpha = usualShare() * noteShare(notesSize(selectedEntityId, viewport), "numbers");
    layer.visible = layer.alpha > 0;

    if (!layer.visible) {
      return;
    }

    const reach = bodyReachPixels(selectedEntityId, viewport);
    const item = selectedEntityId !== null && inspectedContact === null && selectedDynamic(selectedEntityId) !== undefined && reach < LISTED_BODY_PIXELS ? renderItems.get(selectedEntityId) : undefined;
    const listBeside = item && { ...worldToScreen(item.positionMeters, viewport), reach };
    arrowLabels.draw({ listBeside, width: viewport.widthPixels, height: viewport.heightPixels, bodies: findBodyBoxes(viewport), numbers: [...notebook.labelBoxes(), toolbarBox(viewport)], readings: protractorLayer.visible ? [protractorReading] : [] });
  }

  const toolbarBox = ({ widthPixels }: ViewportTransform): LabelBox => ({ x: widthPixels - TOOLS_WIDTH_PIXELS, y: 0, width: TOOLS_WIDTH_PIXELS, height: TOOLS_HEIGHT_PIXELS });

  // As Readouts rounds it.
  function spinUpText(body: DynamicBody): string | undefined {
    const spinUp = heldReading(body).freeBody().angularAccelerationRadiansPerSecondSquared;
    return spinUp === undefined ? undefined : measureText(Math.abs(spinUp) < 0.005 ? 0 : Number(spinUp.toPrecision(3)), 2, labStore.getState().grid.hasFields).replace("-", "−");
  }

  // The section shown in Readouts, and whether it is still on its way.
  function drawEquations(viewport: ViewportTransform, state: LabEditorState): boolean {
    const body = selectedDynamic(state.selectedEntityId);

    if (body === undefined && !equationOverlay.layer.visible) {
      return false;
    }

    const { widthPixels: width, heightPixels: height } = viewport;
    const item = body && renderItems.get(body.id);
    const { x, y, boxWidth, boxHeight } = protractorReading;
    const protractor = protractorGraphic.getLocalBounds();
    const toolbar = toolbarBox(viewport);
    const taken = [...notebook.labelBoxes(), toolbar, { x: width - SCALE_BAR_PIXELS, y: height - 36, width: SCALE_BAR_PIXELS, height: 36 }, ...(protractorLayer.visible ? [{ x: x - boxWidth / 2, y: y - boxHeight / 2, width: boxWidth, height: boxHeight }, protractor] : [])];
    const frame = { inks: inksAt(viewport.pixelsPerMeter), width, height, draggable: motionHandlers.isAllowed(), taken, toolbar, findBodies: () => findBodyBoxes(viewport, Infinity) };
    const centre = worldToScreen(item?.positionMeters ?? viewport.centerWorldMeters, viewport);

    if (state.openSection === null || body === undefined || (state.openSection === "rotation" && isPoint(body)) || item === undefined || state.inspectedContact !== null || waits(body.id) || centre.x < 0 || centre.x > width || centre.y < 0 || centre.y > height) {
      return equationOverlay.draw({ ...frame, opened: undefined });
    }

    const reach = bodyReachPixels(body.id, viewport);
    const { hasWeight, texts } = heldReading(body);
    return equationOverlay.draw({
      ...frame,
      opened: {
        section: state.openSection, body, centre, reach, reachMeters: isPoint(body) ? 0 : reachMetersOf(body), gap: startsOutside(body) ? reach + 2 : 0, size: notesSize(body.id, viewport),
        velocity: shownVelocity?.shown, forces: drawnForces, hasWeight, texts, spinUp: state.openSection === "rotation" ? spinUpText(body) : undefined, speedUnit: isSatellite(body) ? "km/s" : "m/s", isRunning: pullHandlers.isPlaying(), isStart: currentSnapshot.tick === 0,
      },
    });
  }

  // The dots and small bodies a label would hide; a large body may carry one.
  function findBodyBoxes(viewport: ViewportTransform, largest = SMALL_BODY_PIXELS): LabelBox[] {
    return [...renderItems.values()].flatMap((item) => {
      const reach = item.kind === "body" ? bodyReachPixels(item.entityId, viewport) : 0;

      if (reach === 0 || reach >= largest) {
        return [];
      }

      const shape = shownBody(item.entityId)?.shape;
      const cosine = Math.abs(Math.cos(item.angleRadians));
      const sine = Math.abs(Math.sin(item.angleRadians));
      const size = shape?.kind === "box"
        ? { width: (shape.widthMeters * cosine + shape.heightMeters * sine) * viewport.pixelsPerMeter, height: (shape.widthMeters * sine + shape.heightMeters * cosine) * viewport.pixelsPerMeter }
        : { width: 2 * reach, height: 2 * reach };
      return [{ ...worldToScreen(item.positionMeters, viewport), ...size }];
    });
  }

  function redrawVectorOverlay(viewport: ViewportTransform, { selectedEntityId, overlayVisibility, inspectedContact, grid }: LabEditorState): void {
    clearDrawing(vectorGraphic);
    const selected = selectedDynamic(selectedEntityId);
    const motion = previewScene !== null ? selected : currentSnapshot.bodies.find((body) => body.id === selectedEntityId);

    if (selected !== undefined && motion !== undefined && !waits(selected.id)) {
      const start = worldToScreen(renderItems.get(selected.id)?.positionMeters ?? motion.pose.positionMeters, viewport);
      const reach = bodyReachPixels(selected.id, viewport);
      const size = notesSize(selected.id, viewport);
      // Beside a small body they would crowd its velocity.
      const extras = overlayVisibility.velocity ? noteShare(size, "extras") : 1;
      const momentumAlpha = extras * usualShare();

      if (overlayVisibility.momentum && shownVelocity !== undefined && momentumAlpha > 0) {
        const velocity = shownVelocity.shown;
        const speed = Math.hypot(velocity.x, velocity.y);
        const newtonSeconds = selected.massKilograms * Math.hypot(shownVelocity.exact.x, shownVelocity.exact.y);
        // Among fields a momentum can be 10⁻²⁴ or 10⁶ kg·m/s, so there it is as long as the velocity beside it.
        const length = motionArrowPixels(grid.hasFields ? speed * ARROW_LENGTHS.perMeterPerSecond : newtonSeconds * ARROW_LENGTHS.perNewtonSecond, size, viewport);
        const along = { x: velocity.x / speed, y: -velocity.y / speed };

        // It points where the velocity does, so it runs beside it, on the side away from the components.
        if (hasComponents({ x: 0, y: 0 }, { x: along.x * length, y: along.y * length })) {
          momentumSide = along.x * along.y <= 0 ? 1 : -1;
        }

        const shift = arrowLabels.steady("momentum", { x: momentumSide * MOMENTUM_SHIFT * Math.min(1.6, size), y: 0 }, true)?.shown.x ?? 0;
        const from = arrowStart(selected, renderItems.get(selected.id)?.positionMeters ?? motion.pose.positionMeters, velocity, viewport);
        const beside = { x: from.x + along.y * shift, y: from.y - along.x * shift };
        const tip = { x: beside.x + along.x * length, y: beside.y + along.y * length };
        const inks = inksAt(viewport.pixelsPerMeter);
        drawArrow(vectorGraphic, beside, tip, inks.momentum, inks.halo, "momentum", size, momentumAlpha);
        momentumLabel.colour(inks.momentum, { text: inks.ink, halo: inks.halo });

        labelArrow(momentumLabel, `${readoutText(newtonSeconds, 2, grid.hasFields)} kg·m/s`, beside, tip, reach);
      }

      const spin = motion.velocity.angularRadiansPerSecond;
      const spinAlpha = extras * usualShare();
      const shownSpin = overlayVisibility.velocity && spinAlpha > 0 ? arrowLabels.steady("spin", Math.abs(spin) >= RESTING_SPIN_RADIANS_PER_SECOND ? { x: spin, y: 0 } : undefined, false)?.exact.x : undefined;

      if (shownSpin !== undefined) {
        // Off the canvas once the body is larger than it.
        const radius = Math.min(reach, viewport.widthPixels + viewport.heightPixels) + 9 * noteWeight(size);
        // Screen y points down, so anticlockwise (positive) spin decreases the screen angle.
        const inks = inksAt(viewport.pixelsPerMeter);
        const { pieces, end: [endX, endY] } = spinPieces(start.x, start.y, radius, shownSpin > 0 ? -1 : 1, inks.velocity, inks.halo, size, spinAlpha);
        paintPieces(vectorGraphic, pieces);
        const end = { x: endX, y: endY };
        spinLabel.colour(inks.velocity, { text: inks.ink, halo: inks.halo });

        labelArrow(spinLabel, `${shownSpin.toFixed(2)} rad/s`, start, end, 0);
      }
    }

    if (inspectedContact !== null) {
      const point = worldToScreen(inspectedContact.pointMeters, viewport);
      // The engine's normal runs from A to B; when B is fixed it is flipped, so it points out of the surface toward the body it pushes.
      const bFixed = currentScene.bodies.some((body) => body.id === inspectedContact.bodyBId && body.kind === "static");
      const sign = bFixed ? -1 : 1;
      const size = Math.min(...[inspectedContact.bodyAId, inspectedContact.bodyBId].filter((id) => selectedDynamic(id) !== undefined).map((id) => notesSize(id, viewport)));
      const [length, weight] = [ARROW_LENGTHS.shortest * Math.min(1, size), noteWeight(size)];
      const tip = { x: point.x + sign * inspectedContact.normal.x * length, y: point.y - sign * inspectedContact.normal.y * length };
      const inks = inksAt(viewport.pixelsPerMeter);
      vectorGraphic.circle(point.x, point.y, 8 * weight).stroke({ color: inks.halo, width: 6 * weight });
      vectorGraphic.circle(point.x, point.y, 8 * weight).stroke({ color: inks.normal, width: 3.2 * weight });
      drawArrow(vectorGraphic, point, tip, inks.normal, inks.halo, "normal", size);
      normalLabel.colour(inks.normal, { text: inks.ink, halo: inks.halo });
      labelArrow(normalLabel, "", point, tip, 0);
    }
  }

  const placingFrame = new Graphics({ eventMode: "none" });
  // The object the Place tool would add, drawn faintly under the pointer before the click.
  const placementPreview = new Container({ label: "placement-preview", eventMode: "none" });
  let previewPointerPixels: Vector2 | null = null;
  // Built once per armed tool, zoom and scene, from the same placement the click will make.
  let preview: {
    readonly madeFor: readonly unknown[];
    readonly entity: EditorObject;
    readonly visual: ReturnType<typeof createEntityVisual>;
    readonly pin: Graphics | null; // a pulley comes with a pin at its centre
    readonly held: HeldObject;
  } | null = null;
  // Alt holds an object off the surfaces around it.
  let isAltHeld = false;

  // Brings the preview to the pointer; null when the tool adds no new object, as pins, ropes, springs and rods join bodies already there.
  function aimPlacement(viewport: ViewportTransform): NonNullable<typeof preview> | null {
    const { activeTool } = labStore.getState();

    if (activeTool.kind !== "place" || activeTool.entityKind === "pin" || "firstBodyId" in activeTool || previewPointerPixels === null) {
      return null;
    }

    const positionMeters = screenToWorld(previewPointerPixels, viewport);
    const madeFor = [activeTool, viewport.pixelsPerMeter, shownScene(), currentSnapshot];

    if (preview === null || preview.madeFor.some((part, index) => part !== madeFor[index])) {
      const placed = placeEntityInScene(placedScene(), { ...activeTool, positionMeters, view: viewSize() });
      const entity = sceneObjects(placed.scene).find((candidate) => candidate.id === placed.entityId);
      placementPreview.removeChildren().forEach((child) => child.destroy(ITEM_DESTROY_OPTIONS));
      preview = null;

      if (entity === undefined) {
        return null;
      }

      // A new ball takes the next ball colour, as colourIndex will give it once placed.
      const visual = createEntityVisual(entity, isLit, labStore.getState().ballColours.size, isPulleyEntity(placed.scene, entity));
      const pin = placed.scene.joints?.some((joint) => joint.kind === "pin" && joint.bodyId === placed.entityId) === true ? new Graphics() : null;
      placementPreview.addChild(visual.graphic, ...(pin === null ? [] : [pin]));
      preview = { madeFor, entity, visual, pin, held: holdObject(createSnapping(placed.scene, [placed.entityId], viewport.pixelsPerMeter), positionMeters, entity.pose.angleRadians, viewport.pixelsPerMeter) };
    }

    preview.held.aim(positionMeters, isAltHeld);
    return preview;
  }

  // A dashed frame round the object to be placed, and a dashed drop to the first surface below it.
  function drawPlacingFrame({ shape }: EditorObject, centre: Vector2, angleRadians: number, viewport: ViewportTransform): void {
    clearDrawing(placingFrame);

    if (shape.kind !== "box" && shape.kind !== "circle") {
      return;
    }

    const scale = viewport.pixelsPerMeter;
    const inks = inksAt(scale);
    const outline = shape.kind === "circle"
      ? circle(centre.x, centre.y, shape.radiusMeters * scale + 6)
      : rect(centre.x, centre.y, shape.widthMeters * scale + 12, shape.heightMeters * scale + 12, 0, -angleRadians);
    paintPieces(placingFrame, guidePieces([...outline, outline[0] as Point], inks.ink, inks.halo, 2.4, 9, 7));
    const bottom = Math.max(...outline.map(([, y]) => y));
    const floors = shownScene().bodies.flatMap((body) => {
      if (body.kind !== "static" || body.shape.kind !== "box") {
        return [];
      }

      const at = worldToScreen(body.pose.positionMeters, viewport);
      const corners = rect(at.x, at.y, body.shape.widthMeters * scale, body.shape.heightMeters * scale, 0, -body.pose.angleRadians);
      return corners.flatMap(([x, y], index) => {
        const [toX, toY] = corners[(index + 1) % corners.length] as Point;
        const level = x === toX ? Infinity : y + (toY - y) * (centre.x - x) / (toX - x);
        return (centre.x - x) * (centre.x - toX) <= 0 && level > bottom ? [level] : [];
      });
    });
    const floor = Math.min(...floors);

    if (floor < viewport.heightPixels) {
      paintPieces(placingFrame, guidePieces([[centre.x, bottom], [centre.x, floor - 4]], inks.muted, inks.halo, 1.6, 3, 6));
    }
  }

  function redrawPlacementPreview(viewport: ViewportTransform): void {
    const shown = panState === null ? aimPlacement(viewport) : null;
    placementPreview.visible = shown !== null;
    placingFrame.visible = shown !== null;

    if (shown === null) {
      return;
    }

    const { positionMeters, angleRadians, isGliding } = shown.held.show(performance.now());
    const position = worldToScreen(positionMeters, viewport);
    placementPreview.alpha = shown.held.snap === null ? 0.45 : HELD_ALPHA;
    shown.visual.update(viewport.pixelsPerMeter, angleRadians, false, false, false, position, viewport.widthPixels, viewport.heightPixels);

    drawPlacingFrame(shown.entity, position, angleRadians, viewport);

    if (shown.pin !== null) {
      const inks = inksAt(viewport.pixelsPerMeter);
      shown.pin.clear();
      // The only pin placed with a body is a pulley's own.
      paintPieces(shown.pin, axlePieces(axleRadiusPixels(shown.entity as Body, viewport), inks), position.x, position.y);
    }
    if (isGliding) {
      requestRender();
    }
  }

  // Two short strokes along every surface a held object touches, and a pale copy where one pushed into others will land.
  const contactGraphic = new Graphics();
  const landingCopies = new Container({ alpha: 0.4 });
  const landingLayer = new Container({ label: "landing", eventMode: "none", children: [landingCopies, contactGraphic, placingFrame] });
  // One copy for every held object, at its distance from the one in the hand. Only that one may turn.
  let landingVisuals: { readonly held: HeldObject; readonly copies: readonly { readonly visual: ReturnType<typeof createEntityVisual>; readonly shift: Vector2; readonly angleRadians: number | null }[] } | null = null;

  function redrawLanding(viewport: ViewportTransform): void {
    clearDrawing(contactGraphic);
    const held = dragState?.held ?? (placementPreview.visible ? preview?.held : undefined);
    const snap = held?.snap ?? null;
    landingCopies.visible = snap?.landing === true;

    if (held === undefined || snap === null) {
      return;
    }

    for (const { from, to, angleRadians } of snap.marks) {
      const [a, b] = [worldToScreen(from, viewport), worldToScreen(to, viewport)];
      const along = { x: Math.cos(angleRadians), y: -Math.sin(angleRadians) };
      const isWide = Math.hypot(b.x - a.x, b.y - a.y) > 4;
      const gap = isWide ? 5 : 9;

      for (const [end, way] of [[a, -1], [b, 1]] as const) {
        const stroke = [gap, gap + 14].map((far) => ({ x: end.x + along.x * way * far, y: end.y + along.y * way * far }));
        const inks = inksAt(viewport.pixelsPerMeter);
        const points = stroke.map(({ x, y }): Point => [x, y]);
        paintPieces(contactGraphic, [line(points, inks.halo, 6.4), line(points, inks.ink, 3)]);
      }
    }

    if (!snap.landing) {
      return;
    }

    if (landingVisuals?.held !== held) {
      const { ballColours } = labStore.getState();
      const start = dragState?.acceptedPositionMeters ?? snap.positionMeters;
      const pieces = dragState === null ? [{ entity: preview?.entity, from: start }] : [dragState, ...dragState.companions].map(({ entityId, acceptedPositionMeters: from }) => ({ entity: sceneObjects(shownScene()).find(({ id }) => id === entityId), from }));
      const copies = pieces.flatMap(({ entity, from }) => entity === undefined ? [] : [{
        visual: createEntityVisual(entity, isLit, entity.kind === "dynamic" ? ballColours.get(entity.id) ?? ballColours.size : 0, isPulleyEntity(shownScene(), entity)),
        shift: { x: from.x - start.x, y: from.y - start.y },
        angleRadians: from === start ? null : renderItems.get(entity.id)?.angleRadians ?? 0,
      }]);
      landingCopies.removeChildren().forEach((child) => child.destroy(ITEM_DESTROY_OPTIONS));
      landingCopies.addChild(...copies.map(({ visual }) => visual.graphic));
      landingVisuals = { held, copies };
    }

    for (const { visual, shift, angleRadians } of landingVisuals.copies) {
      const position = worldToScreen({ x: snap.positionMeters.x + shift.x, y: snap.positionMeters.y + shift.y }, viewport);
      visual.update(viewport.pixelsPerMeter, angleRadians ?? snap.angleRadians, false, false, false, position, viewport.widthPixels, viewport.heightPixels);
    }
  }

  // After the first click of a rope, spring or rod, a faint one from that body (a rope over its chosen pulley) to the pointer.
  const ropePreview = new Container({ label: "rope-preview", eventMode: "none" });
  const previewView = new Map<"rope" | "spring" | "rod", JointView>();
  const previewRing = new Graphics();
  ropePreview.addChild(previewRing);

  function redrawRopePreview(viewport: ViewportTransform, { activeTool }: LabEditorState): void {
    ropePreview.visible = false;

    if (activeTool.kind !== "place" || !("firstBodyId" in activeTool) || activeTool.firstBodyId === null || previewPointerPixels === null || panState !== null) {
      return;
    }

    const bodyA = renderItems.get(activeTool.firstBodyId);

    if (bodyA === undefined) {
      return;
    }

    let path: Vector2[] | undefined = [worldToScreen(bodyA.positionMeters, viewport), previewPointerPixels];

    if (activeTool.entityKind === "rope" && activeTool.pulleyId !== null) {
      // The same wrap rule the placement uses: clockwise when A is left of the pulley.
      const pulleyX = renderItems.get(activeTool.pulleyId)?.positionMeters.x ?? 0;
      const wrap = bodyA.positionMeters.x < pulleyX ? "clockwise" : "counterclockwise";
      path = ropeLineOverPulley(bodyA.positionMeters, screenToWorld(previewPointerPixels, viewport), activeTool.pulleyId, wrap, viewport);
    }

    ropePreview.visible = true;
    const inks = inksAt(viewport.pixelsPerMeter);
    let view = previewView.get(activeTool.entityKind);

    if (view === undefined) {
      view = jointArt.createView();
      view.root.alpha = 0.5;
      previewView.set(activeTool.entityKind, view);
      ropePreview.addChildAt(view.root, 0);
    }

    for (const [kind, other] of previewView) {
      other.root.visible = kind === activeTool.entityKind;
    }

    const reach = bodyReachPixels(activeTool.firstBodyId, viewport);
    view.show(path === undefined ? null : tiedShape(activeTool.entityKind, path, false, [reach, reach], [0]), inks, viewport);
    previewRing.clear();
    paintPieces(previewRing, placingPieces(previewPointerPixels.x, previewPointerPixels.y, inks));
  }

  // The next step of a pin, rope, spring or rod, beside the pointer (at the centre of the view when there is none, as for the keyboard).
  const stepLabel = notebookLabel("", undefined, 16);
  stepLabel.visible = false;

  function redrawStepLabel(viewport: ViewportTransform, { activeTool }: LabEditorState): void {
    const step = panState === null ? placementStep(activeTool, previewPointerPixels === null) : null;
    stepLabel.visible = step !== null;

    if (step === null) {
      return;
    }

    const at = previewPointerPixels ?? { x: viewport.widthPixels / 2, y: viewport.heightPixels / 2 };
    const inks = inksAt(viewport.pixelsPerMeter);
    tintLabel(stepLabel, inks.ink, inks.halo);
    stepLabel.text = step;
    stepLabel.position.set(Math.max(8, Math.min(viewport.widthPixels - stepLabel.width - 8, at.x + 16)), Math.max(8, Math.min(viewport.heightPixels - stepLabel.height - 8, at.y + 18)));
  }

  function hidePlacementPreview(): void {
    previewPointerPixels = null;
    requestRender();
  }

  // The selected track as its editable polyline, in world metres; undefined for anything else.
  function editableTrack(entityId: string | null): { readonly body: Body; readonly geometry: TrackPoints } | undefined {
    const body = shownBody(entityId);
    const geometry = body?.kind === "static" && body.shape.kind === "track" ? trackWorldPoints(body.shape, body.pose) : undefined;
    return body === undefined || geometry === undefined ? undefined : { body, geometry };
  }

  // What each handle shows now, so it is painted again only on a change.
  const handleLooks = new WeakMap<Graphics, string>();

  // The one selected object, while the tool and the challenge let it be changed by its grips.
  function reshapableId({ activeTool, selectedEntityIds, selectedEntityId, challengeOverlay }: LabEditorState): string | null {
    return activeTool.kind === "select" && selectedEntityIds.length === 1 && challengeOverlay.locked !== true ? selectedEntityId : null;
  }

  // Squares mark the ends and circles the corners; the picked one is filled.
  function redrawTrackHandles(viewport: ViewportTransform, state: LabEditorState): void {
    const editable = editableTrack(reshapableId(state));
    const points = editable === undefined ? [] : editable.geometry.points;
    const size = handleSize(Math.max(0, ...points.map(({ x, y }) => Math.hypot(x - (points[0]?.x ?? x), y - (points[0]?.y ?? y)))) * viewport.pixelsPerMeter / 2);

    while (trackHandles.length < points.length) {
      const index = trackHandles.length;
      const handle = new Graphics({ eventMode: "static" });
      handle.hitArea = new Circle(0, 0, 11);
      handle.on("pointerdown", (event: FederatedPointerEvent) => startTrackHandleDrag(index, event));
      trackHandleLayer.addChild(handle);
      trackHandles.push(handle);
    }

    trackHandles.forEach((handle, index) => {
      const point = points[index];
      handle.visible = point !== undefined;

      if (point === undefined) {
        return;
      }

      const screen = worldToScreen(point, viewport);
      handle.position.set(screen.x, screen.y);
      handle.cursor = canvasCursor("bend");
      paintHandle(handle, index === 0 || index === points.length - 1, state.selectedTrackPoint === index, inksAt(viewport.pixelsPerMeter), size);
    });
  }

  function startTrackHandleDrag(index: number, event: FederatedPointerEvent): void {
    const selected = labStore.getState().selectedEntityId;

    if (event.button !== 0 || !event.isPrimary || panState !== null || trackHandleDrag !== null || gripDrag !== null || selected === null) {
      return;
    }

    labStore.getState().selectTrackPoint(index);
    trackHandleDrag = { entityId: selected, index, pointerId: event.pointerId, preview: null };
    event.stopPropagation();
    requestRender();
  }

  // The track follows the pointer as a preview; the engine hears of it once, when the pointer is let go.
  function moveTrackHandle(event: FederatedPointerEvent): void {
    const drag = trackHandleDrag;

    if (drag === null || drag.pointerId !== event.pointerId) {
      return;
    }

    if ((event.buttons & 1) === 0) {
      cancelTrackHandleDrag();
      return;
    }

    const base = (previewScene ?? currentScene).bodies.find((body) => body.id === drag.entityId);
    const next = base === undefined ? undefined : reshapeTrackBody(base, { kind: "move", index: drag.index, pointMeters: screenToWorld(event.global, getViewport()) });

    // A position where the arcs would not fit leaves the track where it last fitted.
    if (next === undefined) {
      return;
    }

    drag.preview = next;
    trackDragScene = { ...(previewScene ?? currentScene), bodies: (previewScene ?? currentScene).bodies.map((body) => body.id === drag.entityId ? next : body) };
    syncRenderItems();
    requestRender();
  }

  function cancelTrackHandleDrag(): void {
    if (trackHandleDrag === null) {
      return;
    }

    trackHandleDrag = null;
    trackDragScene = null;
    syncRenderItems();
    requestRender();
  }

  function finishTrackHandleDrag(event: FederatedPointerEvent): void {
    const drag = trackHandleDrag;

    if (drag === null || drag.pointerId !== event.pointerId) {
      return;
    }

    const pointMeters = drag.preview?.kind === "static" && drag.preview.shape.kind === "track" ? trackWorldPoints(drag.preview.shape, drag.preview.pose)?.points[drag.index] : undefined;
    trackHandleDrag = null;
    trackDragScene = null;

    if (pointMeters !== undefined) {
      onTrackReshape(drag.entityId, { kind: "move", index: drag.index, pointMeters });
    }

    syncRenderItems();
    requestRender();
  }
  // Left to right selects what the rectangle fully holds (blue, solid); right to left, what it touches (green, dashed).
  function redrawMarquee(): void {
    clearDrawing(marqueeGraphic);

    if (marquee === null || Math.hypot(marquee.currentPixels.x - marquee.startPixels.x, marquee.currentPixels.y - marquee.startPixels.y) < MARQUEE_MINIMUM_PIXELS) {
      return;
    }

    const x = Math.min(marquee.startPixels.x, marquee.currentPixels.x);
    const y = Math.min(marquee.startPixels.y, marquee.currentPixels.y);
    const width = Math.abs(marquee.currentPixels.x - marquee.startPixels.x);
    const height = Math.abs(marquee.currentPixels.y - marquee.startPixels.y);
    const touching = marquee.currentPixels.x < marquee.startPixels.x;
    const inks = inksAt(getViewport().pixelsPerMeter);
    const color = touching ? inks.gravity : inks.velocity;
    marqueeGraphic.roundRect(x, y, width, height, 6).fill({ color, alpha: 0.12 });

    if (!touching) {
      marqueeGraphic.roundRect(x, y, width, height, 6).stroke({ color, width: 2.4 });
      return;
    }

    paintPieces(marqueeGraphic, dashPieces([[x, y], [x + width, y], [x + width, y + height], [x, y + height], [x, y]], 9, 6, color, 2.4));
  }

  // Release of a selection rectangle: a click on empty canvas clears; a drag selects what it holds or touches.
  function finishMarquee(event: FederatedPointerEvent): void {
    const active = marquee;

    if (active === null || active.pointerId !== event.pointerId) {
      return;
    }

    marquee = null;
    requestRender();
    const end = { x: event.global.x, y: event.global.y };

    if (Math.hypot(end.x - active.startPixels.x, end.y - active.startPixels.y) < MARQUEE_MINIMUM_PIXELS) {
      if (active.base.length === 0) {
        labStore.getState().selectEntity(null);
      }

      return;
    }

    const viewport = getViewport();
    const from = screenToWorld(active.startPixels, viewport);
    const to = screenToWorld(end, viewport);
    const scene = shownScene();
    // Test each object where it is drawn, which differs from the scene while it is dragged or running.
    const drawn = sceneObjects(scene).flatMap((entity): EditorObject[] => {
      const item = renderItems.get(entity.id);
      return item === undefined || drawnShare(entity.id, viewport) === 0 ? [] : [{ ...entity, pose: { positionMeters: item.positionMeters, angleRadians: item.angleRadians } }];
    });
    const found = entitiesInRect(drawn, { minX: Math.min(from.x, to.x), maxX: Math.max(from.x, to.x), minY: Math.min(from.y, to.y), maxY: Math.max(from.y, to.y) }, end.x >= active.startPixels.x);
    // A joint comes along only with all it joins, as when they are copied.
    const joined = (scene.joints ?? []).filter((joint) => joint.kind !== "pin" && jointBodyIds(joint).every((id) => found.includes(id) || active.base.includes(id)));
    const picked = [...new Set([...active.base, ...joined.map(({ id }) => id), ...found])];

    if (picked.length === 0) {
      labStore.getState().selectEntity(null);
    } else {
      labStore.getState().selectEntities(picked);
    }
  }

  // Glass moves only as far as it still fits; what is dragged with it moves the same way.
  function fittedDrag(drag: DragState, target: Vector2): Vector2 {
    const scene = placedScene();
    const ids = new Set([drag.entityId, ...drag.companions.map(({ entityId }) => entityId)]);
    const glass = scene.optics?.find((element) => element.kind === "glass" && ids.has(element.id));

    if (glass === undefined) {
      return target;
    }

    const { x, y } = drag.acceptedPositionMeters;
    const shifted = (to: Vector2): SceneDefinition => ({ ...scene, optics: (scene.optics ?? []).map((element) => !ids.has(element.id) ? element : { ...element, centerMeters: { x: element.centerMeters.x + to.x - x, y: element.centerMeters.y + to.y - y } }) });
    const moved = fitOptics(shifted(drag.fittedMeters ?? drag.acceptedPositionMeters), shifted(target)).optics?.find(({ id }) => id === glass.id)?.centerMeters ?? glass.centerMeters;
    drag.fittedMeters = { x: x + moved.x - glass.centerMeters.x, y: y + moved.y - glass.centerMeters.y };
    return drag.fittedMeters;
  }

  // The selected object as it is drawn now, when its grips are shown.
  function gripped(viewport: ViewportTransform, state: LabEditorState): EditorObject | undefined {
    if (gripDrag !== null) {
      return gripDrag.object;
    }

    const id = reshapableId(state);
    const item = id === null || dragState !== null || pullState !== null ? undefined : renderItems.get(id);
    const object = item === undefined ? undefined : sceneObjects(shownScene()).find((candidate) => candidate.id === id);

    if (item === undefined || object === undefined) {
      return undefined;
    }

    const { positionMeters, angleRadians } = item;
    const { x, y } = halfPixels(object, viewport);
    return Math.max(x, y) < DOT_BODY_PIXELS / 2 ? undefined : object.kind === "optic" || object.kind === "region" || object.kind === "target" || object.kind === "text" ? object : { ...object, pose: { positionMeters, angleRadians } };
  }

  // Half as wide and half as high as an object is drawn, along its own axes.
  function halfPixels(object: EditorObject, viewport: ViewportTransform): Vector2 {
    if (object.kind === "optic") {
      const outline = opticOutline(object.element, viewport.pixelsPerMeter);
      const across = (axis: 0 | 1) => (Math.max(...outline.map((point) => point[axis])) - Math.min(...outline.map((point) => point[axis]))) / 2;
      return { x: across(0), y: across(1) };
    }

    const { shape } = object;
    const reach = shape.kind === "circle" ? Math.max(shape.radiusMeters * viewport.pixelsPerMeter, bodyReachPixels(object.id, viewport)) : 0;
    return shape.kind === "box" ? { x: shape.widthMeters * viewport.pixelsPerMeter / 2, y: shape.heightMeters * viewport.pixelsPerMeter / 2 } : shape.kind === "circle" ? { x: reach, y: reach } : { x: Infinity, y: Infinity };
  }

  // Along an object's axes, with y up, from pixels to the screen.
  const onScreen = (own: Vector2, angle: number): Vector2 => {
    const { x, y } = turnedBy(own, angle);
    return { x, y: -y };
  };

  const handleSize = (half: number): number => Math.max(0.5, ringSize(half));

  // How far a grip stands out from its place, so that a small object stays free to be pressed.
  function gripOut({ x, y }: Grip, half: Vector2, object: EditorObject, viewport: ViewportTransform): Vector2 {
    // A planet or ball too small to see is drawn larger than it is.
    const drawn = object.shape.kind === "circle" ? (half.x - object.shape.radiusMeters * viewport.pixelsPerMeter) * Math.SQRT1_2 : 0;
    return { x: x * (gripOutPixels(half.x) + drawn), y: y * (gripOutPixels(half.y) + drawn) };
  }

  // The grips there is room for: a thin object keeps those at its ends and on its long sides, a small one those at its corners.
  function roomyGrips(object: EditorObject, half: Vector2): readonly Grip[] {
    const grips = gripsOf(object);
    const isShort = (pixels: number) => pixels + gripOutPixels(pixels) < 3 * GRIP_REACH_PIXELS;
    const [narrow, low] = [isShort(half.x), isShort(half.y)];
    return grips.length < 8 ? grips : grips.filter(({ x, y }) => x !== 0 && y !== 0 ? narrow === low : !(narrow && low));
  }

  // On which side the turning grip stands, along the object's own axes. A moving body's arrows leave it up, down and mostly to the
  // right, so there it is the corner that is up on the left; elsewhere it is the side that is up, off a light's path.
  function turnSideOf(object: EditorObject): Vector2 {
    const angle = gripAngle(object);

    if (object.kind !== "dynamic") {
      return { x: 0, y: Math.cos(angle) < -1e-9 ? -1 : 1 };
    }

    const upLeft = (corner: Grip) => {
      const { x, y } = turnedBy(corner, angle);
      return y - x;
    };
    return CORNERS.reduce((best, corner) => upLeft(corner) > upLeft(best) + 1e-9 ? corner : best);
  }

  // The stem of the turning grip on screen, from the object to the grip.
  function turnStem(object: EditorObject, half: Vector2, viewport: ViewportTransform): { readonly from: Vector2; readonly grip: Vector2 } | undefined {
    const centre = worldToScreen(object.pose.positionMeters, viewport);

    if (object.shape.kind === "track") {
      // It turns about its start, so the grip stands past its other end.
      const end = trackLinePixels(object.shape, object.pose.angleRadians, viewport.pixelsPerMeter).at(-1) ?? { x: 0, y: 0 };
      const length = Math.hypot(end.x, end.y) || 1;
      const past = (pixels: number) => ({ x: centre.x + end.x * (1 + pixels / length), y: centre.y + end.y * (1 + pixels / length) });
      return { from: past(0), grip: past(TURN_STEM_PIXELS) };
    }

    if (!canTurn(object) || (object.kind === "static" && isGroundPlane(object))) {
      return undefined;
    }

    const side = gripDrag?.turnSide ?? turnSideOf(object);
    // A circle's grips do not turn with it, but this one follows the hand.
    const angle = gripAngle(object) + (gripDrag === null || object.shape.kind !== "circle" ? 0 : object.pose.angleRadians - gripDrag.start.pose.angleRadians);
    let foot: Vector2;
    let start: Vector2;

    if (object.kind === "optic") {
      foot = { x: 0, y: side.y * Math.max(0, ...opticOutline(object.element, viewport.pixelsPerMeter).map(([, y]) => -side.y * y)) };
      start = foot;
    } else {
      const out = gripOut(side as Grip, half, object, viewport);
      const place = gripPlace(object, side as Grip);
      foot = { x: place.x * viewport.pixelsPerMeter + out.x, y: place.y * viewport.pixelsPerMeter + out.y };
      // From the selection's line, also where no other grip stands.
      start = { x: place.x * viewport.pixelsPerMeter + 5 * side.x, y: place.y * viewport.pixelsPerMeter + 5 * side.y };
    }

    const length = TURN_STEM_PIXELS * Math.max(0.6, ringSize(Math.max(half.x, half.y))) / Math.hypot(side.x, side.y);
    const [from, grip] = [start, { x: foot.x + side.x * length, y: foot.y + side.y * length }].map((own) => {
      const { x, y } = onScreen(own, angle);
      return { x: centre.x + x, y: centre.y + y };
    }) as [Vector2, Vector2];
    return { from, grip };
  }

  const STRETCHES = ["stretch0", "stretch135", "stretch90", "stretch45"] as const;

  // The pointer over a grip: a double arrow along the way it goes.
  function gripCursor(object: EditorObject, grip: Grip): string {
    const { x, y } = gripPlace(object, grip);
    const angle = grip.x !== 0 && grip.y !== 0 ? Math.atan2(grip.y, grip.x) : Math.atan2(y, x);
    return canvasCursor(STRETCHES[((Math.round((angle + gripAngle(object)) / (Math.PI / 4)) % 4) + 4) % 4] ?? "stretch0");
  }

  function isPointerBeside(object: EditorObject, viewport: ViewportTransform): boolean {
    if (pointerAt === null) {
      return false;
    }

    // A track and a light device do not lie evenly around their own point.
    if (object.shape.kind === "track" || object.kind === "optic") {
      const { minX, maxX, minY, maxY } = renderItems.get(object.id)?.graphic.getBounds() ?? { minX: 0, maxX: 0, minY: 0, maxY: 0 };
      return pointerAt.x > minX - GRIPS_NEAR_PIXELS && pointerAt.x < maxX + GRIPS_NEAR_PIXELS && pointerAt.y > minY - GRIPS_NEAR_PIXELS && pointerAt.y < maxY + GRIPS_NEAR_PIXELS;
    }

    const centre = worldToScreen(object.pose.positionMeters, viewport);
    const own = turnedBy({ x: pointerAt.x - centre.x, y: centre.y - pointerAt.y }, -gripAngle(object));
    const half = halfPixels(object, viewport);
    return Math.abs(own.x) < half.x + GRIPS_NEAR_PIXELS && Math.abs(own.y) < half.y + GRIPS_NEAR_PIXELS;
  }

  // The selected object while its grips show: with the pointer at it, or one of them in the hand.
  function grippedAtPointer(viewport: ViewportTransform, state: LabEditorState): EditorObject | undefined {
    const object = pointerAt === null && gripDrag === null ? undefined : gripped(viewport, state);
    return object !== undefined && (gripDrag !== null || isPointerBeside(object, viewport)) ? object : undefined;
  }

  function followPointer(at: Vector2 | null): void {
    pointerAt = at;

    if ((grippedAtPointer(getViewport(), labStore.getState()) !== undefined) !== showsGrips) {
      requestRender();
    }
  }

  // A finger that is lifted leaves the grips where they are, since it cannot hover.
  function forgetPointer(event: PointerEvent): void {
    if (event.pointerType !== "touch") {
      followPointer(null);
    }
  }

  function redrawGrips(viewport: ViewportTransform, state: LabEditorState): void {
    const object = grippedAtPointer(viewport, state);
    showsGrips = object !== undefined;
    const half = object === undefined ? { x: 0, y: 0 } : halfPixels(object, viewport);
    const inks = inksAt(viewport.pixelsPerMeter);
    // Only the grip in the hand stays while it is dragged.
    shownGrips = object === undefined ? [] : gripDrag === null ? roomyGrips(object, half) : gripDrag.grip === null ? [] : [gripDrag.grip];

    while (sizeGrips.length < shownGrips.length) {
      const index = sizeGrips.length;
      const graphic = new Graphics({ eventMode: "static" });
      graphic.hitArea = new Circle(0, 0, GRIP_REACH_PIXELS);
      graphic.on("pointerdown", (event: FederatedPointerEvent) => startGripDrag(shownGrips[index] ?? null, event));
      sizeGripLayer.addChild(graphic);
      sizeGrips.push(graphic);
    }

    sizeGrips.forEach((graphic, index) => {
      const grip = shownGrips[index];
      graphic.visible = object !== undefined && grip !== undefined;

      if (object !== undefined && grip !== undefined) {
        const at = gripPixels(object, grip, half, viewport);
        graphic.position.set(at.x, at.y);
        // Turned with the side it stands on.
        graphic.rotation = -gripAngle(object);
        graphic.cursor = gripCursor(object, grip);
        paintHandle(graphic, true, gripDrag !== null, inks, handleSize(Math.max(half.x, half.y)));
      }
    });

    const stem = object === undefined || (gripDrag !== null && gripDrag.grip !== null) ? undefined : turnStem(object, half, viewport);
    rotateLayer.visible = stem !== undefined;

    if (stem !== undefined) {
      const { from, grip } = stem;
      const madeFor = [from.x, from.y, grip.x, grip.y, inks.ink, inks.halo];

      if (!sameValues(madeFor, stemFor)) {
        stemFor = madeFor;
        rotateStem.clear().moveTo(from.x, from.y).lineTo(grip.x, grip.y).stroke({ color: inks.halo, width: 5 }).moveTo(from.x, from.y).lineTo(grip.x, grip.y).stroke({ color: inks.ink, width: 2 });
      }

      rotateGrip.position.set(grip.x, grip.y);
      rotateGrip.cursor = canvasCursor("bend");
      paintHandle(rotateGrip, false, gripDrag !== null, inks, handleSize(Math.max(half.x, half.y)));
    }

    rotateReading.visible = gripDrag !== null;

    if (object === undefined || gripDrag === null) {
      return;
    }

    // Past the grip, clear of the object.
    const centre = worldToScreen(object.pose.positionMeters, viewport);
    const at = gripDrag.grip === null ? stem?.grip ?? centre : gripPixels(object, gripDrag.grip, half, viewport);
    const away = gripDrag.grip === null ? { x: at.x - (stem?.from.x ?? 0), y: at.y - (stem?.from.y ?? 0) } : { x: at.x - centre.x, y: at.y - centre.y };
    const length = Math.hypot(away.x, away.y) || 1;
    const { symbol, meters } = gripDrag.grip === null ? { symbol: "", meters: [] } : sizesOf(object, gripDrag.grip);
    rotateReading.text = gripDrag.grip === null
      ? `${Math.round(object.pose.angleRadians * 180 / Math.PI) + 0}°`.replace("-", "−")
      : symbol + sizesText(meters, state.grid);
    tintLabel(rotateReading, inks.ink, inks.halo);
    const { width, height } = rotateReading;
    const clear = (along: number, size: number, limit: number, from: number) => Math.max(size / 2 + 8, Math.min(limit - size / 2 - 8, from + along / length * (18 + size / 2)));

    // Straight above and below a moving body stand its weight and normal force, so there it is written beside the grip.
    if (object.kind === "dynamic" && Math.abs(away.x) < 0.3 * length) {
      rotateReading.position.set(Math.min(viewport.widthPixels - width / 2 - 8, at.x + 56 + width / 2), at.y);
      return;
    }

    rotateReading.position.set(clear(away.x, width, viewport.widthPixels, at.x), clear(away.y, height, viewport.heightPixels, at.y));
  }

  // Sizes without idle zeros, and one unit for both when they share it: 3.59 × 2 m.
  function sizesText(meters: readonly number[], grid: LabEditorState["grid"]): string {
    const texts = meters.map((size) => sizeText(size, grid).replace(/\.?0+(?= )(?<=\.\d*)/, ""));
    const unit = texts[0]?.slice(texts[0].lastIndexOf(" ")) ?? "";
    return texts.length > 1 && texts.every((text) => text.endsWith(unit)) ? texts.map((text) => text.slice(0, -unit.length)).join(" × ") + unit : texts.join(" × ");
  }

  // Drawn smaller on something drawn small; where it is pressed stays as large.
  function paintHandle(graphic: Graphics, square: boolean, picked: boolean, inks: Inks, size: number): void {
    const look = `${square} ${picked} ${inks.ink} ${inks.halo} ${size.toFixed(2)}`;

    if (handleLooks.get(graphic) !== look) {
      handleLooks.set(graphic, look);
      paintPieces(graphic.clear(), handlePieces(square, picked, inks, size));
    }
  }

  // Where a grip is drawn.
  function gripPixels(object: EditorObject, grip: Grip, half: Vector2, viewport: ViewportTransform): Vector2 {
    const at = worldToScreen(placeInWorld(object, gripPlace(object, grip)), viewport);
    const out = gripDrag?.outPixels ?? onScreen(gripOut(grip, half, object, viewport), gripAngle(object));
    return { x: at.x + out.x, y: at.y + out.y };
  }

  function startGripDrag(grip: Grip | null, event: FederatedPointerEvent): void {
    const viewport = getViewport();
    const state = labStore.getState();
    const pressed = gripped(viewport, state);

    if (event.button !== 0 || !event.isPrimary || panState !== null || gripDrag !== null || pressed === undefined) {
      return;
    }

    event.stopPropagation();

    // As when a place or an angle is typed: what moves stops first. Light and texts can change while it plays.
    if (pressed.kind !== "optic" && pressed.kind !== "text" && pullHandlers.isPlaying()) {
      pullHandlers.pause();
    }

    const start = gripped(viewport, state) ?? pressed;
    const at = grip === null ? worldToScreen(start.pose.positionMeters, viewport) : worldToScreen(placeInWorld(start, gripPlace(start, grip)), viewport);
    gripDrag = {
      pointerId: event.pointerId,
      grip,
      scene: start.kind === "optic" || start.kind === "text" ? shownScene() : placedScene(),
      start,
      startPixels: { x: event.global.x, y: event.global.y },
      heldPixels: { x: event.global.x - at.x, y: event.global.y - at.y },
      outPixels: grip === null ? { x: 0, y: 0 } : onScreen(gripOut(grip, halfPixels(start, viewport), start, viewport), gripAngle(start)),
      turnSide: turnSideOf(start),
      startDegrees: start.pose.angleRadians * 180 / Math.PI,
      object: start,
    };
    requestRender();
  }

  // The object follows the pointer as a preview; the engine hears of it once, when the pointer is let go.
  function moveGrip(event: FederatedPointerEvent): void {
    const drag = gripDrag;

    if (drag === null || drag.pointerId !== event.pointerId) {
      return;
    }

    if ((event.buttons & 1) === 0) {
      cancelGripDrag();
      return;
    }

    const { global, shiftKey, altKey } = event;
    const { start, scene, grip } = drag;

    if (drag.object === start && Math.hypot(global.x - drag.startPixels.x, global.y - drag.startPixels.y) < MARQUEE_MINIMUM_PIXELS) {
      return;
    }

    const viewport = getViewport();
    let object: EditorObject;

    if (grip === null) {
      const centre = worldToScreen(start.pose.positionMeters, viewport);
      // The screen's y points down.
      const swept = (Math.atan2(centre.y - global.y, global.x - centre.x) - Math.atan2(-drag.heldPixels.y, drag.heldPixels.x)) * 180 / Math.PI;
      const step = shiftKey ? 15 : 1;
      const even = Math.round((drag.startDegrees + swept) / 45) * 45;
      const isEven = !shiftKey && !altKey && Math.abs(drag.startDegrees + swept - even) <= EVEN_TURN_DEGREES;
      object = turnedTo(start, isEven ? even : Math.round((drag.startDegrees + swept) / step) * step);
    } else {
      const hand = screenToWorld({ x: global.x - drag.heldPixels.x, y: global.y - drag.heldPixels.y }, viewport);
      object = resized(start, grip, hand, {
        keepsShape: shiftKey,
        growth: start.kind === "dynamic" ? ballGrowth(scene, start) : { x: 0, y: 0 },
        settle: (from, wanted, make) => settleSize(scene, from, wanted, viewport.pixelsPerMeter, altKey, make),
      });
    }

    if (object.kind === "optic" && drag.object.kind === "optic") {
      // Glass goes only as far as it fits.
      const last = editOpticInScene(scene, drag.object.element);
      trackDragScene = fitOptics(last, editOpticInScene(last, object.element));
    } else {
      const next = reshapeObjectInScene(scene, object).scene;
      const lifted = liftRiders(scene, next);
      trackDragScene = lifted.ok ? lifted.value : next;
    }

    drag.object = sceneObjects(trackDragScene).find(({ id }) => id === start.id) ?? object;
    syncRenderItems();
    requestRender();
  }

  function cancelGripDrag(): void {
    if (gripDrag === null) {
      return;
    }

    gripDrag = null;
    trackDragScene = null;
    syncRenderItems();
    requestRender();
  }

  function finishGripDrag(event: FederatedPointerEvent): void {
    const drag = gripDrag;

    if (drag === null || drag.pointerId !== event.pointerId) {
      return;
    }

    gripDrag = null;
    trackDragScene = null;

    if (JSON.stringify(drag.object) !== JSON.stringify(drag.start)) {
      onReshape(drag.object);
    }

    syncRenderItems();
    requestRender();
  }
  rotateGrip.on("pointerdown", (event: FederatedPointerEvent) => startGripDrag(null, event));

  const fieldOverlay = createFieldOverlay({ shown: shownScene, positionOf: (body) => renderItems.get(body.id)?.positionMeters ?? body.pose.positionMeters, detailOf: (body) => drawnDetail(body, getViewport()), surroundingsMeters: (body) => surroundingsOf(shownScene()).get(body.id)?.widthMeters ?? Infinity, gridLabels: notebook.labelBoxes });
  const measureOverlay = createMeasureOverlay({
    bodies: () => shownScene().bodies.map((body) => ({ id: body.id, kind: body.kind, shape: body.shape, position: renderItems.get(body.id)?.positionMeters ?? body.pose.positionMeters, angleRadians: renderItems.get(body.id)?.angleRadians ?? body.pose.angleRadians })),
    requestRender,
  });

  // Drawn in this order: paths below the scene objects, arrows above them.
  const pathOverlays: readonly Overlay[] = [
    { graphic: fieldOverlay.graphic, draw: fieldOverlay.draw },
    { graphic: trailGraphic, draw: redrawTrails },
    { graphic: challengePathLayer, draw: redrawChallengePaths },
  ];
  const arrowOverlays: readonly Overlay[] = [
    { graphic: trackHandleLayer, draw: redrawTrackHandles },
    { graphic: gripLayer, draw: redrawGrips },
    { graphic: placementPreview, draw: redrawPlacementPreview },
    { graphic: landingLayer, draw: redrawLanding },
    { graphic: ropePreview, draw: redrawRopePreview },
    { graphic: stepLabel, draw: redrawStepLabel },
    { graphic: launchGraphic, draw: redrawLaunchArrows },
    { graphic: componentsGraphic, draw: redrawVelocityComponents },
    { graphic: velocityGraphic, draw: redrawSelectedVelocity },
    { graphic: vectorGraphic, draw: redrawVectorOverlay },
    { graphic: jointArt.layer, draw: redrawJoints },
    { graphic: pullGraphic, draw: redrawPull },
    { graphic: protractorLayer, draw: redrawProtractor },
    { graphic: forceGraphic, draw: redrawForces },
    { graphic: arrowLabels.layer, draw: placeArrowLabels },
    { graphic: measureOverlay.graphic, draw: measureOverlay.draw },
    { graphic: marqueeGraphic, draw: redrawMarquee },
  ];
  const overlays = [...pathOverlays, ...arrowOverlays];

  function requestRender(): void {
    if (renderFrame !== null || !initialized || disposed) {
      return;
    }

    renderFrame = requestAnimationFrame(() => {
      renderFrame = null;
      drawFrame();
    });
  }

  const canvasCursor = (name: CursorName): string => cursorCss(name, inksAt(labStore.getState().pixelsPerMeter).dark);

  // Pixi changes the pointer only when the mouse moves.
  function refreshCursor(): void {
    const { rootBoundary, pointer } = application.renderer.events;
    rootBoundary.rootTarget = application.stage;
    let target: Container | null = rootBoundary.hitTest(pointer.global.x, pointer.global.y);

    while (target !== null && target.cursor === undefined) {
      target = target.parent;
    }

    application.renderer.events.setCursor(target?.cursor ?? "default");
  }

  // How deep the ground with its top on the x axis is drawn, or null where there is none.
  function groundPixels({ pixelsPerMeter }: ViewportTransform, zeroY: number): number | null {
    for (const body of shownScene().bodies) {
      if (isGroundPlane(body) && Math.abs(body.pose.positionMeters.y + body.shape.heightMeters / 2 - zeroY) * pixelsPerMeter < 1) {
        return body.shape.heightMeters * pixelsPerMeter;
      }
    }

    return null;
  }

  const drawFrame = (): void => {
    // Hidden pages retain their view instead of resizing it to a one-pixel canvas.
    const { width, height } = hostSize;

    if (!initialized || disposed || width === 0 || height === 0) {
      return;
    }

    // Resize the canvas only when its actual display dimensions change.
    const resized = application.screen.width !== width || application.screen.height !== height;

    if (resized) {
      application.renderer.resize(width, height);
    }
    if (backgroundWidth !== width || backgroundHeight !== height) {
      background.clear().rect(0, 0, width, height).fill({ color: 0, alpha: 0 });
      backgroundWidth = width;
      backgroundHeight = height;
    }

    keepFollowing();
    const cameraStillMoving = cameraMotion.advance(performance.now());
    let editorState = labStore.getState();

    // A loaded demonstration waits for the actual visible canvas dimensions.
    if (editorState.pendingCameraView !== null) {
      const camera = fitCameraView(editorState.pendingCameraView, width, height);
      editorState.setCamera(camera.centerWorldMeters, camera.pixelsPerMeter);
      editorState = labStore.getState();
    }

    // Fit the first scene, a newly loaded scene, or a still-fitted view whose canvas changed size.
    const stillFitted = fittedCamera !== null &&
      editorState.pixelsPerMeter === fittedCamera.pixelsPerMeter &&
      editorState.cameraCenterWorldMeters.x === fittedCamera.center.x &&
      editorState.cameraCenterWorldMeters.y === fittedCamera.center.y;

    if (!editorState.cameraInitialized || fitPending || (resized && stillFitted)) {
      fitPending = false;
      cameraMotion.stop();
      fitScene();
    }

    updateGrid();
    editorState = labStore.getState();

    // Apply editor choices without changing the physical snapshot.
    const { activeTool } = editorState;
    const toolCursor = gripDrag !== null && gripDrag.grip !== null ? gripCursor(gripDrag.object, gripDrag.grip) : canvasCursor(
      panState !== null ? "panning" :
        dragState !== null || pullState !== null ? "hold" :
          trackHandleDrag !== null || gripDrag !== null ? "bend" :
            activeTool.kind === "place" ? activeTool.entityKind === "pin" || "firstBodyId" in activeTool ? "tie" : "place" :
              activeTool.kind,
    );
    // Over an object, Select shows that it can be pressed.
    const itemCursor = activeTool.kind === "select" && panState === null && dragState === null && pullState === null && trackHandleDrag === null && gripDrag === null ? canvasCursor("link") : toolCursor;
    background.cursor = toolCursor;

    const viewport = getViewport();
    showDrag(viewport);
    beginArrows(viewport, editorState);
    const fading = backdrop?.update(lookAt(viewport.pixelsPerMeter), width, height, performance.now()) === true;
    notebook.update(viewport, editorState.overlayVisibility.grid, editorState.grid, groundPixels(viewport, editorState.grid.zeroMeters.y));

    for (const overlay of overlays) {
      overlay.draw(viewport, editorState);
    }

    const unfolding = drawEquations(viewport, editorState);

    for (const item of renderItems.values()) {
      item.graphic.cursor = itemCursor;
      // Once a ball enters a target, the target changes colour until Reset.
      const entered = editorState.overlayVisibility.events && enteredTargetIds.has(item.entityId);
      // A target used as a challenge zone shows the attempt's state instead.
      const zone = editorState.challengeOverlay.zones.find((view) => view.zone.targetId === item.entityId);
      item.updateAppearance(
        editorState.pixelsPerMeter,
        item.angleRadians,
        editorState.selectedEntityIds.includes(item.entityId),
        zone === undefined ? entered : zone,
        editorState.overlayVisibility.labels,
        worldToScreen(item.positionMeters, viewport),
        width,
        height,
        drawnShare(item.entityId, viewport),
        detailOfItem(item, viewport),
      );
    }

    shadowLayer.update(viewport, shownScene(), renderItems.values(), labStore.getState().ballColours);
    const { normals, virtualRays } = editorState.overlayVisibility;
    const shining = opticsLayer.redraw(litScene(sceneAsLit(), enteredTargetIds), viewport, editorState.selectedEntityId, { normals, virtualRays });
    application.render();

    const cursors = `${toolCursor} ${itemCursor}`;

    if (cursors !== shownCursors) {
      shownCursors = cursors;
      refreshCursor();
    }

    if (cameraStillMoving || readingDue || fading || shining || unfolding) {
      readingDue = false;
      requestRender();
    }
  };

  // What the grid counts in and from, for the canvas and the panels.
  function updateGrid(): void {
    const { grid, pixelsPerMeter, cameraCenterWorldMeters } = labStore.getState();
    const stepMeters = gridStepMeters(pixelsPerMeter);
    const unit = gridUnit(stepMeters);
    const zeroMeters = gridZeroMeters(grid.zeroMeters, cameraCenterWorldMeters, stepMeters, placedScene);
    const hasFields = sceneHasFields(shownScene());

    if (unit !== grid.unit || zeroMeters !== grid.zeroMeters || hasFields !== grid.hasFields) {
      labStore.setState({ grid: { unit, zeroMeters, hasFields } });
    }
  }

  // What recording and drawing trails needs of a scene.
  const trailFactsOf = oncePerScene((scene) => {
    const joints = scene.joints ?? [];
    const rods = joints.filter((joint) => joint.kind === "rod");
    const pulleyIds = new Set(scene.bodies.filter((body) => isPulley(scene, body)).map((body) => body.id));
    return {
      movingBodies: new Map(scene.bodies.flatMap((body) => body.kind === "dynamic" ? [[body.id, { massKilograms: body.massKilograms, widthMeters: body.shape.kind === "circle" ? 2 * body.shape.radiusMeters : Math.max(body.shape.widthMeters, body.shape.heightMeters) }]] : [])),
      fixedIds: new Set(scene.bodies.filter((body) => body.kind === "static").map((body) => body.id)),
      // The bodies at the other ends of each body's rods.
      rodEnds: new Map(scene.bodies.map(({ id }) => [id, rods.flatMap(({ bodyAId, bodyBId }) => bodyAId === id ? [bodyBId] : bodyBId === id ? [bodyAId] : [])])),
      tailTicks: new Map(joints.flatMap((joint) => {
        const ids = jointBodyIds(joint);
        const onPulley = joint.kind === "rope" && (joint.pulley !== undefined || ids.some((id) => pulleyIds.has(id)));
        return ids.map((id): [string, number] => [id, onPulley ? PULLEY_TRAIL_TICKS : SWINGING_TRAIL_TICKS]);
      })),
    };
  });

  // Record one drawn tick; a tick that does not move forward, unless it lands a seek, is a Reset or a new run, so the old path is cleared.
  function recordTrailSample(snapshot: Snapshot): void {
    const seeking = trailSeeking;
    trailSeeking = false;

    if (shownTrailTick !== null && snapshot.tick <= shownTrailTick && !seeking) {
      trails = new Map();
      latestTrailTick = null;
      // Reset also removed the engine's pull.
      pullState = null;
    }

    if (latestTrailTick === null) {
      trailStartTick = snapshot.tick;
    }

    shownTrailTick = snapshot.tick;
    trailsDirty = true;

    // Ticks already recorded (a rewind, or running on over the recorded future) only move what is shown.
    if (latestTrailTick !== null && snapshot.tick <= latestTrailTick) {
      return;
    }

    latestTrailTick = snapshot.tick;
    const firstTick = snapshot.tick - RETAINED_TRAIL_TICKS + 1;
    const { movingBodies, fixedIds, rodEnds } = trailFactsOf(currentScene);
    const contacts = (snapshot.contacts ?? []).map((contact) => [contact.bodyAId, contact.bodyBId]);
    // Welded bodies, with those that two rods or more hold to them: they move as one.
    const groups = (snapshot.weldClusters ?? []).map(({ bodyIds }) => [...bodyIds, ...[...rodEnds].flatMap(([id, ends]) => !bodyIds.includes(id) && ends.filter((end) => bodyIds.includes(end)).length > 1 ? [id] : [])]);
    // Bodies on a fixed one, straight or through others. Each pass climbs at least one body further up. A ball's touch can be an event alone.
    const heldIds = new Set([...fixedIds, ...snapshot.events.flatMap((event) => event.kind === "groundContact" ? [event.bodyId] : [])]);
    let heldCount = 0;

    while (heldCount < heldIds.size) {
      heldCount = heldIds.size;

      for (const ids of [...contacts, ...groups]) {
        if (ids.some((id) => heldIds.has(id))) {
          ids.forEach((id) => heldIds.add(id));
        }
      }
    }

    // The heaviest of a group leaves the trail for all of it.
    const followers = new Set(groups.flatMap((ids) => {
      const heaviest = ids.reduce((a, b) => (movingBodies.get(b)?.massKilograms ?? 0) > (movingBodies.get(a)?.massKilograms ?? 0) ? b : a);
      return ids.filter((id) => id !== heaviest);
    }));

    for (const { id, pose: { positionMeters } } of snapshot.bodies) {
      const body = movingBodies.get(id);

      if (body === undefined) {
        continue;
      }

      const flights = trails.get(id) ?? [];
      trails.set(id, flights);
      const flight = flights.at(-1);
      const point = { tick: snapshot.tick, positionMeters };

      if (flight !== undefined && flight.endTick === Infinity) {
        const { points } = flight;
        const last = points.at(-1)?.positionMeters ?? positionMeters;
        const start = points[0]?.positionMeters ?? positionMeters;

        // A body at rest adds no points.
        if (Math.hypot(positionMeters.x - last.x, positionMeters.y - last.y) > Math.min(TRAIL_MINIMUM_STEP_METERS, body.widthMeters / 2000)) {
          points.push(point);
        }

        if (flight.seenTick === Infinity && Math.hypot(positionMeters.x - start.x, positionMeters.y - start.y) > body.widthMeters) {
          flight.seenTick = snapshot.tick;
        }

        // Keep the last point at or before firstTick: the body was there at that tick.
        while ((points[1]?.tick ?? Infinity) <= firstTick) {
          points.shift();
        }

        if (!followers.has(id)) {
          if (heldIds.has(id)) {
            flight.landTick = Math.min(flight.landTick, snapshot.tick);
            flight.leaveTick = Infinity;

            if (flight.seenTick !== Infinity && snapshot.tick - flight.landTick < TRAIL_TOUCH_TICKS) {
              continue;
            }
          } else if (flight.landTick === Infinity) {
            continue;
          } else {
            flight.leaveTick = Math.min(flight.leaveTick, snapshot.tick);
            const leaveIndex = Math.max(0, firstPointAfter(points, flight.leaveTick) - 1);
            const left = points[leaveIndex]?.positionMeters ?? positionMeters;

            // A hop shorter than the body is still part of the touch; a longer one is the next flight, from where it left.
            if (Math.hypot(positionMeters.x - left.x, positionMeters.y - left.y) > body.widthMeters) {
              flight.endTick = flight.leaveTick;
              flights.push({ startTick: flight.leaveTick, points: points.splice(leaveIndex, Infinity, points[leaveIndex] ?? point), seenTick: snapshot.tick, landTick: Infinity, leaveTick: Infinity, endTick: Infinity });
            }

            continue;
          }
        }

        flight.endTick = snapshot.tick;

        // Nobody saw this one.
        if (flight.seenTick === Infinity) {
          flights.pop();
        }
      }

      if (!followers.has(id)) {
        flights.push({ startTick: snapshot.tick, points: [point], seenTick: Infinity, landTick: Infinity, leaveTick: Infinity, endTick: Infinity });
      }

      while ((flights[0]?.endTick ?? Infinity) < firstTick) {
        flights.shift();
      }
    }
  }

  // A new simulation source replaces every graphic and is fitted to the view.
  function updateScene(nextScene: SceneDefinition, nextSnapshot: Snapshot): void {
    if (disposed) {
      return;
    }

    fitPending = true;
    follow(null);
    currentScene = structuredClone(nextScene);
    previewScene = null;
    labStore.setState({ ballColours: new Map() });
    currentSnapshot = structuredClone(nextSnapshot);
    trails = new Map();
    latestTrailTick = null;
    shownTrailTick = null;
    trailSeeking = false;
    recordTrailSample(currentSnapshot);

    // Discard pointer work and events from the previous scene.
    dragState = null;
    trackHandleDrag = null;
    gripDrag = null;
    trackDragScene = null;
    pullState = null;
    enteredTargetIds = new Set();
    stopPan();

    if (!initialized) {
      return;
    }

    for (const item of renderItems.values()) {
      item.graphic.destroy(ITEM_DESTROY_OPTIONS);
    }

    renderItems.clear();
    syncRenderItems();
    requestRender();
  }

  // Same source, changed world: the trail, camera and unchanged graphics stay.
  function updateWorld(nextScene: SceneDefinition, nextPreview: SceneDefinition | null, nextSnapshot: Snapshot): void {
    if (disposed) {
      return;
    }

    currentScene = structuredClone(nextScene);
    previewScene = nextPreview === null ? null : structuredClone(nextPreview);
    currentSnapshot = structuredClone(nextSnapshot);
    trailsDirty = true;

    if (dragState !== null && !hasEntity(currentScene, dragState.entityId)) {
      dragState = null;
    }

    if (pullState !== null && !hasEntity(currentScene, pullState.entityId)) {
      pullState = null;
    }

    if (!initialized) {
      return;
    }

    syncRenderItems();
    requestRender();
  }

  function updateSnapshot(nextSnapshot: Snapshot): void {
    if (disposed) {
      return;
    }

    // The engine builds a new snapshot every tick and never edits one, so it is kept as it is.
    recordTrailSample(nextSnapshot);
    updateBetween(nextSnapshot);
  }

  function updateBetween(nextSnapshot: Snapshot): void {
    if (disposed) {
      return;
    }

    // The trail ends at the tick shown.
    trailsDirty ||= nextSnapshot.tick !== currentSnapshot.tick;
    currentSnapshot = nextSnapshot;

    if (!initialized) {
      return;
    }

    // Items and bodies are nearly always in the same order, so each body is looked for after the last one found.
    const { bodies } = nextSnapshot;
    let next = 0;

    // Paused edits stay where the learner put them until their tick runs.
    // So does one being dragged during a run.
    for (const item of previewScene === null ? renderItems.values() : []) {
      if (item.kind === "body" && item.entityId !== dragState?.entityId && item.entityId !== trackHandleDrag?.entityId) {
        const found = bodies[next]?.id === item.entityId ? next : bodies.findIndex((body) => body.id === item.entityId);
        const body = bodies[found];
        next = found + 1;

        if (body === undefined) {
          throw new Error(`Snapshot omitted scene body "${item.entityId}".`);
        }

        item.positionMeters = body.pose.positionMeters;
        item.angleRadians = body.pose.angleRadians;
      }
    }

    requestRender();
  }

  // A fork: the path ahead of the shown tick is dropped, and the live trail ends here.
  function branchTrails(branch: "seek" | "fork" | "size"): void {
    // Another size counts its own ticks, so the paths begin again.
    if (branch === "size") {
      trails = new Map();
      latestTrailTick = null;
      shownTrailTick = null;
      pullState = null;
      return;
    }

    if (branch === "seek") {
      trailSeeking = true;
      return;
    }

    const shownTick = shownTrailTick ?? 0;

    for (const [id, flights] of trails) {
      trails.set(id, flights.filter(({ startTick }) => startTick <= shownTick).map((flight) => ({
        ...flight,
        points: flight.points.slice(0, firstPointAfter(flight.points, shownTick)),
        seenTick: flight.seenTick > shownTick ? Infinity : flight.seenTick,
        landTick: flight.landTick > shownTick ? Infinity : flight.landTick,
        leaveTick: flight.leaveTick > shownTick ? Infinity : flight.leaveTick,
        endTick: flight.endTick > shownTick ? Infinity : flight.endTick,
      })));
    }

    latestTrailTick = shownTrailTick;
    trailsDirty = true;
  }

  function updateRunEvents(events: readonly SnapshotEvent[]): void {
    if (disposed) {
      return;
    }

    enteredTargetIds = new Set(events.flatMap((event) => event.kind === "targetEntered" ? [event.targetId] : []));
    trailsDirty = true;

    if (initialized) {
      syncRenderItems();
      requestRender();
    }
  }

  function deleteItem(item: RenderItem, event: FederatedPointerEvent): void {
    if (event.button !== 0 || !event.isPrimary) {
      return;
    }

    onDeleteRequested([item.entityId]);
    event.stopPropagation();
  }

  function startDrag(item: RenderItem, event: FederatedPointerEvent): void {
    if (event.button !== 0 || !event.isPrimary || dragState !== null) {
      return;
    }

    const pointerWorld = screenToWorld(event.global, getViewport());

    dragState = {
      entityId: item.entityId,
      pointerId: event.pointerId,
      acceptedPositionMeters: { ...item.positionMeters },
      acceptedAngleRadians: item.angleRadians,
      startPixels: { x: event.global.x, y: event.global.y },
      pointerPixels: { x: event.global.x, y: event.global.y },
      held: null,
      pointerOffsetMeters: {
        x: item.positionMeters.x - pointerWorld.x,
        y: item.positionMeters.y - pointerWorld.y,
      },
      companions: labStore.getState().selectedEntityIds.flatMap((entityId) => {
        const companion = entityId === item.entityId ? undefined : renderItems.get(entityId);
        return companion === undefined ? [] : [{ entityId, acceptedPositionMeters: { ...companion.positionMeters } }];
      }),
    };

    item.graphic.cursor = canvasCursor("hold");
    requestRender();
    event.stopPropagation();
  }

  function pressBody(item: RenderItem, event: FederatedPointerEvent): void {
    const pointerWorld = screenToWorld(event.global, getViewport());
    // Store the grab point relative to the ball, undoing the ball's rotation.
    const offsetX = pointerWorld.x - item.positionMeters.x;
    const offsetY = pointerWorld.y - item.positionMeters.y;
    const cosine = Math.cos(item.angleRadians);
    const sine = Math.sin(item.angleRadians);
    pressedBody = {
      item, pointerId: event.pointerId, startPixels: { x: event.global.x, y: event.global.y },
      localAnchorMeters: { x: cosine * offsetX + sine * offsetY, y: -sine * offsetX + cosine * offsetY },
    };
    event.stopPropagation();
  }

  function startPull(event: FederatedPointerEvent): void {
    if (pressedBody === null || Math.hypot(event.global.x - pressedBody.startPixels.x, event.global.y - pressedBody.startPixels.y) < MARQUEE_MINIMUM_PIXELS) {
      return;
    }

    const { item: { entityId }, pointerId, localAnchorMeters } = pressedBody;
    const targetMeters = screenToWorld(event.global, getViewport());
    pressedBody = null;

    if (pullHandlers.start(entityId, localAnchorMeters, targetMeters) === "started") {
      pullState = { entityId, pointerId, localAnchorMeters, targetMeters };
      requestRender();
    }
  }

  // The ball moves only through the engine; here we just send the new target.
  function updatePull(event: FederatedPointerEvent): void {
    const pull = pullState;

    if (pull === null) {
      return;
    }

    if (labStore.getState().activeTool.kind !== "select" || (event.buttons & 1) === 0) {
      cancelActiveDrag();
      return;
    }

    pull.targetMeters = screenToWorld(event.global, getViewport());

    if (!pullHandlers.move(pull.targetMeters)) {
      pullState = null;
      pullHandlers.release();
    }

    requestRender();
  }

  // Selects the joint under a press; reports whether there was one.
  function pressJoint(event: FederatedPointerEvent, item?: RenderItem): boolean {
    const joint = jointOver(event.global, item);

    if (joint === undefined) {
      return false;
    }

    if (!pressWithModifier(joint.id, event)) {
      labStore.getState().selectEntity(joint.id);

      if (isDoublePress(joint.id, event)) {
        travelToObject(joint.id);
      }
    }

    return true;
  }

  // Shift adds the object to the selection; Ctrl or Cmd toggles it. Neither starts a drag.
  function pressWithModifier(entityId: string, event: FederatedPointerEvent): boolean {
    if (!event.shiftKey && !event.ctrlKey && !event.metaKey) {
      return false;
    }

    const { selectedEntityIds, selectEntities } = labStore.getState();
    const others = selectedEntityIds.filter((id) => id !== entityId);
    selectEntities(!event.shiftKey && selectedEntityIds.includes(entityId) ? others : [...others, entityId]);
    return true;
  }

  function handleItemPointerDown(
    item: RenderItem,
    event: FederatedPointerEvent,
  ): void {
    if (event.button !== 0 || !event.isPrimary || panState !== null) {
      return;
    }
    const activeTool = labStore.getState().activeTool;

    if (activeTool.kind === "delete") {
      deleteItem(item, event);
      return;
    }

    if (pressJoint(event, item)) {
      return;
    }

    const store = labStore.getState();
    const picked = store.selectedEntityIds;
    const others = picked.filter((entityId) => entityId !== item.entityId);

    if (pressWithModifier(item.entityId, event)) {
      return;
    }

    // Pressing a member of a group keeps the group, and it drags together.
    if (others.length > 0 && picked.includes(item.entityId)) {
      store.selectEntities([...others, item.entityId]);
    } else {
      store.selectEntity(item.entityId);
    }

    // A double-click adds a corner to a track, opens a text for typing, travels to any other object, and on the ground goes back to the scene.
    const track = editableTrack(item.entityId);

    if (isDoublePress(item.entityId, event)) {
      event.stopPropagation();

      if (item.kind === "text") {
        onTextEditRequested(item.entityId);
        return;
      }

      if (track === undefined) {
        if (shownScene().bodies.some((body) => body.id === item.entityId && isGroundPlane(body))) {
          travelToScene();
        } else {
          travelToObject(item.entityId);
        }
        return;
      }

      const pointMeters = screenToWorld(event.global, getViewport());

      if (onTrackReshape(item.entityId, { kind: "add", pointMeters })) {
        labStore.getState().selectTrackPoint(nearestSegment(track.geometry.points, pointMeters).segment + 1);
      }

      return;
    }

    const body = currentScene.bodies.find(({ id }) => id === item.entityId);

    // The ground fills the view, so it has to be selected before it can be dragged.
    if (store.challengeOverlay.locked === true || (body !== undefined && isGroundPlane(body) && !picked.includes(item.entityId))) {
      return;
    }

    if (body?.kind === "dynamic" && pullHandlers.isPlaying()) {
      pressBody(item, event);
    } else {
      startDrag(item, event);
    }
  }

  function previewDrag(event: FederatedPointerEvent): void {
    if (gripDrag !== null) {
      moveGrip(event);
      return;
    }

    if (trackHandleDrag !== null) {
      moveTrackHandle(event);
      return;
    }

    if (pullState !== null && pullState.pointerId === event.pointerId) {
      updatePull(event);
      return;
    }

    if (pressedBody !== null && pressedBody.pointerId === event.pointerId) {
      startPull(event);
      return;
    }

    if (dragState === null || dragState.pointerId !== event.pointerId) {
      return;
    }
    if (labStore.getState().activeTool.kind !== "select" || (event.buttons & 1) === 0) {
      cancelActiveDrag();
      return;
    }

    dragState.pointerPixels = { x: event.global.x, y: event.global.y };
    requestRender();
  }

  // Brings what is dragged to the pointer, or to the surface that catches it. Once per drawn frame and once when it is let go.
  function aimDrag(drag: DragState, viewport: ViewportTransform): HeldObject | null {
    const { pointerPixels, startPixels, pointerOffsetMeters, acceptedPositionMeters, acceptedAngleRadians } = drag;

    if (drag.held === null && Math.hypot(pointerPixels.x - startPixels.x, pointerPixels.y - startPixels.y) < MARQUEE_MINIMUM_PIXELS) {
      return null;
    }

    // During a run what is around it moves on.
    drag.held ??= holdObject(pullHandlers.isPlaying() ? null : createSnapping(placedScene(), [drag.entityId, ...drag.companions.map(({ entityId }) => entityId)], viewport.pixelsPerMeter), acceptedPositionMeters, acceptedAngleRadians, viewport.pixelsPerMeter);
    const pointerWorld = screenToWorld(pointerPixels, viewport);
    drag.held.aim({ x: pointerWorld.x + pointerOffsetMeters.x, y: pointerWorld.y + pointerOffsetMeters.y }, isAltHeld);
    return drag.held;
  }

  function moveDragged(drag: DragState, positionMeters: Vector2, angleRadians: number, alpha: number): void {
    const { x, y } = drag.acceptedPositionMeters;

    for (const { entityId, acceptedPositionMeters } of [drag, ...drag.companions]) {
      const item = renderItems.get(entityId);

      if (item !== undefined) {
        item.positionMeters = { x: acceptedPositionMeters.x + positionMeters.x - x, y: acceptedPositionMeters.y + positionMeters.y - y };
        item.graphic.alpha = alpha;
      }
    }

    const item = renderItems.get(drag.entityId);

    if (item !== undefined) {
      item.positionMeters = { ...positionMeters };
      item.angleRadians = angleRadians;
    }
  }

  function showDrag(viewport: ViewportTransform): void {
    const held = dragState === null ? null : aimDrag(dragState, viewport);

    if (dragState === null || held === null) {
      return;
    }

    const { positionMeters, angleRadians, isGliding } = held.show(performance.now());
    moveDragged(dragState, fittedDrag(dragState, positionMeters), angleRadians, held.snap?.landing === true ? HELD_ALPHA : 1);

    if (isGliding) {
      requestRender();
    }
  }

  function putBack(drag: DragState): void {
    moveDragged(drag, drag.acceptedPositionMeters, drag.acceptedAngleRadians, 1);
  }

  function cancelActiveDrag(): void {
    cancelTrackHandleDrag();
    cancelGripDrag();
    pressedBody = null;

    // Ending a pull removes the force; the ball keeps moving.
    if (pullState !== null) {
      pullState = null;
      pullHandlers.release();
      requestRender();
    }

    if (dragState === null) {
      return;
    }

    const cancelledDrag = dragState;
    dragState = null;

    putBack(cancelledDrag);

    requestRender();
  }

  function cancelPointerDrag(event: FederatedPointerEvent): void {
    if (dragState?.pointerId === event.pointerId || pullState?.pointerId === event.pointerId) {
      cancelActiveDrag();
    }
  }
  function finishDrag(event: FederatedPointerEvent): void {
    // A click that drags nothing leaves only what was clicked of a group selected.
    const clicked = pressedBody?.item.entityId;
    pressedBody = null;

    if (clicked !== undefined) {
      labStore.getState().selectEntity(clicked);
      return;
    }

    if (pullState !== null && pullState.pointerId === event.pointerId) {
      cancelActiveDrag();
      return;
    }

    if (dragState === null || dragState.pointerId !== event.pointerId) {
      return;
    }

    const completedDrag = dragState;
    completedDrag.pointerPixels = { x: event.global.x, y: event.global.y };
    const held = aimDrag(completedDrag, getViewport());
    dragState = null;

    const item = renderItems.get(completedDrag.entityId);

    if (item === undefined) {
      return;
    }

    const positionMeters = held === null ? completedDrag.acceptedPositionMeters : fittedDrag(completedDrag, held.positionMeters);
    const { x, y } = positionMeters;

    if (held === null || (x === completedDrag.acceptedPositionMeters.x && y === completedDrag.acceptedPositionMeters.y && held.angleRadians === completedDrag.acceptedAngleRadians)) {
      putBack(completedDrag);

      if (held === null) {
        labStore.getState().selectEntity(completedDrag.entityId);
      }

      requestRender();
      return;
    }

    moveDragged(completedDrag, positionMeters, held.angleRadians, 1);
    const moves = [item, ...completedDrag.companions.flatMap(({ entityId }) => renderItems.get(entityId) ?? [])].map((moved) => ({
      entityId: moved.entityId,
      positionMeters: { ...moved.positionMeters },
      ...(moved === item && held.angleRadians !== completedDrag.acceptedAngleRadians ? { angleRadians: held.angleRadians } : {}),
    }));

    if (!onMoveRequested(moves)) {
      putBack(completedDrag);
    }

    requestRender();
  }

  // Alt counts from the moment it is pressed, not from the next move. Alone it would open the browser's menu bar.
  function handleAlt(event: KeyboardEvent): void {
    if (event.key !== "Alt" || (dragState === null && !placementPreview.visible)) {
      return;
    }

    event.preventDefault();
    isAltHeld = event.type === "keydown";
    requestRender();
  }

  const layerOf = ({ kind }: RenderItem): Container => kind === "region" ? regionLayer : kind === "text" ? textLayer : kind === "optic" ? opticLayer : bodyLayer;

  // Draw the selected object above the others, so a ball hidden under another ball shows when picked.
  function raiseSelected(): void {
    const item = renderItems.get(labStore.getState().selectedEntityId ?? "");

    if (!initialized || item === undefined) {
      return;
    }

    const layer = layerOf(item);
    layer.setChildIndex(item.graphic, layer.children.length - 1);
  }

  function hasEntity(scene: SceneDefinition, entityId: string): boolean {
    return sceneObjects(scene).some((object) => object.id === entityId);
  }

  // Add, redraw or remove only the objects whose drawing changed; move the rest.
  function syncRenderItems(): void {
    // A light that waits for its target is drawn off.
    const scene = litScene(shownScene(), enteredTargetIds);
    const entities = sceneObjects(scene);
    const keptIds = new Set(entities.map((entity) => entity.id));

    for (const item of renderItems.values()) {
      if (!keptIds.has(item.entityId)) {
        removeItem(item);
      }
    }

    for (const entity of entities) {
      const existing = renderItems.get(entity.id);
      const colour = entity.kind === "dynamic" ? colourIndex(entity.id) : 0;
      const pulley = isPulleyEntity(shownScene(), entity);
      const pose = shownPose(entity);

      if (pose === undefined) {
        throw new Error(`Snapshot omitted scene body "${entity.id}".`);
      }

      if (existing !== undefined && existing.visualKey === visualKey(entity, colour, pulley)) {
        existing.positionMeters = { ...pose.positionMeters };
        existing.angleRadians = pose.angleRadians;
        continue;
      }

      if (existing !== undefined) {
        removeItem(existing);
      }

      addItem(createRenderItem(entity, pose, colour, pulley, isLit, isTaken));
    }

    raiseSelected();
  }

  function addItem(item: RenderItem): void {
    renderItems.set(item.entityId, item);
    item.graphic.cursor = canvasCursor("link");

    item.graphic.on("pointerdown", (event: FederatedPointerEvent) => {
      handleItemPointerDown(item, event);
    });

    item.graphic.on("pointerup", finishDrag);
    item.graphic.on("pointerupoutside", finishDrag);
    item.graphic.on("pointercancel", cancelPointerDrag);

    layerOf(item).addChild(item.graphic);
  }

  // The removal may come from this item's own pointer handler, so destroy it after the event finishes.
  function removeItem(item: RenderItem): void {
    renderItems.delete(item.entityId);
    item.graphic.removeFromParent();
    queueMicrotask(() => item.graphic.destroy(ITEM_DESTROY_OPTIONS));
  }

  function fitScene(): void {
    fittedCamera = sceneView();
    labStore.getState().setCamera(fittedCamera.center, fittedCamera.pixelsPerMeter);
  }

  // One room with its ground and regions, without the planets and particles.
  function roomScene(nearest: boolean): SceneDefinition {
    const { sizeOf, cameraCenterWorldMeters: { x, y } } = labStore.getState();
    const awayFrom = (from: Vector2, to: Vector2) => Math.hypot(to.x - from.x, to.y - from.y);
    const away = (objects: readonly EditorObject[]) => Math.min(...objects.map(({ pose }) => awayFrom({ x, y }, pose.positionMeters)));
    const rooms = roomsOf(placedScene(), sizeOf);
    const room = (nearest ? [...rooms].sort((a, b) => away(a) - away(b)) : rooms)[0] ?? [];
    const ids = new Set(room.map(({ id }) => id));
    const isNear = (at: Vector2) => room.some(({ pose }) => awayFrom(at, pose.positionMeters) <= ROOM_REACH_METERS);
    return {
      ...currentScene,
      bodies: currentScene.bodies.filter((body) => ids.has(body.id) || (isGroundPlane(body) && isNear(body.pose.positionMeters))),
      triggers: currentScene.triggers.filter(({ id }) => ids.has(id)),
      ...(currentScene.optics === undefined ? {} : { optics: currentScene.optics.filter((element) => room.length === 0 || isNear(element.centerMeters)) }),
      ...(currentScene.texts === undefined ? {} : { texts: currentScene.texts.filter((line) => room.length === 0 || isNear(line.positionMeters)) }),
      ...(currentScene.regions === undefined ? {} : { regions: currentScene.regions.filter((region) => sizeOfFixed(regionObject(region)) === "room" && isNear(region.centerMeters)) }),
    };
  }

  // The view that holds the whole scene, or the things of one size when it has several.
  // Of several, the menu goes to the room with the most in it and Fit to the nearest.
  function sceneView(size = labStore.getState().size, nearest = true): CameraPose {
    const bounds = new Bounds();
    const editorState = labStore.getState();
    const isSplit = size !== null && editorState.sizes.length > 1 && editorState.sizes.includes(size);

    if (isSplit && size !== "room") {
      const { x, y } = editorState.cameraCenterWorldMeters;
      const away = ({ center }: ViewFrame) => Math.hypot(center.x - x, center.y - y);
      const [group] = [...groupsOf(placedScene(), editorState.sizeOf, size)].sort((a, b) => away(a) - away(b));

      if (group !== undefined) {
        const scale = Math.min(application.screen.width * .86 / group.widthMeters, application.screen.height * .78 / group.heightMeters);
        return { center: { x: group.center.x, y: group.center.y + 25 / scale }, pixelsPerMeter: scale };
      }
    }

    const scene = isSplit ? roomScene(nearest) : currentScene;
    const ids = new Set(scene.bodies.map((body) => body.id));
    const hasFields = sceneHasFields(scene);
    // The upper right corner of everything framed, to keep it from under the canvas tools.
    const corners: Vector2[] = [];
    const include = (x: number, y: number, halfWidth = 0, halfHeight = 0) => {
      corners.push({ x: x + halfWidth, y: y + halfHeight });
      bounds.addFrame(x - halfWidth, y - halfHeight, x + halfWidth, y + halfHeight);
    };
    // Frame physical geometry, never text bounds or decorative selection strokes.
    for (const entity of [...scene.bodies, ...scene.triggers]) {
      const pose = entity.kind === "target" ? entity.pose : currentSnapshot.bodies.find((body) => body.id === entity.id)?.pose;
      if (pose === undefined) continue;
      if (entity.shape.kind === "circle") {
        include(pose.positionMeters.x, pose.positionMeters.y, entity.shape.radiusMeters, entity.shape.radiusMeters);
      } else if (entity.shape.kind === "box") {
        const shape = entity.shape;
        const cosine = Math.abs(Math.cos(pose.angleRadians));
        const sine = Math.abs(Math.sin(pose.angleRadians));
        const halfWidth = (shape.widthMeters * cosine + shape.heightMeters * sine) / 2;
        const halfHeight = (shape.widthMeters * sine + shape.heightMeters * cosine) / 2;
        // A long ground establishes height without shrinking the experiment, whatever its id.
        const groundPlane = entity.kind !== "target" && isGroundPlane(entity);
        include(pose.positionMeters.x, pose.positionMeters.y, groundPlane ? 0 : halfWidth, halfHeight);
      } else {
        for (const point of trackLinePixels(entity.shape, pose.angleRadians, 1)) {
          include(pose.positionMeters.x + point.x, pose.positionMeters.y - point.y);
        }
      }
      if (entity.kind === "dynamic") {
        include(entity.pose.positionMeters.x, entity.pose.positionMeters.y);
      }
    }
    for (const [id, flights] of trails) {
      for (const point of !ids.has(id) ? [] : flights.flatMap(({ points }) => points)) {
        include(point.positionMeters.x, point.positionMeters.y);
      }
    }
    for (const { centerMeters, widthMeters, heightMeters } of scene.regions ?? []) {
      include(centerMeters.x, centerMeters.y, widthMeters / 2, heightMeters / 2);
    }
    // A body held by a charge or planet goes round it, so the whole circle is framed.
    if (hasFields && scene.environment.gravityMetersPerSecondSquared.x === 0 && scene.environment.gravityMetersPerSecondSquared.y === 0) {
      for (const body of scene.bodies.filter((entity) => entity.kind === "dynamic")) {
        for (const { pose } of scene.bodies.filter((centre) => isHeldBy(body, centre))) {
          const reach = Math.hypot(body.pose.positionMeters.x - pose.positionMeters.x, body.pose.positionMeters.y - pose.positionMeters.y);
          include(pose.positionMeters.x, pose.positionMeters.y, reach, reach);
        }
      }
    }
    const standingSize = Math.max(bounds.width, bounds.height);
    // Frame where each ball is going, up to the first surface its ideal flight reaches, so empty sky past a wall is not framed.
    const surfaces = scene.bodies.filter((body): body is StaticBoxBody => body.kind === "static" && body.shape.kind === "box" && !isGroundPlane(body));
    for (const entity of scene.bodies.filter((body): body is DynamicCircleBody => body.kind === "dynamic" && body.shape.kind === "circle")) {
      const flightSeconds = idealLandingTimeSeconds(scene, entity);
      const radius = entity.shape.radiusMeters;
      const flight = Array.from({ length: 24 }, (_, index) => idealPositionMeters(scene, entity, flightSeconds * (index + 1) / 24));

      // Among fields the ideal flight ignores what acts on the body, so one that leaves the scene says nothing: an electron's is 20,000 km,
      // and one sent straight up comes down where it began.
      if (hasFields && flight.some(({ x, y }) => Math.hypot(x - entity.pose.positionMeters.x, y - entity.pose.positionMeters.y) > 2 * standingSize)) {
        continue;
      }

      const path: Vector2[] = [];
      let lands = scene.bodies.some(isGroundPlane);

      for (const point of flight) {
        path.push(point);

        // Stop at the first point touching a surface's box, measured in the box's own axes.
        const hit = surfaces.some((surface) => {
          const dx = point.x - surface.pose.positionMeters.x;
          const dy = point.y - surface.pose.positionMeters.y;
          const cosine = Math.cos(surface.pose.angleRadians);
          const sine = Math.sin(surface.pose.angleRadians);
          return Math.abs(cosine * dx + sine * dy) <= surface.shape.widthMeters / 2 + radius && Math.abs(-sine * dx + cosine * dy) <= surface.shape.heightMeters / 2 + radius;
        });
        if (hit) {
          lands = true;
          break;
        }
      }

      const { x: speedX, y: speedY } = entity.velocity.linearMetersPerSecond;

      // One at rest with nothing under it only falls out of the picture.
      if (lands || speedX !== 0 || speedY !== 0) {
        path.forEach(({ x, y }) => include(x, y, radius, radius));
      }
    }
    // Light and texts added at a pause are framed before the run takes them in.
    const optics = previewScene?.optics ?? scene.optics ?? [];
    const texts = previewScene?.texts ?? scene.texts ?? [];
    for (const { shape, pose: { positionMeters, angleRadians } } of [...optics.map(opticObject), ...texts.map(textObject)]) {
      const cosine = Math.abs(Math.cos(angleRadians));
      const sine = Math.abs(Math.sin(angleRadians));
      include(positionMeters.x, positionMeters.y, (shape.widthMeters * cosine + shape.heightMeters * sine) / 2, (shape.widthMeters * sine + shape.heightMeters * cosine) / 2);
    }
    const count = scene.bodies.length + scene.triggers.length + (scene.regions ?? []).length + optics.length + texts.length;
    if (count === 0) {
      return { center: { x: 0, y: 0 }, pixelsPerMeter: CAMERA_ZOOM.basePixelsPerMeter };
    }
    // An ordinary scene is shown at least 1 m wide and never closer than 100%, or than the loaded question's own closer scale.
    // A tiny scene, or one with fields, is shown at its own size; a lone object keeps some space around it.
    const ownSize = hasFields || Math.max(bounds.width, bounds.height) < SMALL_SCENE_METERS;
    // Optics are bench-sized: a fit may go closer than 100%.
    const hasOptics = optics.length > 0;
    const least = ownSize ? Math.max(SMALLEST_FIT_METERS, count === 1 ? 4 * standingSize : 0) : 1;
    const { width, height } = application.screen;
    const groundTops = scene.bodies.filter(isGroundPlane).map((ground) => ground.pose.positionMeters.y + ground.shape.heightMeters / 2);
    const groundTop = groundTops.length === 0 ? undefined : Math.max(...groundTops);
    const groundDepth = Math.max(0, ...scene.bodies.filter(isGroundPlane).map((ground) => ground.shape.heightMeters));
    // What makes a field needs space around it for the field.
    const side = groundTop === undefined && hasFields ? .08 * width : FIT_SIDE_PIXELS;
    const lowest = groundTop ?? bounds.y;
    // Under a ground there is only room for its numbers and the scale bar; the deeper it is drawn, the lower they stand.
    const viewWith = (top: number, bottom = groundTop === undefined ? hasFields ? .13 * height : 40 : FIT_GROUND_PIXELS): CameraPose => {
      const scale = Math.min(
        ownSize || hasOptics ? Infinity : editorState.maximumFitPixelsPerMeter,
        Math.max(1, width - 2 * side) / Math.max(least, bounds.width),
        Math.max(1, height - top - bottom) / Math.max(least, bounds.y + bounds.height - lowest),
      );
      // A ground keeps its place near the bottom; without one the frame stands in the middle of the free height.
      const y = groundTop === undefined ? bounds.y + bounds.height / 2 + (top - bottom) / 2 / scale : groundTop + (height / 2 - bottom) / scale;
      return { center: { x: bounds.x + bounds.width / 2, y }, pixelsPerMeter: scale };
    };
    const fitted = (top: number): CameraPose => {
      const view = viewWith(top);
      return groundTop === undefined ? view : viewWith(top, FIT_GROUND_PIXELS + Math.min(40, groundDepth * view.pixelsPerMeter));
    };
    const view = fitted(FIT_SIDE_PIXELS);
    const isUnderTools = corners.some(({ x, y }) => (x - view.center.x) * view.pixelsPerMeter > width / 2 - TOOLS_WIDTH_PIXELS && (y - view.center.y) * view.pixelsPerMeter > height / 2 - TOOLS_HEIGHT_PIXELS);
    return isUnderTools || (groundTop === undefined && hasFields) ? fitted(TOOLS_HEIGHT_PIXELS) : view;
  }

  function handleWheel(event: WheelEvent): void {
    event.preventDefault();
    stopPan();
    cancelActiveDrag();
    cameraMotion.stop();
    const viewport = getViewport();
    const rect = application.canvas.getBoundingClientRect();
    const pointer = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const world = screenToWorld(pointer, viewport);
    const pinch = event.ctrlKey && Math.abs(event.deltaY) < NOTCH_PIXELS / 2;
    const notches = event.deltaMode === 1 ? event.deltaY / NOTCH_LINES : event.deltaMode === 2 ? event.deltaY : event.deltaY / (pinch ? PINCH_NOTCH_PIXELS : NOTCH_PIXELS);
    const scale = clampScale(viewport.pixelsPerMeter * ZOOM_PER_NOTCH ** -notches);

    // A followed object stays in the middle.
    if (followed !== null) {
      placeCamera(followed.at, scale);
      return;
    }

    labStore.getState().setCamera({
      x: world.x - (pointer.x - viewport.widthPixels / 2) / scale,
      y: world.y + (pointer.y - viewport.heightPixels / 2) / scale,
    }, scale);
  }

  function moveCamera(request: CameraRequest): void {
    switch (request.kind) {
      case "fit":
        travelToScene();
        break;
      case "object":
        travelToObject(request.entityId);
        break;
      case "square":
        jumpToSize(request.stepMeters);
        break;
      case "zoom":
        cameraMotion.glide((scale) => clampScale(scale * ZOOM_PER_NOTCH ** request.notches));
        requestRender();
        break;
    }
  }

  // The size that suits the whole scene is its Fit view, and a larger one shows the scene in the middle.
  function jumpToSize(stepMeters: number): void {
    const { size: shown, sizes, sizeOf, cameraCenterWorldMeters: { x, y } } = labStore.getState();
    const label = FAMILIAR_SIZES.find((familiar) => familiar.stepMeters === stepMeters)?.label;
    const size = sizes.length < 2 ? undefined : sizes.find((candidate) => SIZE_NAMES[candidate] === label);
    const nearest = (isWanted: (body: Body) => boolean) => placedScene().bodies.filter(isWanted).sort((a, b) => Math.hypot(a.pose.positionMeters.x - x, a.pose.positionMeters.y - y) - Math.hypot(b.pose.positionMeters.x - x, b.pose.positionMeters.y - y))[0];

    if (size !== undefined) {
      const whole = sceneView(size, false);
      // A particle in a field region is framed with the region, which may be no atom's size.
      const particle = size !== "atom" || whole.pixelsPerMeter >= squareScale(5e-6) ? undefined : nearest(({ id }) => sizeOf.get(id) === "atom");
      const view = particle === undefined ? whole : { center: particle.pose.positionMeters, pixelsPerMeter: squareScale(stepMeters) };
      fittedCamera = size === shown ? view : null;
      // Where nothing of that size moves, a particle in view keeps its clock.
      labStore.setState({ askedSize: [...sizeOf.values()].includes(size) ? size : "atom" });
      jumpTo(view);
      return;
    }

    const whole = sceneView();
    const empty = sceneObjects(currentScene).length === 0;

    if (!empty && stepMeters === familiarStepMeters(gridStepMeters(whole.pixelsPerMeter))) {
      fittedCamera = whole;
      jumpTo(whole);
    } else if (!empty && squareScale(stepMeters) <= whole.pixelsPerMeter) {
      jumpTo({ center: whole.center, pixelsPerMeter: squareScale(stepMeters) });
    } else {
      // A ball that falls to a planet has the planet's clock, but it is still what there is to see in a room.
      const loose = label === "Room" && !sizes.includes("room") ? nearest((body) => body.kind === "dynamic" && isEveryday(body)) : undefined;
      jumpTo(loose !== undefined ? { center: loose.pose.positionMeters, pixelsPerMeter: squareScale(stepMeters) } : squareView(stepMeters, labStore.getState().selectedEntityId, placedScene(), getViewport(), roomView()));
    }
  }

  // What the view of the everyday objects shows; null when there are none.
  function roomView(): ViewFrame | null {
    const { sizes, sizeOf } = labStore.getState();
    const [room] = groupsOf(placedScene(), sizeOf, "room");

    // Beside planets or particles only, fixed objects have no size of their own.
    if (room === undefined || !sizes.includes("room")) {
      return room ?? null;
    }

    const { center, pixelsPerMeter } = sceneView("room", false);
    return { center, widthMeters: application.screen.width / pixelsPerMeter, heightMeters: application.screen.height / pixelsPerMeter };
  }

  // An object much smaller or larger than the view is added in a view of its own size.
  function arriveFor(tool: LabEditorState["activeTool"]): void {
    const arrival = arrivalOf(tool);
    const target = arrival === null ? null : arrivalView(arrival, placedScene(), getViewport(), roomView());

    if (target !== null) {
      jumpTo(target);
    }
  }

  const initialize = async (): Promise<void> => {
    // The local handwriting font must be ready before Pixi measures captions.
    try {
      // Plex draws the few symbols the handwriting lacks, such as θ.
      await Promise.all([document.fonts.load('600 17px "Outfit"'), document.fonts.load('17px "Eureka Plex Sans"', "θ"), ...(currentScene.texts ?? []).map(({ text }) => document.fonts.load(measuredFont, text))]);
    } catch {
      // Retain a usable canvas if the local font fails to load.
    }
    if (disposed) return;
    await application.init({
      antialias: true,
      autoDensity: true,
      autoStart: false,
      backgroundColor: BACKDROP_COLORS[lookAt(labStore.getState().pixelsPerMeter)],
      height: Math.max(1, host.clientHeight),
      powerPreference: "high-performance",
      // Fill rate grows with the square of the pixel ratio, and past 2 the extra sharpness is hard to see.
      resolution: Math.min(window.devicePixelRatio, 2),
      width: Math.max(1, host.clientWidth),
    });

    initialized = true;

    if (disposed) {
      application.destroy({ removeView: true }, { children: true });
      return;
    }

    backdrop = createBackdrop(application.renderer, requestRender);
    // Pixi lists a group's drawings again whenever one of them changes shape, so what rarely changes is kept apart from what always does.
    const paths = new Container({ label: "paths", isRenderGroup: true, eventMode: "none", children: pathOverlays.map((overlay) => overlay.graphic) });
    const arrows = new Container({ label: "arrows", isRenderGroup: true, children: [...arrowOverlays.map((overlay) => overlay.graphic), equationOverlay.layer] });
    // The field drawing lies under the regions, so a region's tint weakens the lines of equal potential that reach into it.
    view.addChild(shadowLayer.earth, notebook.root, fieldOverlay.graphic, regionLayer, textLayer, paths, bodyLayer, shadowLayer.shadows, opticLayer, opticsLayer.rays, notebook.front, opticsLayer.marks, arrows);
    application.stage.addChild(backdrop.graphic, view);
    application.stage.addChildAt(background, 0);
    syncRenderItems();
    application.stage.eventMode = "static";
    application.stage.on("globalpointermove", (event) => {
      isAltHeld = event.altKey;
      followPointer({ x: event.global.x, y: event.global.y });
      previewDrag(event);
    });
    application.stage.on("pointerdowncapture", (event) => followPointer({ x: event.global.x, y: event.global.y }));
    // Where no body was clicked, a joint can be selected; the other tools are handled in the capture below.
    background.on("pointerdown", (event) => {
      if (event.button !== 0 || !event.isPrimary) {
        return;
      }

      if (pressJoint(event)) {
        return;
      }

      const { activeTool } = labStore.getState();

      // A double-click on empty paper goes back to the whole scene.
      if (activeTool.kind === "select" && isDoublePress(null, event)) {
        travelToScene();
        return;
      }

      // Empty canvas under Select starts a selection rectangle; Shift, Ctrl or Cmd keeps the current selection.
      if (labStore.getState().activeTool.kind === "select") {
        const point = { x: event.global.x, y: event.global.y };
        marquee = { pointerId: event.pointerId, startPixels: point, currentPixels: point, base: event.shiftKey || event.ctrlKey || event.metaKey ? labStore.getState().selectedEntityIds : [] };
      }
    });
    application.stage.on("pointerdowncapture", (event) => {
      isAltHeld = event.altKey;
      const activeTool = labStore.getState().activeTool;

      if (!event.isPrimary) {
        return;
      }
      host.focus({ preventScroll: true });
      if (panState !== null) {
        event.stopImmediatePropagation();
        return;
      }
      if (event.button === 1 || (event.button === 0 && activeTool.kind === "pan")) {
        cancelActiveDrag();
        cameraMotion.stop();
        const editorState = labStore.getState();
        panState = {
          pointerId: event.pointerId,
          // Held-button flags use 4 for middle and 1 for left.
          buttonMask: event.button === 1 ? 4 : 1,
          startPixels: { x: event.global.x, y: event.global.y },
          cameraCenterWorldMeters: { ...editorState.cameraCenterWorldMeters },
          pixelsPerMeter: editorState.pixelsPerMeter,
        };
        host.style.setProperty("--hold-cursor", canvasCursor("panning"));
        host.classList.add("is-panning");
        background.cursor = canvasCursor("panning");
        requestRender();
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }

      // The ruler's placing clicks and its dimensions come before anything under them.
      if (event.button === 0 && measureOverlay.pointerDown(event.global, event.pointerId, getViewport(), event.shiftKey)) {
        event.stopImmediatePropagation();
        return;
      }

      // A joint under the Delete tool goes before the body beneath it.
      if (event.button === 0 && activeTool.kind === "delete") {
        const jointId = jointAt(event.global, getViewport());

        if (jointId !== undefined) {
          onDeleteRequested([jointId]);
          event.stopImmediatePropagation();
        }
        return;
      }

      if (event.button !== 0 || activeTool.kind !== "place") {
        return;
      }

      placeAtPointer(event);

      // Prevent the object underneath from being selected instead.
      event.stopImmediatePropagation();
    });
    application.stage.on("globalpointermove", (event) => {
      if (marquee !== null && marquee.pointerId === event.pointerId) {
        if ((event.buttons & 1) === 0) {
          marquee = null;
        } else {
          marquee.currentPixels = { x: event.global.x, y: event.global.y };
        }

        requestRender();
      }

      measureOverlay.pointerMove(event.global, event.pointerId, event.buttons, getViewport(), event.shiftKey);

      if (labStore.getState().activeTool.kind === "place") {
        previewPointerPixels = { x: event.global.x, y: event.global.y };
        requestRender();
      }

      if (panState === null || panState.pointerId !== event.pointerId) {
        return;
      }
      if ((event.buttons & panState.buttonMask) === 0) {
        stopPan();
        return;
      }

      const { startPixels, cameraCenterWorldMeters, pixelsPerMeter } = panState;
      const dx = event.global.x - startPixels.x;
      const dy = event.global.y - startPixels.y;
      labStore.getState().setCamera({
        x: cameraCenterWorldMeters.x - dx / pixelsPerMeter,
        y: cameraCenterWorldMeters.y + dy / pixelsPerMeter,
      }, pixelsPerMeter);
    });

    // Letting go of what was dragged out of the library is the click that places it.
    application.stage.on("pointerup", (event) => {
      if (labStore.getState().carriesFromLibrary) {
        placeAtPointer(event);
      }
    });
    application.stage.on("pointerup", finishMarquee);
    application.stage.on("pointerupoutside", finishMarquee);
    application.stage.on("pointercancel", () => {
      marquee = null;
      requestRender();
    });
    application.stage.on("pointerup", finishPan);
    application.stage.on("pointerupoutside", finishPan);
    application.stage.on("pointercancel", finishPan);
    application.stage.on("pointerup", finishGripDrag);
    application.stage.on("pointerupoutside", finishGripDrag);
    application.stage.on("pointercancel", cancelGripDrag);
    application.stage.on("pointerup", finishTrackHandleDrag);
    application.stage.on("pointerupoutside", finishTrackHandleDrag);
    application.stage.on("pointercancel", cancelTrackHandleDrag);
    for (const type of ["pointerup", "pointerupoutside", "pointercancel"] as const) {
      application.stage.on(type, (event) => {
        measureOverlay.pointerUp(event.pointerId);
      });
    }
    // This host is dedicated to Pixi, so replacing its children enforces
    // one-canvas ownership even across development remounts.
    host.replaceChildren(application.canvas);
    resizeObserver.observe(host);
    // A letter typed later may need a font that is still to be loaded.
    document.fonts.addEventListener("loadingdone", requestRender);
    host.addEventListener("wheel", handleWheel, { passive: false });
    host.addEventListener("mousedown", preventMiddleMouseDefault);
    host.addEventListener("auxclick", preventMiddleMouseDefault);
    host.addEventListener("keydown", handleCanvasKey);
    host.addEventListener("pointerleave", hidePlacementPreview);
    host.addEventListener("pointerleave", forgetPointer);
    host.addEventListener("pointerleave", measureOverlay.pointerLeave);
    host.addEventListener("contextmenu", handleContextMenu);
    window.addEventListener("blur", cancelInteractions);
    window.addEventListener("keydown", handleAlt);
    window.addEventListener("keyup", handleAlt);
    unsubscribeFromStore = labStore.subscribe((state, previousState) => {
      if (state.cameraRequest !== previousState.cameraRequest && state.cameraRequest !== null) {
        stopPan();
        cancelActiveDrag();
        moveCamera(state.cameraRequest);
        return;
      }
      // Any other camera change is the learner's, and takes over.
      if (!movingCamera && (state.cameraCenterWorldMeters !== previousState.cameraCenterWorldMeters || state.pixelsPerMeter !== previousState.pixelsPerMeter)) {
        cameraMotion.stop();

        if (state.cameraCenterWorldMeters !== previousState.cameraCenterWorldMeters) {
          follow(null);
        }
      }
      if (state.followedId === null && followed !== null) {
        follow(null);
      }
      if (state.activeTool !== previousState.activeTool) {
        stopPan();
        cancelActiveDrag();
        measureOverlay.cancel();
        arriveFor(state.activeTool);
      }
      if (state.selectedEntityId !== null && state.selectedEntityId !== previousState.selectedEntityId && state.measure.selectedId !== null) {
        state.setMeasure({ ...state.measure, selectedId: null });
      }
      if (state.selectedEntityId !== previousState.selectedEntityId) {
        raiseSelected();
      }
      if (marquee !== null && state.activeTool !== previousState.activeTool) {
        marquee = null;
      }
      if ((dragState !== null && state.selectedEntityId !== dragState.entityId) || (gripDrag !== null && state.selectedEntityId !== gripDrag.start.id) || (pullState !== null && state.selectedEntityId !== pullState.entityId)) {
        cancelActiveDrag();
      }

      if (
        state.cameraCenterWorldMeters !==
        previousState.cameraCenterWorldMeters ||
        state.pixelsPerMeter !== previousState.pixelsPerMeter ||
        state.pendingCameraView !== previousState.pendingCameraView ||
        state.selectedEntityIds !== previousState.selectedEntityIds ||
        state.activeTool !== previousState.activeTool ||
        state.overlayVisibility !== previousState.overlayVisibility ||
        state.editedTextId !== previousState.editedTextId ||
        state.challengeOverlay !== previousState.challengeOverlay ||
        state.grid !== previousState.grid ||
        state.measure !== previousState.measure ||
        state.openSection !== previousState.openSection ||
        state.heldSnapshot !== previousState.heldSnapshot ||
        state.inspectedContact !== previousState.inspectedContact
      ) {
        // The new tool's cursor must show immediately.
        if (state.activeTool !== previousState.activeTool) {
          drawFrame();
        } else {
          requestRender();
        }
      }
    });
    updateSnapshot(currentSnapshot);
    measureHost();
    drawFrame();
  };

  void initialize().catch((error: unknown) => {
    if (!disposed) {
      console.error("Failed to initialize the Pixi canvas.", error);
      dispose();
    }
  });

  function dispose(): void {
    if (disposed) {
      return;
    }

    follow(null);

    disposed = true;

    if (renderFrame !== null) {
      cancelAnimationFrame(renderFrame);
      renderFrame = null;
    }

    resizeObserver.disconnect();
    document.fonts.removeEventListener("loadingdone", requestRender);
    host.removeEventListener("wheel", handleWheel);
    host.removeEventListener("mousedown", preventMiddleMouseDefault);
    host.removeEventListener("auxclick", preventMiddleMouseDefault);
    host.removeEventListener("keydown", handleCanvasKey);
    host.removeEventListener("pointerleave", hidePlacementPreview);
    host.removeEventListener("pointerleave", forgetPointer);
    host.removeEventListener("pointerleave", measureOverlay.pointerLeave);
    host.removeEventListener("contextmenu", handleContextMenu);
    window.removeEventListener("blur", cancelInteractions);
    window.removeEventListener("keydown", handleAlt);
    window.removeEventListener("keyup", handleAlt);
    stopPan();
    dragState = null;
    marquee = null;
    pullState = null;
    unsubscribeFromStore?.();
    trailLayer.destroy();
    backdrop?.destroy();
    jointDrawings.forEach(({ view }) => view.destroy());
    previewView.forEach((view) => view.destroy());
    jointArt.destroy();
    opticsLayer.destroy();
    if (initialized) {
      application.destroy({ removeView: true }, { children: true });
    } else {
      // These graphics are not stage children yet, so release them directly.
      for (const overlay of overlays) {
        overlay.graphic.destroy(ITEM_DESTROY_OPTIONS);
      }

      background.destroy();
      bodyLayer.destroy();
      opticLayer.destroy({ children: true, context: true });
      textLayer.destroy();
    regionLayer.destroy();
      shadowLayer.destroy();
      notebook.root.destroy({ children: true });
      notebook.front.destroy({ children: true });
      view.destroy();
    }
  }

  return {
    updateSnapshot,
    updateBetween,
    updateRunEvents,
    branchTrails,
    updateScene,
    updateWorld,
    dispose,
  };
}
