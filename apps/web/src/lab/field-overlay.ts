// Draws what can be seen of the fields: arrows around each charge and planet, the marks inside magnetic regions, lines of equal potential, and
// the probe with its pinned readings. It redraws only when the view, something that makes a field or something in the way of a mark changed. Pins live in the
// editor store in world metres, so they follow pan and zoom and never touch the scene.
import { Container, Graphics, GraphicsContext, type Text } from "pixi.js";
import type { Body, FieldSample, SceneDefinition, SnapshotBody, Vector2 } from "@eureka/contracts";
import { sampleField } from "@eureka/engine";
import { findBodyAt, oncePerScene } from "./authoring.js";
import { LONG_LINE_PIXELS, screenToWorld, worldToScreen, type ViewportTransform } from "./coordinates.js";
import { contourLevels, drawnSources, electricSources, gravitySources, potentialAt, potentialGrid, readingText, type PotentialSource, type ProbePin } from "./field-readings.js";
import { gridStepMeters } from "./length-units.js";
import { isPoint } from "./field-objects.js";
import { objectName } from "./lab-messages.js";
import { circleReachPixels, sceneColors } from "./materials.js";
import { clearDrawing, notebookLabel, sameValues, type LabelBox } from "./sketchbook.js";
import { labStore, type LabEditorState } from "./store.js";

const MARK_SPACING_PIXELS = 46;
const ARROW_HALF_PIXELS = 13;
// Room kept between a dot or cross and its region's edge or an axis.
const MARK_GAP_PIXELS = 9;
// Arrows around a charge or planet are whole up to the first distance from its edge and gone at the second, so the rest of the paper stays clear.
const ARROWS_FULL_PIXELS = 30;
const ARROWS_GONE_PIXELS = 95;
// Lines of equal potential that reach farther than this from every charge or planet are left out whole, so none is cut open.
const LINES_REACH_PIXELS = 85;
// A charged ball drawn smaller than this has neither, or they would outgrow the scene as it is zoomed out.
const SMALLEST_SOURCE_PIXELS = 6;
const REGION_NAME_PIXELS = 118;
const PIN_GRAB_PIXELS = 10;
const SMALLEST_RING_PIXELS = 18;
const CARD_LINE_PIXELS = 19;
const PROBE_ARROW_PIXELS = 30;
const TOOLBAR_PIXELS = 56;

const ARROW = new GraphicsContext().moveTo(-ARROW_HALF_PIXELS, 0).lineTo(ARROW_HALF_PIXELS, 0).moveTo(ARROW_HALF_PIXELS - 6, -3.6).lineTo(ARROW_HALF_PIXELS, 0).lineTo(ARROW_HALF_PIXELS - 6, 3.6).stroke({ color: 0xffffff, width: 1.35, cap: "round", join: "round" });
// A field out of the page is an arrow's point, one into it the arrow's feathers.
const OUT_OF_PAGE = new GraphicsContext().circle(0, 0, 4.6).stroke({ color: 0xffffff, width: 1.2 }).circle(0, 0, 1.5).fill({ color: 0xffffff });
const INTO_PAGE = new GraphicsContext().moveTo(-3.8, -3.8).lineTo(3.8, 3.8).moveTo(3.8, -3.8).lineTo(-3.8, 3.8).stroke({ color: 0xffffff, width: 1.7, cap: "round" });

export interface FieldOverlayHost {
  // The shown scene, and the same with every body where it is drawn now, which has to be made each time.
  shown(): SceneDefinition;
  scene(): SceneDefinition;
  // Where a body is drawn now.
  positionOf(body: Body): Vector2;
  // The numbers written on the grid.
  gridLabels(): readonly LabelBox[];
  requestRender(): void;
}

function placedBodies(scene: SceneDefinition): SnapshotBody[] {
  return scene.bodies.map(({ id, pose, ...rest }) => ({ id, pose, velocity: "velocity" in rest ? rest.velocity : { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 } }));
}

