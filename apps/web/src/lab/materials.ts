import type { Body, FieldRegion, StaticBody, Vector2 } from "@eureka/contracts";
import { BufferImageSource, FillGradient, Graphics, Texture } from "pixi.js";
import type { BallShape } from "./authoring.js";
import { isPlanet, particleOf, PARTICLES, type EditorObject } from "./field-objects.js";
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
}

// How an entity is painted at this zoom.
export type EntityPaint =
  // `ring` is a particle's: its dot is larger than the particle, and a ring this far outside says so.
  | { readonly kind: "circle"; readonly radius: number; readonly ring?: number }
  | { readonly kind: "hugeCircle"; readonly part: HugeCirclePaint }
  | { readonly kind: "box"; readonly box: BoxPaint }
  | { readonly kind: "track"; readonly lines: readonly (readonly Vector2[])[] };

// A round object under 3 pixels wide is a 5 pixel dot, so it can still be seen and clicked.
export function drawnRadiusPixels(radiusMeters: number, pixelsPerMeter: number): number {
  const radius = radiusMeters * pixelsPerMeter;
  return radius < 1.5 ? 2.5 : radius;
}

const PARTICLE_RING_PIXELS = 6;

// A particle keeps the size of its dot until its true size is larger.
export function circlePaint(object: EditorObject, radiusMeters: number, pixelsPerMeter: number): { readonly kind: "circle"; readonly radius: number; readonly ring?: number } {
  const particle = particleOf(object);
  const dot = particle === undefined ? 0 : PARTICLES[particle].dotRadiusPixels;
  const radius = radiusMeters * pixelsPerMeter;
  return radius < dot ? { kind: "circle", radius: dot, ring: PARTICLE_RING_PIXELS } : { kind: "circle", radius: drawnRadiusPixels(radiusMeters, pixelsPerMeter) };
}

// How far a round object's drawing reaches from its centre.
export function circleReachPixels(object: EditorObject, radiusMeters: number, pixelsPerMeter: number): number {
  const { radius, ring = 0 } = circlePaint(object, radiusMeters, pixelsPerMeter);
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
    return { area: [{ x: -reach, y: -reach }, { x: reach, y: -reach }, { x: reach, y: reach }, { x: -reach, y: reach }], edge: [] };
  }

  const inward = { x: center.x / distance, y: center.y / distance };
  const at = (across: number, deep: number) => ({ x: inward.x * deep - inward.y * across, y: inward.y * deep + inward.x * across });
  const edge = Array.from({ length: 65 }, (_, index) => {
    const across = Math.min(reach, radius) * (index / 32 - 1);
    // The sagitta written without a difference of two huge numbers.
    return at(across, gap + across * across / (radius + Math.sqrt(radius * radius - across * across)));
  });
  return { area: [...edge, at(reach, 3 * reach), at(-reach, 3 * reach)], edge };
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
  electricRegion: 0xa9701a,
  magneticRegion: 0x4a6a94,
  positive: PARTICLES.proton.color,
  negative: PARTICLES.electron.color,
  planetBody: 0x66bd7d,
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

