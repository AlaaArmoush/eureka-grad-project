// Decides where the camera should go: the view an object is added in, the view that shows one object, and where the grid counts
// from. It only works out poses from the scene; camera-motion.ts moves there and the renderer draws.
import type { FieldRegion, SceneDefinition, StaticCircleBody, Vector2 } from "@eureka/contracts";
import { isOpticKind } from "./optic-objects.js";
import { findBodyAt } from "./authoring.js";
import type { CameraPose } from "./camera-motion.js";
import { SATELLITE_SPAN } from "./field-art.js";
import { sizeOfFixed, type ViewFrame } from "./sizes.js";
import type { ViewportTransform } from "./coordinates.js";
import { isParticle, isPlanet, isSatellite, sceneObjects, SIZELESS_RADIUS_METERS, type EditorObject } from "./field-objects.js";
import { SCENE_ZERO } from "./length-units.js";
import type { LabTool } from "./store.js";
import { trackLengthMeters } from "./tracks.js";

// A grid square asked for by name is drawn this wide.
const SQUARE_PIXELS = 80;
// The wheel and the − and + buttons zoom between these two.
export const LARGEST_SQUARE_METERS = 1e11;
export const SMALLEST_SQUARE_METERS = 1e-16;
const PARTICLE_SQUARE_METERS = 5e-12;
// An object is shown in a view this many times its size.
const VIEW_PER_SIZE = 3.6;
// About as far as a hydrogen atom's electron is from its proton.
const BESIDE_PARTICLE_METERS = 50e-12;
// The free space around a particle put among everyday objects.
const PARTICLE_CLEARANCE_METERS = 0.02;
// A field region this share of the view wide is what a particle is added to, unless it is so many views wide that it is only the background.
const REGION_VIEW_SHARE = 1 / 4;
const REGION_VIEWS = 20;

export type ArrivalKind = "particle" | "region" | "body" | "planet" | "satellite";

// Adding an object keeps the view while it is between the first two widths, and otherwise goes to the third.
const ARRIVAL_WIDTHS: Readonly<Record<ArrivalKind, { readonly from: number; readonly to: number; readonly goesTo: number }>> = {
  // The Atom size of the menu is within it on any canvas.
  particle: { from: 2e-12, to: 400e-12, goesTo: 200e-12 },
  // A region is as large as the view it is added in.
  region: { from: 2e-12, to: Infinity, goesTo: 200e-12 },
  body: { from: 1.2, to: 3000, goesTo: 20 },
  planet: { from: 1.6e7, to: Infinity, goesTo: 4.6e7 },
  // Without a planet to circle, the satellite itself is what there is to see.
  satellite: { from: 6, to: 100, goesTo: 20 },
};

export function squareScale(stepMeters: number): number {
  return SQUARE_PIXELS / stepMeters;
}

export function clampScale(pixelsPerMeter: number): number {
  return Math.max(squareScale(LARGEST_SQUARE_METERS), Math.min(squareScale(SMALLEST_SQUARE_METERS), pixelsPerMeter));
}

function sizeOf({ shape }: EditorObject): number {
  return shape.kind === "circle" ? 2 * shape.radiusMeters : shape.kind === "box" ? Math.max(shape.widthMeters, shape.heightMeters) : trackLengthMeters(shape);
}

// What the armed tool adds and how large it is; null for joints, which join bodies already on screen.
export function arrivalOf(tool: LabTool): { readonly kind: ArrivalKind; readonly sizeMeters: number } | null {
  if (tool.kind !== "place") {
    return null;
  }

  switch (tool.entityKind) {
    case "projectile": return { kind: "body", sizeMeters: 2 * tool.projectileProperties.radiusMeters };
    case "box": return { kind: "body", sizeMeters: Math.max(tool.boxProperties.widthMeters, tool.boxProperties.heightMeters) };
    case "platform": return { kind: "body", sizeMeters: Math.max(tool.platformProperties.widthMeters, tool.platformProperties.heightMeters) };
    case "ramp": return { kind: "body", sizeMeters: tool.rampProperties.widthMeters };
    case "target": return { kind: "body", sizeMeters: 2 * tool.targetProperties.radiusMeters };
    case "track":
    case "pulley": return { kind: "body", sizeMeters: 1 };
    case "charged-ball": return { kind: "body", sizeMeters: 1 };
    case "electric-region":
    case "magnetic-region": return { kind: "region", sizeMeters: 1 };
    case "electron":
    case "proton":
    case "alpha-particle":
    case "ion": return { kind: "particle", sizeMeters: 1 };
    case "planet": return { kind: "planet", sizeMeters: 1 };
    case "satellite": return { kind: "satellite", sizeMeters: 1 };
    default: return tool.entityKind === "text" || isOpticKind(tool.entityKind) ? { kind: "body", sizeMeters: 2 } : null;
  }
}

