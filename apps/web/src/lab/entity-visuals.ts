// Owns pigment, exact hit geometry and upright captions for one scene object.
import type { Vector2 } from "@eureka/contracts";
import { Circle, Container, Graphics, Polygon } from "pixi.js";
import { notebookLabel, sameValues } from "./sketchbook.js";
import { ballShapeOf } from "./authoring.js";
import { clipLine } from "./coordinates.js";
import { ionLabel, satelliteOutline } from "./field-art.js";
import { isFixedBall, isPlanet, isPoint, isSatellite, isParticle, particleOf, type EditorObject } from "./field-objects.js";
import { ballPigment, bodyPigment, circlePaint, drawnRadiusPixels, HUGE_PIXELS, hugeCirclePart, objectColor, paintEntity, particleDetail, pencilEllipse, SATELLITE_HUGE_PIXELS, sceneColors, zoneColors, type EntityPaint } from "./materials.js";
import type { ChallengeZoneView } from "./store.js";
import { offsetLine, trackLengthMeters, trackLinePixels } from "./tracks.js";

type HitShape = { contains(x: number, y: number): boolean };

const NOTHING: HitShape = { contains: () => false };
// A particle's dot is clicked this near to it, where nothing else is.
const DOT_CLICK_PIXELS = 11;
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

