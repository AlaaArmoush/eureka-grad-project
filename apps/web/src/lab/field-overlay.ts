// Draws what can be seen of the fields: arrows around each charge and planet, the marks inside magnetic regions and lines of equal potential.
// It redraws only when the view, something that makes a field or something in the way of a mark changed.
import { Container, Graphics, GraphicsContext } from "pixi.js";
import type { Body, FieldSample, SceneDefinition, SnapshotBody, Vector2 } from "@eureka/contracts";
import { sampleField } from "@eureka/engine";
import { findBodyAt, oncePerScene } from "./authoring.js";
import { LONG_LINE_PIXELS, screenToWorld, worldToScreen, type ViewportTransform } from "./coordinates.js";
import { contourLevels, drawnSources, electricSources, gravitySources, potentialGrid, type PotentialSource } from "./field-readings.js";
import { gridStepMeters } from "./length-units.js";
import { isParticle, isPoint, isSatellite } from "./field-objects.js";
import { circleReachPixels, particleDetail, sceneColors } from "./materials.js";
import { clearDrawing, sameValues, type LabelBox } from "./sketchbook.js";
import type { LabEditorState } from "./store.js";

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
const SMALLEST_RING_PIXELS = 18;

const ARROW = new GraphicsContext().moveTo(-ARROW_HALF_PIXELS, 0).lineTo(ARROW_HALF_PIXELS, 0).moveTo(ARROW_HALF_PIXELS - 6, -3.6).lineTo(ARROW_HALF_PIXELS, 0).lineTo(ARROW_HALF_PIXELS - 6, 3.6).stroke({ color: 0xffffff, width: 1.35, cap: "round", join: "round" });
// A field out of the page is an arrow's point, one into it the arrow's feathers.
const OUT_OF_PAGE = new GraphicsContext().circle(0, 0, 4.6).stroke({ color: 0xffffff, width: 1.2 }).circle(0, 0, 1.5).fill({ color: 0xffffff });
const INTO_PAGE = new GraphicsContext().moveTo(-3.8, -3.8).lineTo(3.8, 3.8).moveTo(3.8, -3.8).lineTo(-3.8, 3.8).stroke({ color: 0xffffff, width: 1.7, cap: "round" });

export interface FieldOverlayHost {
  shown(): SceneDefinition;
  // Where a body is drawn now.
  positionOf(body: Body): Vector2;
  // The numbers written on the grid.
  gridLabels(): readonly LabelBox[];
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
  const graphic = new Container({ eventMode: "none", children: [lines, ...lineKinds.map(({ rings }) => rings), marks] });
  const pools = new Map<GraphicsContext, { readonly items: Graphics[]; used: number }>();
  let linesFor: readonly unknown[] = [];
  let marksFor: readonly unknown[] = [];

  const sourcesOf = oncePerScene(drawnSources);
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
      return shape.kind === "circle" ? circleReachPixels(body, shape.radiusMeters, pixelsPerMeter, particleDetail(pixelsPerMeter)) : shape.kind === "box" ? Math.hypot(shape.widthMeters, shape.heightMeters) / 2 * pixelsPerMeter : Infinity;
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
    const circles = inTheWay.flatMap((body) => body.shape.kind === "circle" ? [{ ...worldToScreen(body.pose.positionMeters, viewport), reach: circleReachPixels(body, body.shape.radiusMeters, pixelsPerMeter, particleDetail(pixelsPerMeter)) + ARROW_HALF_PIXELS + 2 }] : []);
    const others = { ...scene, bodies: inTheWay.filter((body) => body.shape.kind !== "circle") };
    // A region's name stands in its upper left corner.
    const names = !editor.overlayVisibility.labels ? [] : regions.map(({ name = "", centerMeters, widthMeters, heightMeters }) => {
      const corner = worldToScreen({ x: centerMeters.x - widthMeters / 2, y: centerMeters.y + heightMeters / 2 }, viewport);
      return { ...corner, width: Math.max(REGION_NAME_PIXELS, 9 * name.length), height: 26 };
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
      const detail = particleDetail(pixelsPerMeter);
      // A particle's arrows fade with its picture.
      const edges = of.map((body) => ({ ...worldToScreen(body.pose.positionMeters, viewport), radius: body.shape.kind === "circle" ? circleReachPixels(body, body.shape.radiusMeters, pixelsPerMeter, detail) : 0, share: isParticle(body) ? detail : 1 }));
      return (x: number, y: number): number => Math.max(...edges.map((edge) => edge.share * Math.max(0, Math.min(1, (ARROWS_GONE_PIXELS - Math.hypot(edge.x - x, edge.y - y) + edge.radius) / (ARROWS_GONE_PIXELS - ARROWS_FULL_PIXELS)))));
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
  function drawRings(rings: Graphics, { strength, radiusMeters }: PotentialSource, color: number, alpha: number, pixelsPerMeter: number): void {
    rings.clear();

    for (const level of contourLevels(0, Math.abs(strength) / radiusMeters)) {
      const radius = Math.abs(strength) / level * pixelsPerMeter;

      if (radius <= radiusMeters * pixelsPerMeter + LINES_REACH_PIXELS) {
        rings.circle(0, 0, radius).stroke({ color, width: 1, alpha });
      }
    }
  }

  function drawLines(sources: readonly PotentialSource[], color: number, alpha: number, viewport: ViewportTransform): void {
    const grid = potentialGrid(sources, viewport);
    const edges = sources.map(({ position, radiusMeters }) => ({ ...worldToScreen(position, viewport), reach: radiusMeters * viewport.pixelsPerMeter + LINES_REACH_PIXELS }));
    const staysNear = (x: number, y: number): boolean => edges.some((edge) => (edge.x - x) ** 2 + (edge.y - y) ** 2 <= edge.reach ** 2);

    for (const contour of grid.contours(contourLevels(grid.lowest, grid.highest), staysNear).values()) {
      strokeContour(lines, contour, { color, width: 1, alpha });
    }
  }

  function redrawLines(sources: readonly Body[], viewport: ViewportTransform): void {
    const { pixelsPerMeter } = viewport;
    const placed = placedAt(sources);
    const alpha = 0.3 * (sources.every(isParticle) ? particleDetail(pixelsPerMeter) : 1);
    clearDrawing(lines);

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
          drawRings(rings, alone, color, alpha, pixelsPerMeter);
        }
      } else if (shown.length > 0) {
        drawLines(shown, color, alpha, viewport);
      }
    }
  }

  return {
    graphic,
    draw(viewport: ViewportTransform, editor: LabEditorState): void {
      const scene = host.shown();
      const sources = sourcesOf(scene).filter((body) => isPoint(body) ? isSatellite(body) || particleDetail(viewport.pixelsPerMeter) > 0 : body.shape.kind !== "circle" || "attractingMassKilograms" in body || body.shape.radiusMeters * viewport.pixelsPerMeter >= SMALLEST_SOURCE_PIXELS);
      const { fieldArrows, equipotentials, labels } = editor.overlayVisibility;
      const view = [scene, viewport.widthPixels, viewport.heightPixels, viewport.pixelsPerMeter, viewport.centerWorldMeters.x, viewport.centerWorldMeters.y];
      const placesOf = (bodies: readonly Body[]): unknown[] => bodies.flatMap((body) => {
        const { x, y } = host.positionOf(body);
        return [body.id, x, y];
      });
      const newLinesFor = sources.length === 0 ? [] : [...view, equipotentials, ...placesOf(sources)];

      if (!sameValues(newLinesFor, linesFor)) {
        linesFor = newLinesFor;
        redrawLines(equipotentials ? sources : [], viewport);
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
  };
}
