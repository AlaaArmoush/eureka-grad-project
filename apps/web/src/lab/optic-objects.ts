// Optical elements as the editor sees them: what a new one starts with, how large it counts as, and the edits only they have.
// Everything here turns one scene into another; the controller sends the difference to the engine.
import type { GlassElement, LightElement, OpticalElement, SceneDefinition, SceneText, SnapshotBody, Vector2 } from "@eureka/contracts";
import { traceOptics, validateScene } from "@eureka/engine";
import { LIGHT_SIZE_METERS } from "./art/optics.js";

export const OPTIC_KINDS = ["laser", "light-beam", "point-lamp", "flat-mirror", "curved-mirror", "lens", "glass-block", "prism", "sensor"] as const;
export type OpticKind = (typeof OPTIC_KINDS)[number];

export const OPTIC_NAMES: Readonly<Record<OpticKind, string>> = { laser: "Laser", "light-beam": "Parallel beam", "point-lamp": "Point lamp", "flat-mirror": "Flat mirror", "curved-mirror": "Curved mirror", lens: "Thin lens", "glass-block": "Glass block", prism: "Prism", sensor: "Sensor" };

export const isOpticKind = (text: string): text is OpticKind => (OPTIC_KINDS as readonly string[]).includes(text);

export function opticKind(element: OpticalElement): OpticKind {
  switch (element.kind) {
    case "light": return element.spreadRadians > 0 ? "point-lamp" : element.beamWidthMeters > 0 ? "light-beam" : "laser";
    case "mirror": return element.radiusMeters === undefined ? "flat-mirror" : "curved-mirror";
    case "glass": return element.shape.kind === "block" ? "glass-block" : "prism";
    case "lens": return "lens";
    case "sensor": return "sensor";
  }
}

// Cauchy's B of crown glass and of dense flint, in m².
export const COLOR_SPREADS = { ordinary: 4.2e-15, strong: 1.34e-14 } as const;

// The centred box that holds an element at angle 0.
function boxOf(element: OpticalElement): { readonly widthMeters: number; readonly heightMeters: number } {
  switch (element.kind) {
    case "light": {
      // The device lies behind the light's start, which is the middle of the box.
      const { sizeMeters = LIGHT_SIZE_METERS, beamWidthMeters } = element;
      return { widthMeters: 2 * sizeMeters, heightMeters: Math.max(0.4 * sizeMeters, beamWidthMeters) };
    }
    case "lens": return { widthMeters: 0, heightMeters: element.heightMeters };
    case "sensor": return { widthMeters: 0, heightMeters: element.lengthMeters };
    case "mirror": {
      const { lengthMeters, radiusMeters } = element;
      const depth = radiusMeters === undefined ? 0 : radiusMeters - Math.sqrt(Math.max(0, radiusMeters ** 2 - (lengthMeters / 2) ** 2));
      return { widthMeters: 2 * depth, heightMeters: lengthMeters };
    }
    case "glass": {
      const { shape } = element;
      // A prism's apex stands two thirds of its height above the centre.
      return shape.kind === "block" ? shape : { widthMeters: 2 * shape.sideMeters * Math.sin(shape.apexRadians / 2), heightMeters: 4 / 3 * shape.sideMeters * Math.cos(shape.apexRadians / 2) };
    }
  }
}

// An element with the shape and pose every other object has, so selecting, moving and drawing treat it alike.
export interface OpticObject {
  readonly kind: "optic";
  readonly id: string;
  readonly shape: { readonly kind: "box"; readonly widthMeters: number; readonly heightMeters: number };
  readonly pose: { readonly positionMeters: Vector2; readonly angleRadians: number };
  readonly element: OpticalElement;
}

export function opticObject(element: OpticalElement): OpticObject {
  const { widthMeters, heightMeters } = boxOf(element);
  return { kind: "optic", id: element.id, shape: { kind: "box", widthMeters, heightMeters }, pose: { positionMeters: element.centerMeters, angleRadians: element.angleRadians }, element };
}

// Angles are kept in (−π, π].
export const wrapAngle = (radians: number): number => radians - 2 * Math.PI * Math.ceil((radians - Math.PI) / (2 * Math.PI));

