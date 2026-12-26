// Decides where an object in the hand comes to rest. The renderer hands over the pointer's place at every step of a drag or
// placement and draws the answer: near a surface the object lies on it exactly, and pushed well into one it stays in the hand,
// pale, while the answer is the free place it lands in. For each neighbour it lists every place where the two just touch, takes
// the best one no other neighbour is in the way of, and has the engine's own contact geometry confirm it. It reads the scene only.
// An object being resized is caught by the same surfaces.
import type { Body, BoxShape, Pose, SceneDefinition, TrackShape, Vector2 } from "@eureka/contracts";
import { surfaceContactGeometry } from "@eureka/engine";
import { boxLift, jointBodyIds } from "./authoring.js";
import { hasGravity, isParticle, isPlanet, isPoint, ROOM_REACH_METERS, type EditorObject } from "./field-objects.js";
import { gridStepMeters } from "./length-units.js";
import { boxCorners, toWorld } from "./measure-readings.js";
import { isGroundPlane } from "./sizes.js";
import { trackLine } from "./tracks.js";

// Screen distances: where a surface below catches and lets go, the same for any other side, and for a ramp on its lowest corner.
const BELOW = { near: 14, away: 20 };
const BESIDE = { near: 10, away: 16 };
const LOWEST_CORNER = { near: 6, away: 9 };
const LINE_UP = { near: 6, away: 10 };
// Pushed in further than this, or than most of its half, an object leaves the surface and stays in the hand.
const PUSHED_THROUGH_PIXELS = 60;
const PUSHED_THROUGH_SHARE = 0.9;
// Another place must be this much nearer before the object changes to it.
const SWAP_PIXELS = { outside: 3, inside: 6 };
// How much a surface below is preferred to another about as near.
const BELOW_SHARE = 0.7;
// Objects smaller than this on screen cannot be aimed at.
const SMALLEST_TARGET_PIXELS = 4;
// A catch or a release is shown as a glide this quick.
const GLIDE_MILLISECONDS = 32;
// In a crowd only this many of the nearest lines are tried for a place that touches two.
const MOST_LINES = 60;
const DEEP_GROUND_METERS = 100;
const QUARTER = Math.PI / 2;
const FULL_TURN = 2 * Math.PI;

type Shape = Body["shape"];
interface Placed {
  readonly shape: Shape;
  readonly pose: Pose;
}

// A piece of the line along which the held object's centre can move while it just touches one neighbour.
type Edge = { readonly kind: "straight"; readonly from: Vector2; readonly to: Vector2 } | Arc;
interface Arc {
  readonly kind: "arc";
  readonly centre: Vector2;
  readonly radius: number;
  readonly start: number;
  readonly turn: number;
}

// One held object and one neighbour.
interface Pair {
  readonly shape: Shape;
  readonly angle: number;
  readonly offset: Vector2; // from the object in the hand to this one
  readonly other: Placed;
  readonly bothFixed: boolean; // they may stand in each other
  readonly middle: Vector2; // of the neighbour, as seen by the object in the hand
  readonly reach: number;
  ignored: boolean; // they overlapped when the drag began
}

interface Side {
  readonly edge: Edge;
  readonly pair: Pair;
}

interface Place {
  readonly at: Vector2;
  readonly angle: number;
  readonly sides: readonly Side[];
}

// Where a touching object meets a surface: the ends of the contact and the surface's direction there.
export interface ContactMark {
  readonly from: Vector2;
  readonly to: Vector2;
  readonly angleRadians: number;
}

export interface Snap {
  readonly positionMeters: Vector2;
  readonly angleRadians: number;
  // Pushed through: this is where it lands, while it is still in the hand.
  readonly landing: boolean;
  readonly marks: readonly ContactMark[];
}

export interface Snapping {
  move(positionMeters: Vector2): Snap | null;
  release(): void;
}

const add = (a: Vector2, b: Vector2): Vector2 => ({ x: a.x + b.x, y: a.y + b.y });
const minus = (a: Vector2, b: Vector2): Vector2 => ({ x: a.x - b.x, y: a.y - b.y });
const times = (a: Vector2, scale: number): Vector2 => ({ x: a.x * scale, y: a.y * scale });
const dot = (a: Vector2, b: Vector2): number => a.x * b.x + a.y * b.y;
const cross = (a: Vector2, b: Vector2): number => a.x * b.y - a.y * b.x;
const distance = (a: Vector2, b: Vector2): number => Math.hypot(a.x - b.x, a.y - b.y);
const unit = (a: Vector2): Vector2 => times(a, 1 / (Math.hypot(a.x, a.y) || 1));
const left = ({ x, y }: Vector2): Vector2 => ({ x: -y, y: x });
const direction = (angle: number): Vector2 => ({ x: Math.cos(angle), y: Math.sin(angle) });
const angleOf = ({ x, y }: Vector2): number => Math.atan2(y, x);
const ORIGIN: Vector2 = { x: 0, y: 0 };

// ---------- Shapes ----------

// The corners counter-clockwise, or the centre of a circle.
const cornersOf = (shape: BoxShape | { readonly kind: "circle" }, { positionMeters, angleRadians }: Pose): readonly Vector2[] =>
  shape.kind === "circle" ? [positionMeters] : boxCorners(shape, positionMeters, angleRadians);

const knownTracks = new WeakMap<Pose, readonly Edge[]>();

function trackEdges(shape: TrackShape, pose: Pose): readonly Edge[] {
  const known = knownTracks.get(pose);

  if (known !== undefined) {
    return known;
  }

  let at = pose.positionMeters;
  let heading = pose.angleRadians;
  const edges = shape.pieces.map((piece): Edge => {
    const from = at;

    if (piece.kind === "straight") {
      at = add(from, times(direction(heading), piece.lengthMeters));
      return { kind: "straight", from, to: at };
    }

    const { radiusMeters: radius, turnRadians: turn } = piece;
    const sign = Math.sign(turn);
    const centre = add(from, times(left(direction(heading)), sign * radius));
    const start = heading - sign * QUARTER;
    heading += turn;
    at = add(centre, times(direction(start + turn), radius));
    return { kind: "arc", centre, radius, start, turn };
  });
  knownTracks.set(pose, edges);
  return edges;
}

