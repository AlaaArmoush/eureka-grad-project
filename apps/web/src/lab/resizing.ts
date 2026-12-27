// What the grips of a selected object stand on, and what a drag of one makes of that object. The renderer draws the grips and hands
// over the pointer's place; from here comes the object in its new size or at its new angle, which authoring.ts puts into the scene.
// Pure geometry of one object, in metres and with y up: it knows nothing of the screen or of what is around it.
import type { Body, OpticalElement, StaticBoxBody, Vector2 } from "@eureka/contracts";
import { LIGHT_SIZE_METERS, lightLook } from "./art/optics.js";
import { isFixedBall, isParticle, isPlanet, isPoint, regionObject, type EditorObject } from "./field-objects.js";
import { opticObject, wrapAngle } from "./optic-objects.js";
import { textObject } from "./text-objects.js";

// Which side or corner a grip stands on, along the object's own axes.
export interface Grip {
  readonly x: -1 | 0 | 1;
  readonly y: -1 | 0 | 1;
}

export const CORNERS: readonly Grip[] = [{ x: -1, y: 1 }, { x: 1, y: 1 }, { x: 1, y: -1 }, { x: -1, y: -1 }];
const SIDES: readonly Grip[] = [{ x: 0, y: 1 }, { x: 1, y: 0 }, { x: 0, y: -1 }, { x: -1, y: 0 }];
const ENDS: readonly Grip[] = [{ x: 0, y: 1 }, { x: 0, y: -1 }];
const BACK: Grip = { x: -1, y: 0 };
const PRISM_CORNERS: readonly Grip[] = [{ x: 0, y: 1 }, { x: 1, y: -1 }, { x: -1, y: -1 }];

// How far behind its light a device ends, and how far a beam's housing stands out beside the beam, for a device of size 1.
const BACK_SHARE = { laser: 1, beam: 0.61, lamp: 0.72 } as const;
const HOUSING_SHARE = 0.11;

const plus = (a: Vector2, b: Vector2): Vector2 => ({ x: a.x + b.x, y: a.y + b.y });
const minus = (a: Vector2, b: Vector2): Vector2 => ({ x: a.x - b.x, y: a.y - b.y });
const times = (a: Vector2, scale: number): Vector2 => ({ x: a.x * scale, y: a.y * scale });
const dot = (a: Vector2, b: Vector2): number => a.x * b.x + a.y * b.y;
export const turnedBy = ({ x, y }: Vector2, angle: number): Vector2 => ({ x: x * Math.cos(angle) - y * Math.sin(angle), y: x * Math.sin(angle) + y * Math.cos(angle) });

// The grips an object's size has; none where Properties has no size either.
export function gripsOf(object: EditorObject): readonly Grip[] {
  // Letters keep their shape, so a text has no sides to pull.
  if (object.kind === "text") {
    return CORNERS;
  }

  if (object.kind !== "optic") {
    return object.shape.kind === "track" || isPoint(object) || isParticle(object) ? [] : object.shape.kind === "circle" ? CORNERS : [...CORNERS, ...SIDES];
  }

  const { element } = object;

  switch (element.kind) {
    case "light": return lightLook(element) === "beam" ? [BACK, ...ENDS] : [BACK];
    case "glass": return element.shape.kind === "prism" ? PRISM_CORNERS : [...CORNERS, ...SIDES];
    default: return ENDS;
  }
}

export const canTurn = (object: EditorObject): boolean => object.kind === "optic" || object.kind === "text" || ((object.kind === "dynamic" || object.kind === "static") && !isPoint(object) && !isPlanet(object) && !isFixedBall(object));

// The angle of the axes the grips stand on. A circle's stay level however it has rolled.
export const gripAngle = ({ shape, pose }: EditorObject): number => shape.kind === "circle" ? 0 : pose.angleRadians;

