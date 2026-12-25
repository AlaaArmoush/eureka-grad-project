// Follows the light of a scene's lamps through its mirrors, lenses, glass, sensors and bodies, for drawing rays and
// reading sensors. Light arrives at once, so the app asks with the bodies' current positions; it never changes a run.
// Everything light can meet is laid out once as lines, arcs, discs and boxes; each ray then goes from one nearest
// meeting to the next, found exactly, until it is stopped, escapes or reaches a limit. A ray always knows which glass
// piece it is in, so a face is only ever crossed from the side the ray is on.
import type { LightElement, OpticalTrace, RayHit, RaySegment, SceneDefinition, SnapshotBody, TracedRay, Vector2 } from "@eureka/contracts";
import { ROUNDING, goesOnInside, metersOutside, placeGlass, type GlassPiece } from "./glass.js";
import { placeTrack } from "./track.js";

const MAXIMUM_HITS_PER_RAY = 32;
const MAXIMUM_SEGMENTS_PER_TRACE = 4096;
// Of its light's power, which is 1.
const WEAKEST_RAY_POWER = 1e-4;

// Seen from both sides and without thickness; the axis is its normal.
interface LineShape {
  readonly kind: "line";
  readonly centre: Vector2;
  readonly axis: Vector2;
  readonly halfMeters: number;
}

// Also seen from both sides. The middle is the unit vector from the circle's centre to the middle of the arc.
interface ArcShape {
  readonly kind: "arc";
  readonly centre: Vector2;
  readonly radiusMeters: number;
  readonly middle: Vector2;
  readonly halfSweepRadians: number;
}

// Discs and boxes are opaque all through, so light only ever meets them from outside.
interface DiscShape {
  readonly kind: "disc";
  readonly centre: Vector2;
  readonly radiusMeters: number;
}

interface BoxShape {
  readonly kind: "box";
  readonly centre: Vector2;
  readonly cosine: number;
  readonly sine: number;
  readonly halfWidth: number;
  readonly halfHeight: number;
}

interface SensorReading {
  readonly sensorId: string;
  power: number;
}

interface Surface {
  readonly objectId: string;
  readonly shape: LineShape | ArcShape | DiscShape | BoxShape;
  // The largest number in the shape, which sets how coarsely it is rounded.
  readonly largestMeters: number;
  // Zero blocks light.
  readonly reflectivity: number;
  // Only on a sensor.
  readonly reading: SensorReading | undefined;
}

// Where a ray is now and where it is going.
interface RayState {
  x: number;
  y: number;
  directionX: number;
  directionY: number;
  // How it was going when it came to this point, which tells its side of anything else that touches here; zero at the light.
  arrivalX: number;
  arrivalY: number;
  left: Surface | GlassPiece | undefined; // what it has just met here
  glass: GlassPiece | undefined; // the piece it is inside; none is air
  largestMeters: number; // the largest number met on the way
}

// The nearest meeting found so far, with a surface or with a face of a glass piece; one record serves the whole trace.
interface Meeting {
  surface: Surface | undefined;
  glass: GlassPiece | undefined;
  meters: number;
  x: number;
  y: number;
  normalX: number;
  normalY: number;
}

interface Tally {
  segments: number;
  absorbed: number;
  escaped: number;
  untraced: number;
  complete: boolean;
}

function makeSurface(objectId: string, shape: Surface["shape"], reflectivity: number, reading?: SensorReading): Surface {
  const sizeMeters = shape.kind === "line" ? shape.halfMeters : shape.kind === "box" ? Math.max(shape.halfWidth, shape.halfHeight) : shape.radiusMeters;
  return { objectId, shape, largestMeters: Math.max(Math.abs(shape.centre.x), Math.abs(shape.centre.y), sizeMeters), reflectivity, reading };
}