const isOnArc = ({ start, turn }: Arc, angle: number, margin = 1e-9): boolean => {
  const passed = (((turn > 0 ? angle - start : start - angle) % FULL_TURN) + FULL_TURN) % FULL_TURN;
  return passed <= Math.abs(turn) + margin || passed >= FULL_TURN - margin;
};
const arcPoint = ({ centre, radius }: Arc, angle: number): Vector2 => add(centre, times(direction(angle), radius));
const endsOf = (edge: Edge): readonly [Vector2, Vector2] => edge.kind === "straight" ? [edge.from, edge.to] : [arcPoint(edge, edge.start), arcPoint(edge, edge.start + edge.turn)];

function nearestOn(edge: Edge, point: Vector2): Vector2 {
  if (edge.kind === "arc") {
    const angle = angleOf(minus(point, edge.centre));
    const [from, to] = endsOf(edge);
    return isOnArc(edge, angle) ? arcPoint(edge, angle) : distance(from, point) < distance(to, point) ? from : to;
  }

  const along = minus(edge.to, edge.from);
  const share = dot(minus(point, edge.from), along) / (dot(along, along) || 1);
  return share <= 0 ? edge.from : share >= 1 ? edge.to : add(edge.from, times(along, share));
}

// With a margin, pieces that only just meet at their ends cross too.
function crossings(a: Edge, b: Edge, margin = 1e-9): Vector2[] {
  if (a.kind === "arc" && b.kind === "straight") {
    return crossings(b, a, margin);
  }

  let found: Vector2[] = [];

  if (a.kind === "straight") {
    const along = minus(a.to, a.from);
    const length = Math.hypot(along.x, along.y);

    if (b.kind === "straight") {
      const other = minus(b.to, b.from);
      const slant = cross(along, other);
      found = Math.abs(slant) <= 1e-9 * length * Math.hypot(other.x, other.y) ? [] : [add(a.from, times(along, cross(minus(b.from, a.from), other) / slant))];
    } else {
      const heading = times(along, 1 / length);
      const toStart = minus(a.from, b.centre);
      const off = cross(toStart, heading);
      const half = Math.sqrt((b.radius - off) * (b.radius + off));
      found = Number.isNaN(half) ? [] : [-half, half].map((step) => add(a.from, times(heading, step - dot(toStart, heading))));
    }
  } else if (b.kind === "arc") {
    const apart = distance(a.centre, b.centre);
    const along = (apart * apart + (a.radius - b.radius) * (a.radius + b.radius)) / (2 * apart);
    const half = Math.sqrt((a.radius - along) * (a.radius + along));
    const heading = unit(minus(b.centre, a.centre));
    found = Number.isNaN(half) ? [] : [-half, half].map((step) => add(add(a.centre, times(heading, along)), times(left(heading), step)));
  }

  const holds = (edge: Edge, point: Vector2): boolean => {
    if (edge.kind === "arc") {
      return isOnArc(edge, angleOf(minus(point, edge.centre)), margin);
    }

    const along = minus(edge.to, edge.from);
    const share = dot(minus(point, edge.from), along) / dot(along, along);
    return share >= -margin && share <= 1 + margin;
  };
  return found.filter((point) => holds(a, point) && holds(b, point));
}

// ---------- Touching ----------

// Far from zero a position is rounded more coarsely; the engine allows twice this.
function slackAt({ x, y }: Vector2): number {
  return Math.max(2e-11, 4 * 2 ** (Math.floor(Math.log2(Math.max(1, Math.abs(x), Math.abs(y)))) - 52));
}

// The line around a corner, a straight piece or a box that a circle or box keeps to with its centre while they touch.
function outline(still: readonly Vector2[], moving: readonly Vector2[], radius: number): Edge[] {
  const faces = (own: readonly Vector2[], others: readonly Vector2[], again: boolean): Edge[] => own.length < 2 ? [] : own.flatMap((from, index): Edge[] => {
    const to = own[(index + 1) % own.length]!;
    const along = unit(minus(to, from));
    const outward = times(left(along), -1);
    const furthest = Math.max(...others.map((corner) => dot(corner, outward)));
    // Two corners as far out mean two parallel faces, which slide along each other.
    const touching = others.filter((corner) => furthest - dot(corner, outward) <= 1e-11).sort((a, b) => dot(a, along) - dot(b, along));

    if (again && touching.length > 1) {
      return [];
    }

    const shift = times(outward, radius);
    return [{ kind: "straight", from: add(add(from, touching[0]!), shift), to: add(add(to, touching.at(-1)!), shift) }];
  });
  const edges = [...faces(still, moving, false), ...faces(moving, still, true)];

  if (radius === 0) {
    return edges;
  }

  const [corners, centre] = still.length > 1 ? [still, moving[0]!] : [moving, still[0]!];

  if (corners.length === 1) {
    return [{ kind: "arc", centre: add(corners[0]!, centre), radius, start: 0, turn: FULL_TURN }];
  }

  return [...edges, ...corners.map((corner, index): Edge => {
    const before = corners[(index + corners.length - 1) % corners.length]!;
    return { kind: "arc", centre: add(corner, centre), radius, start: angleOf(minus(corner, before)) - QUARTER, turn: corners.length === 2 ? Math.PI : QUARTER };
  })];
}

