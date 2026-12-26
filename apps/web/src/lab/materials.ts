import type { Body, FieldRegion, Vector2 } from "@eureka/contracts";
import type { Graphics } from "pixi.js";
import { CHARGE_MARK_REACH, chargeMarks, particleArt, pinArt, planetArt, satelliteArt, SATELLITE_SPAN, type ArtPiece } from "./field-art.js";
import { PARTICLE_TONES } from "./art/fields.js";
import { paintHugePlanet, paintOwn, paintPin, paintRegion } from "./field-paint.js";
import { isFixedBall, isPlanet, isPoint, isSatellite, particleOf, PARTICLES, type EditorObject } from "./field-objects.js";
import { cssColor } from "./object-style.js";
import { isGroundPlane } from "./sizes.js";
import { trackLengthMeters } from "./tracks.js";
import { BODY_TONES, TARGET_TONES, targetPieces, toneOfColor, type TargetState } from "./art/objects.js";
import { lineTone, TONES, inksAt, type Tone } from "./art/palette.js";
import { paintPieces } from "./art/pieces.js";
import { groundLook, quayPieces, railPieces, railSize, timberPieces, trackLook, wallLook, wallPieces, type Edges } from "./art/surfaces.js";

// Visible screen area expressed in the object's own drawing coordinates.
export interface PaintBounds {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

// Beyond this an object is drawn only where the canvas shows it, as a flat colour with its edge: drawn whole it crashes the page.
export const HUGE_PIXELS = 5000;

// A box in its own drawing coordinates: its true edges, the part to draw and the part on the canvas.
export interface BoxPaint {
  readonly edges: PaintBounds;
  readonly drawn: PaintBounds;
  readonly visible: PaintBounds;
}

// What of a huge circle the canvas shows, around the canvas centre: the filled part and the edge across it, if it is there.
export interface HugeCirclePaint {
  readonly area: readonly Vector2[];
  readonly edge: readonly Vector2[];
  readonly center: Vector2;
  readonly radius: number;
}

// How an entity is painted at this zoom.
export type EntityPaint =
  // `ring` is how far the drawing goes on outside the radius: a particle drawn larger than it is has a ring there, a charged ball its marks.
  // `detail` is the share of its picture a particle shows over its plain dot.
  | { readonly kind: "circle"; readonly radius: number; readonly ring?: number; readonly detail?: number }
  | { readonly kind: "hugeCircle"; readonly part: HugeCirclePaint }
  | { readonly kind: "box"; readonly box: BoxPaint }
  | { readonly kind: "track"; readonly lines: readonly (readonly Vector2[])[] };

// A round object under 3 pixels wide is a 5 pixel dot, so it can still be seen and clicked.
export function drawnRadiusPixels(radiusMeters: number, pixelsPerMeter: number): number {
  const radius = radiusMeters * pixelsPerMeter;
  return radius < 1.5 ? 2.5 : radius;
}

const PARTICLE_RING_PIXELS = 6;
// Among everyday objects a particle is a plain dot of this radius.
const PARTICLE_DOT_PIXELS = 3;
// It is that dot at the first zoom, the Room size of the menu, and its whole picture at the second.
const DOT_PIXELS_PER_METER = 80;
const PICTURE_PIXELS_PER_METER = 350;
const SATELLITE_LEAST_PIXELS = 25;
// A satellite keeps its parts much closer than a ball does its shading; past this one part fills the canvas.
export const SATELLITE_HUGE_PIXELS = 1e6;

// How much of a particle's picture the lab shows at a zoom, from 0 for a plain dot to 1.
export function particleDetail(pixelsPerMeter: number): number {
  const along = Math.max(0, Math.min(1, Math.log(pixelsPerMeter / DOT_PIXELS_PER_METER) / Math.log(PICTURE_PIXELS_PER_METER / DOT_PIXELS_PER_METER)));
  return along * along * (3 - 2 * along);
}

// A particle keeps the size of its picture, and a satellite that of a small one, until its true size is larger.
// `share` makes a particle's drawing smaller.
export function circlePaint(object: EditorObject, radiusMeters: number, pixelsPerMeter: number, detail = 1, share = 1): Extract<EntityPaint, { kind: "circle" }> {
  if (isSatellite(object)) {
    return { kind: "circle", radius: Math.max(SATELLITE_LEAST_PIXELS, SATELLITE_SPAN * radiusMeters * pixelsPerMeter) };
  }

  const particle = particleOf(object);
  const dot = particle === undefined ? 0 : PARTICLES[particle].dotRadiusPixels;
  const radius = radiusMeters * pixelsPerMeter;

  if (radius < dot) {
    return { kind: "circle", radius: share * (PARTICLE_DOT_PIXELS + detail * (dot - PARTICLE_DOT_PIXELS)), ring: detail * PARTICLE_RING_PIXELS, detail };
  }

  const hasMarks = particle === undefined && object.kind !== "target" && object.kind !== "region" && (object.chargeCoulombs ?? 0) !== 0 && radius >= 5;
  return { kind: "circle", radius: drawnRadiusPixels(radiusMeters, pixelsPerMeter), ...(hasMarks ? { ring: CHARGE_MARK_REACH } : {}) };
}

// How far a round object's drawing reaches from its centre.
export function circleReachPixels(object: EditorObject, radiusMeters: number, pixelsPerMeter: number, detail = 1, share = 1): number {
  const { radius, ring = 0 } = circlePaint(object, radiusMeters, pixelsPerMeter, detail, share);
  return radius + ring;
}

// Undefined when the circle misses the canvas. Its centre is measured from the canvas centre; `reach` is half the canvas diagonal.
export function hugeCirclePart(center: Vector2, radius: number, reach: number): HugeCirclePaint | undefined {
  const distance = Math.hypot(center.x, center.y);
  // From the canvas centre to the edge, negative inside the circle.
  const gap = distance - radius;

  if (gap > reach) {
    return undefined;
  }

  if (gap < -reach) {
    return { area: [{ x: -reach, y: -reach }, { x: reach, y: -reach }, { x: reach, y: reach }, { x: -reach, y: reach }], edge: [], center, radius };
  }

  const inward = { x: center.x / distance, y: center.y / distance };
  const at = (across: number, deep: number) => ({ x: inward.x * deep - inward.y * across, y: inward.y * deep + inward.x * across });
  const edge = Array.from({ length: 65 }, (_, index) => {
    const across = Math.min(reach, radius) * (index / 32 - 1);
    // The sagitta written without a difference of two huge numbers.
    return at(across, gap + across * across / (radius + Math.sqrt(radius * radius - across * across)));
  });
  return { area: [...edge, at(reach, 3 * reach), at(-reach, 3 * reach)], edge, center, radius };
}

// Pencil and pigment belong to the renderer; collision geometry stays exact.
export const sceneColors = {
  paper: 0xfff3d7,
  ink: 0x354b53,
  muted: 0x61747a,
  grid: 0x70a6b8,
  fineGrid: 0x8db6c0,
  axisX: 0xc44f36,
  axisY: 0x2264b0,
  projectile: 0xf36b3f,
  target: 0x087c56,
  reference: 0xc1402c,
  velocity: 0x2466da,
  momentum: 0xc26a12,
  trail: 0x7751b5,
  ground: 0x207949,
  ramp: 0x965d06,
  platform: 0x08758d,
  track: 0x3f4fa6,
  normal: 0x8f639a,
  gravity: 0x207949,
  friction: 0xc1402c,
  tension: 0x08758d,
  spring: 0xb3387f,
  drive: 0x7751b5,
  electric: 0x0b7f91,
  magnetic: 0x3f4fa6,
  planet: 0x207949,
  electricRegion: 0x0b7f91,
  magneticRegion: 0x6a4fb0,
  positive: PARTICLES.proton.color,
  negative: PARTICLES.electron.color,
  planetBody: 0x4d9fd0,
  planetGround: 0x66bd7d,
  satelliteBody: 0xe0a63c,
} as const;

// Small, fixed irregularities suggest pencil pressure without animation or drift.
// Endpoints are exact, including arrow tips and the top of a collision surface.
export function pencilLine(g: Graphics, x1: number, y1: number, x2: number, y2: number, color: number, width = 1.2, alpha = .85): void {
  const length = Math.hypot(x2 - x1, y2 - y1);
  if (length < .01) return;
  const normalX = -(y2 - y1) / length;
  const normalY = (x2 - x1) / length;
  g.moveTo(x1, y1).lineTo(x2, y2).stroke({ color, width: width + 1.6, alpha: alpha * .12, cap: "round" });
  const segments = Math.max(2, Math.ceil(length / 18));
  g.moveTo(x1, y1);
  for (let index = 1; index <= segments; index++) {
    const amount = index / segments;
    const pressure = index === segments ? 0 : Math.sin(index * 2.17) * .38;
    g.lineTo(x1 + (x2 - x1) * amount + normalX * pressure, y1 + (y2 - y1) * amount + normalY * pressure);
  }
  g.stroke({ color, width, alpha, cap: "round", join: "round" });
}

// One pigment per ball, so several balls in a scene can be told apart. The first is the original orange.
export interface BallPigment {
  readonly fill: number;
  readonly shade: number;
  readonly light: number;
  readonly edge: number;
}

const ORANGE_PIGMENT: BallPigment = { fill: 0xf36b3f, shade: 0xb13b2b, light: 0xffc76d, edge: 0xbe432b };

export const BALL_PIGMENTS: readonly BallPigment[] = [
  ORANGE_PIGMENT,
  { fill: 0x8a63d2, shade: 0x4e2d91, light: 0xd2bfff, edge: 0x5d3aa6 },
  { fill: 0x1fa79a, shade: 0x0e5d55, light: 0x9ff0e4, edge: 0x137a70 },
  { fill: 0xd9478f, shade: 0x8f2156, light: 0xffb3d6, edge: 0xa52a66 },
  { fill: 0xe0a21a, shade: 0x8a5c05, light: 0xffe597, edge: 0xa8720a },
];

const COLOR_TEXT = /^#[0-9a-f]{6}$/i;

export function mixColors(from: number, to: number, amount: number): number {
  const channel = (shift: number) => Math.round((from >> shift & 255) * (1 - amount) + (to >> shift & 255) * amount) << shift;
  return channel(16) | channel(8) | channel(0);
}

function lightness(color: number): number {
  return ((color >> 16 & 255) * .2126 + (color >> 8 & 255) * .7152 + (color & 255) * .0722) / 255;
}

// A chosen colour gives the same shade, highlight and pencil edge as the built-in pigments; the edge stays dark enough to read on paper.
export function colorPigment(text: string): BallPigment {
  const fill = parseInt(text.slice(1), 16);
  return { fill, shade: mixColors(fill, 0x1a0f10, .45), light: mixColors(fill, 0xffffff, .6), edge: mixColors(fill, 0, Math.max(.26, 1 - .45 / Math.max(lightness(fill), .01))) };
}

// The colour that says what a body is: which particle, a planet, or the sign of a charged ball. Undefined for the rest.
function fieldColor(entity: Body): number | undefined {
  const particle = particleOf(entity);

  if (particle !== undefined) {
    return PARTICLES[particle].color;
  }

  if (isPlanet(entity)) {
    return sceneColors.planetBody;
  }

  if (isSatellite(entity)) {
    return sceneColors.satelliteBody;
  }

  const charge = entity.shape.kind === "circle" ? entity.chargeCoulombs ?? 0 : 0;
  return charge === 0 ? undefined : charge > 0 ? sceneColors.positive : sceneColors.negative;
}

// The pigment a body is drawn in: its own colour, the one that says what it is, or the one its place among the scene's balls gives it.
export function bodyPigment(entity: Body, ballIndex: number): BallPigment {
  if (entity.color !== undefined && COLOR_TEXT.test(entity.color)) {
    return colorPigment(entity.color);
  }

  const color = fieldColor(entity);

  if (color === undefined) {
    return ballPigment(ballIndex);
  }

  // A particle is one flat colour, trail and arrows too.
  return particleOf(entity) === undefined ? colorPigment(cssColor(color)) : { ...colorPigment(cssColor(color)), edge: color };
}

// The nth ball in a scene gets the nth pigment, repeating after the last.
export function ballPigment(index: number): BallPigment {
  return BALL_PIGMENTS[Math.max(0, index) % BALL_PIGMENTS.length] ?? ORANGE_PIGMENT;
}

// The three tones a body is drawn in: from its own colour, from the sign of its charge, or from its place among the scene's balls.
export function bodyTone(entity: Body, ballIndex: number): Tone {
  return entity.color !== undefined && COLOR_TEXT.test(entity.color) ? toneOfColor(parseInt(entity.color.slice(1), 16)) : naturalTone(entity, ballIndex);
}

// The tones it has until a colour is chosen for it.
function naturalTone(entity: Body, ballIndex: number): Tone {
  const particle = particleOf(entity);
  const charge = entity.shape.kind === "circle" ? entity.chargeCoulombs ?? 0 : 0;
  const color = fieldColor(entity);

  if (particle !== undefined) {
    return PARTICLE_TONES[particle];
  }

  if (color !== undefined) {
    return isPlanet(entity) || isSatellite(entity) ? toneOfColor(color) : charge > 0 ? TONES.red : TONES.blue;
  }

  if (entity.kind === "static" && entity.shape.kind !== "circle") {
    return entity.id.toLowerCase().includes("ramp") ? TONES.amber : TONES.teal;
  }

  return BODY_TONES[Math.max(0, ballIndex) % BODY_TONES.length] ?? TONES.coral;
}

export const isQuay = (entity: Body): boolean => entity.kind === "static" && entity.shape.kind === "box" && (isGroundPlane(entity) || entity.id.toLowerCase().includes("ground"));

export function groundColors(entity: Body, dark: boolean) {
  const custom = entity.color !== undefined && COLOR_TEXT.test(entity.color) ? wallLook(bodyTone(entity, 0), dark) : undefined;
  return { ...groundLook(dark), ...(custom === undefined ? {} : { top: custom.top, face: custom.face, low: custom.low }) };
}

export function trackColors(entity: Body, dark: boolean) {
  const tone = entity.color !== undefined && COLOR_TEXT.test(entity.color) ? bodyTone(entity, 0) : undefined;
  return tone === undefined ? trackLook(dark) : { top: tone.lit, brace: tone.rim, low: tone.side };
}

// The colour an object is known by in the panels: its swatch in the scene list, as the canvas shows it on a light look.
export function swatchColor(entity: EditorObject, bodies: readonly Body[], ballColours: ReadonlyMap<string, number>): string {
  return entity.kind !== "target" && entity.kind !== "region" && entity.color !== undefined && COLOR_TEXT.test(entity.color) ? cssColor(bodyTone(entity, 0).rim) : originalColor(entity, bodies, ballColours);
}

// The colour an object has until one is chosen for it. Until the canvas has given a ball its colour, it is the one its place will get.
export function originalColor(entity: EditorObject, bodies: readonly Body[], ballColours: ReadonlyMap<string, number>): string {
  if (entity.kind === "target" || entity.kind === "region") {
    return cssColor(entity.kind === "target" ? TONES.red.rim : regionColor(entity.region));
  }

  const ballIndex = ballColours.get(entity.id) ?? bodies.filter((body) => body.kind === "dynamic").findIndex((body) => body.id === entity.id);
  if (fieldColor(entity) !== undefined || entity.kind === "dynamic" || entity.shape.kind === "circle") {
    return cssColor(naturalTone(entity, ballIndex).rim);
  }

  return cssColor(isQuay(entity) ? groundLook(false).face : entity.shape.kind === "track" ? trackLook(false).brace : wallLook(naturalTone(entity, 0), false).face);
}

// The colour of words about an object on the canvas.
export function objectColor(entity: EditorObject, ballIndex: number, pixelsPerMeter: number): number {
  const inks = inksAt(pixelsPerMeter);

  if (entity.kind === "region") {
    return entity.region.electricFieldNewtonsPerCoulomb === undefined ? inks.magnetic : inks.electric;
  }

  if (entity.kind === "target") {
    return lineTone(TONES.red, inks);
  }

  if (isQuay(entity)) {
    return inks.ink;
  }

  return lineTone(entity.kind === "static" && entity.shape.kind === "track" && entity.color === undefined ? { lit: trackLook(true).top, rim: trackLook(false).brace, side: trackLook(false).low } : bodyTone(entity, ballIndex), inks);
}

function regionColor(region: FieldRegion): number {
  return region.electricFieldNewtonsPerCoulomb === undefined ? sceneColors.magneticRegion : sceneColors.electricRegion;
}

function drawnRect(g: Graphics, { drawn }: BoxPaint): Graphics {
  return g.rect(drawn.left, drawn.top, drawn.right - drawn.left, drawn.bottom - drawn.top);
}

// A fixed wall or ramp keeps its top course on whichever of its two long faces looks up.
function paintSurface(g: Graphics, entity: Body, { edges, drawn }: BoxPaint, dark: boolean, angle: number): void {
  const flip = Math.cos(angle) < -1e-9 ? -1 : 1;
  const turned = (box: Edges): Edges => flip === 1 ? box : { left: -box.right, right: -box.left, top: -box.bottom, bottom: -box.top };
  const pieces = isQuay(entity) ? quayPieces(turned(edges), turned(drawn), groundColors(entity, dark))
    : (entity.id.toLowerCase().includes("ramp") ? timberPieces : wallPieces)(turned(edges), turned(drawn), wallLook(bodyTone(entity, 0), dark));
  paintPieces(g, flip === 1 ? pieces : pieces.map((piece) => piece.kind === "fill" || piece.kind === "line" ? { ...piece, shape: piece.shape.map(([x, y]) => [-x, -y] as const) } : { ...piece, x: -piece.x, y: -piece.y }));
}

function paintHugeCircle(g: Graphics, { area, edge }: HugeCirclePaint, fill: number, alpha: number, edgeColor: number): void {
  g.poly([...area]).fill({ color: fill, alpha });
  if (edge.length > 0) g.poly([...edge], false).stroke({ color: edgeColor, width: 1.3 });
}

// A white + or −, as strokes over about half the size given.
function paintSign(g: Graphics, charge: number, radius: number): void {
  if (charge === 0) return;
  const reach = radius * .5;
  g.moveTo(-reach, 0).lineTo(reach, 0);
  if (charge > 0) g.moveTo(0, -reach).lineTo(0, reach);
  g.stroke({ color: 0xffffff, width: Math.max(1.2, radius * .26), cap: "round" });
}

// The whole drawing of a particle, satellite or planet; undefined for what is drawn as a ball.
export function ownArt(entity: Body, { radius, ring }: { readonly radius: number; readonly ring?: number }, pigment: BallPigment): ArtPiece[] | undefined {
  const particle = particleOf(entity);
  return particle !== undefined ? particleArt(particle, radius, ring === undefined ? undefined : radius + ring, pigment)
    : isSatellite(entity) ? satelliteArt(radius, pigment)
    : isPlanet(entity) && radius >= 5 ? planetArt(radius, pigment, entity.color === undefined)
    : undefined;
}

// What goes around a ball: its spread charge, and the pin of one held in place.
export function ballMarks(entity: Body, radius: number, pigment: BallPigment): ArtPiece[] {
  const charge = entity.chargeCoulombs ?? 0;
  const held = isFixedBall(entity);
  return radius < 5 || isPoint(entity) || isPlanet(entity) || particleOf(entity) !== undefined ? [] : [...(charge === 0 ? [] : chargeMarks(radius, charge, pigment.edge, held)), ...(held ? pinArt(radius) : [])];
}

// What is not one of the shared drawings of moving things: the fixed things, targets, fields, particles, and the marks on a charged body.
// A wall or ramp is drawn for its angle on screen.
export function paintEntity(g: Graphics, entity: EditorObject, paint: EntityPaint, target: TargetState, pigment: BallPigment, tone: Tone, pulley: boolean, pixelsPerMeter: number, angle: number): void {
  g.clear();
  if (entity.kind === "region") {
    if (paint.kind === "box") paintRegion(g, paint.box, entity.region, pixelsPerMeter);
    return;
  }
  const { dark } = inksAt(pixelsPerMeter);
  const charge = entity.kind === "target" ? 0 : entity.chargeCoulombs ?? 0;
  switch (paint.kind) {
    case "circle":
      if (entity.kind === "target") paintPieces(g, targetPieces(paint.radius, target, dark));
      else if (!pulley) {
        paintOwn(g, entity, paint, pigment, pixelsPerMeter);
        paintPin(g, entity, paint.radius, pixelsPerMeter);
      }
      // A charged ball has its sign in its own drawing.
      if ((pulley || isPlanet(entity) || isSatellite(entity)) && charge !== 0 && paint.radius >= 5) paintSign(g, charge, paint.radius);
      break;
    case "hugeCircle":
      if (entity.kind === "target") paintHugeCircle(g, paint.part, TARGET_TONES[target].rim, .5, TARGET_TONES[target].side);
      else if (pulley) paintHugeCircle(g, paint.part, TONES.stone.rim, 1, TONES.slate.side);
      else if (isPlanet(entity)) paintHugePlanet(g, entity, paint.part, pigment);
      else paintHugeCircle(g, paint.part, tone.rim, 1, tone.side);
      break;
    case "track": {
      const size = entity.shape.kind === "track" ? railSize(trackLengthMeters(entity.shape) * pixelsPerMeter) : 1;
      for (const line of paint.lines) paintPieces(g, railPieces(line.map(({ x, y }) => [x, y] as const), trackColors(entity as Body, dark), size));
      break;
    }
    case "box":
      if (entity.kind === "static") paintSurface(g, entity, paint.box, dark, angle);
      // A crate too large to be drawn whole is one flat colour with its edge.
      else if (paint.box.drawn !== paint.box.edges) drawnRect(g, paint.box).fill(tone.rim).stroke({ color: tone.side, width: 2 });
      if (paint.box.drawn === paint.box.edges) paintSign(g, charge, Math.min(paint.box.edges.right, paint.box.edges.bottom) * .7);
      break;
  }
}