function newElement(kind: OpticKind, id: string, centerMeters: Vector2): OpticalElement {
  const at = { id, centerMeters: { ...centerMeters }, angleRadians: 0 };
  // Mirrors face left, towards light that comes along +x.
  const facing = { ...at, angleRadians: Math.PI };

  switch (kind) {
    case "laser": return { ...at, kind: "light", rayCount: 1, beamWidthMeters: 0, spreadRadians: 0 };
    case "light-beam": return { ...at, kind: "light", rayCount: 7, beamWidthMeters: 1, spreadRadians: 0 };
    case "point-lamp": return { ...at, kind: "light", rayCount: 13, beamWidthMeters: 0, spreadRadians: Math.PI / 3 };
    case "flat-mirror": return { ...facing, kind: "mirror", lengthMeters: 2 };
    case "curved-mirror": return { ...facing, kind: "mirror", lengthMeters: 2, radiusMeters: 5 };
    case "lens": return { ...at, kind: "lens", heightMeters: 2, focalLengthMeters: 2 };
    case "glass-block": return { ...at, kind: "glass", shape: { kind: "block", widthMeters: 2, heightMeters: 1 }, refractiveIndex: 1.5, dispersionMetersSquared: COLOR_SPREADS.ordinary };
    case "prism": return { ...at, kind: "glass", shape: { kind: "prism", sideMeters: 2, apexRadians: Math.PI / 3 }, refractiveIndex: 1.5, dispersionMetersSquared: COLOR_SPREADS.strong };
    case "sensor": return { ...at, kind: "sensor", lengthMeters: 1 };
  }
}

export function addOptic(scene: SceneDefinition, kind: OpticKind, id: string, centerMeters: Vector2): SceneDefinition {
  return fitOptics(scene, { ...scene, optics: [...(scene.optics ?? []), newElement(kind, id, centerMeters)] });
}

export function editOpticInScene(scene: SceneDefinition, element: OpticalElement): SceneDefinition {
  return { ...scene, revision: scene.revision + 1, optics: (scene.optics ?? []).map((old) => old.id === element.id ? element : old) };
}

export function setMirroredInScene(scene: SceneDefinition, bodyId: string, mirrored: boolean): SceneDefinition {
  return {
    ...scene,
    revision: scene.revision + 1,
    bodies: scene.bodies.map((body) => {
      if (body.id !== bodyId) {
        return body;
      }

      const next: typeof body & { mirrored?: true } = { ...body, mirrored: true };

      if (!mirrored) {
        delete next.mirrored;
      }

      return next;
    }),
  };
}

interface Change<T> {
  readonly id: string;
  readonly from?: T | undefined;
  readonly to?: T | undefined;
}

// What an edit of light or text alone changed, for Undo during a run: each element, text and mirror surface before and after it.
export interface LightStep {
  readonly optics: readonly Change<OpticalElement>[];
  readonly texts: readonly Change<SceneText>[];
  readonly mirrors: readonly { readonly id: string; readonly from: boolean; readonly to: boolean }[];
}

const isMirrored = (body: SceneDefinition["bodies"][number] | undefined): boolean => body !== undefined && "mirrored" in body && body.mirrored === true;

function changesOf<T extends { readonly id: string }>(before: readonly T[] = [], after: readonly T[] = []): Change<T>[] {
  const old = new Map(before.map((item) => [item.id, item]));
  const next = new Map(after.map((item) => [item.id, item]));
  return [...new Set([...old.keys(), ...next.keys()])].flatMap((id) => JSON.stringify(old.get(id)) === JSON.stringify(next.get(id)) ? [] : [{ id, from: old.get(id), to: next.get(id) }]);
}

// The list with the changes taken back or made again; the same list when none of them is left to change.
function stepList<T extends { readonly id: string }>(list: readonly T[], changes: readonly Change<T>[], to: "from" | "to"): readonly T[] {
  return changes.reduce((items, change) => {
    const present = items.find(({ id }) => id === change.id);
    const wanted = change[to];

    // Something else has removed it, or brought it back, since.
    if ((present === undefined) !== (change[to === "from" ? "to" : "from"] === undefined) || JSON.stringify(present) === JSON.stringify(wanted)) {
      return items;
    }

    return wanted === undefined ? items.filter(({ id }) => id !== change.id) : present === undefined ? [...items, wanted] : items.map((item) => item.id === change.id ? wanted : item);
  }, list);
}

// Null when the edit changed neither, or changed something else as well.
export function lightStep(before: SceneDefinition, after: SceneDefinition): LightStep | null {
  const rest = (scene: SceneDefinition) => JSON.stringify(scene, (key, value: unknown) => key === "optics" || key === "texts" || key === "mirrored" || key === "revision" ? undefined : value);

  if (rest(before) !== rest(after)) {
    return null;
  }

  const optics = changesOf(before.optics, after.optics);
  const texts = changesOf(before.texts, after.texts);
  const mirrors = after.bodies.flatMap((body) => {
    const from = isMirrored(before.bodies.find(({ id }) => id === body.id));
    return from === isMirrored(body) ? [] : [{ id: body.id, from, to: !from }];
  });

  return optics.length + texts.length + mirrors.length === 0 ? null : { optics, texts, mirrors };
}

