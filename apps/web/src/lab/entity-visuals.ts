// Owns pigment, exact hit geometry and upright captions for one scene object.
import type { FieldRegion, Vector2 } from "@eureka/contracts";
import { Circle, Container, Graphics, Polygon } from "pixi.js";
import { cratePieces, diskPieces, ironRingPieces, mirrorBallPieces, mirrorBoxPieces, pulleyPieces, spherePieces, TARGET_TONES, wheelPieces, type TargetState } from "./art/objects.js";
import { DEGREE, type Shape } from "./art/geometry.js";
import { ringSize } from "./art/notes.js";
import { opticOutline, opticPieces } from "./art/optics.js";
import { paintPieces } from "./art/pieces.js";
import { OPTIC_NAMES, opticKind, type OpticObject } from "./optic-objects.js";
import { inksAt, lineTone, mix, type Tone } from "./art/palette.js";
import { railSize, spineSide } from "./art/surfaces.js";
import { SharedDrawing } from "./art-cache.js";
import { notebookLabel, sameValues, tintLabel } from "./sketchbook.js";
import { ballShapeOf } from "./authoring.js";
import { clipLine } from "./coordinates.js";
import { satelliteOutline } from "./field-art.js";
import { nameTones, regionRim } from "./field-paint.js";
import { isFixedBall, isPlanet, isPoint, isSatellite, isParticle, particleOf, type EditorObject } from "./field-objects.js";
import { ballPigment, bodyPigment, bodyTone, circlePaint, drawnRadiusPixels, HUGE_PIXELS, hugeCirclePart, objectColor, paintEntity, particleDetail, SATELLITE_HUGE_PIXELS, type EntityPaint } from "./materials.js";
import type { ChallengeZoneView } from "./store.js";
import { createTextVisual } from "./text-visual.js";
import { offsetLine, trackLengthMeters, trackLinePixels } from "./tracks.js";

type HitShape = { contains(x: number, y: number): boolean };

const NOTHING: HitShape = { contains: () => false };
// A particle's dot is clicked this near to it, where nothing else is.
const DOT_CLICK_PIXELS = 11;
// Anything else round can be clicked this near to its centre, however small it is drawn.
const LEAST_CLICK_PIXELS = 6;
// Between a round object and the ring around it when selected.
const SELECTION_GAP_PIXELS = 8;
const DOT_SELECTION_GAP_PIXELS = 4;

// The pointer asks far less often than a turning body's shape changes, so the shape is made when it is first asked for.
function madeWhenAsked(make: () => HitShape): HitShape {
  let shape: HitShape | undefined;
  return { contains: (x, y) => (shape ??= make()).contains(x, y) };
}

function trackBand(line: readonly Vector2[], reach: number): number[] {
  return [...offsetLine(line, reach), ...offsetLine(line, -reach).reverse()].flatMap((point) => [point.x, point.y]);
}

// A name is written smaller at something drawn small, and is gone before it would cover it.
const nameShare = (reachPixels: number): number => Math.max(0, Math.min(1, (reachPixels - 4) / 4));
const namePixels = (reachPixels: number, compact: boolean): number => Math.round(Math.max(11, Math.min(compact ? 15 : 17, reachPixels + 5)));

// The clickable shape, as large as the drawing, turned by the body's angle.
function hitAreaOf(paint: EntityPaint, angle: number, region?: FieldRegion): HitShape {
  if (paint.kind === "circle") {
    return new Circle(0, 0, Math.max(LEAST_CLICK_PIXELS, paint.radius + (paint.ring ?? 0)));
  }

  if (paint.kind === "hugeCircle") {
    return new Polygon(paint.part.area.flatMap(({ x, y }) => [x, y]));
  }

  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const turned = (points: readonly number[]) => points.map((value, index) => index % 2 === 0 ? value * cosine + (points[index + 1] ?? 0) * sine : -(points[index - 1] ?? 0) * sine + value * cosine);

  if (paint.kind === "box") {
    const { left, right, top, bottom } = region === undefined ? paint.box.drawn : regionRim(paint.box, region);
    return new Polygon(turned([left, top, right, top, right, bottom, left, bottom]));
  }

  // A band 10 pixels each side of the line.
  const bands = paint.lines.map((line) => new Polygon(turned(trackBand(line, 10))));
  return { contains: (x, y) => bands.some((band) => band.contains(x, y)) };
}