function onScreen(point: Vector2, halfWidthMeters: number, halfHeightMeters: number, viewport: ViewportTransform): boolean {
  return Math.abs(point.x - viewport.centerWorldMeters.x) * viewport.pixelsPerMeter <= viewport.widthPixels / 2 + halfWidthMeters * viewport.pixelsPerMeter &&
    Math.abs(point.y - viewport.centerWorldMeters.y) * viewport.pixelsPerMeter <= viewport.heightPixels / 2 + halfHeightMeters * viewport.pixelsPerMeter;
}

// Whether positions near a point are fine enough for this grid. Numbers get coarser away from zero: on a planet's ground, a nanometre.
function isFineEnough({ x, y }: Vector2, stepMeters: number): boolean {
  return Number.EPSILON * Math.max(Math.abs(x), Math.abs(y)) < stepMeters / 100;
}

function fillsView({ centerMeters: { x, y }, widthMeters, heightMeters }: FieldRegion, viewport: ViewportTransform): boolean {
  const halfView = viewport.widthPixels / viewport.pixelsPerMeter / 2;
  const shown = Math.min(x + widthMeters / 2, viewport.centerWorldMeters.x + halfView) - Math.max(x - widthMeters / 2, viewport.centerWorldMeters.x - halfView);
  return widthMeters <= REGION_VIEWS * 2 * halfView && shown >= 2 * halfView * REGION_VIEW_SHARE && onScreen({ x, y }, widthMeters / 2, heightMeters / 2, viewport);
}

// Where the first particle goes: the air of the room, or the scene's zero.
function particleSpot(scene: SceneDefinition, room: Vector2 | undefined): Vector2 {
  return clearSpot(scene, room !== undefined && isFineEnough(room, PARTICLE_SQUARE_METERS) ? room : SCENE_ZERO, PARTICLE_CLEARANCE_METERS);
}

// The nearest point to `around` with this much free space on every side, looked for in ever wider rings.
function clearSpot(scene: SceneDefinition, around: Vector2, marginMeters: number): Vector2 {
  const isClear = ({ x, y }: Vector2) => scene.triggers.every(({ pose, shape }) => Math.hypot(x - pose.positionMeters.x, y - pose.positionMeters.y) > shape.radiusMeters + marginMeters) && [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].every(([right = 0, up = 0]) => findBodyAt(scene, { x: x + right * marginMeters, y: y + up * marginMeters }) === undefined);

  if (isClear(around)) {
    return around;
  }

  for (let distance = 2 * marginMeters; distance < 1e9; distance *= 2) {
    // Upwards first, off the ground.
    for (let turn = 0; turn < 8; turn += 1) {
      const angle = Math.PI / 2 + turn * Math.PI / 4;
      const spot = { x: around.x + distance * Math.cos(angle), y: around.y + distance * Math.sin(angle) };

      if (isClear(spot)) {
        return spot;
      }
    }
  }

  return around;
}

// The planet whose ground is nearest to a point.
function nearestPlanet(scene: SceneDefinition, point: Vector2): StaticCircleBody | undefined {
  const height = ({ pose, shape }: StaticCircleBody) => Math.abs(Math.hypot(point.x - pose.positionMeters.x, point.y - pose.positionMeters.y) - shape.radiusMeters);
  return scene.bodies.filter(isPlanet).sort((a, b) => height(a) - height(b))[0];
}

function topOf(planet: StaticCircleBody | undefined): Vector2 | undefined {
  return planet === undefined ? undefined : { x: planet.pose.positionMeters.x, y: planet.pose.positionMeters.y + planet.shape.radiusMeters };
}

