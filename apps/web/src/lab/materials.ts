import type { Body, FieldRegion, StaticBody, Vector2 } from "@eureka/contracts";
import { BufferImageSource, FillGradient, Graphics, Texture } from "pixi.js";
import type { BallShape } from "./authoring.js";
import { CHARGE_MARK_REACH, chargeMarks, particleArt, pinArt, planetArt, satelliteArt, SATELLITE_SPAN, WASHES, type ArtPiece, type WashKind } from "./field-art.js";
import { isFixedBall, isPlanet, isPoint, isSatellite, particleOf, PARTICLES, type EditorObject } from "./field-objects.js";
import { cssColor } from "./object-style.js";
import { offsetLine } from "./tracks.js";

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

// One repeatable paper tile per mounted renderer, never regenerated on pan/zoom.
// This private visual seed has no connection to the engine's random sequence.
export function createPaperTexture(): Texture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 512;
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("The sketchbook paper could not be created.");
  let seed = 271828;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const pixels = context.createImageData(512, 512);
  for (let y = 0; y < 512; y++) {
    for (let x = 0; x < 512; x++) {
      const index = (y * 512 + x) * 4;
      const grain = (random() - .5) * 6;
      const pulp = Math.sin(x * Math.PI / 128) * Math.sin(y * Math.PI / 128) * 1.2;
      pixels.data[index] = (sceneColors.paper >> 16 & 255) + grain + pulp;
      pixels.data[index + 1] = (sceneColors.paper >> 8 & 255) + grain + pulp;
      pixels.data[index + 2] = (sceneColors.paper & 255) + grain + pulp;
      pixels.data[index + 3] = 255;
    }
  }
  context.putImageData(pixels, 0, 0);
  // Short fibers soften the grain without a conspicuous repeating illustration.
  for (let index = 0; index < 800; index++) {
    const x = random() * 512;
    const y = random() * 512;
    context.strokeStyle = index % 3 === 0 ? "rgba(116, 96, 64, .07)" : "rgba(255, 254, 248, .22)";
    context.lineWidth = .5;
    context.beginPath();
    context.moveTo(x, y);
    context.lineTo(x + 1 + random() * 5, y + random() - .5);
    context.stroke();
  }
  // Hand Pixi the finished bytes, never the canvas: Firefox may keep a 2D canvas on the GPU in blue-first order, and
  // uploading that canvas straight to WebGL swapped red and blue, so the paper turned blue.
  const { data } = context.getImageData(0, 0, 512, 512);
  return new Texture({ source: new BufferImageSource({ resource: new Uint8Array(data.buffer), width: 512, height: 512, format: "rgba8unorm" }) });
}

export function paintPaper(g: Graphics, width: number, height: number): void {
  // Binding and a small folded corner give the page depth without moving world markings.
  for (let index = 0; index < 18; index++) {
    g.rect(index, 0, 1, height).fill({ color: 0x756851, alpha: .065 * (1 - index / 18) });
  }
  for (let y = 114; y < height - 48; y += 144) {
    g.ellipse(7, y + 1, 2.6, 3.4).fill({ color: 0x897d65, alpha: .16 });
    g.ellipse(7, y, 1.7, 2.5).fill({ color: 0xdad2bd, alpha: .7 });
  }
  g.rect(.5, .5, width - 1, height - 1).stroke({ color: sceneColors.grid, width: 1, alpha: .2 });
  g.poly([width - 21, height, width, height - 21, width, height]).fill({ color: 0xbaa983, alpha: .2 });
  g.moveTo(width - 21, height).lineTo(width - 19, height - 19).lineTo(width, height - 21)
    .stroke({ color: 0xa69b82, width: .8, alpha: .4 });
}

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

export function pencilEllipse(g: Graphics, x: number, y: number, radiusX: number, radiusY: number, color: number, width = 1.2): void {
  g.ellipse(x, y, radiusX, radiusY).stroke({ color, width });
}

function isFlat({ edges }: BoxPaint): boolean {
  return Math.min(edges.right - edges.left, edges.bottom - edges.top) > HUGE_PIXELS;
}