// Optical elements come first, so a mirror or sensor lying on a body's face is met before the body.
function layOutSurfaces(scene: SceneDefinition, bodies: readonly SnapshotBody[], readings: SensorReading[]): Surface[] {
  const surfaces: Surface[] = [];
  for (const element of scene.optics ?? []) {
    if (element.kind !== "mirror" && element.kind !== "sensor") {
      continue;
    }
    const line: LineShape = { kind: "line", centre: element.centerMeters, axis: { x: Math.cos(element.angleRadians), y: Math.sin(element.angleRadians) }, halfMeters: element.lengthMeters / 2 };
    if (element.kind === "mirror") {
      surfaces.push(makeSurface(element.id, line, element.reflectivity ?? 1));
    } else {
      const reading = { sensorId: element.id, power: 0 };
      readings.push(reading);
      surfaces.push(makeSurface(element.id, line, 0, reading));
    }
  }

  const poses = new Map(bodies.map((body) => [body.id, body.pose]));
  for (const body of scene.bodies) {
    const pose = poses.get(body.id);
    if (pose === undefined) {
      continue;
    }
    const { shape } = body;
    if (shape.kind === "track") {
      surfaces.push(...trackShapes(placeTrack({ pose, shape }).pieces).map((piece) => makeSurface(body.id, piece, 0)));
      continue;
    }
    const centre = pose.positionMeters;
    const reflectivity = "mirrored" in body && body.mirrored ? 1 : 0;
    surfaces.push(makeSurface(body.id, shape.kind === "circle"
      ? { kind: "disc", centre, radiusMeters: shape.radiusMeters }
      : { kind: "box", centre, cosine: Math.cos(pose.angleRadians), sine: Math.sin(pose.angleRadians), halfWidth: shape.widthMeters / 2, halfHeight: shape.heightMeters / 2 }, reflectivity));
  }
  return surfaces;
}

function trackShapes(pieces: ReturnType<typeof placeTrack>["pieces"]): (LineShape | ArcShape)[] {
  return pieces.map(({ start, end, startDirection, lengthMeters, arc }) => {
    if (arc === undefined) {
      return { kind: "line", centre: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }, axis: { x: -startDirection.y, y: startDirection.x }, halfMeters: lengthMeters / 2 };
    }
    const { centre, radiusMeters, turnSign } = arc;
    const halfSweepRadians = lengthMeters / radiusMeters / 2;
    const cosine = Math.cos(halfSweepRadians);
    const sine = turnSign * Math.sin(halfSweepRadians);
    // From the centre to the arc's start, then turned by half the sweep.
    const startX = turnSign * startDirection.y;
    const startY = -turnSign * startDirection.x;
    return { kind: "arc", centre, radiusMeters, middle: { x: startX * cosine - startY * sine, y: startX * sine + startY * cosine }, halfSweepRadians };
  });
}

// Whether a point lies inside a body, deeper than rounding.
function holdsPoint({ shape, largestMeters }: Surface, { x, y }: Vector2): boolean {
  const slack = ROUNDING * largestMeters;
  const fromX = x - shape.centre.x;
  const fromY = y - shape.centre.y;
  if (shape.kind === "disc") {
    return Math.hypot(fromX, fromY) < shape.radiusMeters - slack;
  }
  return shape.kind === "box" && Math.abs(shape.cosine * fromX + shape.sine * fromY) < shape.halfWidth - slack && Math.abs(shape.cosine * fromY - shape.sine * fromX) < shape.halfHeight - slack;
}