// The view to add an object in, or null when the present one suits it. The scene's bodies must stand where they are now;
// `room` is the view of the everyday objects, null when there are none.
export function arrivalView({ kind: added, sizeMeters }: { readonly kind: ArrivalKind; readonly sizeMeters: number }, scene: SceneDefinition, viewport: ViewportTransform, room: ViewFrame | null): CameraPose | null {
  const kind = added === "satellite" && scene.bodies.some(isPlanet) ? "planet" : added;
  const { from, to, goesTo } = ARRIVAL_WIDTHS[kind];
  // A ball of a few millimetres, or of a kilometre, moves the table's widths with it.
  const stretch = kind === "body" && (sizeMeters < 0.05 || sizeMeters > 50) ? sizeMeters : 1;
  const viewWidth = viewport.widthPixels / viewport.pixelsPerMeter;

  const camera = viewport.centerWorldMeters;

  const isSuited = viewWidth >= from * stretch && viewWidth <= to * stretch;
  const pixelsPerMeter = viewport.widthPixels / (goesTo * stretch);

  if (kind === "particle") {
    return (scene.regions ?? []).some((region) => fillsView(region, viewport)) ? null : particleView(scene, viewport, isSuited, pixelsPerMeter, room);
  }

  if (kind === "region") {
    return isSuited && isFineEnough(camera, viewWidth / 40) ? null : { center: particleSpot(scene, room?.center), pixelsPerMeter };
  }

  if (isSuited) {
    return null;
  }

  const planet = nearestPlanet(scene, camera);
  const top = topOf(planet);

  if (kind === "planet") {
    // On the planet there is, or beside the scene's zero, where the grid is finest and small things go.
    return { center: planet === undefined ? { x: goesTo / 4, y: 0 } : planet.pose.positionMeters, pixelsPerMeter };
  }

  // From a wide view onto the planet; from a narrow one, or without a planet, to the room.
  if (top !== undefined && (room === null || viewWidth > to * stretch)) {
    // The ground sits low in the view.
    return { center: { x: top.x, y: top.y + 0.35 * viewport.heightPixels / pixelsPerMeter }, pixelsPerMeter };
  }

  const isRoomSuited = room !== null && room.widthMeters >= from * stretch && room.widthMeters <= to * stretch;
  return { center: room?.center ?? SCENE_ZERO, pixelsPerMeter: isRoomSuited ? viewport.widthPixels / room.widthMeters : pixelsPerMeter };
}

// A particle joins the particles and the atom-sized regions there are: it stays where one of them is in view, and otherwise goes to the nearest.
function particleView(scene: SceneDefinition, viewport: ViewportTransform, isSuited: boolean, pixelsPerMeter: number, room: ViewFrame | null): CameraPose | null {
  const camera = viewport.centerWorldMeters;
  const company = sceneObjects(scene).filter((object) => sizeOfFixed(object) === "atom" && isFineEnough(object.pose.positionMeters, PARTICLE_SQUARE_METERS));
  const away = ({ pose: { positionMeters } }: EditorObject) => Math.hypot(positionMeters.x - camera.x, positionMeters.y - camera.y);
  const nearest = [...company].sort((a, b) => away(a) - away(b))[0];

  // A ball may have rolled over the spot.
  if (isSuited && isFineEnough(camera, PARTICLE_SQUARE_METERS) && findBodyAt(scene, camera) === undefined && (nearest === undefined || onScreen(nearest.pose.positionMeters, 0, 0, viewport))) {
    return null;
  }

  if (nearest === undefined) {
    return { center: particleSpot(scene, room?.center), pixelsPerMeter };
  }

  if (nearest.kind === "region") {
    const { widthMeters, heightMeters } = nearest.shape;
    return { center: nearest.pose.positionMeters, pixelsPerMeter: 0.7 * Math.min(viewport.widthPixels / widthMeters, viewport.heightPixels / heightMeters) };
  }

  let center = nearest.pose.positionMeters;

  do {
    center = { x: center.x + BESIDE_PARTICLE_METERS, y: center.y };
  } while (company.some(({ pose: { positionMeters } }) => Math.hypot(positionMeters.x - center.x, positionMeters.y - center.y) < BESIDE_PARTICLE_METERS / 2));

  return { center, pixelsPerMeter };
}