// Every place of a shape's centre (a track's start) at which it touches the other.
function touchingEdges(other: Placed, shape: Shape, angle: number): Edge[] {
  const { shape: still, pose } = other;

  if (shape.kind === "track") {
    // Seen from the track, the neighbour moves round it.
    const at = pose.positionMeters;
    return still.kind === "track" ? [] : touchingEdges({ shape, pose: { positionMeters: ORIGIN, angleRadians: angle } }, still, pose.angleRadians).map((edge) =>
      edge.kind === "straight" ? { kind: "straight", from: minus(at, edge.from), to: minus(at, edge.to) } : { ...edge, centre: minus(at, edge.centre), start: edge.start + Math.PI });
  }

  const moving = cornersOf(shape, { positionMeters: ORIGIN, angleRadians: angle });
  const radius = shape.kind === "circle" ? shape.radiusMeters : 0;

  if (still.kind !== "track") {
    return outline(cornersOf(still, pose), moving, radius + (still.kind === "circle" ? still.radiusMeters : 0));
  }

  const pieces = trackEdges(still, pose);
  const ends = [endsOf(pieces[0]!)[0], endsOf(pieces.at(-1)!)[1]];
  return [...ends.flatMap((end) => outline([end], moving, radius)), ...pieces.flatMap((piece): Edge[] => {
    if (piece.kind === "straight") {
      return outline([piece.from, piece.to], moving, radius);
    }

    if (shape.kind === "circle") {
      return [piece.radius + radius, piece.radius - radius].filter((size) => size > 0).map((size) => ({ ...piece, radius: size }));
    }

    // A corner on the arc, or a face lying against it.
    return [...moving.map((corner) => ({ ...piece, centre: minus(piece.centre, corner) })), ...moving.flatMap((corner, index): Edge[] => {
      const next = moving[(index + 1) % 4]!;
      const facing = angleOf(minus(next, corner)) - QUARTER;
      return [facing, facing + Math.PI].filter((turned) => isOnArc(piece, turned)).map((turned) => ({ kind: "straight", from: minus(arcPoint(piece, turned), corner), to: minus(arcPoint(piece, turned), next) }));
    })];
  })];
}

// How far a box reaches from its centre along a direction.
const boxReach = ({ widthMeters, heightMeters }: BoxShape, heading: Vector2, along: Vector2): number =>
  (widthMeters * Math.abs(dot(along, heading)) + heightMeters * Math.abs(cross(along, heading))) / 2;

const boxesApart = (a: BoxShape, poseA: Pose, b: BoxShape, poseB: Pose, slack: number): boolean => (boxLift(poseA, a, poseB, b)?.depth ?? 0) <= slack;

// A track is a line, so it is clear of a box when no piece enters it.
function isBoxOffTrack(box: BoxShape, pose: Pose, track: TrackShape, trackPose: Pose, slack: number): boolean {
  const reach = Math.hypot(box.widthMeters, box.heightMeters) / 2;
  const inner = { ...box, widthMeters: box.widthMeters - 2 * slack, heightMeters: box.heightMeters - 2 * slack };
  const corners = cornersOf(inner, pose);
  return trackEdges(track, trackPose).every((piece) => {
    // Out of the reach of its corners.
    if (distance(nearestOn(piece, pose.positionMeters), pose.positionMeters) > reach) {
      return true;
    }

    const [from, to] = endsOf(piece);

    if (piece.kind === "straight") {
      const line: Pose = { positionMeters: times(add(from, to), 0.5), angleRadians: angleOf(minus(to, from)) };
      return boxesApart(box, pose, { kind: "box", widthMeters: distance(from, to), heightMeters: 0 }, line, slack);
    }

    return surfaceContactGeometry({ id: "", radiusMeters: 0, positionMeters: from }, { shape: inner, pose }).clearanceMeters >= 0 &&
      corners.every((corner, index) => crossings({ kind: "straight", from: corner, to: corners[(index + 1) % 4]! }, piece, 0).length === 0);
  });
}

// Whether two objects do not overlap, by the engine's measure wherever it has one for the pair.
function areApart(a: Placed, b: Placed, slack: number): boolean {
  if (a.shape.kind === "circle") {
    return surfaceContactGeometry({ id: "", radiusMeters: a.shape.radiusMeters, positionMeters: a.pose.positionMeters }, b).clearanceMeters >= -slack;
  }

  if (b.shape.kind === "circle") {
    return areApart(b, a, slack);
  }

  if (a.shape.kind === "box") {
    return b.shape.kind === "box" ? boxesApart(a.shape, a.pose, b.shape, b.pose, slack) : isBoxOffTrack(a.shape, a.pose, b.shape, b.pose, slack);
  }

  return b.shape.kind === "track" || areApart(b, a, slack);
}

// A circle around an object.
function roundOf({ shape, pose: { positionMeters, angleRadians } }: Placed): { readonly middle: Vector2; readonly reach: number } {
  if (shape.kind !== "track") {
    return { middle: positionMeters, reach: shape.kind === "circle" ? shape.radiusMeters : Math.hypot(shape.widthMeters, shape.heightMeters) / 2 };
  }

  const points = trackPoints(shape, { positionMeters, angleRadians });
  const middle = times(points.reduce(add, ORIGIN), 1 / points.length);
  return { middle, reach: 1.01 * Math.max(...points.map((point) => distance(point, middle))) };
}

const trackPoints = (shape: TrackShape, { positionMeters, angleRadians }: Pose): Vector2[] => trackLine(shape).map((point) => add(positionMeters, toWorld(point, ORIGIN, angleRadians)));

