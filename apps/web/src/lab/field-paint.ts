// Paints particles, charged balls, worlds and field regions on the canvas, in the colours of the look the zoom gives.
import type { Body, FieldRegion, Vector2 } from "@eureka/contracts";
import type { Graphics } from "pixi.js";
import { chargedBall, coil, holdingPin, needle, particle, PARTICLE_TONES, plate, potentialSteps, type Sides } from "./art/fields.js";
import { paintPieces, type Piece } from "./art/pieces.js";
import { inksAt, mix, TONES, type Tone } from "./art/palette.js";
import { EARTH_GROUND, otherGround, planet, satellite, type WorldKind } from "./art/worlds.js";
import { isRocky } from "./field-art.js";
import { isFixedBall, isPlanet, isPoint, isSatellite, particleOf } from "./field-objects.js";
import { bodyPigment, HUGE_PIXELS, type BallPigment, type BoxPaint, type HugeCirclePaint } from "./materials.js";

const toneFrom = ({ fill, light, shade }: BallPigment): Tone => ({ rim: fill, lit: light, side: mix(fill, shade, .7) });
const worldOf = (entity: Body, pigment: BallPigment): WorldKind => entity.color === undefined ? "earth" : isRocky(pigment.fill) ? "rocky" : "gas";

// The whole drawing of a particle, satellite, planet or charged ball; undefined for what is drawn as a plain ball.
function ownPieces(entity: Body, radius: number, ring: number | undefined, pigment: BallPigment, pixelsPerMeter: number): Piece[] | undefined {
  const { dark, halo } = inksAt(pixelsPerMeter);
  const own = entity.color === undefined ? undefined : toneFrom(pigment);
  const kind = particleOf(entity);

  if (kind !== undefined) {
    return particle(kind, radius, ring === undefined ? undefined : radius + ring, dark, own);
  }

  if (isSatellite(entity)) {
    return satellite(radius, own ?? TONES.amber, dark ? halo : 0x38404f);
  }

  if (isPlanet(entity)) {
    return radius >= 5 ? planet(worldOf(entity, pigment), radius, pigment) : undefined;
  }

  const charge = entity.chargeCoulombs ?? 0;
  return charge === 0 || isPoint(entity) ? undefined : chargedBall(radius, charge, own ?? (charge > 0 ? TONES.red : TONES.blue), dark, isFixedBall(entity));
}

// Paints that drawing, if there is one. `detail` is the share of its picture a particle shows over its plain dot.
export function paintOwn(g: Graphics, entity: Body, { radius, ring, detail = 1 }: { readonly radius: number; readonly ring?: number; readonly detail?: number }, pigment: BallPigment, pixelsPerMeter: number): void {
  const pieces = ownPieces(entity, radius, ring, pigment, pixelsPerMeter);

  if (pieces === undefined) {
    return;
  }

  const kind = particleOf(entity);
  if (detail < 1) g.circle(0, 0, radius).fill({ color: kind === undefined || entity.color !== undefined ? pigment.fill : PARTICLE_TONES[kind].rim, alpha: Math.min(1, 2 - 2 * detail) });
  if (detail > 0) paintPieces(g, detail === 1 ? pieces : pieces.map((piece) => ({ ...piece, alpha: (piece.alpha ?? 1) * detail })));
}

// The pin of a ball held in place.
export function paintPin(g: Graphics, entity: Body, radius: number, pixelsPerMeter: number): void {
  const { dark, halo } = inksAt(pixelsPerMeter);
  if (radius >= 5 && isFixedBall(entity) && !isPoint(entity) && !isPlanet(entity) && particleOf(entity) === undefined) paintPieces(g, holdingPin(radius, dark, halo));
}

// Even places along one side of a region, at least one however small it is, and only those on the canvas.
function placesAlong(from: number, to: number, spacing: number, visibleFrom: number, visibleTo: number): number[] {
  const count = Math.max(1, Math.round((to - from) / spacing));
  const step = (to - from) / count;
  const first = Math.max(0, Math.floor((visibleFrom - from) / step));
  const last = Math.min(count - 1, Math.ceil((visibleTo - from) / step));
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => from + (first + index + 0.5) * step);
}

const NEEDLE_SPACING_PIXELS = 46;
// How far past the canvas a huge region's sides are cut off.
const CUT_PIXELS = 100;