// The clickable shape, as large as the drawing, turned by the body's angle.
function hitAreaOf(paint: EntityPaint, angle: number): HitShape {
  if (paint.kind === "circle") {
    return new Circle(0, 0, paint.radius + (paint.ring ?? 0));
  }

  if (paint.kind === "hugeCircle") {
    return new Polygon(paint.part.area.flatMap(({ x, y }) => [x, y]));
  }

  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const turned = (points: readonly number[]) => points.map((value, index) => index % 2 === 0 ? value * cosine + (points[index + 1] ?? 0) * sine : -(points[index - 1] ?? 0) * sine + value * cosine);

  if (paint.kind === "box") {
    const { left, right, top, bottom } = paint.box.drawn;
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

// ballIndex is this ball's place among the scene's balls; it picks the ball's colour. A pulley is a ball pinned at its centre.
// isTaken says whether another object is drawn at a canvas point.
export function createEntityVisual(entity: EditorObject, ballIndex = 0, pulley = false, isTaken: (x: number, y: number, particle: Container) => boolean = () => false) {
  const pigment = entity.kind === "target" || entity.kind === "region" ? ballPigment(ballIndex) : bodyPigment(entity, ballIndex);
  const graphic = new Container({ eventMode: "static", cursor: "pointer" });
  const geometry = new Graphics({ eventMode: "none" });
  const selection = new Graphics({ eventMode: "none" });
  // Only this layer turns with a ball or pulley; its light stays put.
  const spin = new Graphics({ eventMode: "none" });
  const ballShape = entity.kind === "dynamic" && entity.shape.kind === "circle" ? ballShapeOf(entity.momentOfInertiaKilogramMetersSquared, entity.massKilograms, entity.shape.radiusMeters) : isPlanet(entity) || isFixedBall(entity) ? "solidSphere" : "solidDisk";
  const isGround = entity.id.toLowerCase().includes("ground");
  const isRamp = entity.id.toLowerCase().includes("ramp");
  const name = (entity.kind === "region" ? entity.region.name : entity.name) ?? fieldObjectName(entity) ?? (entity.kind === "target" ? "Target zone" : pulley ? "Pulley" : entity.kind === "dynamic" ? entity.shape.kind === "box" ? "Box" : "Ball" : entity.shape.kind === "track" ? "Track" : isGround ? "Ground" : isRamp ? "Inclined plane" : "Platform");
  const color = pulley ? sceneColors.ink : objectColor(entity, ballIndex);
  const caption = notebookLabel(name, color);
  graphic.addChild(selection, geometry, spin, caption);
  // An ion's symbol and charge, as Na with a raised +.
  const ion = entity.kind === "dynamic" && particleOf(entity) === "ion" ? ionLabel(entity.massKilograms, entity.chargeCoulombs ?? 0) : undefined;
  const ionText = ion === undefined ? undefined : new Container({ eventMode: "none" });
  if (ion !== undefined && ionText !== undefined) {
    const symbol = notebookLabel(ion.symbol, color, 17);
    const charge = notebookLabel(ion.charge, color, 16);
    charge.position.set(ion.symbol === "" ? 0 : symbol.width - 4, ion.symbol === "" ? 0 : -7);
    ionText.addChild(symbol, charge);
    graphic.addChild(ionText);
  }
  // What the drawing, its paint and its clickable shape were last made for.
  let drawnFor: readonly unknown[] = [];
  let paintedFor: readonly unknown[] = [];
  let hitFor: readonly unknown[] = [];
  let lastCaptionColor: number = color;

  function paintSelection(paint: EntityPaint, washColor: number, color: number, edgeColor: number): void {
    if (paint.kind === "circle" && isSatellite(entity)) {
      const outline = () => selection.poly(satelliteOutline(paint.radius, 7));
      outline().stroke({ color: washColor, width: 6, alpha: .2, join: "round" });
      outline().stroke({ color, width: 1, join: "round" });
    } else if (paint.kind === "circle") {
      const { detail = 1 } = paint;
      const radius = paint.radius + (paint.ring ?? 0) + DOT_SELECTION_GAP_PIXELS + detail * (SELECTION_GAP_PIXELS - DOT_SELECTION_GAP_PIXELS);
      selection.circle(0, 0, radius).stroke({ color: washColor, width: 6, alpha: .2 });
      pencilEllipse(selection, 0, 0, radius, radius - 1, color, 1);
    } else if (paint.kind === "hugeCircle") {
      if (paint.part.edge.length > 0) selection.poly([...paint.part.edge], false).stroke({ color: washColor, width: 12, alpha: .2 });
    } else if (paint.kind === "box" && entity.kind === "region") {
      // A region's own edge, firm instead of light, with a soft glow of its colour.
      const { left, right, top, bottom } = paint.box.drawn;
      const outline = () => selection.rect(left, top, right - left, bottom - top);
      outline().stroke({ color: washColor, width: 9, alpha: .16 });
      outline().stroke({ color, width: 2.2, alpha: .95 });
    } else if (paint.kind === "box") {
      const { left, right, top, bottom } = paint.box.drawn;
      const outline = () => selection.rect(left - 5, top - 5, right - left + 10, bottom - top + 10);
      outline().stroke({ color: washColor, width: 5, alpha: .18 });
      outline().stroke({ color: edgeColor, width: 1, alpha: .85 });
    } else {
      // The selection hugs the line like the box's does: a soft band, then a fine ink edge on each side.
      for (const line of paint.lines) {
        const outline = trackBand(line, 8);
        selection.poly(outline).stroke({ color: washColor, width: 5, alpha: .18 });
        selection.poly(outline).stroke({ color: edgeColor, width: 1, alpha: .85 });
      }
    }
  }

  // For a target used as a challenge zone, `entry` is the zone and its state; otherwise it says whether a ball has entered it this run.
  // `share` is how large a particle is drawn, 0 where it is not.
  function update(scale: number, angle: number, selected: boolean, entry: boolean | ChallengeZoneView, labels: boolean, position: Vector2, viewportWidth: number, viewportHeight: number, moveMode: boolean, share = 1): void {
    const inputs = [scale, angle, selected, entry, labels, position.x, position.y, viewportWidth, viewportHeight, moveMode, share];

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
        paint = share === 0 ? undefined : circlePaint(entity, shape.radiusMeters, scale, particleDetail(scale), share);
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
    const targetPaint = zone !== undefined ? zoneColors[zone.state] : entered ? zoneColors.reached : zoneColors.waiting;
    const look = [scale, share, selected, entered, zone?.state, moveMode, ...place];
    const selectionColor = moveMode ? sceneColors.velocity : color;
    const selectionWash = selectionColor;
    geometry.visible = spin.visible = selection.visible = paint !== undefined;
    if (paint !== undefined && !sameValues(look, paintedFor)) {
      paintEntity(geometry, entity, paint, targetPaint, pigment, pulley, spin, ballShape);
      selection.clear();
      if (selected) paintSelection(paint, selectionWash, selectionColor, moveMode ? selectionColor : sceneColors.ink);
    }
    paintedFor = look;
    // Only the geometry rotates. Labels and their pixel offsets remain upright.
    geometry.rotation = shape.kind === "circle" ? 0 : -turn;
    spin.rotation = selection.rotation = paint?.kind === "hugeCircle" ? 0 : -turn;
    graphic.position.set(origin.x, origin.y);
    const area = [scale, share, angle, paint === undefined, ...(paint?.kind === "box" && paint.box.drawn === paint.box.edges ? [] : place)];
    if (!sameValues(area, hitFor)) {
      hitFor = area;
      const reach = paint?.kind === "circle" && isParticle(entity) ? paint.radius + (paint.ring ?? 0) : Infinity;
      graphic.hitArea = paint === undefined ? NOTHING : reach < DOT_CLICK_PIXELS ? {
        contains: (x, y) => Math.hypot(x, y) <= reach || (Math.hypot(x, y) <= DOT_CLICK_PIXELS && !isTaken(graphic.x + x, graphic.y + y, graphic)),
      } : madeWhenAsked(() => paint.kind === "circle" && isSatellite(entity) ? new Polygon(satelliteOutline(paint.radius, 4)) : hitAreaOf(paint, turn));
    }
    if (ionText !== undefined) {
      const beside = paint?.kind === "circle" && paint.ring !== undefined ? paint.radius + paint.ring : undefined;
      ionText.alpha = paint?.kind === "circle" ? paint.detail ?? 0 : 0;
      ionText.visible = ionText.alpha > 0;
      ionText.position.set((beside ?? 0) + 3, -(beside ?? 0) - 15);
    }
    caption.text = zone !== undefined ? zone.zone.label + (entered ? " ✓" : "") : name;
    const captionColor = entity.kind === "target" ? targetPaint.ink : color;

    // Restyle only on a change, so the caption is not re-rendered every frame.
    if (captionColor !== lastCaptionColor) {
      lastCaptionColor = captionColor;
      caption.style.fill = captionColor;
    }
    const compact = viewportWidth < 520;
    caption.style.fontSize = compact ? 15 : 17;
    caption.visible = labels && paint !== undefined && paint.kind !== "hugeCircle" && (!compact || selected || entity.kind === "target");

    if (!caption.visible) {
      return;
    }

    let x = entity.kind === "target" ? 22 : -48;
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