// Where two touching objects meet, or undefined when they do not.
function contactMark(held: Placed, other: Placed, tolerance: number): ContactMark | undefined {
  // The points of one that lie on the other, with the direction of the surface there.
  const on = ({ shape, pose }: Placed, surface: Placed) => {
    const points = shape.kind === "track" ? trackPoints(shape, pose) : cornersOf(shape, pose);
    const measured = points.map((positionMeters) => {
      const { clearanceMeters, pointMeters, normal } = surfaceContactGeometry({ id: "", radiusMeters: shape.kind === "circle" ? shape.radiusMeters : 0, positionMeters }, surface);
      return { point: pointMeters, angle: angleOf(normal) - QUARTER, clearanceMeters };
    }).sort((a, b) => a.clearanceMeters - b.clearanceMeters);
    const touching = measured.filter(({ clearanceMeters }) => clearanceMeters <= tolerance);
    // An arc is known by points a few degrees apart, so the closest of them stands for where it touches.
    return touching.length > 0 || shape.kind !== "track" ? touching : measured.slice(0, 1).filter(({ clearanceMeters }) => clearanceMeters <= 1e-3 * roundOf({ shape, pose }).reach);
  };
  const isRound = held.shape.kind === "circle" || other.shape.kind === "circle";
  const found = held.shape.kind === "circle" ? on(held, other) : other.shape.kind === "circle" ? on(other, held) : [...on(held, other), ...on(other, held)];
  const [first] = found;

  if (first === undefined) {
    return undefined;
  }

  const along = direction(first.angle);
  const sorted = isRound ? found : [...found].sort((a, b) => dot(a.point, along) - dot(b.point, along));
  return { from: sorted[0]!.point, to: sorted.at(-1)!.point, angleRadians: first.angle };
}

// ---------- Sizes ----------

// How near a round size or a surface catches an object being resized.
const ROUND_PIXELS = 5;
const SMALLEST_PIXELS = 4;

// The size an object takes for the one the hand asks for: a round number, the nearest surface its side comes up to, and never past
// a surface it may not stand in. `make` gives the object at a size; as it grows it only gains room, so the size at which it touches
// something is found by halving.
export function settleSize(scene: SceneDefinition, from: number, wanted: number, pixelsPerMeter: number, freely: boolean, make: (meters: number) => EditorObject): number {
  const clean = (meters: number): number => Number(meters.toPrecision(12));
  const finest = 10 ** Math.floor(Math.log10(2 / pixelsPerMeter));
  const half = gridStepMeters(pixelsPerMeter) / 2;
  const asked = Math.max(wanted, Math.min(from, SMALLEST_PIXELS / pixelsPerMeter));
  const even = Math.round(asked / half) * half;
  const round = clean(!freely && even > 0 && Math.abs(even - asked) * pixelsPerMeter <= ROUND_PIXELS ? even : Math.max(Math.round(asked / finest), 1) * finest);
  const isSolid = (object: EditorObject): object is Body => object.kind === "dynamic" || object.kind === "static";
  const before = make(from);

  if (!isSolid(before) || asked <= from) {
    return asked <= from ? Math.min(from, round) : round;
  }

  const near = freely ? 0 : BESIDE.near / pixelsPerMeter;
  const furthest = make(asked + near) as Body;
  const { middle, reach } = roundOf(furthest);
  let caught = Infinity;

  for (const other of scene.bodies) {
    const { middle: otherMiddle, reach: otherReach } = roundOf(other);
    const isApart = (meters: number) => areApart(make(meters) as Body, other, slackAt(before.pose.positionMeters));

    if (other.id === before.id || isPoint(other) || distance(middle, otherMiddle) > reach + otherReach || areApart(furthest, other, slackAt(before.pose.positionMeters)) || !isApart(from)) {
      continue;
    }

    // What stands on it is lifted instead.
    if (other.kind === "dynamic" && dot(surfaceContactGeometry({ id: "", radiusMeters: 0, positionMeters: other.pose.positionMeters }, before).normal, upAt(scene, other.pose.positionMeters)) > 0.1) {
      continue;
    }

    let [low, high] = [from, asked + near];

    for (let step = 0; step < 60; step += 1) {
      const size = (low + high) / 2;
      [low, high] = isApart(size) ? [size, high] : [low, size];
    }

    const plain = Number(low.toPrecision(9));
    const touching = isApart(plain) ? plain : low;

    // Only a moving object and a fixed one may not overlap.
    if (other.kind !== before.kind || touching >= asked - near) {
      caught = Math.min(caught, touching);
    }
  }

  return caught === Infinity ? round : caught;
}

// ---------- The search ----------

// Up is against gravity: away from a planet beside its surface or where nothing else pulls.
function upAt(scene: SceneDefinition, point: Vector2): Vector2 {
  const [planet] = scene.bodies.filter(isPlanet).map(({ pose, shape }) => ({ centre: pose.positionMeters, height: distance(point, pose.positionMeters) - shape.radiusMeters })).sort((a, b) => a.height - b.height);

  if (planet !== undefined && (!hasGravity(scene) || planet.height <= ROOM_REACH_METERS)) {
    return unit(minus(point, planet.centre));
  }

  return hasGravity(scene) ? unit(times(scene.environment.gravityMetersPerSecondSquared, -1)) : { x: 0, y: 1 };
}

const isPinned = (scene: SceneDefinition, id: string): boolean => scene.joints?.some((joint) => joint.kind === "pin" && joint.bodyId === id) ?? false;