export function paintRegion(g: Graphics, { edges, drawn, visible }: BoxPaint, region: FieldRegion, pixelsPerMeter: number): void {
  const { dark, ink } = inksAt(pixelsPerMeter);
  const part: Sides = drawn === edges ? edges : {
    left: Math.max(edges.left, visible.left - CUT_PIXELS), right: Math.min(edges.right, visible.right + CUT_PIXELS),
    top: Math.max(edges.top, visible.top - CUT_PIXELS), bottom: Math.min(edges.bottom, visible.bottom + CUT_PIXELS),
  };
  const field = region.electricFieldNewtonsPerCoulomb;

  if (field === undefined) {
    paintPieces(g, coil(edges, part, Math.sign(region.magneticFieldTeslas ?? 0), dark));
    return;
  }

  const size = Math.hypot(field.x, field.y);
  // Down is positive on the canvas.
  const along = size === 0 ? undefined : [field.x / size, -field.y / size] as const;
  paintPieces(g, potentialSteps(edges, part, along, dark));

  if (along === undefined) {
    return;
  }

  const [ux, uy] = along;

  // More signs where the field crosses a side more squarely; plus where it leaves the side, minus where it arrives.
  for (const [outX, outY] of [[0, -1], [0, 1], [-1, 0], [1, 0]] as const) {
    const across = outX * ux + outY * uy;
    if (Math.abs(across) < .03) continue;
    const places = outX === 0 ? placesAlong(edges.left, edges.right, 34 / Math.abs(across), visible.left, visible.right) : placesAlong(edges.top, edges.bottom, 34 / Math.abs(across), visible.top, visible.bottom);
    paintPieces(g, plate(edges, part, outX, outY, across < 0, places));
  }

  const half = Math.max(5, Math.min(14, Math.min(edges.right - edges.left, edges.bottom - edges.top) * .2));
  const angle = Math.atan2(uy, ux);
  const halo = dark ? 0x4b4266 : 0xe6d8e4;

  for (const x of placesAlong(edges.left, edges.right, NEEDLE_SPACING_PIXELS, visible.left, visible.right)) {
    for (const y of placesAlong(edges.top, edges.bottom, NEEDLE_SPACING_PIXELS, visible.top, visible.bottom)) {
      paintPieces(g, needle(x, y, angle, half, ink, halo));
    }
  }
}

// At this many pixels of radius a planet seen from space has turned into the ground one stands on.
const GROUND_WHOLE_PIXELS = 60_000;
// Beyond this the curve of the ground is lost to rounding, so it is drawn flat in one colour.
const GROUND_LAYERS_PIXELS = 1e12;

export const groundOf = (entity: Body) => entity.color === undefined ? EARTH_GROUND : otherGround(bodyPigment(entity, 0));

// The ground where the canvas shows it: a flat strip to stand on over plain layers of soil.
function paintPlanetGround(g: Graphics, { area, edge, center, radius }: HugeCirclePaint, pigment: BallPigment, isEarth: boolean, alpha: number): void {
  const colors = isEarth ? EARTH_GROUND : otherGround(pigment);
  g.poly([...area]).fill({ color: colors.soil, alpha });

  if (edge.length === 0) return;

  if (radius > GROUND_LAYERS_PIXELS) {
    g.poly([...edge], false).stroke({ color: colors.face, width: 6, alpha });
    return;
  }

  const distance = Math.hypot(center.x, center.y);
  const inward = { x: center.x / distance, y: center.y / distance };
  const gap = distance - radius;
  const reach = Math.abs((edge[0]?.x ?? 0) * inward.y - (edge[0]?.y ?? 0) * inward.x);
  const at = (across: number, depth: number): Vector2 => {
    const deep = gap + depth + across * across / (radius + Math.sqrt(radius * radius - across * across));
    return { x: inward.x * deep - inward.y * across, y: inward.y * deep + inward.x * across };
  };
  const side = (depth: number) => Array.from({ length: 65 }, (_, index) => at(reach * (index / 32 - 1), depth));
  const strip = (from: number, to: number, color: number) => g.poly([...side(from), ...side(to).reverse()]).fill({ color, alpha });

  strip(120, 180, colors.deep);
  strip(270, 340, colors.deep);
  strip(0, 30, colors.face);
  strip(26, 30, mix(colors.face, colors.low, .5));
  strip(0, 9, colors.top);
}

export function paintHugePlanet(g: Graphics, entity: Body, part: HugeCirclePaint, pigment: BallPigment): void {
  // Read here: the two files import each other.
  const from = HUGE_PIXELS / 2;
  const along = Math.max(0, Math.min(1, Math.log(part.radius / from) / Math.log(GROUND_WHOLE_PIXELS / from)));
  const share = along * along * (3 - 2 * along);
  if (share < 1) paintPieces(g, planet(worldOf(entity, pigment), part.radius, pigment, 1 - share), part.center.x, part.center.y);
  if (share > 0) paintPlanetGround(g, part, pigment, entity.color === undefined, share);
}
