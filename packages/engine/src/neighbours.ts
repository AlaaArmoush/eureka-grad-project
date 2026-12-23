// Lists which bodies are near each other, once for everything in a tick that asks: what a body rests on, what a push
// must overcome, which surfaces a ball could hit and which boxes touch at a substep's end. Each body is listed with room
// to move around the place it had then; as long as every body stays in its room, a pair left out cannot touch, and when
// one leaves it all pairs are listed again. The list only spares work: whoever uses it still tests its pairs exactly.
import { trackLengthMeters } from "./track.js";
import type { MutableBodyState } from "./body-state.js";
import { ballTouches } from "./contact-solve.js";
import { BOUNDS_SLACK_METERS, boxClearOfTrack, boxCurveContacts, boxesTouch, boxFrame, type BoxFrame, type BoxTrackContact, type PlacedSurface } from "./geometry.js";

// Room beyond a body's own travel in a tick, so small hits do not list the pairs again.
const ROOM_METERS = 0.02;

export interface NearPair {
  readonly first: number; // places in `bodies`, the first body's name before the second's
  readonly second: number;
  touching: boolean | undefined; // unknown until asked for, and again whenever the bodies are measured
}

export interface Neighbours {
  bodies: readonly MutableBodyState[]; // sorted by name
  readonly surfaces: readonly (PlacedSurface | undefined)[]; // of the fixed ones
  readonly placesOfSurfaces: readonly number[]; // where each fixed one is in the list
  readonly frames: (BoxFrame | undefined)[]; // of the boxes, where they were last measured
  readonly bounds: Float64Array; // minX, maxX, minY, maxY of each body, where it was last measured
  readonly listed: Float64Array; // x, y, room and reach of each body when the pairs were listed
  readonly tickSeconds: number;
  readonly placedSurfaces: readonly PlacedSurface[];
  readonly curveTouches: Map<number, readonly BoxTrackContact[]>; // see boxCurveTouches
  pairs: readonly NearPair[]; // sorted by first, then second
  surfacesNear: readonly (readonly number[])[]; // for each body, the fixed ones near it, as places among the fixed ones
}

// How far a body reaches from its centre, however it is turned.
export function reachMeters({ shape }: MutableBodyState): number {
  return shape.kind === "circle" ? shape.radiusMeters : shape.kind === "track" ? trackLengthMeters(shape) : Math.hypot(shape.widthMeters, shape.heightMeters) / 2;
}

// The neighbours among these bodies; `placedSurfaces` are those of the fixed ones, in the same order. A list left by the
// tick before still serves when it is of the same bodies: they are other records, but whether they stayed in their rooms is
// asked again before it is used.
export function neighboursOf(bodies: readonly MutableBodyState[], placedSurfaces: readonly PlacedSurface[], tickSeconds: number, previous?: Neighbours): Neighbours {
  if (previous !== undefined && previous.placedSurfaces === placedSurfaces && previous.tickSeconds === tickSeconds && previous.bodies.length === bodies.length && bodies.every(({ id }, place) => id === previous.bodies[place]!.id)) {
    previous.bodies = bodies;
    return previous;
  }

  let fixed = 0;
  const surfaces = bodies.map((body) => (body.kind === "static" ? placedSurfaces[fixed++] : undefined));
  const placesOfSurfaces = bodies.flatMap(({ kind }, place) => (kind === "static" ? [place] : []));
  const neighbours: Neighbours = { bodies, surfaces, placesOfSurfaces, curveTouches: new Map(), frames: surfaces.map((surface) => surface?.box), bounds: new Float64Array(4 * bodies.length), listed: new Float64Array(4 * bodies.length), tickSeconds, placedSurfaces, pairs: [], surfacesNear: [] };
  surfaces.forEach((surface, place) => {
    if (surface !== undefined) {
      const { minX, maxX, minY, maxY } = surface.bounds;
      neighbours.bounds.set([minX, maxX, minY, maxY], 4 * place);
    }
  });
  measureMovers(neighbours);
  listNeighbours(neighbours);
  return neighbours;
}

// Look at the bodies where they are now; call it after they move and before asking about them.
export function measureNeighbours(neighbours: Neighbours): void {
  neighbours.curveTouches.clear();
  if (!measureMovers(neighbours)) {
    listNeighbours(neighbours);
    return;
  }
  for (const pair of neighbours.pairs) {
    pair.touching = undefined;
  }
}