// Where a grip stands, from the object's own point and along its own axes.
export function gripPlace(object: EditorObject, { x, y }: Grip): Vector2 {
  if (object.kind !== "optic") {
    const { shape } = object;
    return shape.kind === "circle" ? { x: x * shape.radiusMeters * Math.SQRT1_2, y: y * shape.radiusMeters * Math.SQRT1_2 } : shape.kind === "box" ? { x: x * shape.widthMeters / 2, y: y * shape.heightMeters / 2 } : { x: 0, y: 0 };
  }

  const { element } = object;

  switch (element.kind) {
    case "light": {
      const { sizeMeters = LIGHT_SIZE_METERS, beamWidthMeters } = element;
      return x === 0 ? { x: 0, y: y * (beamWidthMeters / 2 + HOUSING_SHARE * sizeMeters) } : { x: -BACK_SHARE[lightLook(element)] * sizeMeters, y: 0 };
    }
    case "mirror": {
      const { lengthMeters, radiusMeters } = element;
      return { x: radiusMeters === undefined ? 0 : radiusMeters - Math.sqrt(Math.max(0, radiusMeters ** 2 - (lengthMeters / 2) ** 2)), y: y * lengthMeters / 2 };
    }
    case "lens": return { x: 0, y: y * element.heightMeters / 2 };
    case "sensor": return { x: 0, y: y * element.lengthMeters / 2 };
    case "glass": {
      const { shape } = element;

      if (shape.kind === "block") {
        return { x: x * shape.widthMeters / 2, y: y * shape.heightMeters / 2 };
      }

      const height = shape.sideMeters * Math.cos(shape.apexRadians / 2);
      return { x: x * shape.sideMeters * Math.sin(shape.apexRadians / 2), y: y > 0 ? 2 * height / 3 : -height / 3 };
    }
  }
}

export const placeInWorld = (object: EditorObject, own: Vector2): Vector2 => plus(object.pose.positionMeters, turnedBy(own, gripAngle(object)));

function movedTo(object: EditorObject, positionMeters: Vector2): EditorObject {
  switch (object.kind) {
    case "optic": return opticObject({ ...object.element, centerMeters: positionMeters });
    case "region": return regionObject({ ...object.region, centerMeters: positionMeters });
    case "text": return textObject({ ...object.line, positionMeters });
    default: return { ...object, pose: { ...object.pose, positionMeters } };
  }
}

function withBox(object: EditorObject, widthMeters: number, heightMeters: number): EditorObject {
  switch (object.kind) {
    case "optic": return object.element.kind === "glass" ? opticObject({ ...object.element, shape: { kind: "block", widthMeters, heightMeters } }) : object;
    case "region": return regionObject({ ...object.region, widthMeters, heightMeters });
    case "target": return object;
    default: return { ...object, shape: { kind: "box", widthMeters, heightMeters } } as StaticBoxBody;
  }
}

// The one length an optical element's grip changes.
function lengthOf(element: OpticalElement, grip: Grip): number {
  switch (element.kind) {
    case "light": return grip.x === 0 ? element.beamWidthMeters : element.sizeMeters ?? LIGHT_SIZE_METERS;
    case "lens": return element.heightMeters;
    case "glass": return element.shape.kind === "prism" ? element.shape.sideMeters : 0;
    default: return element.lengthMeters;
  }
}

function withLength(element: OpticalElement, grip: Grip, meters: number): OpticalElement {
  switch (element.kind) {
    case "light": return grip.x === 0 ? { ...element, beamWidthMeters: meters } : { ...element, sizeMeters: meters };
    case "lens": return { ...element, heightMeters: meters };
    case "glass": return element.shape.kind === "prism" ? { ...element, shape: { ...element.shape, sideMeters: meters } } : element;
    case "sensor": return { ...element, lengthMeters: meters };
    // No longer than its circle is wide.
    case "mirror": return { ...element, lengthMeters: meters, ...(element.radiusMeters === undefined ? {} : { radiusMeters: Math.max(element.radiusMeters, meters / 2) }) };
  }
}

// What stays in place while a grip is dragged: the side or corner across from it, or the light of a device made larger.
function fixedPlace(object: EditorObject, grip: Grip): Vector2 {
  if (object.kind === "optic" && object.element.kind === "light" && grip.x !== 0) {
    return { x: 0, y: 0 };
  }

  if (object.kind === "optic" && object.element.kind === "glass" && object.element.shape.kind === "prism") {
    const [a, b] = PRISM_CORNERS.filter((corner) => corner !== grip).map((corner) => gripPlace(object, corner)) as [Vector2, Vector2];
    return times(plus(a, b), 0.5);
  }

  return gripPlace(object, { x: -grip.x as Grip["x"], y: -grip.y as Grip["y"] });
}

export interface ResizeOptions {
  // The width and height keep their proportion.
  readonly keepsShape: boolean;
  // How a ball's centre moves for each metre its radius grows: off the surface it rests on.
  readonly growth: Vector2;
  // The size to take for the one the hand asks for.
  settle(from: number, wanted: number, make: (meters: number) => EditorObject): number;
}