// Corners and ends: the end of a line or arc belongs to it and a box includes its edges, so nothing slips between
// touching pieces. Where two objects are met at the same place, the earlier in the layout counts, and glass comes last:
// a mirror, sensor or body lying on a glass face is met from both sides. At a corner of a box or of glass it is the face
// the ray meets more squarely, and if that is equal too, a box's left or right one or the glass's first.
function findNearest(ray: RayState, surfaces: readonly Surface[], pieces: readonly GlassPiece[], nearest: Meeting): void {
  nearest.surface = undefined;
  nearest.glass = undefined;
  nearest.meters = Infinity;
  for (const surface of surfaces) {
    const { shape } = surface;
    const slack = ROUNDING * Math.max(ray.largestMeters, surface.largestMeters);
    if (shape.kind === "arc") {
      meetArc(ray, surface, shape, slack, nearest);
    } else if (surface === ray.left) {
      // Nothing straight or bulging outward can be met twice in a row.
      continue;
    } else if (shape.kind === "line") {
      meetLine(ray, surface, shape, slack, nearest);
    } else if (shape.kind === "disc") {
      meetDisc(ray, surface, shape, slack, nearest);
    } else {
      meetBox(ray, surface, shape, slack, nearest);
    }
  }

  if (ray.glass !== undefined) {
    leaveGlass(ray, ray.glass, nearest);
    return;
  }
  for (const piece of pieces) {
    // Light that has just come out of a piece cannot run straight back into it.
    if (piece !== ray.left) {
      enterGlass(ray, piece, nearest);
    }
  }
}

function keep(nearest: Meeting, surface: Surface | undefined, glass: GlassPiece | undefined, meters: number, x: number, y: number, normalX: number, normalY: number): void {
  nearest.surface = surface;
  nearest.glass = glass;
  nearest.meters = meters;
  nearest.x = x;
  nearest.y = y;
  nearest.normalX = normalX;
  nearest.normalY = normalY;
}

function meetLine(ray: RayState, surface: Surface, { centre, axis, halfMeters }: LineShape, slack: number, nearest: Meeting): void {
  const facing = ray.directionX * axis.x + ray.directionY * axis.y;
  // Seen edge-on there is nothing to meet.
  if (Math.abs(facing) <= ROUNDING) {
    return;
  }
  const fromX = ray.x - centre.x;
  const fromY = ray.y - centre.y;
  const offMeters = fromX * axis.x + fromY * axis.y;
  let meters = -offMeters / facing;
  if (Math.abs(offMeters) <= slack) {
    // It touches the point the ray is at: met only if the ray goes on to the other side of it, and never if it came along it.
    if (Math.sign(facing) * (ray.arrivalX * axis.x + ray.arrivalY * axis.y) <= ROUNDING) {
      return;
    }
    meters = 0;
  }
  if (meters < 0 || meters >= nearest.meters - slack / Math.abs(facing)) {
    return;
  }
  const along = fromY * axis.x - fromX * axis.y + meters * (ray.directionY * axis.x - ray.directionX * axis.y);
  if (Math.abs(along) <= halfMeters + slack) {
    keep(nearest, surface, undefined, meters, centre.x - along * axis.y, centre.y + along * axis.x, axis.x, axis.y);
  }
}

function meetArc(ray: RayState, surface: Surface, arc: ArcShape, slack: number, nearest: Meeting): void {
  const { centre, radiusMeters } = arc;
  const fromX = ray.x - centre.x;
  const fromY = ray.y - centre.y;
  const passMeters = Math.abs(fromX * ray.directionY - fromY * ray.directionX);
  if (passMeters > radiusMeters + slack) {
    return;
  }
  const outward = fromX * ray.directionX + fromY * ray.directionY;
  const centreMeters = Math.hypot(fromX, fromY);
  if (surface === ray.left || Math.abs(centreMeters - radiusMeters) <= slack) {
    // The ray is on the circle, so one crossing is here and the other exactly this far on.
    const otherMeters = -2 * outward;
    if (surface !== ray.left && outward * (ray.arrivalX * fromX + ray.arrivalY * fromY) > 0) {
      meetArcAt(0, ray, surface, arc, slack, nearest);
    }
    if (otherMeters > slack) {
      meetArcAt(otherMeters, ray, surface, arc, slack, nearest);
    }
    return;
  }
  const halfChord = Math.sqrt(Math.max(0, (radiusMeters - passMeters) * (radiusMeters + passMeters)));
  // The crossing that loses no digits, then the other from their known product.
  const crossing = outward < 0 ? halfChord - outward : -halfChord - outward;
  meetArcAt(crossing, ray, surface, arc, slack, nearest);
  meetArcAt((centreMeters - radiusMeters) * (centreMeters + radiusMeters) / crossing, ray, surface, arc, slack, nearest);
}