// Returns whether every body is still in its room.
function measureMovers({ bodies, frames, bounds, listed }: Neighbours): boolean {
  let allInRoom = true;
  for (let place = 0; place < bodies.length; place += 1) {
    const body = bodies[place]!;
    if (body.kind === "static") {
      continue;
    }
    const { pose, shape } = body;
    const { x, y } = pose.positionMeters;
    let halfX: number;
    let halfY: number;
    if (shape.kind === "circle") {
      halfX = shape.radiusMeters;
      halfY = shape.radiusMeters;
    } else {
      const frame = boxFrame({ pose, shape });
      frames[place] = frame;
      halfX = Math.abs(frame.cosine) * frame.halfWidth + Math.abs(frame.sine) * frame.halfHeight;
      halfY = Math.abs(frame.sine) * frame.halfWidth + Math.abs(frame.cosine) * frame.halfHeight;
    }
    const at = 4 * place;
    bounds[at] = x - halfX;
    bounds[at + 1] = x + halfX;
    bounds[at + 2] = y - halfY;
    bounds[at + 3] = y + halfY;
    const room = listed[at + 2]!;
    allInRoom &&= Math.abs(x - listed[at]!) <= room && Math.abs(y - listed[at + 1]!) <= room;
  }
  return allInRoom;
}

// Lists the pairs from where the bodies are now, each with room for at least the travel given.
export function listNeighbours(neighbours: Neighbours, travelMeters = 0): void {
  const { bodies, surfaces, bounds, listed, tickSeconds } = neighbours;
  const count = bodies.length;
  const rooms = new Float64Array(4 * count);
  for (let place = 0; place < count; place += 1) {
    const body = bodies[place]!;
    const at = 4 * place;
    if (body.kind === "static") {
      rooms.set(bounds.subarray(at, at + 4), at);
      continue;
    }
    const { x, y } = body.pose.positionMeters;
    const { linearMetersPerSecond: velocity } = body.velocity;
    const room = travelMeters + ROOM_METERS + 1.5 * tickSeconds * Math.hypot(velocity.x, velocity.y);
    const reach = reachMeters(body) + room;
    listed[at] = x;
    listed[at + 1] = y;
    listed[at + 2] = room;
    rooms[at] = x - reach;
    rooms[at + 1] = x + reach;
    rooms[at + 2] = y - reach;
    rooms[at + 3] = y + reach;
  }

  // Its place among the fixed ones, or −1 for a moving body.
  const fixedPlaces = new Int32Array(count).fill(-1);
  neighbours.placesOfSurfaces.forEach((place, surface) => {
    fixedPlaces[place] = surface;
  });
  const pairs: NearPair[] = [];
  const surfacesNear: number[][] = bodies.map(() => []);
  for (let first = 0; first < count; first += 1) {
    const firstSurface = fixedPlaces[first]!;
    const firstIsTrack = surfaces[first]?.track !== undefined;
    const firstIsMovingBox = firstSurface < 0 && bodies[first]!.shape.kind === "box";
    const minX = rooms[4 * first]! - BOUNDS_SLACK_METERS;
    const maxX = rooms[4 * first + 1]! + BOUNDS_SLACK_METERS;
    const minY = rooms[4 * first + 2]! - BOUNDS_SLACK_METERS;
    const maxY = rooms[4 * first + 3]! + BOUNDS_SLACK_METERS;
    for (let second = first + 1; second < count; second += 1) {
      const secondSurface = fixedPlaces[second]!;
      if (firstSurface >= 0 && secondSurface >= 0) {
        continue;
      }
      // A box can count as touching a track from outside the track's bounds.
      if ((firstIsTrack || (firstIsMovingBox && secondSurface >= 0)) && isBoxOnTrack(neighbours, first, second)) {
        if (isClearOfTrack(neighbours, first, second, Math.SQRT2 * listed[4 * (firstIsTrack ? second : first) + 2]!)) {
          continue;
        }
      } else {
        const at = 4 * second;
        if (rooms[at]! > maxX || rooms[at + 1]! < minX || rooms[at + 2]! > maxY || rooms[at + 3]! < minY) {
          continue;
        }
      }
      pairs.push({ first, second, touching: undefined });
      if (firstSurface >= 0) {
        surfacesNear[second]!.push(firstSurface);
      } else if (secondSurface >= 0) {
        surfacesNear[first]!.push(secondSurface);
      }
    }
  }
  neighbours.pairs = pairs;
  neighbours.surfacesNear = surfacesNear;
}