// The scene with a step taken back ("from") or made again ("to"), or null when nothing it changed is left to change.
export function stepLight(scene: SceneDefinition, step: LightStep, to: "from" | "to"): SceneDefinition | null {
  const { optics = [], texts = [] } = scene;
  const nextOptics = stepList(optics, step.optics, to);
  const nextTexts = stepList(texts, step.texts, to);
  let next = nextOptics === optics && nextTexts === texts ? scene : { ...scene, revision: scene.revision + 1, ...(nextOptics === optics ? {} : { optics: nextOptics }), ...(nextTexts === texts ? {} : { texts: nextTexts }) };

  for (const change of step.mirrors) {
    const body = next.bodies.find(({ id }) => id === change.id);

    if (body !== undefined && isMirrored(body) !== change[to]) {
      next = setMirroredInScene(next, change.id, change[to]);
    }
  }

  return next === scene ? null : next;
}

// The engine's own check, with nothing but the glass in the scene.
function glassFits(scene: SceneDefinition, glass: readonly GlassElement[]): boolean {
  return validateScene({ ...scene, bodies: [], triggers: [], joints: [], regions: [], sinusoidalForces: [], optics: glass }).ok;
}

// Part of the way from one glass piece to the same one moved, turned or resized.
function between(from: GlassElement, to: GlassElement, share: number): GlassElement {
  const mix = (a: number, b: number) => share === 1 ? b : a + share * (b - a);
  const shape = to.shape.kind === "block" && from.shape.kind === "block"
    ? { kind: "block" as const, widthMeters: mix(from.shape.widthMeters, to.shape.widthMeters), heightMeters: mix(from.shape.heightMeters, to.shape.heightMeters) }
    : to.shape.kind === "prism" && from.shape.kind === "prism" ? { kind: "prism" as const, sideMeters: mix(from.shape.sideMeters, to.shape.sideMeters), apexRadians: mix(from.shape.apexRadians, to.shape.apexRadians) } : to.shape;
  return {
    ...to,
    centerMeters: { x: mix(from.centerMeters.x, to.centerMeters.x), y: mix(from.centerMeters.y, to.centerMeters.y) },
    angleRadians: share === 1 ? to.angleRadians : from.angleRadians + share * wrapAngle(to.angleRadians - from.angleRadians),
    shape,
  };
}

// The largest share of the way that still fits.
function lastFit(fits: (share: number) => boolean): number {
  let [low, high] = [0, 1];

  for (let step = 0; step < 24; step += 1) {
    const middle = (low + high) / 2;

    if (fits(middle)) {
      low = middle;
    } else {
      high = middle;
    }
  }

  return low;
}

const reachOf = (element: GlassElement): number => Math.hypot(boxOf(element).widthMeters, boxOf(element).heightMeters);

// Glass pieces may touch but not overlap: what was moved, turned or resized into another stops at the last place that fits, and
// what was added into one comes to rest beside it.
export function fitOptics(before: SceneDefinition, after: SceneDefinition): SceneDefinition {
  const glass = (after.optics ?? []).filter((element) => element.kind === "glass");
  const earlier = new Map((before.optics ?? []).flatMap((element) => element.kind === "glass" ? [[element.id, element]] : []));
  const changed = new Set(glass.filter((element) => JSON.stringify(earlier.get(element.id)) !== JSON.stringify(element)).map(({ id }) => id));

  if (changed.size === 0 || glassFits(after, glass)) {
    return after;
  }

  const known = glass.filter((element) => !changed.has(element.id) || earlier.has(element.id));
  const at = (share: number) => known.map((element) => {
    const from = changed.has(element.id) ? earlier.get(element.id) : undefined;
    return from === undefined ? element : between(from, element, share);
  });
  const placed = glassFits(after, at(1)) ? at(1) : at(lastFit((share) => glassFits(after, at(share))));

  for (const element of glass.filter((candidate) => !known.includes(candidate))) {
    const { x, y } = element.centerMeters;
    const nearest = [...placed].sort((a, b) => Math.hypot(a.centerMeters.x - x, a.centerMeters.y - y) - Math.hypot(b.centerMeters.x - x, b.centerMeters.y - y))[0];
    const [dx, dy] = nearest === undefined ? [1, 0] : [x - nearest.centerMeters.x, y - nearest.centerMeters.y];
    const length = Math.hypot(dx, dy);
    const [ux, uy] = length === 0 ? [1, 0] : [dx / length, dy / length];
    const moved = (meters: number): GlassElement => ({ ...element, centerMeters: { x: x + ux * meters, y: y + uy * meters } });
    let far = reachOf(element);

    while (!glassFits(after, [...placed, moved(far)])) {
      far *= 2;
    }

    placed.push(moved(far * (1 - lastFit((share) => glassFits(after, [...placed, moved(far * (1 - share))])))));
  }

  const fitted = new Map(placed.map((element) => [element.id, element]));
  return { ...after, optics: (after.optics ?? []).map((element) => fitted.get(element.id) ?? element) };
}