function meetArcAt(meters: number, ray: RayState, surface: Surface, { centre, radiusMeters, middle, halfSweepRadians }: ArcShape, slack: number, nearest: Meeting): void {
  if (meters < 0 || meters >= nearest.meters - slack) {
    return;
  }
  const offsetX = ray.x - centre.x + meters * ray.directionX;
  const offsetY = ray.y - centre.y + meters * ray.directionY;
  const centreMeters = Math.hypot(offsetX, offsetY);
  const normalX = offsetX / centreMeters;
  const normalY = offsetY / centreMeters;
  const fromMiddle = Math.abs(Math.atan2(middle.x * normalY - middle.y * normalX, middle.x * normalX + middle.y * normalY));
  if ((fromMiddle - halfSweepRadians) * radiusMeters <= slack) {
    keep(nearest, surface, undefined, meters, centre.x + radiusMeters * normalX, centre.y + radiusMeters * normalY, normalX, normalY);
  }
}

function meetDisc(ray: RayState, surface: Surface, { centre, radiusMeters }: DiscShape, slack: number, nearest: Meeting): void {
  const fromX = ray.x - centre.x;
  const fromY = ray.y - centre.y;
  const outward = fromX * ray.directionX + fromY * ray.directionY;
  const passMeters = Math.abs(fromX * ray.directionY - fromY * ray.directionX);
  if (outward >= -slack || passMeters > radiusMeters + slack) {
    return;
  }
  const centreMeters = Math.hypot(fromX, fromY);
  const halfChord = Math.sqrt(Math.max(0, (radiusMeters - passMeters) * (radiusMeters + passMeters)));
  const meters = Math.max(0, (centreMeters - radiusMeters) * (centreMeters + radiusMeters) / (halfChord - outward));
  if (meters >= nearest.meters - slack) {
    return;
  }
  const offsetX = fromX + meters * ray.directionX;
  const offsetY = fromY + meters * ray.directionY;
  const hitMeters = Math.hypot(offsetX, offsetY);
  const normalX = offsetX / hitMeters;
  const normalY = offsetY / hitMeters;
  keep(nearest, surface, undefined, meters, centre.x + radiusMeters * normalX, centre.y + radiusMeters * normalY, normalX, normalY);
}

function meetBox(ray: RayState, surface: Surface, { centre, cosine, sine, halfWidth, halfHeight }: BoxShape, slack: number, nearest: Meeting): void {
  const fromX = ray.x - centre.x;
  const fromY = ray.y - centre.y;
  const localX = cosine * fromX + sine * fromY;
  const localY = cosine * fromY - sine * fromX;
  const directionX = cosine * ray.directionX + sine * ray.directionY;
  const directionY = cosine * ray.directionY - sine * ray.directionX;
  const speedX = Math.abs(directionX);
  const speedY = Math.abs(directionY);
  const alongWidth = speedY <= ROUNDING;
  const alongHeight = speedX <= ROUNDING;
  if ((alongHeight && Math.abs(localX) > halfWidth + slack) || (alongWidth && Math.abs(localY) > halfHeight + slack)) {
    return;
  }

  // When the ray comes between the left and right faces, when between the bottom and top ones, and when it leaves either.
  const towardX = Math.sign(directionX) * localX;
  const towardY = Math.sign(directionY) * localY;
  const enterX = alongHeight ? -Infinity : (-halfWidth - towardX) / speedX;
  const enterY = alongWidth ? -Infinity : (-halfHeight - towardY) / speedY;
  const leave = Math.min(alongHeight ? Infinity : (halfWidth - towardX) / speedX, alongWidth ? Infinity : (halfHeight - towardY) / speedY);
  const throughSide = Math.abs(enterX - enterY) <= slack ? speedX >= speedY : enterX > enterY;
  const enter = throughSide ? enterX : enterY;
  const speed = throughSide ? speedX : speedY;
  // Missed, behind the ray, or only touched where the ray starts and moves off.
  if (enter > leave + slack || enter * speed < -slack || leave <= slack) {
    return;
  }
  const meters = Math.max(0, enter);
  if (meters >= nearest.meters - slack / speed) {
    return;
  }

  const normalX = throughSide ? -Math.sign(directionX) : 0;
  const normalY = throughSide ? 0 : -Math.sign(directionY);
  const hitX = throughSide ? normalX * halfWidth : localX + meters * directionX;
  const hitY = throughSide ? localY + meters * directionY : normalY * halfHeight;
  keep(nearest, surface, undefined, meters, centre.x + cosine * hitX - sine * hitY, centre.y + sine * hitX + cosine * hitY, cosine * normalX - sine * normalY, sine * normalX + cosine * normalY);
}