function isBoxOnTrack({ bodies, surfaces }: Neighbours, first: number, second: number): boolean {
  return surfaces[first] === undefined ? bodies[first]!.shape.kind === "box" && surfaces[second]?.track !== undefined : bodies[second]!.shape.kind === "box" && surfaces[first]?.track !== undefined;
}

function isClearOfTrack({ bodies, surfaces }: Neighbours, first: number, second: number, roomMeters: number): boolean {
  const track = (surfaces[first] ?? surfaces[second])?.track;
  const { pose, shape } = bodies[surfaces[first] === undefined ? first : second]!;
  return track === undefined || shape.kind !== "box" || boxClearOfTrack({ pose, shape }, track, roomMeters);
}

// Whether a body stays in its room if its centre moves this far from where it is now.
export function staysInRoom({ bodies, listed }: Neighbours, place: number, travelMeters: number): boolean {
  const { x, y } = bodies[place]!.pose.positionMeters;
  const at = 4 * place;
  const room = listed[at + 2]!;
  return Math.abs(x - listed[at]!) + travelMeters <= room && Math.abs(y - listed[at + 1]!) + travelMeters <= room;
}

// Where a box touches a fixed line or circle, where it was last measured; found once until the next measurement.
export function boxCurveTouches({ bodies, frames, placesOfSurfaces, curveTouches }: Neighbours, place: number, surface: number): readonly BoxTrackContact[] {
  const key = place * placesOfSurfaces.length + surface;
  let touches = curveTouches.get(key);
  if (touches === undefined) {
    const box = bodies[place]!;
    const curve = bodies[placesOfSurfaces[surface]!]!;
    touches = box.shape.kind === "box" && curve.shape.kind !== "box" ? boxCurveContacts({ pose: box.pose, shape: box.shape }, frames[place]!, { pose: curve.pose, shape: curve.shape }) : [];
    curveTouches.set(key, touches);
  }
  return touches;
}

// Whether two bodies surely do not touch where they were last measured.
export function isApart(neighbours: Neighbours, { first, second }: NearPair): boolean {
  if ((neighbours.surfaces[first] !== undefined || neighbours.surfaces[second] !== undefined) && isBoxOnTrack(neighbours, first, second)) {
    return isClearOfTrack(neighbours, first, second, 0);
  }
  const { bounds } = neighbours;
  const a = 4 * first;
  const b = 4 * second;
  return bounds[a]! - bounds[b + 1]! > BOUNDS_SLACK_METERS || bounds[b]! - bounds[a + 1]! > BOUNDS_SLACK_METERS || bounds[a + 2]! - bounds[b + 3]! > BOUNDS_SLACK_METERS || bounds[b + 2]! - bounds[a + 3]! > BOUNDS_SLACK_METERS;
}

// Whether contactsBetween would find a touching point between them, tested once until the next measurement.
export function areTouching(neighbours: Neighbours, pair: NearPair): boolean {
  pair.touching ??= !isApart(neighbours, pair) && findTouch(neighbours, pair);
  return pair.touching;
}

function findTouch(neighbours: Neighbours, pair: NearPair): boolean {
  const { bodies, frames } = neighbours;
  const first = bodies[pair.first]!;
  const second = bodies[pair.second]!;
  if (first.shape.kind === "circle") {
    return ballTouches(first, first.shape.radiusMeters, second);
  }
  if (second.shape.kind === "circle") {
    return ballTouches(second, second.shape.radiusMeters, first);
  }
  const frameA = frames[pair.first];
  const frameB = frames[pair.second];
  if (frameA !== undefined && frameB !== undefined) {
    return boxesTouch(frameA, frameB);
  }
  const boxIsFirst = frameA !== undefined;
  return boxCurveTouches(neighbours, boxIsFirst ? pair.first : pair.second, neighbours.placesOfSurfaces.indexOf(boxIsFirst ? pair.second : pair.first)).length > 0;
}