// The scene and bodies as they are drawn now, which light is traced against.
export function drawnOptics(scene: SceneDefinition, poseOf: (id: string) => { readonly positionMeters: Vector2; readonly angleRadians: number } | undefined): { readonly scene: SceneDefinition; readonly bodies: readonly SnapshotBody[] } {
  const still = { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 };
  return {
    scene: { ...scene, optics: (scene.optics ?? []).map((element) => {
      const pose = poseOf(element.id);
      return pose === undefined ? element : { ...element, centerMeters: pose.positionMeters, angleRadians: pose.angleRadians };
    }) },
    bodies: scene.bodies.map((body) => ({ id: body.id, pose: poseOf(body.id) ?? body.pose, velocity: still })),
  };
}

// Rays that stand for a lamp's or beam's light when a sensor measures it, far more than are drawn.
const MEASURED_RAYS = 201;
// And for the colours of a white laser, evenly from 700 to 400 nm.
const MEASURED_COLORS = 101;

// The light on each sensor, where 1 is all the light of one lamp. Each lamp is followed by itself, so all have the whole trace's limit.
export function sensorLight(scene: SceneDefinition, bodies: readonly SnapshotBody[]): ReadonlyMap<string, number> {
  const optics = scene.optics ?? [];
  const light = new Map(optics.flatMap(({ id, kind }) => kind === "sensor" ? [[id, 0]] : []));

  for (const lamp of light.size === 0 ? [] : optics) {
    if (lamp.kind === "light" && lamp.off !== true) {
      const shone: LightElement[] = lamp.rayCount > 1 ? [{ ...lamp, rayCount: MEASURED_RAYS }]
        : lamp.wavelengthMeters === "white" ? Array.from({ length: MEASURED_COLORS }, (_, index) => ({ ...lamp, wavelengthMeters: (700 - 300 * index / (MEASURED_COLORS - 1)) * 1e-9 })) : [lamp];
      const alone = optics.flatMap((element): OpticalElement[] => element.kind !== "light" ? [element] : element === lamp ? shone : []);
      traceOptics({ ...scene, optics: alone }, bodies).sensors.forEach(({ sensorId, power }) => light.set(sensorId, (light.get(sensorId) ?? 0) + power / (lamp.rayCount === 1 ? shone.length : 1)));
    }
  }

  return light;
}

// The light without a target to wait for.
export function alwaysOn(light: LightElement): LightElement {
  const copy: LightElement & { turnsOnAt?: string } = { ...light };
  delete copy.turnsOnAt;
  return copy;
}

const litLists = new WeakMap<readonly OpticalElement[], { readonly waiting: string; readonly list: readonly OpticalElement[] }>();

// The scene as its light stands: a light that waits for a target is off until a body has entered it, and an ordinary light after.
// The same list comes back while the same lights wait, so light is not followed again for nothing.
export function litScene(scene: SceneDefinition, entered: ReadonlySet<string>): SceneDefinition {
  const { optics } = scene;

  if (optics?.some((element) => element.kind === "light" && element.turnsOnAt !== undefined) !== true) {
    return scene;
  }

  const waiting = JSON.stringify(optics.flatMap((element) => element.kind === "light" && element.turnsOnAt !== undefined && !entered.has(element.turnsOnAt) ? [element.id] : []));
  let lit = litLists.get(optics);

  if (lit?.waiting !== waiting) {
    lit = { waiting, list: optics.map((element) => {
      if (element.kind !== "light" || element.turnsOnAt === undefined) {
        return element;
      }

      return entered.has(element.turnsOnAt) ? alwaysOn(element) : { ...alwaysOn(element), off: true };
    }) };
    litLists.set(optics, lit);
  }

  return { ...scene, optics: lit.list };
}

// A light cannot wait for a target that is gone.
export function withoutLostTargets(scene: SceneDefinition): SceneDefinition {
  const isLost = (element: OpticalElement) => element.kind === "light" && element.turnsOnAt !== undefined && !scene.triggers.some(({ id }) => id === element.turnsOnAt);

  if (scene.optics?.some(isLost) !== true) {
    return scene;
  }

  return { ...scene, optics: scene.optics.map((element) => element.kind === "light" && isLost(element) ? alwaysOn(element) : element) };
}