// `heldIds` starts with the object under the pointer; the others keep their distance to it. Null when that one never catches: points
// have no size to rest on, targets and regions are not solid, and a pin holds its body wherever it is put.
export function createSnapping(scene: SceneDefinition, heldIds: readonly string[], pixelsPerMeter: number): Snapping | null {
  const held = heldIds.flatMap((id) => scene.bodies.find((body) => body.id === id && !isPoint(body) && !isParticle(body) && !isPinned(scene, id)) ?? []);
  const lead = held[0];

  if (lead === undefined || lead.id !== heldIds[0]) {
    return null;
  }

  const metersOf = (pixels: number): number => pixels / pixelsPerMeter;
  const start = lead.pose.positionMeters;
  const own = lead.pose.angleRadians;
  const isFixed = lead.kind === "static";
  const isAlone = heldIds.length === 1;
  const leadReach = roundOf(lead).reach;
  const leadHalf = lead.shape.kind === "box" ? Math.max(lead.shape.widthMeters, lead.shape.heightMeters) / 2 : leadReach;
  const turningShape = isAlone && !isFixed && lead.shape.kind === "box" && scene.joints?.some((joint) => jointBodyIds(joint).includes(lead.id)) !== true ? lead.shape : null;
  // No catch reaches further than half the object.
  const capped = (pixels: number): number => metersOf(pixels) * Math.min(1, leadHalf * pixelsPerMeter / BELOW.near);

  const pairs = held.flatMap((body) => scene.bodies.flatMap((other): Pair[] => {
    if (heldIds.includes(other.id) || isPoint(other) || 2 * roundOf(other).reach < metersOf(SMALLEST_TARGET_PIXELS) || (body.shape.kind === "track" && other.shape.kind === "track")) {
      return [];
    }

    const { x, y } = other.pose.positionMeters;
    // The ground goes on downward, so nothing comes out below it.
    const placed: Placed = isGroundPlane(other) ? { shape: { ...other.shape, heightMeters: DEEP_GROUND_METERS }, pose: { angleRadians: 0, positionMeters: { x, y: y + (other.shape.heightMeters - DEEP_GROUND_METERS) / 2 } } } : other;
    const offset = minus(body.pose.positionMeters, start);
    const ownRound = roundOf(body);
    const otherRound = roundOf(placed);
    const bothFixed = body.kind === "static" && other.kind === "static";
    return [{
      shape: body.shape, angle: body.pose.angleRadians, offset, other: placed, bothFixed,
      middle: minus(otherRound.middle, minus(ownRound.middle, start)), reach: ownRound.reach + otherRound.reach,
      ignored: body.kind === "dynamic" && other.kind === "dynamic" && !areApart(body, placed, metersOf(2)),
    }];
  }));

  // The places where a pair touches, kept while the object lies the same way.
  let edgesFor = { angle: own, edges: new Map<Pair, readonly Side[]>() };

  function sidesOf(pair: Pair, angle: number): readonly Side[] {
    if (edgesFor.angle !== angle) {
      edgesFor = { angle, edges: new Map() };
    }

    let sides = edgesFor.edges.get(pair);

    if (sides === undefined) {
      const { shape, offset, other } = pair;
      sides = touchingEdges(other, shape, isAlone ? angle : pair.angle).map((edge): Side => ({
        pair,
        edge: edge.kind === "straight" ? { kind: "straight", from: minus(edge.from, offset), to: minus(edge.to, offset) } : { ...edge, centre: minus(edge.centre, offset) },
      }));
      edgesFor.edges.set(pair, sides);
    }

    return sides;
  }

  const placedAt = ({ shape, offset, angle }: Pair, at: Vector2, turned: number): Placed => ({ shape, pose: { positionMeters: add(at, offset), angleRadians: isAlone ? turned : angle } });
  const isApart = (pair: Pair, at: Vector2, angle: number, slack = slackAt(at)): boolean => distance(pair.middle, at) > pair.reach + slack || areApart(placedAt(pair, at, angle), pair.other, slack);
  const nearTo = (at: Vector2, room: number): Pair[] => pairs.filter((pair) => !pair.ignored && distance(pair.middle, at) <= pair.reach + room);

  // What was in the way last time is asked first, as it mostly still is.
  function isFree(at: Vector2, angle: number, near: Pair[]): boolean {
    const blocking = near.findIndex((pair) => !pair.bothFixed && !isApart(pair, at, angle));

    if (blocking > 0) {
      near.unshift(...near.splice(blocking, 1));
    }

    return blocking < 0;
  }

  const fits = ({ at, angle, sides }: Place, near: Pair[]): boolean => isFree(at, angle, near) && sides.every(({ pair }) => !pair.bothFixed || isApart(pair, at, angle));

  interface State {
    readonly place: Place;
    readonly inside: boolean;
    readonly landing: boolean;
    readonly wayOut: Vector2 | null; // the side it came from
    readonly bed: Pair | null;
    readonly corner: Vector2 | null;
    readonly line: string | null;
  }

  let state: State | null = null;
  let onFoot = false;
  let last: Vector2 | null = start;

  // Where one line crosses others the object touches two neighbours.
  const cornersOn = (side: Side, others: readonly Side[], angle: number): Place[] => others.flatMap((other) => crossings(side.edge, other.edge).map((at) => ({ at, angle, sides: [side, other] })));

  // The best place near a point: one that touches a neighbour, or two where that is nearer still.
  function nearestPlace(point: Vector2, angle: number, near: Pair[], room: number, priceOf: (at: Vector2) => number, isAllowed: (at: Vector2) => boolean = () => true): Place | undefined {
    const priced = (place: Place) => ({ ...place, price: priceOf(place.at) });
    const singles = near.flatMap((pair) => sidesOf(pair, angle)).map((side) => priced({ at: nearestOn(side.edge, point), angle, sides: [side] })).filter(({ at }) => distance(at, point) <= room).sort((a, b) => a.price - b.price);
    const isGood = (place: Place) => isAllowed(place.at) && fits(place, near);
    let best = singles.find(isGood);

    // Where two lines cross is no nearer than either line, so the search ends at the first line that is further than the best.
    for (let index = 1; index < Math.min(singles.length, MOST_LINES) && singles[index]!.price < (best?.price ?? Infinity); index += 1) {
      for (const corner of cornersOn(singles[index]!.sides[0]!, singles.slice(0, index).map(({ sides }) => sides[0]!), angle)) {
        const place = priced(corner);

        if (place.price < (best?.price ?? Infinity) && distance(place.at, point) <= room && isGood(place)) {
          best = place;
        }
      }
    }

    return best;
  }

  // The first free place from inside, going straight one way.
  function wayOutFrom(point: Vector2, way: Vector2, angle: number): Place | undefined {
    const ahead = pairs.filter(({ ignored, bothFixed, middle, reach }) => !ignored && !bothFixed && Math.abs(cross(way, minus(middle, point))) <= reach && dot(way, minus(middle, point)) >= -reach);
    const length = Math.max(0, ...ahead.map(({ middle, reach }) => distance(middle, point) + reach));
    const line: Edge = { kind: "straight", from: point, to: add(point, times(way, length)) };
    return ahead.flatMap((pair) => sidesOf(pair, angle)).flatMap((side) => crossings(line, side.edge).map((at): Place => ({ at: nearestOn(side.edge, at), angle, sides: [side] })))
      .sort((a, b) => distance(a.at, point) - distance(b.at, point)).find((place) => fits(place, ahead));
  }

  // A box that comes to a surface from above lies down on it beside the hand, on the face that was down.
  function layDown(place: Place, hand: Vector2): { readonly place: Place; readonly bed: Pair | null } {
    if (turningShape === null) {
      return { place, bed: null };
    }

    const up = upAt(scene, place.at);

    for (const { pair } of place.sides) {
      const { shape, pose } = pair.other;
      const surfaceAt = (positionMeters: Vector2) => surfaceContactGeometry({ id: "", radiusMeters: 0, positionMeters }, pair.other);
      const outward = surfaceAt(place.at).normal;
      const { pointMeters, normal: either } = shape.kind === "box" ? surfaceAt(place.at) : surfaceAt(hand);
      const normal = dot(either, outward) < 0 ? times(either, -1) : either;
      // Not at a corner of a box, on a steep side or on a ball smaller than the box.
      const isBed = shape.kind === "track" ? dot(normal, up) >= 0.5 : dot(normal, up) >= 0.71 && (shape.kind === "circle" ? shape.radiusMeters >= leadReach : Math.abs(Math.sin(2 * (angleOf(normal) - pose.angleRadians))) < 1e-4);

      if (!isBed) {
        continue;
      }

      const before = state?.bed === pair ? state.place.angle : own;
      const level = angleOf(normal) - QUARTER;
      const turned = level + Math.round((before - level) / QUARTER) * QUARTER;

      if (Math.abs(turned - place.angle) < 1e-12) {
        return { place, bed: pair };
      }

      const flat = shape.kind === "track" ? layOnTrack(pair.other, pointMeters, normal, turned, turningShape) : { at: add(pointMeters, times(normal, boxReach(turningShape, direction(turned), normal))), angle: turned };

      if (flat === undefined || distance(flat.at, place.at) > leadReach) {
        continue;
      }

      const near = nearTo(flat.at, leadReach);
      const farFrom = ({ edge }: Side) => distance(nearestOn(edge, flat.at), flat.at);
      const laid = fits({ ...flat, sides: [] }, near) ? { ...flat, sides: [...sidesOf(pair, flat.angle)].sort((a, b) => farFrom(a) - farFrom(b)).slice(0, 1) } : nearestPlace(flat.at, flat.angle, near, leadReach, (at) => distance(at, flat.at));

      if (laid !== undefined) {
        return { place: laid, bed: pair };
      }
    }

    return { place, bed: null };
  }

  // In a hollow a box stands on two corners, so it turns until both touch. Over an end of the track it cannot.
  function layOnTrack(track: Placed, point: Vector2, normal: Vector2, turned: number, shape: BoxShape): { readonly at: Vector2; readonly angle: number } | undefined {
    const half = boxReach(shape, direction(turned), normal);
    const halfBase = boxReach(shape, direction(turned), left(normal));
    let at = add(point, times(normal, half));
    let tilt = 0;

    for (let step = 0; step < 40 && Math.abs(tilt) < QUARTER / 2; step += 1) {
      const up = direction(angleOf(normal) + tilt);
      const along = times(left(up), -1);
      const [low, high] = [-halfBase, halfBase].map((side) => {
        const corner = add(at, add(times(along, side), times(up, -half)));
        const { clearanceMeters, pointMeters } = surfaceContactGeometry({ id: "", radiusMeters: 0, positionMeters: corner }, track);
        return dot(minus(corner, pointMeters), up) < 0 ? -clearanceMeters : clearanceMeters;
      }) as [number, number];

      // On a hill both corners are off the track; a straight piece carries both.
      if (step === 0 ? Math.min(low, high) > -1e-12 : Math.max(Math.abs(low), Math.abs(high)) < 1e-12) {
        return { at, angle: turned + tilt };
      }

      at = add(at, times(up, -(low + high) / 2));
      tilt += (low - high) / (2 * halfBase);
    }

    return undefined;
  }

  // Beside something else as well, it goes on into the corner and touches both.
  function nestle(place: Place, near: Pair[]): Place | undefined {
    const pair = place.sides[0]?.pair;
    const up = upAt(scene, place.at);
    const close = near.flatMap((other) => sidesOf(other, place.angle)).filter(({ edge }) => distance(nearestOn(edge, place.at), place.at) <= capped(BELOW.away));
    const isEnd = (edge: Edge, at: Vector2) => endsOf(edge).some((end) => distance(end, at) <= metersOf(1e-3)) && !(edge.kind === "arc" && edge.turn === FULL_TURN);
    const found = close.filter((side) => side.pair === pair).flatMap((side) => cornersOn(side, close.filter((other) => other !== side), place.angle)).flatMap((corner) => {
      const far = distance(corner.at, place.at);
      const isSame = state?.corner != null && distance(state.corner, corner.at) < metersOf(1);
      const limit = dot(minus(place.at, corner.at), up) > 0.5 * far ? BELOW : BESIDE;
      return far > capped(isSame ? limit.away : limit.near) || corner.sides.some(({ edge }) => isEnd(edge, corner.at)) ? [] : [{ ...corner, price: far - (isSame ? metersOf(SWAP_PIXELS.inside) : 0) }];
    });
    return found.sort((a, b) => a.price - b.price).find((candidate) => fits(candidate, near));
  }

  // On something of about its own size: middle over middle, or edge over edge.
  function lineUp(place: Place, near: Pair[]): { readonly place: Place; readonly line: string } | undefined {
    const side = place.sides[0];

    if (side === undefined || !isAlone || lead === undefined || lead.shape.kind === "track" || side.pair.other.shape.kind === "track") {
      return undefined;
    }

    const { edge, pair: { other } } = side;
    const { shape } = lead;
    const reachOf = (of: Exclude<Shape, TrackShape>, angle: number, along: Vector2) => of.kind === "circle" ? of.radiusMeters : boxReach(of, direction(angle), along);
    const centre = other.pose.positionMeters;
    const up = upAt(scene, centre);
    const along = edge.kind === "straight" ? unit(minus(edge.to, edge.from)) : left(up);
    const otherReach = reachOf(side.pair.other.shape, other.pose.angleRadians, along);
    const ownReach = reachOf(shape, place.angle, along);

    if (otherReach > 3 * ownReach || (edge.kind === "arc" && other.shape.kind !== "circle")) {
      return undefined;
    }

    const spots = edge.kind === "arc" ? [add(edge.centre, times(up, edge.radius)), minus(edge.centre, times(up, edge.radius))] :
      (shape.kind === "circle" ? [0] : [0, otherReach - ownReach, ownReach - otherReach]).map((shift) => add(place.at, times(along, shift - dot(minus(place.at, centre), along))));
    const found = spots.map((at, index) => ({ at, line: `${pairs.indexOf(side.pair)} ${index}` })).filter(({ at, line }) => distance(nearestOn(edge, at), at) <= slackAt(at) && distance(at, place.at) <= capped(state?.line === line ? LINE_UP.away : LINE_UP.near))
      .sort((a, b) => distance(a.at, place.at) - distance(b.at, place.at))[0];
    const lined = found && { ...place, at: found.at };
    return lined !== undefined && fits(lined, near) ? { place: lined, line: found!.line } : undefined;
  }

  // A ramp stands with its top edge level with the ground, so that things can roll on: from its middle to that edge.
  function rampFoot(up: Vector2): Vector2 | null {
    if (!isAlone || !isFixed || lead?.shape.kind !== "box" || lead.shape.widthMeters < lead.shape.heightMeters) {
      return null;
    }

    const along = direction(own);
    const top = dot(left(along), up) > 0 ? left(along) : times(left(along), -1);
    const lower = dot(along, up) > 0 ? times(along, -1) : along;
    const slope = Math.abs(dot(along, up));
    return slope < 0.02 || slope > 0.71 ? null : add(times(top, lead.shape.heightMeters / 2), times(lower, lead.shape.widthMeters / 2));
  }

  function standOnFoot(point: Vector2, foot: Vector2, up: Vector2): Snap | null {
    const corner = add(point, foot);
    const found = nearTo(point, metersOf(BELOW.away)).filter(({ bothFixed, other }) => bothFixed && other.shape.kind === "box").flatMap(({ other }) => {
      const { clearanceMeters, pointMeters, normal } = surfaceContactGeometry({ id: "", radiusMeters: 0, positionMeters: corner }, other);
      const at = add(point, minus(pointMeters, corner));
      const isLevel = dot(normal, up) > 0.9 && Math.abs(cross(normal, minus(corner, pointMeters))) <= slackAt(point);
      return isLevel && isFree(at, own, nearTo(at, 0)) ? [{ at, pointMeters, normal, far: Math.abs(clearanceMeters) }] : [];
    }).sort((a, b) => a.far - b.far)[0];

    if (found === undefined || found.far > capped(onFoot ? BELOW.away : BELOW.near)) {
      return null;
    }

    return { positionMeters: found.at, angleRadians: own, landing: false, marks: [{ from: found.pointMeters, to: found.pointMeters, angleRadians: angleOf(found.normal) - QUARTER }] };
  }

  // The place for an object lying at one angle, or undefined when nothing catches it.
  function settle(point: Vector2, angle: number, up: Vector2, before: Vector2 | null): State | undefined {
    const room = Math.max(capped(BELOW.away), Math.min(metersOf(PUSHED_THROUGH_PIXELS), PUSHED_THROUGH_SHARE * leadReach));
    const near = nearTo(point, room);
    const inside = !isFree(point, angle, near);
    const moved = before === null ? 0 : distance(point, before);
    const isBelow = (at: Vector2) => dot(minus(point, at), up) > 0.5 * distance(point, at);
    const wasBelow = state !== null && isBelow(state.place.at);
    const isSame = (at: Vector2) => state !== null && distance(at, state.place.at) <= 1.5 * moved + metersOf(1);
    let place: Place | undefined;
    let wayOut = state?.wayOut ?? null;
    let landing = false;

    if (!inside) {
      wayOut = null;
      const isTilted = rampFoot(up) !== null;
      const limitAt = (at: Vector2) => {
        const limit = !isBelow(at) ? BESIDE : isTilted ? LOWEST_CORNER : BELOW;
        return capped(state === null || state.landing ? limit.near : limit.away);
      };
      const priceOf = (at: Vector2) => distance(point, at) - BELOW_SHARE * dot(minus(point, at), up) - (isSame(at) || (isBelow(at) && !wasBelow) ? metersOf(SWAP_PIXELS.outside) : 0);
      place = nearestPlace(point, angle, near, capped(BELOW.away), priceOf, (at) => distance(point, at) <= limitAt(at));
    } else {
      const solid = isFixed ? near.filter(({ bothFixed }) => !bothFixed) : near;

      if (wayOut === null) {
        const back = before === null || moved === 0 ? up : unit(minus(before, point));
        const surface = wayOutFrom(point, back, angle);
        const edge = surface?.sides[0]?.edge;
        const normal = surface === undefined || edge === undefined ? back : edge.kind === "arc" ? unit(minus(surface.at, edge.centre)) : left(unit(minus(edge.to, edge.from)));
        wayOut = dot(normal, back) < 0 ? times(normal, -1) : normal;
      }

      place = nearestPlace(point, angle, solid, room, (at) => distance(point, at) - (isSame(at) ? metersOf(SWAP_PIXELS.inside) : 0));
      const depth = place === undefined ? Infinity : distance(point, place.at);
      const out = place === undefined ? wayOut : unit(minus(place.at, point));
      const half = lead?.shape.kind === "box" ? boxReach(lead.shape, direction(angle), out) : lead?.shape.kind === "circle" ? leadReach : leadReach / 2;
      const deepest = Math.min(PUSHED_THROUGH_SHARE * half, metersOf(PUSHED_THROUGH_PIXELS)) * (state?.landing === true ? 0.8 : 1);
      // Only just inside, the free place beside the hand counts on any side; further in, only on the side it came from.
      const isBeside = place !== undefined && depth <= capped(isBelow(place.at) ? BELOW.away : BESIDE.away);

      if (!isBeside && (depth > deepest || dot(out, wayOut) < (state?.landing === true ? 0.5 : 0.2))) {
        landing = true;
        place = wayOutFrom(point, wayOut, angle);
      } else if (depth > metersOf(1)) {
        wayOut = out;
      }
    }

    if (place === undefined) {
      return undefined;
    }

    const { place: laid, bed } = layDown(place, landing ? place.at : point);
    const around = nearTo(laid.at, metersOf(BELOW.away)).filter(({ bothFixed }) => !inside || !bothFixed);
    const corner = laid.sides.length > 1 || (bed !== null && bed.other.shape.kind !== "box") ? undefined : nestle(laid, around);
    const lined = laid.sides.length > 1 || corner !== undefined || (bed !== null && bed.other.shape.kind !== "box") ? undefined : lineUp(laid, around);
    return { place: corner ?? lined?.place ?? laid, inside, landing, wayOut, bed, corner: corner?.at ?? null, line: lined?.line ?? null };
  }

  return {
    move(point) {
      const before = last;
      const up = upAt(scene, point);

      for (const pair of pairs) {
        pair.ignored &&= !isApart(pair, point, own);
      }

      const foot = rampFoot(up);
      const standing = foot === null ? null : standOnFoot(point, foot, up);
      last = point;
      onFoot = standing !== null;

      if (standing !== null) {
        state = null;
        return standing;
      }

      // It stays lying down as long as that catches; its own angle comes back when it leaves.
      const angles = state === null || state.place.angle === own ? [own] : [state.place.angle, own];
      state = angles.reduce<State | undefined>((found, angle) => found ?? settle(point, angle, up, before), undefined) ?? null;

      if (state === null) {
        return null;
      }

      const { place: { at, angle }, landing } = state;
      const tolerance = Math.max(metersOf(1e-4), 8 * slackAt(at));
      return { positionMeters: at, angleRadians: angle, landing, marks: nearTo(at, tolerance).flatMap((pair) => contactMark(placedAt(pair, at, angle), pair.other, tolerance) ?? []) };
    },
    release() {
      state = null;
      onFoot = false;
      last = null;
    },
  };
}