function mixColors(from: number, to: number, amount: number): number {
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

function wash(color: number, alpha: number, kind: "spot" | "lowerRight" | "down"): FillGradient {
  const key = `${kind}:${color}:${alpha}`;
  let gradient = washes.get(key);

  if (gradient === undefined) {
    const full = `${cssColor(color)}${Math.round(alpha * 255).toString(16).padStart(2, "0")}`;
    const clear = `${cssColor(color)}00`;
    gradient = kind === "spot"
      ? new FillGradient({ type: "radial", center: { x: .5, y: .5 }, innerRadius: 0, outerCenter: { x: .5, y: .5 }, outerRadius: .5, colorStops: [{ offset: 0, color: full }, { offset: .5, color: full }, { offset: 1, color: clear }], textureSpace: "local" })
      : kind === "down"
        ? new FillGradient({ type: "linear", start: { x: 0, y: 0 }, end: { x: 0, y: 1 }, colorStops: [{ offset: 0, color: full }, { offset: 1, color: clear }], textureSpace: "local" })
        : new FillGradient({ type: "linear", start: { x: .15, y: .15 }, end: { x: .85, y: .85 }, colorStops: [{ offset: 0, color: clear }, { offset: .4, color: clear }, { offset: 1, color: full }], textureSpace: "local" });
    washes.set(key, gradient);
  }
  return gradient;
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

function paintParticle(g: Graphics, { radius, ring }: { readonly radius: number; readonly ring?: number }, pigment: BallPigment): void {
  g.circle(0, 0, radius).fill(pigment.fill);
  if (ring !== undefined) g.circle(0, 0, radius + ring).stroke({ color: pigment.fill, width: 1.4 });
}

const REGION_MARK_SPACING_PIXELS = 44;

// A light tint with marks at fixed distances: dots for B out of the page, crosses for B into it, thin arrows along E.
function paintRegion(g: Graphics, box: BoxPaint, { electricFieldNewtonsPerCoulomb: electric, magneticFieldTeslas: magnetic }: FieldRegion): void {
  const { edges, visible } = box;
  const color = electric === undefined ? sceneColors.magneticRegion : sceneColors.electricRegion;
  drawnRect(g, box).fill({ color, alpha: .08 });
  drawnRect(g, box).stroke({ color, width: 1.3, alpha: .8 });

  // Counted from the region's middle, so the marks belong to it and not to the view.
  const eachMark = (shift: number, reach: number, mark: (x: number, y: number) => void) => {
    const places = (low: number, high: number, from: number, to: number) => {
      const middle = (low + high) / 2 + shift;
      const first = middle + Math.ceil((Math.max(low + reach, from) - middle) / REGION_MARK_SPACING_PIXELS) * REGION_MARK_SPACING_PIXELS;
      const last = Math.min(high - reach, to);
      return Array.from({ length: Math.max(0, Math.floor((last - first) / REGION_MARK_SPACING_PIXELS) + 1) }, (_, index) => first + index * REGION_MARK_SPACING_PIXELS);
    };
    const rows = places(edges.top, edges.bottom, visible.top, visible.bottom);
    for (const x of places(edges.left, edges.right, visible.left, visible.right)) for (const y of rows) mark(x, y);
  };

  if (magnetic !== undefined && magnetic > 0) {
    eachMark(0, 4, (x, y) => g.circle(x, y, 2.4));
    g.fill({ color: sceneColors.magneticRegion, alpha: .8 });
  } else if (magnetic !== undefined && magnetic < 0) {
    eachMark(0, 5, (x, y) => g.moveTo(x - 4, y - 4).lineTo(x + 4, y + 4).moveTo(x + 4, y - 4).lineTo(x - 4, y + 4));
    g.stroke({ color: sceneColors.magneticRegion, width: 1.5, alpha: .8, cap: "round" });
  }

  if (electric !== undefined) {
    const strength = Math.hypot(electric.x, electric.y);
    const ux = electric.x / strength;
    const uy = -electric.y / strength;
    // Between the marks of B when the region has both.
    eachMark(magnetic === undefined ? 0 : REGION_MARK_SPACING_PIXELS / 2, 4, (x, y) => {
      const tip = { x: x + 11 * ux, y: y + 11 * uy };
      g.moveTo(x - 11 * ux, y - 11 * uy).lineTo(tip.x, tip.y);
      for (const side of [-1, 1]) g.moveTo(tip.x - 5 * ux + side * 3 * uy, tip.y - 5 * uy - side * 3 * ux).lineTo(tip.x, tip.y);
    });
    g.stroke({ color: sceneColors.electricRegion, width: 1.2, alpha: .75, cap: "round" });
  }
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
  const custom = entity.kind === "static" && entity.color !== undefined && COLOR_TEXT.test(entity.color) ? colorPigment(entity.color) : undefined;
  switch (paint.kind) {
    case "circle":
      if (entity.kind === "target") paintTarget(g, paint.radius, targetPaint);
      else if (pulley) paintPulley(g, spin, paint.radius);
      else if (particleOf(entity) !== undefined) paintParticle(g, paint, pigment);
      else paintBall(g, spin, paint.radius, pigment, ballShape);
      if (paint.radius >= 5) paintSign(g, charge, paint.radius);
      break;
    case "hugeCircle":
      if (entity.kind === "target") paintHugeCircle(g, paint.part, targetPaint.wash, .28, targetPaint.ink);
      else if (pulley) paintHugeCircle(g, paint.part, 0xd6d0c2, 1, sceneColors.ink);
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