function hatchRect(g: Graphics, box: BoxPaint, color: number, spacing: number): void {
  const { edges, visible } = box;
  const left = Math.max(edges.left + 2, visible.left);
  const right = Math.min(edges.right - 2, visible.right);
  const top = Math.max(edges.top + 2, visible.top);
  const bottom = Math.min(edges.bottom - 2, visible.bottom);
  if (isFlat(box) || right <= left || bottom <= top) return;

  // Keep the pencil pattern anchored to the body while drawing only visible lines.
  const origin = edges.left + edges.top + 4;
  const first = origin + Math.ceil((left + top - origin) / spacing) * spacing;
  const count = Math.floor((right + bottom - first) / spacing);
  for (let index = 0; index <= count; index++) {
    const intercept = first + index * spacing;
    const from = Math.max(left, intercept - bottom);
    const to = Math.min(right, intercept - top);
    g.moveTo(from, intercept - from).lineTo(to, intercept - to);
  }
  g.stroke({ color, width: .75, alpha: .24, cap: "round" });
}

// A challenge zone's target: red until reached, green once reached, amber when too close to call.
export const zoneColors = {
  waiting: { ink: 0xb3372b, wash: 0xe8705f },
  missed: { ink: 0xb3372b, wash: 0xe8705f },
  reached: { ink: sceneColors.target, wash: 0x2fc98d },
  borderline: { ink: 0xa86d06, wash: 0xf0b443 },
} as const;

export type TargetPaint = (typeof zoneColors)[keyof typeof zoneColors];

// The colour alone shows whether a ball has entered the target.
function paintTarget(g: Graphics, radius: number, paint: TargetPaint): void {
  const green = paint.ink;
  if (radius <= 2.5) {
    g.circle(0, 0, radius).fill(paint.wash).stroke({ color: green, width: .8 });
    return;
  }
  // A translucent watercolor ring keeps the projectile visible inside the sensor.
  g.circle(0, 0, radius).fill({ color: paint.wash, alpha: .28 });
  pencilEllipse(g, 0, 0, radius, radius, green, 1.6);
  g.circle(0, 0, radius * .46).stroke({ color: green, width: 1, alpha: .8 });
  for (let index = 0; index < 4; index++) {
    const angle = index * Math.PI / 2;
    g.moveTo(Math.cos(angle) * (radius - 4), Math.sin(angle) * (radius - 4)).lineTo(Math.cos(angle) * (radius + 5), Math.sin(angle) * (radius + 5));
  }
  g.stroke({ color: green, width: 1.4, cap: "round" });
}

// One pigment per ball, so several balls in a scene can be told apart. The first is the original orange.
export interface BallPigment {
  readonly fill: number;
  readonly shade: number;
  readonly light: number;
  readonly edge: number;
  // The nearest coloured circle, for places that show only text, such as a window's title.
  readonly emoji: string;
}

const ORANGE_PIGMENT: BallPigment = { fill: 0xf36b3f, shade: 0xb13b2b, light: 0xffc76d, edge: 0xbe432b, emoji: "🟠" };

export const BALL_PIGMENTS: readonly BallPigment[] = [
  ORANGE_PIGMENT,
  { fill: 0x8a63d2, shade: 0x4e2d91, light: 0xd2bfff, edge: 0x5d3aa6, emoji: "🟣" },
  { fill: 0x1fa79a, shade: 0x0e5d55, light: 0x9ff0e4, edge: 0x137a70, emoji: "🟢" },
  { fill: 0xd9478f, shade: 0x8f2156, light: 0xffb3d6, edge: 0xa52a66, emoji: "🔴" },
  { fill: 0xe0a21a, shade: 0x8a5c05, light: 0xffe597, edge: 0xa8720a, emoji: "🟡" },
];

const COLOR_TEXT = /^#[0-9a-f]{6}$/i;

export function mixColors(from: number, to: number, amount: number): number {
  const channel = (shift: number) => Math.round((from >> shift & 255) * (1 - amount) + (to >> shift & 255) * amount) << shift;
  return channel(16) | channel(8) | channel(0);
}