// An object in the hand: where it will stand if it is let go now, and where it is drawn on its way there.
export interface HeldObject {
  readonly snap: Snap | null;
  readonly positionMeters: Vector2;
  readonly angleRadians: number;
  aim(handMeters: Vector2, freely: boolean): void;
  show(timeMilliseconds: number): { readonly positionMeters: Vector2; readonly angleRadians: number; readonly isGliding: boolean };
}

export function holdObject(snapping: Snapping | null, startMeters: Vector2, angleRadians: number, pixelsPerMeter: number): HeldObject {
  let hand = startMeters;
  let wasFree = false;
  let snap: Snap | null = null;
  // What is drawn: the object itself, in the hand while it is pushed through a surface.
  let drawn = { positionMeters: startMeters, angleRadians };
  let behind = { shift: ORIGIN, turn: 0 };
  let shownAt = 0;

  return {
    get snap() { return snap; },
    get positionMeters() { return snap?.positionMeters ?? hand; },
    get angleRadians() { return snap?.angleRadians ?? angleRadians; },
    aim(next, freely) {
      if (distance(next, hand) === 0 && freely === wasFree) {
        return;
      }

      const moved = distance(next, hand);
      hand = next;
      wasFree = freely;

      if (freely) {
        snapping?.release();
      }

      snap = freely ? null : snapping?.move(hand) ?? null;
      const before = drawn;
      drawn = snap === null || snap.landing ? { positionMeters: hand, angleRadians } : snap;

      // The hand's own movement is followed at once.
      if (distance(before.positionMeters, drawn.positionMeters) > 1.5 * moved + 2 / pixelsPerMeter) {
        behind = { ...behind, shift: add(behind.shift, minus(before.positionMeters, drawn.positionMeters)) };
      }

      behind = { ...behind, turn: behind.turn + before.angleRadians - drawn.angleRadians };
    },
    show(time) {
      const fade = Math.exp(-Math.min(50, time - shownAt) / GLIDE_MILLISECONDS);
      shownAt = time;
      behind = { shift: times(behind.shift, fade), turn: behind.turn * fade };
      const isGliding = distance(behind.shift, ORIGIN) * pixelsPerMeter > 0.3 || Math.abs(behind.turn) > 0.002;

      if (!isGliding) {
        behind = { shift: ORIGIN, turn: 0 };
      }

      return { positionMeters: add(drawn.positionMeters, behind.shift), angleRadians: drawn.angleRadians + behind.turn, isGliding };
    },
  };
}