// Whether a face replaces the one found so far as the one that is met: the later when entering, the earlier when leaving.
function isMetInstead(meters: number, speed: number, bestMeters: number, bestSpeed: number, slack: number, entering: boolean): boolean {
  if (Math.abs(meters - bestMeters) <= slack / Math.min(speed, bestSpeed)) {
    return speed > bestSpeed + ROUNDING;
  }
  return entering ? meters > bestMeters : meters < bestMeters;
}

// From inside. Only faces the ray heads out of count, so the one it has just left does not, and one next to it at a
// corner can be met at once.
function leaveGlass(ray: RayState, piece: GlassPiece, nearest: Meeting): void {
  const slack = ROUNDING * Math.max(ray.largestMeters, piece.largestMeters);
  let normal: Vector2 | undefined;
  let meters = Infinity;
  let speed = Infinity;
  // Until here anything else is met before the glass.
  let surelyOut = Infinity;
  for (const face of piece.faces) {
    const facing = ray.directionX * face.normal.x + ray.directionY * face.normal.y;
    if (facing <= ROUNDING) {
      continue;
    }
    const outside = metersOutside(piece, face, ray.x, ray.y);
    const faceMeters = Math.max(0, -outside / facing);
    surelyOut = Math.min(surelyOut, (slack - outside) / facing);
    if (normal === undefined || isMetInstead(faceMeters, facing, meters, speed, slack, false)) {
      normal = face.normal;
      meters = faceMeters;
      speed = facing;
    }
  }
  if (normal !== undefined && Math.max(surelyOut, meters) < nearest.meters) {
    keep(nearest, undefined, piece, meters, ray.x + meters * ray.directionX, ray.y + meters * ray.directionY, normal.x, normal.y);
  }
}

// From air. A ray that only touches a corner, or runs along a face, goes by; so does one along the join of two pieces.
function enterGlass(ray: RayState, piece: GlassPiece, nearest: Meeting): void {
  const slack = ROUNDING * Math.max(ray.largestMeters, piece.largestMeters);
  let normal: Vector2 | undefined;
  let meters = 0;
  let speed = 0;
  // The stretch that is deeper inside than rounding.
  let surelyIn = -Infinity;
  let surelyInUntil = Infinity;
  for (const face of piece.faces) {
    const facing = ray.directionX * face.normal.x + ray.directionY * face.normal.y;
    const outside = metersOutside(piece, face, ray.x, ray.y);
    if (Math.abs(facing) <= ROUNDING) {
      if (outside >= -slack) {
        return;
      }
    } else if (facing > 0) {
      surelyInUntil = Math.min(surelyInUntil, (-outside - slack) / facing);
    } else {
      const faceMeters = -outside / facing;
      surelyIn = Math.max(surelyIn, -(outside + slack) / facing);
      if (normal === undefined || isMetInstead(faceMeters, -facing, meters, speed, slack, true)) {
        normal = face.normal;
        meters = faceMeters;
        speed = -facing;
      }
    }
  }
  if (normal === undefined || surelyIn >= surelyInUntil || surelyInUntil <= 0 || surelyIn >= nearest.meters) {
    return;
  }
  meters = Math.max(0, meters);
  keep(nearest, undefined, piece, meters, ray.x + meters * ray.directionX, ray.y + meters * ray.directionY, normal.x, normal.y);
}