function lightness(color: number): number {
  return ((color >> 16 & 255) * .2126 + (color >> 8 & 255) * .7152 + (color & 255) * .0722) / 255;
}

// The nearest coloured circle by hue.
function colorEmoji(color: number): string {
  const [red = 0, green = 0, blue = 0] = [color >> 16 & 255, color >> 8 & 255, color & 255].map((value) => value / 255);
  const high = Math.max(red, green, blue);
  const spread = high - Math.min(red, green, blue);
  if (spread < .12) return high < .45 ? "⚫" : "⚪";
  const hue = (high === red ? (green - blue) / spread + (green < blue ? 6 : 0) : high === green ? (blue - red) / spread + 2 : (red - green) / spread + 4) * 60;
  return hue < 15 || hue >= 330 ? "🔴" : hue < 45 ? "🟠" : hue < 70 ? "🟡" : hue < 170 ? "🟢" : hue < 260 ? "🔵" : "🟣";
}

// A chosen colour gives the same shade, highlight and pencil edge as the built-in pigments; the edge stays dark enough to read on paper.
export function colorPigment(text: string): BallPigment {
  const fill = parseInt(text.slice(1), 16);
  return { fill, shade: mixColors(fill, 0x1a0f10, .45), light: mixColors(fill, 0xffffff, .6), edge: mixColors(fill, 0, Math.max(.26, 1 - .45 / Math.max(lightness(fill), .01))), emoji: colorEmoji(fill) };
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

// The colour an object is known by: its canvas caption and its swatch in the scene list.
// An object's canvas colour for HTML swatches: a ball's own pigment, a target before it is reached, a surface's material.
// Until the canvas has given a ball its colour, it is the one the ball's place in the scene will get.
export function swatchColor(entity: EditorObject, bodies: readonly Body[], ballColours: ReadonlyMap<string, number>): string {
  return entity.kind !== "target" && entity.kind !== "region" && entity.color !== undefined && COLOR_TEXT.test(entity.color) ? entity.color : originalColor(entity, bodies, ballColours);
}

// The colour an object has until one is chosen for it.
export function originalColor(entity: EditorObject, bodies: readonly Body[], ballColours: ReadonlyMap<string, number>): string {
  const ballIndex = ballColours.get(entity.id) ?? bodies.filter((body) => body.kind === "dynamic").findIndex((body) => body.id === entity.id);
  const color = entity.kind === "target" ? zoneColors.waiting.ink : entity.kind === "region" ? regionColor(entity.region)
    : fieldColor(entity) ?? (entity.kind === "dynamic" ? ballPigment(ballIndex).fill : staticColor(entity));
  return `#${color.toString(16).padStart(6, "0")}`;
}

export function objectColor(entity: EditorObject, ballIndex: number): number {
  if (entity.kind === "region") {
    return regionColor(entity.region);
  }

  if (entity.kind === "target") {
    return sceneColors.target;
  }

  if (entity.kind === "dynamic" || entity.shape.kind === "circle") {
    return bodyPigment(entity, ballIndex).edge;
  }

  if (entity.color !== undefined && COLOR_TEXT.test(entity.color)) {
    return colorPigment(entity.color).edge;
  }

  return staticColor(entity);
}

function regionColor(region: FieldRegion): number {
  return region.electricFieldNewtonsPerCoulomb === undefined ? sceneColors.magneticRegion : sceneColors.electricRegion;
}

function staticColor(entity: StaticBody): number {
  const id = entity.id.toLowerCase();
  return id.includes("ground") ? sceneColors.ground : id.includes("ramp") ? sceneColors.ramp : id.includes("track") ? sceneColors.track : sceneColors.platform;
}

// A wash of one colour that fades out, so light and shade have no edge. Each is relative to the shape it fills, so one per
// colour serves every size and zoom.
const washes = new Map<string, FillGradient>();

function wash(color: number, alpha: number, kind: WashKind): FillGradient {
  const key = `${kind}:${color}:${alpha}`;
  let gradient = washes.get(key);

  if (gradient === undefined) {
    const { line, stops } = WASHES[kind];
    const colorStops = stops.map(([offset, opacity]) => ({ offset, color: `${cssColor(color)}${Math.round(alpha * opacity * 255).toString(16).padStart(2, "0")}` }));
    gradient = line === undefined
      ? new FillGradient({ type: "radial", center: { x: .5, y: .5 }, innerRadius: 0, outerCenter: { x: .5, y: .5 }, outerRadius: .5, colorStops, textureSpace: "local" })
      : new FillGradient({ type: "linear", start: { x: line[0], y: line[1] }, end: { x: line[2], y: line[3] }, colorStops, textureSpace: "local" });
    washes.set(key, gradient);
  }
  return gradient;
}

function paintArt(g: Graphics, pieces: readonly ArtPiece[], x = 0, y = 0): void {
  for (const { shape, fill, wash: washKind, alpha = 1, stroke, width = 1 } of pieces) {
    if (shape.kind === "circle") g.circle(x + shape.x, y + shape.y, shape.radius);
    else g.poly(x === 0 && y === 0 ? [...shape.points] : shape.points.map((point) => ({ x: x + point.x, y: y + point.y })), shape.closed);
    if (fill !== undefined) g.fill(washKind === undefined ? { color: fill, alpha } : { fill: wash(fill, 1, washKind), alpha });
    if (stroke !== undefined) g.stroke({ color: stroke, width, alpha, cap: "round", join: "round" });
  }
}

// A true circle: the sphere has a soft light on its upper left, the disk a flat face, the hollow ball an open ring. Only the disk's
// radius line is on `spin` and turns with the body.
function paintBall(g: Graphics, spin: Graphics | undefined, radius: number, pigment: BallPigment, shape: BallShape): void {
  // Fine pencil texture cannot fit inside a sub-ten-pixel ball.
  if (radius < 5) {
    g.circle(0, 0, radius).fill(pigment.fill)
      .stroke({ color: pigment.edge, width: Math.min(.8, radius * .4) });
    return;
  }
  const inner = shape === "hollow" ? radius * .56 : 0;
  const hole = () => { if (inner > 0) g.circle(0, 0, inner).cut(); };
  g.circle(0, 0, radius).fill(pigment.fill);
  hole();
  g.circle(0, 0, radius).fill(wash(pigment.shade, .34, "lowerRight"));
  hole();

  if (shape === "solidSphere") {
    g.ellipse(-radius * .18, -radius * .2, radius * .74, radius * .74).fill(wash(pigment.light, .74, "spot"));
  } else if (shape === "solidDisk") {
    g.circle(0, 0, radius * .76).fill({ color: pigment.light, alpha: .5 });
    pencilEllipse(g, 0, 0, radius * .76, radius * .76, pigment.edge, .8);
  } else {
    pencilEllipse(g, 0, 0, inner, inner, pigment.edge, 1.2);
  }
  pencilEllipse(g, 0, 0, radius, radius, pigment.edge, 1.3);

  if (shape === "solidDisk" && spin !== undefined) {
    spin.moveTo(0, 0).lineTo(-radius * .76, 0).stroke({ color: pigment.edge, width: 1.2 });
    spin.circle(0, 0, Math.max(1.4, radius * .07)).fill(pigment.edge);
  }
}

// A grey wheel with a groove for the rope, a hub and spokes; the spokes turn with the body, so its spin shows.
function paintPulley(g: Graphics, spin: Graphics | undefined, radius: number): void {
  const metal = 0xd6d0c2;
  if (radius < 5) {
    g.circle(0, 0, radius).fill(metal).stroke({ color: sceneColors.ink, width: Math.min(.8, radius * .4) });
    return;
  }
  g.circle(0, 0, radius).fill(metal);
  g.circle(0, 0, radius * .78).fill({ color: 0xbfb8a8, alpha: .6 });
  for (let index = 0; spin !== undefined && index < 3; index++) {
    const angle = index * Math.PI / 3;
    const x = Math.cos(angle) * radius * .78;
    const y = Math.sin(angle) * radius * .78;
    pencilLine(spin, -x, -y, x, y, sceneColors.ink, 1.1, .7);
  }
  pencilEllipse(g, 0, 0, radius * .78, radius * .78, sceneColors.ink, 1);
  pencilEllipse(g, 0, 0, radius, radius, sceneColors.ink, 1.3);
}

// The light along the top of a box, where that edge is drawn.
function paintTopLight(g: Graphics, box: BoxPaint, height: number, color: number, alpha: number): void {
  const { edges, drawn } = box;
  if (isFlat(box) || drawn.top !== edges.top) return;
  g.rect(drawn.left, edges.top, drawn.right - drawn.left, height).fill(wash(color, alpha, "down"));
}

function paintTopEdge(g: Graphics, { edges, drawn }: BoxPaint, color: number, width: number, alpha: number): void {
  if (drawn.top !== edges.top) return;
  g.moveTo(drawn.left, edges.top).lineTo(drawn.right, edges.top).stroke({ color, width, alpha });
}

function drawnRect(g: Graphics, { drawn }: BoxPaint): Graphics {
  return g.rect(drawn.left, drawn.top, drawn.right - drawn.left, drawn.bottom - drawn.top);
}

function paintGround(g: Graphics, box: BoxPaint, custom?: BallPigment): void {
  const edge = custom?.edge ?? sceneColors.ground;
  drawnRect(g, box).fill({ color: custom?.fill ?? 0x66bd7d, alpha: .95 });
  paintTopLight(g, box, Math.min((box.edges.bottom - box.edges.top) * .6, 24), custom?.light ?? 0xc4ed86, .75);
  hatchRect(g, box, edge, 10);
  drawnRect(g, box).stroke({ color: edge, width: 1, alpha: .9 });
  paintTopEdge(g, box, edge, 1.6, 1);
}

function paintSurface(g: Graphics, box: BoxPaint, ramp: boolean, custom?: BallPigment): void {
  const width = box.edges.right - box.edges.left;
  const height = box.edges.bottom - box.edges.top;
  const edge = custom?.edge ?? (ramp ? sceneColors.ramp : sceneColors.platform);
  const pigment = custom?.fill ?? (ramp ? 0xf5b82f : 0x32b6c7);
  drawnRect(g, box).fill({ color: pigment, alpha: .92 });
  if (width > 2 && height > 2) {
    paintTopLight(g, box, Math.min(height * .7, 24), custom?.light ?? (ramp ? 0xffe77f : 0xa2f1e3), .8);
  }
  hatchRect(g, box, edge, 8);
  drawnRect(g, box).stroke({ color: edge, width: 1.1, alpha: .85 });
  paintTopEdge(g, box, edge, 1.4, .9);
}

// A track is a line, drawn as a pencilled band along it with an edge on each side.
function paintTrack(g: Graphics, line: readonly Vector2[], custom?: BallPigment): void {
  const [first, ...rest] = line;
  if (first === undefined) return;
  g.moveTo(first.x, first.y);
  for (const point of rest) g.lineTo(point.x, point.y);
  g.stroke({ width: 6, color: custom?.light ?? 0xa9b6f2, alpha: .9, cap: "round", join: "round" });
  for (const side of [-3, 3]) {
    const [start, ...others] = offsetLine(line, side);
    if (start === undefined) continue;
    g.moveTo(start.x, start.y);
    for (const point of others) g.lineTo(point.x, point.y);
    g.stroke({ color: custom?.edge ?? sceneColors.track, width: 1.2, alpha: .9, cap: "round", join: "round" });
  }
}

// A moving box uses its ball pigment, so it reads as moving rather than as a fixed surface.
function paintMovingBox(g: Graphics, box: BoxPaint, pigment: BallPigment): void {
  drawnRect(g, box).fill(pigment.fill);
  paintTopLight(g, box, (box.edges.bottom - box.edges.top) * .6, pigment.light, .7);
  hatchRect(g, box, pigment.edge, 8);
  drawnRect(g, box).stroke({ color: pigment.edge, width: 1.3, alpha: .95 });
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

// Between these radii in pixels a planet seen from space turns into the ground one stands on.
const GROUND_FROM_PIXELS = HUGE_PIXELS / 2;
const GROUND_WHOLE_PIXELS = 60_000;
// Beyond this the place along the ground is lost to rounding, so nothing is drawn at a place.
const GROUND_MARKS_PIXELS = 1e12;

const GROUND = {
  earth: { top: sceneColors.planetGround, light: 0xc4ed86, edge: sceneColors.ground, soil: 0xd8ae74, deep: 0xb98a55, ink: 0x7d5a33 },
  // Another world's ground is its own colour, darker below.
  other: ({ fill, light, shade, edge }: BallPigment) => ({ top: fill, light, edge, soil: mixColors(fill, 0xf2dfb8, .42), deep: mixColors(fill, shade, .3), ink: edge }),
} as const;

// A number from 0 to 1 that is always the same for the same place.
function placeNoise(x: number, y: number): number {
  const value = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return value - Math.floor(value);
}

// The ground where the canvas shows it: grass over soil with stones and pencil strokes that stay at their places.
function paintPlanetGround(g: Graphics, { area, edge, center, radius }: HugeCirclePaint, pigment: BallPigment, isEarth: boolean, alpha: number): void {
  const colors = isEarth ? GROUND.earth : GROUND.other(pigment);
  g.poly([...area]).fill({ color: colors.soil, alpha });

  const distance = Math.hypot(center.x, center.y);
  const inward = { x: center.x / distance, y: center.y / distance };
  const gap = distance - radius;
  const reach = Math.abs((edge[0]?.x ?? 0) * inward.y - (edge[0]?.y ?? 0) * inward.x);
  if (edge.length === 0 || radius > GROUND_MARKS_PIXELS) {
    if (edge.length > 0) g.poly([...edge], false).stroke({ color: colors.edge, width: 1.6, alpha });
    return;
  }

  // `across` counts along the ground from under the canvas centre, `along` from the planet's top.
  const start = Math.atan2(inward.x, inward.y) * radius;
  const at = (across: number, depth: number): Vector2 => {
    const deep = gap + depth + across * across / (radius + Math.sqrt(radius * radius - across * across));
    return { x: inward.x * deep - inward.y * across, y: inward.y * deep + inward.x * across };
  };
  const places = (spacing: number) => {
    const first = Math.ceil((start - reach) / spacing);
    return Array.from({ length: Math.max(0, Math.floor((start + reach) / spacing) - first + 1) }, (_, index) => ({ place: first + index, across: (first + index) * spacing - start }));
  };
  const strip = (from: number, waveFrom: number, to: number, waveTo: number) => {
    const steps = [{ place: 0, across: -reach }, ...places(11), { place: 0, across: reach }];
    const side = (depth: number, wave: number) => steps.map(({ place, across }) => at(across, depth + wave * (placeNoise(place, depth) - .5 + Math.sin(place / 5 + depth))));
    return [...side(from, waveFrom), ...side(to, waveTo).reverse()];
  };

  g.poly(strip(104, 9, 3 * reach, 0)).fill({ color: colors.deep, alpha: alpha * .55 });
  g.poly(strip(0, 0, 25, 4)).fill({ color: colors.top, alpha });
  for (const depth of [4, 8, 12]) g.poly(strip(0, 0, depth, 0)).fill({ color: colors.light, alpha: alpha * .28 });

  // Stones and short strokes in the soil, one place in three.
  const cell = 38;
  for (const { place, across } of places(cell)) {
    for (let row = 1; row * cell < 2 * reach; row += 1) {
      const chance = placeNoise(place, row);
      const spot = at(across + 24 * (placeNoise(row, place) - .5), row * cell + 14 * chance);
      if (chance < .2) g.ellipse(spot.x, spot.y, 2.5 + 14 * chance, 2 + 8 * chance).fill({ color: colors.light, alpha: alpha * .3 }).stroke({ color: colors.ink, width: .9, alpha: alpha * .55 });
      else if (chance < .55) g.moveTo(spot.x - 5, spot.y + 5).lineTo(spot.x + 5, spot.y - 5).moveTo(spot.x + 1, spot.y + 6).lineTo(spot.x + 9, spot.y - 2).stroke({ color: colors.ink, width: .8, alpha: alpha * .32, cap: "round" });
    }
  }

  // Pencil strokes down through the grass, and its lower edge.
  for (const { place, across } of places(9)) {
    const from = at(across + 4, 3 + 3 * placeNoise(place, 1));
    const to = at(across - 3, 13 + 9 * placeNoise(place, 2));
    g.moveTo(from.x, from.y).lineTo(to.x, to.y);
  }
  g.stroke({ color: colors.edge, width: .8, alpha: alpha * .34, cap: "round" });
  g.poly(strip(25, 4, 25, 4).slice(0, places(11).length + 2), false).stroke({ color: colors.ink, width: 1, alpha: alpha * .6 });

  if (isEarth) {
    // Tufts, low enough not to hide what stands there.
    for (const { place, across } of places(31)) {
      if (placeNoise(place, 3) > .55) continue;
      const root = across + 16 * placeNoise(place, 4);
      for (const lean of [-3, 0, 3.4]) {
        const from = at(root + lean * .3, 0);
        const to = at(root + lean, lean === 0 ? -5.5 : -4);
        g.moveTo(from.x, from.y).lineTo(to.x, to.y);
      }
    }
    g.stroke({ color: colors.edge, width: 1.1, alpha: alpha * .85, cap: "round" });
  }
  g.poly([...edge], false).stroke({ color: colors.edge, width: 1.6, alpha });
}

function paintHugePlanet(g: Graphics, part: HugeCirclePaint, pigment: BallPigment, isEarth: boolean): void {
  const along = Math.max(0, Math.min(1, Math.log(part.radius / GROUND_FROM_PIXELS) / Math.log(GROUND_WHOLE_PIXELS / GROUND_FROM_PIXELS)));
  const share = along * along * (3 - 2 * along);
  if (share < 1) paintArt(g, planetArt(part.radius, pigment, isEarth, 1 - share), part.center.x, part.center.y);
  if (share > 0) paintPlanetGround(g, part, pigment, isEarth, share);
}

// A soft tint and one pencil edge in the field's own colour. A magnetic field's dots and crosses belong to the field overlay.
function paintRegion(g: Graphics, box: BoxPaint, region: FieldRegion): void {
  const color = regionColor(region);
  drawnRect(g, box).fill({ color, alpha: .1 });
  drawnRect(g, box).stroke({ color, width: 1.3, alpha: .6 });
  const field = region.electricFieldNewtonsPerCoulomb;
  if (field !== undefined && (field.x !== 0 || field.y !== 0)) paintElectricField(g, box, field, color);
}

// Even places along one side of a region, at least one however small it is, and only those on the canvas.
function placesAlong(from: number, to: number, spacing: number, visibleFrom: number, visibleTo: number): number[] {
  const count = Math.max(1, Math.round((to - from) / spacing));
  const step = (to - from) / count;
  const first = Math.max(0, Math.floor((visibleFrom - from) / step));
  const last = Math.min(count - 1, Math.ceil((visibleTo - from) / step));
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => from + (first + index + 0.5) * step);
}

// Charges just inside the sides the field runs between, + where it starts and − where it ends, and its own arrows between them.
function paintElectricField(g: Graphics, { edges, visible }: BoxPaint, field: Vector2, color: number): void {
  const size = Math.hypot(field.x, field.y);
  // Down is positive on the canvas.
  const [ux, uy] = [field.x / size, -field.y / size];
  const shortest = Math.min(edges.right - edges.left, edges.bottom - edges.top);
  const radius = Math.max(4, Math.min(8, shortest * .1));
  const edge = radius + 2;
  const sign = (x: number, y: number, positive: boolean) => {
    g.circle(x, y, radius).fill({ color: positive ? sceneColors.positive : sceneColors.negative });
    g.moveTo(x - radius * .5, y).lineTo(x + radius * .5, y);
    if (positive) g.moveTo(x, y - radius * .5).lineTo(x, y + radius * .5);
    g.stroke({ color: 0xffffff, width: Math.max(1.3, radius * .26), cap: "round" });
  };
  if (Math.abs(ux) > .5) {
    for (const y of placesAlong(edges.top, edges.bottom, 4 * radius, visible.top, visible.bottom)) {
      sign(edges.left + edge, y, ux > 0);
      sign(edges.right - edge, y, ux < 0);
    }
  }
  if (Math.abs(uy) > .5) {
    for (const x of placesAlong(edges.left, edges.right, 4 * radius, visible.left, visible.right)) {
      sign(x, edges.top + edge, uy > 0);
      sign(x, edges.bottom - edge, uy < 0);
    }
  }

  const half = Math.max(5, Math.min(17, shortest * .2));
  const head = half * .55;
  const inset = 2 * edge;
  for (const x of placesAlong(edges.left + inset, edges.right - inset, 80, visible.left, visible.right)) {
    for (const y of placesAlong(edges.top + inset, edges.bottom - inset, 64, visible.top, visible.bottom)) {
      const [tipX, tipY] = [x + half * ux, y + half * uy];
      g.moveTo(x - half * ux, y - half * uy).lineTo(tipX, tipY);
      g.moveTo(tipX - head * (ux - .6 * uy), tipY - head * (uy + .6 * ux)).lineTo(tipX, tipY).lineTo(tipX - head * (ux + .6 * uy), tipY - head * (uy - .6 * ux));
    }
  }
  g.stroke({ color, width: 1.9, alpha: .9, cap: "round", join: "round" });
}

// `spin` is the layer that turns with a ball or pulley; light and outline stay in `g`.
export function paintEntity(g: Graphics, entity: EditorObject, paint: EntityPaint, targetPaint: TargetPaint, pigment: BallPigment, pulley: boolean, spin: Graphics, ballShape: BallShape): void {
  g.clear();
  spin.clear();
  if (entity.kind === "region") {
    if (paint.kind === "box") paintRegion(g, paint.box, entity.region);
    return;
  }
  const charge = entity.kind === "target" ? 0 : entity.chargeCoulombs ?? 0;
  const particle = particleOf(entity);
  const own = paint.kind === "circle" && entity.kind !== "target" && !pulley ? ownArt(entity, paint, pigment) : undefined;
  const custom = entity.kind === "static" && entity.color !== undefined && COLOR_TEXT.test(entity.color) ? colorPigment(entity.color) : undefined;
  switch (paint.kind) {
    case "circle":
      if (entity.kind === "target") paintTarget(g, paint.radius, targetPaint);
      else if (pulley) paintPulley(g, spin, paint.radius);
      else if (own !== undefined) {
        const { detail = 1 } = paint;
        if (detail < 1) g.circle(0, 0, paint.radius).fill({ color: pigment.fill, alpha: Math.min(1, 2 - 2 * detail) });
        if (detail > 0) paintArt(g, detail === 1 ? own : own.map((piece) => ({ ...piece, alpha: (piece.alpha ?? 1) * detail })));
      }
      else paintBall(g, spin, paint.radius, pigment, ballShape);
      if (particle === undefined && charge !== 0 && paint.radius >= 5) {
        paintSign(g, charge, paint.radius);
      }
      if (entity.kind !== "target" && !pulley) paintArt(g, ballMarks(entity, paint.radius, pigment));
      break;
    case "hugeCircle":
      if (entity.kind === "target") paintHugeCircle(g, paint.part, targetPaint.wash, .28, targetPaint.ink);
      else if (pulley) paintHugeCircle(g, paint.part, 0xd6d0c2, 1, sceneColors.ink);
      else if (isPlanet(entity)) paintHugePlanet(g, paint.part, pigment, entity.color === undefined);
      else paintHugeCircle(g, paint.part, pigment.fill, 1, pigment.edge);
      break;
    case "track":
      for (const line of paint.lines) paintTrack(g, line, custom);
      break;
    case "box":
      if (entity.kind === "dynamic") paintMovingBox(g, paint.box, pigment);
      else if (entity.id.toLowerCase().includes("ground")) paintGround(g, paint.box, custom);
      else paintSurface(g, paint.box, entity.id.toLowerCase().includes("ramp"), custom);
      if (paint.box.drawn === paint.box.edges) paintSign(g, charge, Math.min(paint.box.edges.right, paint.box.edges.bottom) * .7);
      break;
  }
}