const PARTICLE_NAMES = { electron: "Electron", positron: "Positron", proton: "Proton", "alpha-particle": "Alpha particle", ion: "Ion" } as const;

function fieldObjectName(entity: EditorObject): string | undefined {
  const particle = particleOf(entity);
  return particle !== undefined ? PARTICLE_NAMES[particle] : isPoint(entity) ? "Satellite" : isPlanet(entity) ? "Planet" : isFixedBall(entity) ? "Ball" : entity.kind !== "region" ? undefined : entity.region.electricFieldNewtonsPerCoulomb === undefined ? "Magnetic field" : "Electric field";
}

// Over a dark look a very dark colour is drawn lighter, so that the body does not sink in.
function lifted(tone: Tone): Tone {
  const { lit, rim, side } = tone;
  const brightness = .21 * (rim >> 16 & 255) + .72 * (rim >> 8 & 255) + .07 * (rim & 255);
  const amount = .45 * Math.max(0, Math.min(1, (100 - brightness) / 12));
  return amount === 0 ? tone : { lit: mix(lit, 0xc4d2d4, amount), rim: mix(rim, 0xb8c8cc, amount), side: mix(side, 0x7f93a0, amount) };
}

// Drawings are shared per size in steps of two fifths and per angle in steps of six degrees; the rest is scaled and turned.
const sizeBand = (pixels: number) => 2 ** (Math.round(2 * Math.log2(pixels)) / 2);
const ANGLE_STEP = 6 * DEGREE;

// A ball pinned at its centre is a pulley while a rope runs over it, and a wheel otherwise.
export type Pinned = false | "pulley" | "wheel";

// An optical device: drawn at angle 0 and turned, clickable inside its outline.
function createOpticVisual(entity: OpticObject) {
  const { element } = entity;
  const graphic = new Container({ eventMode: "static", cursor: "pointer" });
  const geometry = new Graphics({ eventMode: "none" });
  const selection = new Graphics({ eventMode: "none" });
  const name = element.name ?? OPTIC_NAMES[opticKind(element)];
  const caption = notebookLabel(name);
  graphic.addChild(geometry, selection, caption);
  let paintedFor: readonly unknown[] = [];
  let drawnFor: readonly unknown[] = [];
  let outline: Shape = [];

  function update(scale: number, angle: number, selected: boolean, _entry: boolean | ChallengeZoneView, labels: boolean, position: Vector2, viewportWidth: number): void {
    const inputs = [scale, angle, selected, labels, position.x, position.y, viewportWidth];

    if (sameValues(inputs, drawnFor)) {
      return;
    }

    drawnFor = inputs;
    const inks = inksAt(scale);
    const look = [scale, selected];
    // One far larger than the canvas is left out, as other huge things are; its light is still drawn.
    const { widthMeters, heightMeters } = entity.shape;
    const reach = Math.max(widthMeters, heightMeters) * scale / 2;
    geometry.visible = selection.visible = 2 * reach <= HUGE_PIXELS;

    if (!sameValues(look, paintedFor)) {
      paintedFor = look;
      outline = opticOutline(element, scale);
      paintPieces(geometry.clear(), opticPieces(element, scale));
      selection.clear();

      if (selected) {
        const size = ringSize(reach);
        const path = opticOutline(element, scale, size).flatMap(([x, y]) => [x, y]);
        selection.poly(path).stroke({ color: inks.halo, width: 6.5 * size, join: "round" });
        selection.poly(path).stroke({ color: inks.ink, width: 2.8 * size, join: "round" });
      }
    }

    // The canvas turns clockwise, the scene counterclockwise.
    geometry.rotation = selection.rotation = -angle;
    graphic.position.set(position.x, position.y);
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    const turned = outline.map(([x, y]) => ({ x: x * cosine + y * sine, y: y * cosine - x * sine }));
    graphic.hitArea = geometry.visible ? new Polygon(turned) : NOTHING;
    caption.alpha = nameShare(reach);
    caption.visible = labels && geometry.visible && caption.alpha > 0;
    caption.style.fontSize = namePixels(reach, viewportWidth < 520);
    tintLabel(caption, inks.ink, inks.halo);
    caption.position.set(-caption.width / 2, Math.max(0, ...turned.map(({ y }) => y)) + 6);
  }

  return { graphic, update };
}