function traceRay(light: LightElement, start: Vector2, angleRadians: number, surfaces: readonly Surface[], pieces: readonly GlassPiece[], nearest: Meeting, tally: Tally): TracedRay {
  const segments: RaySegment[] = [];
  const hits: RayHit[] = [];
  const finish = (ended: TracedRay["ended"]): TracedRay => ({ lightId: light.id, segments, hits, ended });
  const ray: RayState = { x: start.x, y: start.y, directionX: Math.cos(angleRadians), directionY: Math.sin(angleRadians), arrivalX: 0, arrivalY: 0, left: undefined, glass: undefined, largestMeters: Math.max(Math.abs(start.x), Math.abs(start.y)) };
  let power = 1 / light.rayCount;

  // A body lets nothing out, mirrored or not: light that starts inside one stops where it starts.
  const around = surfaces.find((surface) => holdsPoint(surface, start));
  if (around !== undefined) {
    tally.segments += 1;
    tally.absorbed += power;
    segments.push({ startMeters: start, direction: { x: ray.directionX, y: ray.directionY }, endMeters: start, power });
    hits.push({ kind: "absorbed", objectId: around.objectId, pointMeters: start, incomingAngleRadians: 0 });
    return finish("absorbed");
  }

  // A light on a glass face starts in the piece it shines into, or in air when it shines out or along the face.
  ray.glass = pieces.find((piece) => goesOnInside(piece, start, { x: ray.directionX, y: ray.directionY }, ROUNDING * Math.max(ray.largestMeters, piece.largestMeters), -ROUNDING));

  let startMeters = start;
  for (;;) {
    if (hits.length === MAXIMUM_HITS_PER_RAY || tally.segments === MAXIMUM_SEGMENTS_PER_TRACE) {
      tally.untraced += power;
      tally.complete = false;
      return finish("cutOff");
    }

    const direction = { x: ray.directionX, y: ray.directionY };
    findNearest(ray, surfaces, pieces, nearest);
    tally.segments += 1;
    const { surface, glass, normalX, normalY } = nearest;
    const met = surface ?? glass;
    if (met === undefined) {
      segments.push({ startMeters, direction, power });
      tally.escaped += power;
      return finish("escaped");
    }

    const pointMeters = { x: nearest.x, y: nearest.y };
    segments.push({ startMeters, direction, endMeters: pointMeters, power });
    const facing = direction.x * normalX + direction.y * normalY;
    const across = Math.abs(direction.x * normalY - direction.y * normalX);
    const incomingAngleRadians = Math.atan2(across, Math.abs(facing));
    ray.directionX = direction.x - 2 * facing * normalX;
    ray.directionY = direction.y - 2 * facing * normalY;

    if (surface === undefined) {
      // Out of a piece the light goes straight into one that touches it here, without air in between. Such a shared face is
      // one hit, on the piece the light was in.
      const next = ray.glass === undefined ? glass : pieces.find((piece) => piece !== glass && goesOnInside(piece, pointMeters, direction, ROUNDING * Math.max(ray.largestMeters, met.largestMeters, piece.largestMeters), ROUNDING));
      // Snell with both sides divided by the first index: the part along the face stays, the part through it becomes this root.
      const indexRatio = (next?.refractiveIndex ?? 1) / (ray.glass?.refractiveIndex ?? 1);
      const throughSquared = facing * facing - (1 - indexRatio) * (1 + indexRatio);
      if (indexRatio < 1 && throughSquared <= ROUNDING) {
        // Exactly at the critical angle too.
        hits.push({ kind: "totallyReflected", objectId: met.objectId, pointMeters, incomingAngleRadians, outgoingAngleRadians: incomingAngleRadians });
      } else {
        const through = Math.sqrt(throughSquared);
        const added = Math.sign(facing) * through - facing;
        const length = Math.hypot(across, through);
        ray.directionX = (direction.x + added * normalX) / length;
        ray.directionY = (direction.y + added * normalY) / length;
        ray.glass = next;
        hits.push({ kind: "refracted", objectId: met.objectId, pointMeters, incomingAngleRadians, outgoingAngleRadians: Math.atan2(across, through) });
      }
    } else if (surface.reflectivity === 0) {
      hits.push({ kind: "absorbed", objectId: surface.objectId, pointMeters, incomingAngleRadians });
      if (surface.reading === undefined) {
        tally.absorbed += power;
        return finish("absorbed");
      }
      surface.reading.power += power;
      return finish("sensor");
    } else {
      hits.push({ kind: "reflected", objectId: surface.objectId, pointMeters, incomingAngleRadians, outgoingAngleRadians: incomingAngleRadians });
      const reflectedPower = power * surface.reflectivity;
      tally.absorbed += power - reflectedPower;
      power = reflectedPower;
      // Only a loss makes a ray too weak, however many rays share the light.
      if (surface.reflectivity < 1 && power < WEAKEST_RAY_POWER) {
        tally.untraced += power;
        return finish("tooWeak");
      }
    }

    if (nearest.meters > ROUNDING * ray.largestMeters || ray.left === undefined) {
      ray.arrivalX = direction.x;
      ray.arrivalY = direction.y;
    }
    ray.x = pointMeters.x;
    ray.y = pointMeters.y;
    ray.left = met;
    ray.largestMeters = Math.max(ray.largestMeters, Math.abs(ray.x), Math.abs(ray.y));
    startMeters = pointMeters;
  }
}