// The object with the grip brought to the hand.
export function resized(object: EditorObject, grip: Grip, handMeters: Vector2, { keepsShape, growth, settle }: ResizeOptions): EditorObject {
  const { positionMeters } = object.pose;

  if (object.shape.kind === "circle" && object.kind !== "optic") {
    const { radiusMeters } = object.shape;
    // A round object grows about its centre.
    const outward = { x: grip.x * Math.SQRT1_2, y: grip.y * Math.SQRT1_2 };
    const way = plus(outward, growth);
    const isReached = dot(way, way) > 0.1;
    const from = isReached ? plus(minus(handMeters, positionMeters), times(growth, radiusMeters)) : minus(handMeters, positionMeters);
    const wanted = isReached ? dot(from, way) / dot(way, way) : dot(from, outward);
    const make = (meters: number) => movedTo({ ...object, shape: { kind: "circle", radiusMeters: meters } } as Body, plus(positionMeters, times(growth, meters - radiusMeters)));
    return make(settle(radiusMeters, wanted, make));
  }

  const fixed = fixedPlace(object, grip);
  const place = gripPlace(object, grip);
  const hand = minus(turnedBy(minus(handMeters, positionMeters), -gripAngle(object)), fixed);
  // Put back so that the fixed place is where it was.
  const anchored = (next: EditorObject): EditorObject => movedTo(next, plus(positionMeters, turnedBy(minus(fixed, fixedPlace(next, grip)), gripAngle(object))));
  const isBlock = object.kind === "optic" && object.element.kind === "glass" && object.element.shape.kind === "block";

  if (object.kind === "optic" && !isBlock) {
    const { element } = object;
    const present = lengthOf(element, grip);
    const way = minus(place, fixed);
    const reach = Math.hypot(way.x, way.y);
    const pulled = dot(hand, way) / reach;
    // The housing beside a beam keeps its size.
    const wanted = element.kind === "light" && grip.x === 0 ? present + pulled - reach : present * pulled / reach;
    const make = (meters: number) => anchored(opticObject(withLength(element, grip, meters)));
    return make(settle(present, wanted, make));
  }

  if (object.shape.kind !== "box") {
    return object;
  }

  if (object.kind === "text") {
    const { line } = object;
    const way = minus(place, fixed);
    const make = (meters: number) => anchored(textObject({ ...line, heightMeters: meters }));
    return make(settle(line.heightMeters, line.heightMeters * dot(hand, way) / dot(way, way), make));
  }

  const { widthMeters, heightMeters } = object.shape;
  const make = (width: number, height: number) => anchored(withBox(object, width, height));

  if (keepsShape) {
    const diagonal = { x: Math.abs(grip.x) * widthMeters, y: Math.abs(grip.y) * heightMeters };
    const share = (hand.x * grip.x * diagonal.x + hand.y * grip.y * diagonal.y) / dot(diagonal, diagonal);
    const heightFor = (width: number) => Number((width * heightMeters / widthMeters).toPrecision(12));
    const width = settle(widthMeters, share * widthMeters, (meters) => make(meters, heightFor(meters)));
    return width === widthMeters ? object : make(width, heightFor(width));
  }

  const width = grip.x === 0 ? widthMeters : settle(widthMeters, grip.x * hand.x, (meters) => make(meters, heightMeters));
  return make(width, grip.y === 0 ? heightMeters : settle(heightMeters, grip.y * hand.y, (meters) => make(width, meters)));
}

// The object at another angle: about its centre, and a track about its start.
export function turnedTo(object: EditorObject, degrees: number): EditorObject {
  const angleRadians = wrapAngle(degrees * Math.PI / 180);

  if (object.kind === "text") {
    return textObject({ ...object.line, angleRadians });
  }

  return object.kind === "optic" ? opticObject({ ...object.element, angleRadians }) : object.kind === "region" || object.kind === "target" ? object : { ...object, pose: { ...object.pose, angleRadians } };
}

// The sizes a grip changes, as they are written beside it: one, or a width and a height.
export function sizesOf(object: EditorObject, grip: Grip): { readonly symbol: string; readonly meters: readonly number[] } {
  if (object.kind === "text") {
    return { symbol: "", meters: [object.line.heightMeters] };
  }

  if (object.shape.kind === "circle") {
    return { symbol: "r = ", meters: [object.shape.radiusMeters] };
  }

  if (object.kind === "optic" && !(object.element.kind === "glass" && object.element.shape.kind === "block")) {
    return { symbol: "", meters: [lengthOf(object.element, grip)] };
  }

  const { widthMeters, heightMeters } = object.shape as StaticBoxBody["shape"];
  return { symbol: "", meters: grip.x !== 0 && grip.y !== 0 ? [widthMeters, heightMeters] : [grip.x === 0 ? heightMeters : widthMeters] };
}