// The view a size from the menu goes to when it does not show the whole scene: around the selected object when it is on screen and fits, otherwise in a clear spot near here, or in the room when positions here are too coarse for it.
export function squareView(stepMeters: number, selectedId: string | null, scene: SceneDefinition, viewport: ViewportTransform, room: ViewFrame | null): CameraPose {
  const pixelsPerMeter = squareScale(stepMeters);
  const selected = sceneObjects(scene).find((entity) => entity.id === selectedId);

  if (selected !== undefined && onScreen(selected.pose.positionMeters, 0, 0, viewport) && sizeOf(selected) * pixelsPerMeter <= viewport.widthPixels) {
    return { center: selected.pose.positionMeters, pixelsPerMeter };
  }

  if (!isFineEnough(viewport.centerWorldMeters, stepMeters)) {
    return { center: particleSpot(scene, room?.center), pixelsPerMeter };
  }

  const inward = pixelsPerMeter > viewport.pixelsPerMeter;
  return { center: inward ? clearSpot(scene, viewport.centerWorldMeters, viewport.widthPixels / 2 / pixelsPerMeter) : viewport.centerWorldMeters, pixelsPerMeter };
}

// The view double-clicking an object goes to. A particle comes to 5 pm squares, and from there to its true size when it has one.
export function objectView(entity: EditorObject, position: Vector2, viewport: ViewportTransform): CameraPose {
  const particleScale = squareScale(PARTICLE_SQUARE_METERS);
  const size = sizeOf(entity);

  if (isParticle(entity) && (viewport.pixelsPerMeter < particleScale * 0.99 || size <= 2 * SIZELESS_RADIUS_METERS)) {
    return { center: position, pixelsPerMeter: Math.max(particleScale, viewport.pixelsPerMeter) };
  }

  return spanView(position, isSatellite(entity) ? 0.55 * SATELLITE_SPAN * size : size, viewport);
}

// Centres something of this size. A closer view stays as close, unless the thing is larger than the canvas.
export function spanView(center: Vector2, sizeMeters: number, viewport: ViewportTransform): CameraPose {
  const scale = Math.min(viewport.widthPixels / (VIEW_PER_SIZE * sizeMeters), 0.6 * viewport.heightPixels / sizeMeters);
  const fits = sizeMeters * viewport.pixelsPerMeter <= Math.max(viewport.widthPixels, viewport.heightPixels);
  return { center, pixelsPerMeter: fits ? Math.max(scale, viewport.pixelsPerMeter) : scale };
}

// The scene's own zero counts while it is this many squares away, or in a metre view this many metres.
const FAR_SQUARES = 50;
const FAR_METERS = 10_000;
// A zero brought along is kept this many squares away.
const KEPT_SQUARES = 100;

// Where the grid counts from: the scene's zero, or somewhere small and far away a point nearby: a planet's ground, the nearest
// object, or a corner of the grid.
export function gridZeroMeters(current: Vector2, center: Vector2, stepMeters: number, currentScene: () => SceneDefinition): Vector2 {
  const distance = Math.hypot(center.x, center.y);

  if (distance <= FAR_SQUARES * stepMeters || (stepMeters >= 0.05 && distance <= FAR_METERS)) {
    return SCENE_ZERO;
  }

  const near = (point: Vector2 | undefined): point is Vector2 => point !== undefined && Math.hypot(point.x - center.x, point.y - center.y) <= KEPT_SQUARES * stepMeters;

  if (current !== SCENE_ZERO && near(current)) {
    return current;
  }

  const scene = currentScene();
  const top = topOf(nearestPlanet(scene, center));

  if (near(top)) {
    return top;
  }

  const bodies = scene.bodies.map((body) => body.pose.positionMeters).filter(near);
  const nearest = bodies.sort((a, b) => Math.hypot(a.x - center.x, a.y - center.y) - Math.hypot(b.x - center.x, b.y - center.y))[0];
  return nearest === undefined ? { x: Math.round(center.x / stepMeters) * stepMeters, y: Math.round(center.y / stepMeters) * stepMeters } : { ...nearest };
}