// Shapes and mirror surfaces come from the scene, current positions from the bodies. The scene must be a valid one.
export function traceOptics(scene: SceneDefinition, bodies: readonly SnapshotBody[]): OpticalTrace {
  const sensors: SensorReading[] = [];
  const surfaces = layOutSurfaces(scene, bodies, sensors);
  const pieces = (scene.optics ?? []).filter((element) => element.kind === "glass").map(placeGlass);
  const nearest: Meeting = { surface: undefined, glass: undefined, meters: Infinity, x: 0, y: 0, normalX: 0, normalY: 0 };
  const tally: Tally = { segments: 0, absorbed: 0, escaped: 0, untraced: 0, complete: true };
  const rays: TracedRay[] = [];

  for (const light of scene.optics ?? []) {
    if (light.kind !== "light" || light.off) {
      continue;
    }
    const { centerMeters, angleRadians, rayCount, beamWidthMeters, spreadRadians } = light;
    for (let index = 0; index < rayCount; index += 1) {
      // Rays that no segment is left for are only counted, so a huge ray count costs nothing.
      if (tally.segments === MAXIMUM_SEGMENTS_PER_TRACE) {
        tally.untraced += (rayCount - index) / rayCount;
        tally.complete = false;
        break;
      }
      // From −½ on the clockwise side to ½ on the counterclockwise side.
      const place = rayCount === 1 ? 0 : index / (rayCount - 1) - 0.5;
      const acrossMeters = place * beamWidthMeters;
      const start = { x: centerMeters.x - acrossMeters * Math.sin(angleRadians), y: centerMeters.y + acrossMeters * Math.cos(angleRadians) };
      rays.push(traceRay(light, start, angleRadians + place * spreadRadians, surfaces, pieces, nearest, tally));
    }
  }

  const sensorPower = sensors.reduce((total, sensor) => total + sensor.power, 0);
  return { rays, sensors, totals: { sensorPower, absorbedPower: tally.absorbed, escapedPower: tally.escaped, untracedPower: tally.untraced }, complete: tally.complete };
}