// ballIndex is this ball's place among the scene's balls; it picks the ball's colour. A pulley is a ball pinned at its centre.
// isTaken says whether another object is drawn at a canvas point.
export function createEntityVisual(entity: EditorObject, gravity: () => boolean, ballIndex = 0, pinned: Pinned = false, isTaken: (x: number, y: number, particle: Container) => boolean = () => false) {
  if (entity.kind === "optic") {
    return createOpticVisual(entity);
  }

  if (entity.kind === "text") {
    return createTextVisual(entity);
  }

  const pigment = entity.kind === "target" || entity.kind === "region" ? ballPigment(ballIndex) : bodyPigment(entity, ballIndex);
  const graphic = new Container({ eventMode: "static", cursor: "pointer" });
  const geometry = new Graphics({ eventMode: "none" });
  const selection = new Graphics({ eventMode: "none" });
  // A ball, wheel or crate: a drawing shared with every equal one.
  const art = new SharedDrawing();
  const pulley = pinned !== false;
  const isRound = entity.kind !== "target" && entity.kind !== "region" && entity.shape.kind === "circle" && particleOf(entity) === undefined && !isSatellite(entity) && (pulley || (entity.chargeCoulombs ?? 0) === 0);
  const ownTone = entity.kind === "target" || entity.kind === "region" ? undefined : bodyTone(entity, ballIndex);
  const ballShape = entity.kind === "dynamic" && entity.shape.kind === "circle" ? ballShapeOf(entity.momentOfInertiaKilogramMetersSquared, entity.massKilograms, entity.shape.radiusMeters) : isPlanet(entity) || isFixedBall(entity) ? "solidSphere" : "solidDisk";
  const isMirrored = "mirrored" in entity && entity.mirrored === true;
  const isGround = entity.id.toLowerCase().includes("ground");
  const isRamp = entity.id.toLowerCase().includes("ramp");
  const name = (entity.kind === "region" ? entity.region.name : entity.name) ?? fieldObjectName(entity) ?? (entity.kind === "target" ? "Target zone" : pulley ? "Pulley" : entity.kind === "dynamic" ? entity.shape.kind === "box" ? "Box" : "Ball" : entity.shape.kind === "track" ? "Track" : isGround ? "Ground" : isRamp ? "Inclined plane" : "Platform");
  const caption = notebookLabel(name);
  graphic.addChild(art, geometry, selection, caption);
  // What the drawing, its paint and its clickable shape were last made for.
  let drawnFor: readonly unknown[] = [];
  let paintedFor: readonly unknown[] = [];
  let hitFor: readonly unknown[] = [];

  // How far a drawing reaches, by the half of its longer side.
  function reachOf(paint: EntityPaint, scale: number): number {
    const { shape } = entity;
    return paint.kind === "circle" ? paint.radius + (paint.ring ?? 0) : shape.kind === "box" ? Math.max(shape.widthMeters, shape.heightMeters) * scale / 2 : shape.kind === "track" ? trackLengthMeters(shape) * scale / 2 : Infinity;
  }

  // An ink line on a pale one, so it shows on anything.
  function paintSelection(paint: EntityPaint, color: number, halo: number, scale: number): void {
    // Round something small the ring is closer and finer, so that it does not outgrow the scene as it is zoomed out.
    const size = ringSize(reachOf(paint, scale));
    const ink = (path: () => Graphics) => {
      path().stroke({ color: halo, width: 6.5 * size, join: "round" });
      path().stroke({ color, width: 2.8 * size, join: "round" });
    };

    if (paint.kind === "circle" && isSatellite(entity) && paint.radius >= 3) {
      ink(() => selection.poly(satelliteOutline(paint.radius, 7 * size)));
    } else if (paint.kind === "circle") {
      const { detail = 1 } = paint;
      ink(() => selection.circle(0, 0, paint.radius + (paint.ring ?? 0) + size * (DOT_SELECTION_GAP_PIXELS + detail * (SELECTION_GAP_PIXELS - DOT_SELECTION_GAP_PIXELS))));
    } else if (paint.kind === "hugeCircle") {
      if (paint.part.edge.length > 0) ink(() => selection.poly([...paint.part.edge], false));
    } else if (paint.kind === "box") {
      // A region's ring runs on its own edge, or round its plates; a body's just outside it.
      const { left, right, top, bottom } = entity.kind === "region" ? regionRim(paint.box, entity.region, 2 * size) : paint.box.drawn;
      const gap = entity.kind === "region" ? 0 : 5 * size;
      ink(() => selection.rect(left - gap, top - gap, right - left + 2 * gap, bottom - top + 2 * gap));
    } else {
      // The selection hugs the rail above and the spine under it.
      const rail = entity.shape.kind === "track" ? railSize(trackLengthMeters(entity.shape) * scale) : 1;

      for (const line of paint.lines) {
        const below = spineSide(line.map(({ x, y }) => [x, y] as const));
        ink(() => selection.poly([...offsetLine(line, below * 8 * size), ...offsetLine(line, -below * (4 * size + 19 * rail)).reverse()].flatMap(({ x, y }) => [x, y])));
      }
    }
  }

  // The shared drawing of a ball, wheel or crate as large and as turned as this one; `turn` is clockwise on screen.
  function showArt(paint: EntityPaint | undefined, turn: number, weightless: boolean, dark: boolean, ink: number): void {
    const round = paint?.kind === "circle" && isRound && !(isPlanet(entity) && paint.radius >= 5) ? paint.radius : undefined;
    const box = paint?.kind === "box" && entity.kind === "dynamic" && paint.box.drawn === paint.box.edges ? paint.box.edges : undefined;
    art.visible = ownTone !== undefined && (round !== undefined || box !== undefined);

    if (ownTone === undefined || (round === undefined && box === undefined)) {
      return;
    }

    const tone = dark ? lifted(ownTone) : ownTone;
    const size = round ?? (box === undefined ? 1 : Math.min(box.right - box.left, box.bottom - box.top));
    const band = sizeBand(Math.max(.5, size));
    // A crate looks the same after half a turn.
    const whole = box === undefined ? 2 * Math.PI : Math.PI;
    const steps = Math.round((((turn % whole) + whole) % whole) / ANGLE_STEP) % Math.round(whole / ANGLE_STEP);
    const angle = steps * ANGLE_STEP;
    const lit = !weightless;
    const kind = box !== undefined ? "crate" : pinned !== false ? pinned : ballShape;
    const long = box === undefined ? 1 : (box.right - box.left) / size;
    const tall = box === undefined ? 1 : (box.bottom - box.top) / size;
    const key = [kind, isMirrored, pinned === false || isMirrored ? tone.rim : dark, long.toFixed(3), tall.toFixed(3), band, steps, lit].join();
    art.show(key, () => isMirrored ? box !== undefined ? mirrorBoxPieces(band * long, band * tall, tone, angle, lit) : mirrorBallPieces(band, tone, angle, pulley ? ink : undefined)
      : box !== undefined ? cratePieces(band * long, band * tall, tone, angle, lit)
      : kind === "pulley" ? pulleyPieces(band, angle, lit, dark, ink)
      : kind === "wheel" ? wheelPieces(band, angle, lit, ink)
      : kind === "hollow" ? ironRingPieces(band, tone, angle, lit)
      : kind === "solidDisk" ? diskPieces(band, tone, angle, lit)
      : spherePieces(band, tone, angle, lit));
    art.scale.set(size / band);
    art.rotation = turn - angle - whole * Math.round((turn - angle) / whole);
  }

  // For a target used as a challenge zone, `entry` is the zone and its state; otherwise it says whether a ball has entered it this run.
  // `share` is how large a particle is drawn, 0 where it is not, and `detail` how much of its picture a particle or satellite shows.
  function update(scale: number, angle: number, selected: boolean, entry: boolean | ChallengeZoneView, labels: boolean, position: Vector2, viewportWidth: number, viewportHeight: number, share = 1, detail = particleDetail(scale)): void {
    const weightless = !gravity();
    const inputs = [scale, angle, selected, entry, labels, position.x, position.y, viewportWidth, viewportHeight, share, detail, weightless];

    if (sameValues(inputs, drawnFor)) {
      return;
    }

    drawnFor = inputs;
    const shape = entity.shape;
    // Where the drawing's own origin is on the canvas: the entity's position, or for a huge one a point near the canvas centre.
    let origin = position;
    let paint: EntityPaint | undefined;
    // The angle left to turn the drawing by.
    let turn = angle;
    // What of a huge entity is on the canvas changes with every move of the camera.
    let place: readonly number[] = [];
    const middle = { x: viewportWidth / 2, y: viewportHeight / 2 };
    if (shape.kind === "circle") {
      const radius = drawnRadiusPixels(shape.radiusMeters, scale);
      if (2 * radius > (isSatellite(entity) ? SATELLITE_HUGE_PIXELS : HUGE_PIXELS)) {
        const part = hugeCirclePart({ x: position.x - middle.x, y: position.y - middle.y }, radius, Math.hypot(middle.x, middle.y) + 24);
        paint = part === undefined ? undefined : { kind: "hugeCircle", part };
        origin = middle;
        place = [position.x, position.y, viewportWidth, viewportHeight];
      } else {
        paint = share === 0 ? undefined : circlePaint(entity, shape.radiusMeters, scale, detail, share);
      }
    } else if (shape.kind === "box") {
      // Rotate the padded viewport back into the body's local drawing coordinates.
      const cosine = Math.cos(angle);
      const sine = Math.sin(angle);
      const dx = middle.x - position.x;
      const dy = middle.y - position.y;
      const halfWidth = shape.widthMeters * scale / 2;
      const halfHeight = shape.heightMeters * scale / 2;
      const huge = 2 * Math.max(halfWidth, halfHeight) > HUGE_PIXELS;
      const centerX = cosine * dx - sine * dy;
      const centerY = sine * dx + cosine * dy;
      // The body's own point nearest the canvas centre.
      const originX = huge ? Math.max(-halfWidth, Math.min(halfWidth, centerX)) : 0;
      const originY = huge ? Math.max(-halfHeight, Math.min(halfHeight, centerY)) : 0;
      const reachX = Math.abs(cosine) * (middle.x + 24) + Math.abs(sine) * (middle.y + 24);
      const reachY = Math.abs(sine) * (middle.x + 24) + Math.abs(cosine) * (middle.y + 24);
      const edges = { left: -halfWidth - originX, right: halfWidth - originX, top: -halfHeight - originY, bottom: halfHeight - originY };
      const visible = {
        left: Math.max(edges.left, centerX - originX - reachX),
        right: Math.min(edges.right, centerX - originX + reachX),
        top: Math.max(edges.top, centerY - originY - reachY),
        bottom: Math.min(edges.bottom, centerY - originY + reachY),
      };
      // A region narrower than a pixel is not drawn, or its outline alone would be a sliver.
      const isUnseen = (huge && (visible.left >= visible.right || visible.top >= visible.bottom)) || (entity.kind === "region" && 2 * halfWidth < 1);
      paint = isUnseen ? undefined : { kind: "box", box: { edges, drawn: huge ? visible : edges, visible } };
      origin = { x: position.x + cosine * originX + sine * originY, y: position.y - sine * originX + cosine * originY };
      place = [visible.left, visible.right, visible.top, visible.bottom, edges.left, edges.top];
    } else if (trackLengthMeters(shape) * scale > HUGE_PIXELS) {
      const lines = clipLine(trackLinePixels(shape, angle, scale).map((point) => ({ x: position.x + point.x, y: position.y + point.y })), { widthPixels: viewportWidth, heightPixels: viewportHeight });
      paint = lines.length === 0 ? undefined : { kind: "track", lines: lines.map((line) => line.map((point) => ({ x: point.x - middle.x, y: point.y - middle.y }))) };
      origin = middle;
      turn = 0;
      place = [position.x, position.y, angle, viewportWidth, viewportHeight];
    } else {
      paint = { kind: "track", lines: [trackLinePixels(shape, 0, scale)] };
    }
    const zone = typeof entry === "boolean" ? undefined : entry;
    const entered = zone === undefined ? entry === true : zone.state === "reached";
    // A lab target turns from red to green when a ball enters it, like a challenge zone.
    const target: TargetState = zone !== undefined ? zone.state : entered ? "reached" : "waiting";
    const inks = inksAt(scale);
    // A fixed wall's courses follow which of its faces is up.
    const look = [scale, share, detail, selected, target, shape.kind === "box" && entity.kind === "static" && Math.cos(angle) < 0, ...place];
    geometry.visible = selection.visible = paint !== undefined;
    showArt(paint, -turn, weightless, inks.dark, inks.dark ? inks.halo : inks.ink);
    if (paint !== undefined && !sameValues(look, paintedFor)) {
      paintEntity(geometry, entity, paint, target, pigment, ownTone ?? TARGET_TONES[target], pulley, scale, angle);
      selection.clear();
      if (selected) paintSelection(paint, inks.ink, inks.halo, scale);
    }
    paintedFor = look;
    // Only the geometry rotates. Labels and their pixel offsets remain upright.
    geometry.rotation = shape.kind === "circle" ? 0 : -turn;
    selection.rotation = paint?.kind === "hugeCircle" ? 0 : -turn;
    graphic.position.set(origin.x, origin.y);
    const area = [scale, share, detail, angle, paint === undefined, ...(paint?.kind === "box" && paint.box.drawn === paint.box.edges ? [] : place)];
    if (!sameValues(area, hitFor)) {
      hitFor = area;
      const reach = paint?.kind === "circle" && isParticle(entity) ? paint.radius + (paint.ring ?? 0) : Infinity;
      graphic.hitArea = paint === undefined ? NOTHING : reach < DOT_CLICK_PIXELS ? {
        contains: (x, y) => Math.hypot(x, y) <= reach || (Math.hypot(x, y) <= DOT_CLICK_PIXELS && !isTaken(graphic.x + x, graphic.y + y, graphic)),
      } : madeWhenAsked(() => paint.kind === "circle" && isSatellite(entity) ? paint.radius < 6 ? new Circle(0, 0, DOT_CLICK_PIXELS) : new Polygon(satelliteOutline(paint.radius, 4)) : hitAreaOf(paint, turn, entity.kind === "region" ? entity.region : undefined));
    }
    caption.text = zone !== undefined ? zone.zone.label + (entered ? " ✓" : "") : name;
    const onColor = nameTones(entity.kind === "region" ? entity.region : undefined, inks);
    if (onColor !== undefined) tintLabel(caption, ...onColor);
    else tintLabel(caption, entity.kind === "target" ? lineTone(TARGET_TONES[target], inks) : pulley ? inks.ink : objectColor(entity, ballIndex, scale), inks.halo);
    const compact = viewportWidth < 520;
    const reach = paint === undefined ? 0 : reachOf(paint, scale);
    caption.alpha = nameShare(reach);
    caption.style.fontSize = namePixels(reach, compact);
    // A region's name stands in it, so it goes once it no longer fits.
    if (entity.kind === "region") caption.alpha = Math.max(0, Math.min(1, 4 * (2 * reach / caption.width - .8)));
    caption.visible = labels && caption.alpha > 0 && paint !== undefined && paint.kind !== "hugeCircle" && (!compact || selected || entity.kind === "target");

    if (!caption.visible) {
      return;
    }

    let x = entity.kind === "target" ? 22 : -Math.min(48, reach + 20);
    let y = paint?.kind === "circle" ? -paint.radius - (paint.ring ?? 0) - 30 : -38;
    if (shape.kind === "box") {
      const halfHeight = scale * (Math.abs(Math.sin(angle)) * shape.widthMeters + Math.abs(Math.cos(angle)) * shape.heightMeters) / 2;
      x = -Math.min(shape.widthMeters * scale / 2, 55);
      y = isGround || isRamp ? -halfHeight - 40 : halfHeight + 10;
      if (entity.kind === "region") {
        x = -shape.widthMeters * scale / 2 + 8;
        y = -halfHeight + 4;
      }
      if (isGround) {
        x = 22 - position.x;
        y = -halfHeight - 64;
      }
    }
    caption.position.set(Math.max(12 - position.x, Math.min(viewportWidth - caption.width - 12 - position.x, x)) + position.x - origin.x, y + position.y - origin.y);
  }

  return { graphic, update };
}