export function createFieldOverlay(host: FieldOverlayHost) {
  const lines = new Graphics();
  // Each kind of potential. A source that is the only one of its kind has circles, drawn about its own centre, so they just move with it.
  const lineKinds = [
    { of: electricSources, color: sceneColors.ink, rings: new Graphics(), ringsFor: [] as readonly unknown[] },
    { of: gravitySources, color: sceneColors.planet, rings: new Graphics(), ringsFor: [] as readonly unknown[] },
  ];
  const marks = new Container({ label: "field-marks", isRenderGroup: true });
  // Under the bodies and their paths.
  const under = new Container({ eventMode: "none", children: [lines, ...lineKinds.map(({ rings }) => rings), marks] });
  const pinLines = new Graphics();
  const pinGraphic = new Graphics();
  const over = new Container({ eventMode: "none" });
  const pools = new Map<GraphicsContext, { readonly items: Graphics[]; used: number }>();
  const texts: Text[] = [];
  let usedTexts = 0;
  let linesFor: readonly unknown[] = [];
  let marksFor: readonly unknown[] = [];
  let cursor: Vector2 | null = null;
  let drag: { readonly id: string; readonly pointerId: number } | null = null;
  let nextId = 1;
  under.addChild(pinLines);
  over.addChild(pinGraphic);

  const state = () => labStore.getState();
  // What makes a field, and what of it is drawn.
  const fieldMakers = oncePerScene((scene) => ({ makers: scene.bodies.filter((body) => (body.chargeCoulombs ?? 0) !== 0 || "attractingMassKilograms" in body), sources: drawnSources(scene) }));
  const placedAt = (bodies: readonly Body[]): Body[] => bodies.map((body): Body => ({ ...body, pose: { ...body.pose, positionMeters: host.positionOf(body) } }));

  function mark(context: GraphicsContext, x: number, y: number, color: number, alpha: number, rotation = 0, scale = 1): void {
    const pool = pools.get(context) ?? { items: [], used: 0 };
    pools.set(context, pool);
    let item = pool.items[pool.used];

    if (item === undefined) {
      item = new Graphics({ context, eventMode: "none" });
      pool.items.push(item);
      marks.addChild(item);
    }

    pool.used += 1;
    item.visible = true;
    item.position.set(x, y);
    item.rotation = rotation;
    item.scale.set(scale);
    item.tint = color;
    item.alpha = alpha;
  }

  // Arrows whose length and darkness follow the strength by its power of ten, measured from the middle strength of those drawn.
  function drawArrows(arrows: readonly { readonly x: number; readonly y: number; readonly field: Vector2; readonly color: number; readonly shown: number }[]): void {
    const sizes = arrows.map(({ field }) => Math.hypot(field.x, field.y)).sort((a, b) => a - b);
    const middle = sizes[Math.floor(sizes.length / 2)] ?? 1;

    for (const { x, y, field, color, shown } of arrows) {
      const share = Math.max(0, Math.min(1, 0.6 + 0.4 * Math.log10(Math.hypot(field.x, field.y) / middle)));
      mark(ARROW, x, y, color, shown * (0.28 + 0.6 * share), Math.atan2(-field.y, field.x), 0.62 + 0.45 * share);
    }
  }

  // The bodies that could stand in the way of a mark: those near a source with arrows or a magnetic region.
  function bodiesInTheWay(scene: SceneDefinition, viewport: ViewportTransform, sources: readonly Body[]): Body[] {
    const { pixelsPerMeter } = viewport;
    const reachOf = (body: Body): number => {
      const { shape } = body;
      return shape.kind === "circle" ? circleReachPixels(body, shape.radiusMeters, pixelsPerMeter) : shape.kind === "box" ? Math.hypot(shape.widthMeters, shape.heightMeters) / 2 * pixelsPerMeter : Infinity;
    };
    const near = sources.map((source) => ({ ...host.positionOf(source), reach: reachOf(source) + ARROWS_GONE_PIXELS }));
    return scene.bodies.filter((body) => {
      const { x, y } = host.positionOf(body);
      const reach = reachOf(body) + ARROW_HALF_PIXELS + 2;
      return near.some((source) => Math.hypot(source.x - x, source.y - y) * pixelsPerMeter <= source.reach + reach) ||
        (scene.regions ?? []).some(({ centerMeters, widthMeters, heightMeters, magneticFieldTeslas }) => magneticFieldTeslas !== undefined && (Math.abs(centerMeters.x - x) - widthMeters / 2) * pixelsPerMeter <= reach && (Math.abs(centerMeters.y - y) - heightMeters / 2) * pixelsPerMeter <= reach);
    });
  }

  // The bodies stand where they are drawn; `inTheWay` are those that can hide a mark.
  function drawMarks(scene: SceneDefinition, sources: Body[], inTheWay: Body[], viewport: ViewportTransform, editor: LabEditorState): void {
    const { widthPixels, heightPixels, pixelsPerMeter } = viewport;
    const regions = scene.regions ?? [];

    // Planets alone, without the uniform gravity, which is the same everywhere and needs no arrows.
    const sampled: SceneDefinition = { ...scene, bodies: sources, environment: { ...scene.environment, gravityMetersPerSecondSquared: { x: 0, y: 0 } } };
    const placed = placedBodies(sampled);
    const circles = inTheWay.flatMap((body) => body.shape.kind === "circle" ? [{ ...worldToScreen(body.pose.positionMeters, viewport), reach: circleReachPixels(body, body.shape.radiusMeters, pixelsPerMeter) + ARROW_HALF_PIXELS + 2 }] : []);
    const others = { ...scene, bodies: inTheWay.filter((body) => body.shape.kind !== "circle") };
    // A region's name stands in its upper left corner.
    const names = !editor.overlayVisibility.labels ? [] : regions.map(({ centerMeters, widthMeters, heightMeters }) => {
      const corner = worldToScreen({ x: centerMeters.x - widthMeters / 2, y: centerMeters.y + heightMeters / 2 }, viewport);
      return { ...corner, width: REGION_NAME_PIXELS, height: 26 };
    });
    const numbers = [...host.gridLabels(), ...names];
    // The lattice divides the grid's squares, so its marks stand between the lines and move with the paper.
    const square = gridStepMeters(pixelsPerMeter) * pixelsPerMeter;
    const spacing = square / Math.max(1, Math.round(square / MARK_SPACING_PIXELS));
    const zero = worldToScreen(editor.grid.zeroMeters, viewport);
    const isFree = (x: number, y: number, reach: number): boolean => circles.every((circle) => Math.hypot(circle.x - x, circle.y - y) > circle.reach) &&
      numbers.every((number) => x < number.x - reach || x > number.x + number.width + reach || y < number.y - reach || y > number.y + number.height + reach) &&
      findBodyAt(others, screenToWorld({ x, y }, viewport)) === undefined;
    const aroundSources = (of: readonly SceneDefinition["bodies"][number][]) => {
      const edges = of.map((body) => ({ ...worldToScreen(body.pose.positionMeters, viewport), radius: body.shape.kind === "circle" ? circleReachPixels(body, body.shape.radiusMeters, pixelsPerMeter) : 0 }));
      return (x: number, y: number): number => {
        const nearest = Math.min(...edges.map((edge) => Math.hypot(edge.x - x, edge.y - y) - edge.radius));
        return Math.max(0, Math.min(1, (ARROWS_GONE_PIXELS - nearest) / (ARROWS_GONE_PIXELS - ARROWS_FULL_PIXELS)));
      };
    };
    // `shownAt` says how strongly a mark shows at a place, 0 for none.
    const eachPlace = (shiftX: number, shiftY: number, reach: number, shownAt: (x: number, y: number, pointMeters: Vector2) => number, visit: (x: number, y: number, field: Extract<FieldSample, { kind: "field" }>, pointMeters: Vector2, shown: number) => void): void => {
      const firstX = ((zero.x + shiftX * spacing) % spacing + spacing) % spacing;
      const firstY = ((zero.y + shiftY * spacing) % spacing + spacing) % spacing;

      for (let x = firstX; x < widthPixels; x += spacing) {
        for (let y = firstY; y < heightPixels; y += spacing) {
          const pointMeters = screenToWorld({ x, y }, viewport);
          const shown = shownAt(x, y, pointMeters);
          const field = shown > 0 && isFree(x, y, reach) ? sampleField(sampled, placed, pointMeters) : undefined;

          if (field?.kind === "field") {
            visit(x, y, field, pointMeters, shown);
          }
        }
      }
    };
    const inRegion = (point: Vector2, electric: boolean, gap: number): boolean => regions.some((region) => (electric ? region.electricFieldNewtonsPerCoulomb : region.magneticFieldTeslas) !== undefined &&
      Math.abs(point.x - region.centerMeters.x) * pixelsPerMeter <= region.widthMeters * pixelsPerMeter / 2 - gap && Math.abs(point.y - region.centerMeters.y) * pixelsPerMeter <= region.heightMeters * pixelsPerMeter / 2 - gap);
    const charges = sources.filter((body) => (body.chargeCoulombs ?? 0) !== 0);
    // An electric region's own drawing shows its field, so no arrow stands in one or across its edge.
    const outsideElectric = (near: (x: number, y: number) => number) => (x: number, y: number, point: Vector2): number => inRegion(point, true, -ARROW_HALF_PIXELS) ? 0 : near(x, y);
    const hasElectric = charges.length > 0 || regions.some((region) => region.electricFieldNewtonsPerCoulomb !== undefined);
    const planets = sources.filter((body) => "attractingMassKilograms" in body);

    if (charges.length > 0) {
      const arrows: Parameters<typeof drawArrows>[0][number][] = [];
      eachPlace(0.5, 0.5, 8, outsideElectric(aroundSources(charges)), (x, y, { electricFieldNewtonsPerCoulomb: field }, _point, shown) => {
        if (field.x !== 0 || field.y !== 0) {
          arrows.push({ x, y, field, color: sceneColors.ink, shown });
        }
      });
      drawArrows(arrows);
    }

    if (planets.length > 0) {
      const arrows: Parameters<typeof drawArrows>[0][number][] = [];
      eachPlace(hasElectric ? 0 : 0.5, 0.5, 8, outsideElectric(aroundSources(planets)), (x, y, { gravityMetersPerSecondSquared: field }, _point, shown) => arrows.push({ x, y, field, color: sceneColors.planet, shown }));
      drawArrows(arrows);
    }

    if (regions.some((region) => region.magneticFieldTeslas !== undefined)) {
      // Between the arrows where there are any.
      eachPlace(0.5, hasElectric || planets.length > 0 ? 0 : 0.5, 4, (_x, _y, point) => inRegion(point, false, MARK_GAP_PIXELS) ? 1 : 0, (x, y, { magneticFieldTeslas: field }) => {
        // Not on an axis, where it would read as a mark of the grid.
        if (field !== 0 && Math.abs(x - zero.x) > MARK_GAP_PIXELS && Math.abs(y - zero.y) > MARK_GAP_PIXELS) {
          mark(field > 0 ? OUT_OF_PAGE : INTO_PAGE, x, y, sceneColors.magneticRegion, 0.72);
        }
      });
    }
  }

  function strokeContour(graphic: Graphics, segments: readonly number[], style: { readonly color: number; readonly width: number; readonly alpha: number }): void {
    for (let index = 0; index + 3 < segments.length; index += 4) {
      graphic.moveTo(segments[index] as number, segments[index + 1] as number).lineTo(segments[index + 2] as number, segments[index + 3] as number);
    }

    if (segments.length > 0) {
      graphic.stroke(style);
    }
  }

  // Alone, a source has a circle for each value.
  function drawRings(rings: Graphics, { strength, radiusMeters }: PotentialSource, color: number, pixelsPerMeter: number): void {
    rings.clear();

    for (const level of contourLevels(0, Math.abs(strength) / radiusMeters)) {
      const radius = Math.abs(strength) / level * pixelsPerMeter;

      if (radius <= radiusMeters * pixelsPerMeter + LINES_REACH_PIXELS) {
        rings.circle(0, 0, radius).stroke({ color, width: 1, alpha: 0.3 });
      }
    }
  }

  function drawLines(sources: readonly PotentialSource[], color: number, viewport: ViewportTransform): void {
    const grid = potentialGrid(sources, viewport);
    const edges = sources.map(({ position, radiusMeters }) => ({ ...worldToScreen(position, viewport), reach: radiusMeters * viewport.pixelsPerMeter + LINES_REACH_PIXELS }));
    const staysNear = (x: number, y: number): boolean => edges.some((edge) => (edge.x - x) ** 2 + (edge.y - y) ** 2 <= edge.reach ** 2);

    for (const contour of grid.contours(contourLevels(grid.lowest, grid.highest), staysNear).values()) {
      strokeContour(lines, contour, { color, width: 1, alpha: 0.3 });
    }
  }

  function redrawLines(scene: SceneDefinition, sources: readonly Body[], viewport: ViewportTransform, editor: LabEditorState): void {
    const { pixelsPerMeter } = viewport;
    const { pins } = editor.probe;
    const placed = placedAt(sources);
    const everyBody = pins.length === 0 ? [] : placedAt(scene.bodies);
    clearDrawing(lines);
    clearDrawing(pinLines);

    for (const kind of lineKinds) {
      const { of, color, rings } = kind;
      // Lines start at the edge of what is drawn, so they keep their places while a small charge moves.
      const shown = of(placed).map((source) => ({ ...source, radiusMeters: Math.max(source.radiusMeters, SMALLEST_RING_PIXELS / pixelsPerMeter) }));
      const alone = shown.length === 1 && shown[0] !== undefined && shown[0].radiusMeters * pixelsPerMeter < LONG_LINE_PIXELS / 2 ? shown[0] : undefined;
      rings.visible = alone !== undefined;

      if (alone !== undefined) {
        const at = worldToScreen(alone.position, viewport);
        const ringsFor = [alone.strength, alone.radiusMeters, pixelsPerMeter];
        rings.position.set(at.x, at.y);

        if (!sameValues(ringsFor, kind.ringsFor)) {
          kind.ringsFor = ringsFor;
          drawRings(rings, alone, color, pixelsPerMeter);
        }
      } else if (shown.length > 0) {
        drawLines(shown, color, viewport);
      }

      const all = of(everyBody);

      if (all.length > 0) {
        for (const contour of potentialGrid(all, viewport).contours(pins.map(({ pointMeters }) => potentialAt(all, pointMeters.x, pointMeters.y))).values()) {
          strokeContour(pinLines, contour, { color, width: 2, alpha: 0.85 });
        }
      }
    }
  }

  // What the probe reads at a point, one line for each field that is there.
  function reading(scene: SceneDefinition, sample: FieldSample): { readonly text: string; readonly color: number }[] {
    if (sample.kind === "inside") {
      return [{ text: `inside ${objectName(sample.bodyId)}`, color: sceneColors.muted }];
    }

    const { electricFieldNewtonsPerCoulomb: electric, electricPotentialVolts: potential, magneticFieldTeslas: magnetic, gravityMetersPerSecondSquared: gravity } = sample;
    const charged = scene.bodies.some((body) => (body.chargeCoulombs ?? 0) !== 0);
    const strengthE = Math.hypot(electric.x, electric.y);
    const strengthG = Math.hypot(gravity.x, gravity.y);
    const rows = [
      ...(charged || strengthE !== 0 ? [{ text: `E  ${readingText(strengthE)} N/C`, color: sceneColors.electricRegion }] : []),
      ...(charged ? [{ text: `V  ${readingText(potential)} V`, color: sceneColors.ink }] : []),
      ...(magnetic !== 0 ? [{ text: `B  ${readingText(Math.abs(magnetic))} T ${magnetic > 0 ? "out" : "in"}`, color: sceneColors.magneticRegion }] : []),
      ...(strengthG !== 0 ? [{ text: `g  ${readingText(strengthG)} m/s²`, color: sceneColors.planet }] : []),
    ];
    return rows.length > 0 ? rows : [{ text: "no field", color: sceneColors.muted }];
  }

  function text(value: string, color: number, x: number, y: number): Text {
    let item = texts[usedTexts];

    if (item === undefined) {
      item = notebookLabel("", color, 15);
      texts.push(item);
      over.addChild(item);
    }

    usedTexts += 1;
    item.text = value;
    item.style.fill = color;
    item.position.set(x, y);
    item.visible = true;
    return item;
  }

  function drawProbe(point: Vector2, scene: SceneDefinition, bodies: readonly SnapshotBody[], viewport: ViewportTransform, selected: boolean, cards: LabelBox[]): void {
    const at = worldToScreen(point, viewport);

    if (at.x < 0 || at.y < 0 || at.x > viewport.widthPixels || at.y > viewport.heightPixels) {
      return;
    }

    const sample = sampleField(scene, bodies, point);

    for (const [field, color] of sample.kind === "inside" ? [] : [[sample.electricFieldNewtonsPerCoulomb, sceneColors.electricRegion], [sample.gravityMetersPerSecondSquared, sceneColors.planet]] as const) {
      const size = Math.hypot(field.x, field.y);

      if (size > 0) {
        const ux = field.x / size;
        const uy = -field.y / size;
        const tip = { x: at.x + PROBE_ARROW_PIXELS * ux, y: at.y + PROBE_ARROW_PIXELS * uy };
        pinGraphic.moveTo(at.x + 6 * ux, at.y + 6 * uy).lineTo(tip.x, tip.y).moveTo(tip.x - 7 * ux + 4 * uy, tip.y - 7 * uy - 4 * ux).lineTo(tip.x, tip.y).lineTo(tip.x - 7 * ux - 4 * uy, tip.y - 7 * uy + 4 * ux).stroke({ color, width: 2.2, cap: "round", join: "round" });
      }
    }

    pinGraphic.circle(at.x, at.y, 5).fill({ color: sceneColors.paper }).stroke({ color: sceneColors.ink, width: selected ? 2.4 : 1.6 });
    pinGraphic.circle(at.x, at.y, 1.6).fill({ color: sceneColors.ink });

    const rows = reading(scene, sample);
    const labels = rows.map((row) => text(row.text, row.color, 0, 0));
    const width = Math.max(...labels.map((label) => label.width)) + 18;
    const height = rows.length * CARD_LINE_PIXELS + 10;
    const x = at.x + 18 + width > viewport.widthPixels - 8 ? at.x - 18 - width : at.x + 18;
    // Above the point, or below it near the top, where the toolbar stands.
    let y = at.y - height - 10 < TOOLBAR_PIXELS ? at.y + 14 : at.y - height - 10;

    // Readings that would cover each other stand below one another.
    for (const card of cards) {
      if (x < card.x + card.width && x + width > card.x && y < card.y + card.height && y + height > card.y) {
        y = card.y + card.height + 4;
      }
    }

    cards.push({ x, y, width, height });
    pinGraphic.roundRect(x, y, width, height, 8).fill({ color: sceneColors.paper, alpha: 0.95 }).stroke({ color: sceneColors.ink, width: selected ? 1.6 : 1, alpha: selected ? 0.8 : 0.35 });
    labels.forEach((label, index) => label.position.set(x + 9, y + 4 + index * CARD_LINE_PIXELS));
  }

  function hit(global: Vector2, viewport: ViewportTransform): ProbePin | undefined {
    return state().probe.pins.find(({ pointMeters }) => {
      const at = worldToScreen(pointMeters, viewport);
      return Math.hypot(at.x - global.x, at.y - global.y) <= PIN_GRAB_PIXELS;
    });
  }

  const canGrab = () => ["select", "move", "probe"].includes(state().activeTool.kind);

  return {
    under,
    over,
    drawUnder(viewport: ViewportTransform, editor: LabEditorState): void {
      const scene = host.shown();
      const { makers, sources: everySource } = fieldMakers(scene);
      const sources = everySource.filter((body) => isPoint(body) || body.shape.kind !== "circle" || "attractingMassKilograms" in body || body.shape.radiusMeters * viewport.pixelsPerMeter >= SMALLEST_SOURCE_PIXELS);
      const { fieldArrows, equipotentials, labels } = editor.overlayVisibility;
      const view = [scene, viewport.widthPixels, viewport.heightPixels, viewport.pixelsPerMeter, viewport.centerWorldMeters.x, viewport.centerWorldMeters.y];
      const placesOf = (bodies: readonly Body[]): unknown[] => bodies.flatMap((body) => {
        const { x, y } = host.positionOf(body);
        return [body.id, x, y];
      });
      const newLinesFor = makers.length === 0 ? [] : [...view, equipotentials, editor.probe.pins, ...placesOf(makers)];

      if (!sameValues(newLinesFor, linesFor)) {
        linesFor = newLinesFor;
        redrawLines(scene, equipotentials ? sources : [], viewport, editor);
      }

      const arrowSources = fieldArrows ? sources : [];
      const inTheWay = arrowSources.length === 0 && (scene.regions ?? []).length === 0 ? [] : bodiesInTheWay(scene, viewport, arrowSources);
      const newMarksFor = inTheWay.length === 0 && (scene.regions ?? []).length === 0 ? [] : [...view, editor.grid.zeroMeters, host.gridLabels(), fieldArrows, labels, ...placesOf(arrowSources), ...placesOf(inTheWay)];

      if (sameValues(newMarksFor, marksFor)) {
        return;
      }

      marksFor = newMarksFor;
      pools.forEach((pool) => { pool.used = 0; });

      if (newMarksFor.length > 0) {
        drawMarks(scene, placedAt(arrowSources), placedAt(inTheWay), viewport, editor);
      }

      for (const { items, used } of pools.values()) {
        items.forEach((item, index) => { item.visible = index < used; });
      }
    },
    drawOver(viewport: ViewportTransform, editor: LabEditorState): void {
      clearDrawing(pinGraphic);
      usedTexts = 0;
      const hovering = editor.activeTool.kind === "probe" && drag === null ? cursor : null;

      if (hovering !== null || editor.probe.pins.length > 0) {
        const scene = host.scene();
        const bodies = placedBodies(scene);
        const cards: LabelBox[] = [];

        for (const { id, pointMeters } of editor.probe.pins) {
          drawProbe(pointMeters, scene, bodies, viewport, id === editor.probe.selectedId, cards);
        }

        if (hovering !== null && hit(hovering, viewport) === undefined) {
          drawProbe(screenToWorld(hovering, viewport), scene, bodies, viewport, false, cards);
        }
      }

      texts.forEach((item, index) => { item.visible = index < usedTexts; });
    },
    // True when the click was the probe's: a new pin, or a press on one.
    pointerDown(global: Vector2, pointerId: number, viewport: ViewportTransform): boolean {
      const { probe, setProbe, activeTool } = state();
      const pin = canGrab() ? hit(global, viewport) : undefined;

      if (pin !== undefined) {
        drag = { id: pin.id, pointerId };
        state().selectEntity(null);
        setProbe({ ...probe, selectedId: pin.id });
        return true;
      }

      if (activeTool.kind === "probe") {
        const id = `probe-${nextId}`;
        nextId += 1;
        setProbe({ pins: [...probe.pins, { id, pointMeters: screenToWorld(global, viewport) }], selectedId: id });
        return true;
      }

      if (probe.selectedId !== null) {
        setProbe({ ...probe, selectedId: null });
      }

      return false;
    },
    pointerMove(global: Vector2, pointerId: number, buttons: number, viewport: ViewportTransform): void {
      cursor = { x: global.x, y: global.y };

      if (drag !== null && drag.pointerId === pointerId) {
        if ((buttons & 1) === 0) {
          drag = null;
        } else {
          const { id } = drag;
          const { probe, setProbe } = state();
          setProbe({ ...probe, pins: probe.pins.map((pin) => pin.id === id ? { id, pointMeters: screenToWorld(global, viewport) } : pin) });
        }
      }

      if (state().activeTool.kind === "probe") {
        host.requestRender();
      }
    },
    pointerUp(pointerId?: number): void {
      if (pointerId === undefined || drag?.pointerId === pointerId) {
        drag = null;
      }
    },
    pointerLeave(): void {
      cursor = null;
      host.requestRender();
    },
    // Escape: true when it did something here.
    escape(): boolean {
      const { probe, setProbe, activeTool, setActiveTool } = state();

      if (activeTool.kind === "probe") {
        setActiveTool({ kind: "select" });
        return true;
      }

      if (probe.selectedId === null) {
        return false;
      }

      setProbe({ ...probe, selectedId: null });
      return true;
    },
    // Delete or Backspace: true when a pin was selected and is now gone.
    deleteSelected(): boolean {
      const { probe, setProbe } = state();

      if (probe.selectedId === null) {
        return false;
      }

      setProbe({ pins: probe.pins.filter((pin) => pin.id !== probe.selectedId), selectedId: null });
      return true;
    },
  };
}
