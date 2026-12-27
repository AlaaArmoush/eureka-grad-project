// Draws what can be seen of the fields around charges and planets: arrows and lines of equal potential. A region draws its own field.
// It redraws only when the view, something that makes a field or something in the way of a mark changed.
import { Container, Graphics, GraphicsContext } from "pixi.js";
import type { Body, FieldSample, SceneDefinition, SnapshotBody, Vector2 } from "@eureka/contracts";
import { sampleField } from "@eureka/engine";
import { needle } from "./art/fields.js";
import { paintPieces } from "./art/pieces.js";
import { inksAt, mix, type Inks } from "./art/palette.js";
import { findBodyAt, oncePerScene } from "./authoring.js";
import { LONG_LINE_PIXELS, screenToWorld, worldToScreen, type ViewportTransform } from "./coordinates.js";
import { closedLines, contourLevels, drawnSources, electricSources, gravitySources, potentialGrid, rounded, type PotentialSource } from "./field-readings.js";
import { gridStepMeters } from "./length-units.js";
import { isParticle, isPoint } from "./field-objects.js";
import { circleReachPixels } from "./materials.js";
import { clearDrawing, sameValues, type LabelBox } from "./sketchbook.js";
import type { LabEditorState } from "./store.js";

// Arrows stand on a lattice about this far apart.
const ARROW_SPACING_PIXELS = 46;
const ARROW_HALF_PIXELS = 17;
// Arrow lengths and shades in steps, so that equal ones share one drawing.
const ARROW_STEPS = 8;
// Arrows around a charge or planet are whole up to the first distance from its edge and gone at the second, so the rest of the paper stays clear.
const ARROWS_FULL_PIXELS = 30;
const ARROWS_GONE_PIXELS = 95;
// All this belongs to the scene. Round a source drawn smaller than this radius it keeps its places in metres and shrinks with it.
const FULL_RADIUS_PIXELS = { ball: 18, planet: 90 } as const;
// It fades between these shares of its full size, and a source drawn smaller has none.
const FADE = { gone: .22, whole: .4 } as const;
// A single particle has no size of its own to count from: it counts as this share of the room it moves in.
const PARTICLE_ROOM_SHARE = .02;
const REGION_NAME_PIXELS = 118;

// One drawing for each mark and colour, shared by every place that shows it.
const contexts = new Map<string, GraphicsContext>();

function shared(key: string, paint: (context: GraphicsContext) => void): GraphicsContext {
  let context = contexts.get(key);

  if (context === undefined) {
    context = new GraphicsContext();
    paint(context);
    contexts.set(key, context);
  }

  return context;
}

// Longer and firmer for a stronger field.
function arrowContext(inks: Inks, color: number, step: number): GraphicsContext {
  const share = step / ARROW_STEPS;
  return shared(`arrow:${inks.halo}:${color}:${step}`, (context) => paintPieces(context, needle(0, 0, 0, 9.5 + 7.5 * share, mix(inks.dark ? 0xd5dbe6 : 0x6b7280, color, share), inks.halo)));
}

// The ramps of the stepped colour, from the outermost step to the innermost: how much of the colour lies over the canvas.
const STEP_COLORS = { light: { plus: [0xe4485f, .13, .62], minus: [0x3f7fd8, .15, .62] }, dark: { plus: [0xc9587a, .22, .88], minus: [0x5b93d6, .2, .88] } } as const;

// The share of the colour in step `index` of `count`.
const stepShare = (from: number, to: number, index: number, count: number): number => from + (to - from) * (index / Math.max(1, count - 1)) ** .8;

export interface FieldOverlayHost {
  shown(): SceneDefinition;
  // Where a body is drawn now.
  positionOf(body: Body): Vector2;
  // How much of its picture a particle or satellite shows, and how wide what it moves in is.
  detailOf(body: Body): number;
  surroundingsMeters(body: Body): number;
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
    // `reach` is how many radii from every source a line may go; one that goes farther is left out whole, so none is cut open.
    { of: electricSources, stepped: true, reach: 6, rings: new Graphics(), ringsFor: [] as readonly unknown[] },
    { of: gravitySources, stepped: false, reach: 2.5, rings: new Graphics(), ringsFor: [] as readonly unknown[] },
  ];
  const marks = new Container({ label: "field-marks", isRenderGroup: true });
  const potentials = new Container({ children: [lines, ...lineKinds.map(({ rings }) => rings)] });
  // Electric regions, cut out of the lines of equal potential: a region draws its own field.
  const holes = new Graphics();
  let holesFor: readonly unknown[] = [];
  let isCut = false;
  // Under the bodies and their paths.
  const graphic = new Container({ eventMode: "none", children: [potentials, holes, marks] });
  const pools = new Map<GraphicsContext, { readonly items: Graphics[]; used: number }>();
  let linesFor: readonly unknown[] = [];
  let marksFor: readonly unknown[] = [];

  const sourcesOf = oncePerScene(drawnSources);
  const placedAt = (bodies: readonly Body[]): Body[] => bodies.map((body): Body => ({ ...body, pose: { ...body.pose, positionMeters: host.positionOf(body) } }));

  // How large what surrounds a source is drawn, 1 beside one drawn large.
  function sizeAround(body: Body, pixelsPerMeter: number): number {
    if (isPoint(body) || isParticle(body)) {
      return host.detailOf(body);
    }

    const { shape } = body;
    const radiusMeters = shape.kind === "circle" ? shape.radiusMeters : shape.kind === "box" ? Math.min(shape.widthMeters, shape.heightMeters) / 2 : Infinity;
    return Math.min(1, radiusMeters * pixelsPerMeter / FULL_RADIUS_PIXELS["attractingMassKilograms" in body ? "planet" : "ball"]);
  }

  const shareOf = (size: number): number => Math.max(0, Math.min(1, (size - FADE.gone) / (FADE.whole - FADE.gone)));

  // The view in which the largest of these sources has its full size: what is worked out in it and drawn that much smaller stands still.
  function fullView(sources: readonly Body[], viewport: ViewportTransform): { readonly size: number; readonly full: ViewportTransform } {
    const size = Math.max(...sources.map((body) => sizeAround(body, viewport.pixelsPerMeter)));
    return { size, full: { ...viewport, widthPixels: viewport.widthPixels / size, heightPixels: viewport.heightPixels / size, pixelsPerMeter: viewport.pixelsPerMeter / size } };
  }

  function mark(context: GraphicsContext, x: number, y: number, alpha: number, rotation = 0): void {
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
    item.alpha = alpha;
  }

  // Arrows whose length and darkness follow the strength by its power of ten, measured from the middle strength of those drawn.
  function drawArrows(arrows: readonly { readonly x: number; readonly y: number; readonly field: Vector2; readonly shown: number }[], inks: Inks, color: number): void {
    const sizes = arrows.map(({ field }) => Math.hypot(field.x, field.y)).sort((a, b) => a - b);
    const middle = sizes[Math.floor(sizes.length / 2)] ?? 1;

    for (const { x, y, field, shown } of arrows) {
      const share = Math.max(0, Math.min(1, 0.6 + 0.4 * Math.log10(Math.hypot(field.x, field.y) / middle)));
      mark(arrowContext(inks, color, Math.round(share * ARROW_STEPS)), x, y, shown * (inks.dark ? 0.7 + 0.3 * share : 0.45 + 0.55 * share), Math.atan2(-field.y, field.x));
    }
  }

  // The bodies that could stand in the way of a mark: those near a source with arrows.
  function bodiesInTheWay(scene: SceneDefinition, viewport: ViewportTransform, sources: readonly Body[], size: number): Body[] {
    const { pixelsPerMeter } = viewport;
    const reachOf = (body: Body): number => {
      const { shape } = body;
      return shape.kind === "circle" ? circleReachPixels(body, shape.radiusMeters, pixelsPerMeter, host.detailOf(body) / size) : shape.kind === "box" ? Math.hypot(shape.widthMeters, shape.heightMeters) / 2 * pixelsPerMeter : Infinity;
    };
    const near = sources.map((source) => ({ ...host.positionOf(source), reach: reachOf(source) + ARROWS_GONE_PIXELS }));
    return scene.bodies.filter((body) => {
      const { x, y } = host.positionOf(body);
      const reach = reachOf(body) + ARROW_HALF_PIXELS + 2;
      return near.some((source) => Math.hypot(source.x - x, source.y - y) * pixelsPerMeter <= source.reach + reach);
    });
  }

  // The bodies stand where they are drawn; `inTheWay` are those that can hide a mark. All is laid out in the full view, `size` times
  // larger than it is seen.
  function drawMarks(scene: SceneDefinition, sources: Body[], inTheWay: Body[], viewport: ViewportTransform, size: number, editor: LabEditorState): void {
    const { widthPixels, heightPixels, pixelsPerMeter } = viewport;
    const inks = inksAt(pixelsPerMeter * size);
    marks.scale.set(size);
    const regions = scene.regions ?? [];

    // Planets alone, without the uniform gravity, which is the same everywhere and needs no arrows.
    const sampled: SceneDefinition = { ...scene, bodies: sources, environment: { ...scene.environment, gravityMetersPerSecondSquared: { x: 0, y: 0 } } };
    const placed = placedBodies(sampled);
    const circles = inTheWay.flatMap((body) => body.shape.kind === "circle" ? [{ ...worldToScreen(body.pose.positionMeters, viewport), reach: circleReachPixels(body, body.shape.radiusMeters, pixelsPerMeter, host.detailOf(body) / size) + ARROW_HALF_PIXELS + 2 }] : []);
    const others = { ...scene, bodies: inTheWay.filter((body) => body.shape.kind !== "circle") };
    // A region's name stands in its upper left corner.
    const names = !editor.overlayVisibility.labels ? [] : regions.map(({ name = "", centerMeters, widthMeters, heightMeters }) => {
      const corner = worldToScreen({ x: centerMeters.x - widthMeters / 2, y: centerMeters.y + heightMeters / 2 }, viewport);
      return { ...corner, width: Math.max(REGION_NAME_PIXELS, 9 * name.length) / size, height: 26 / size };
    });
    const numbers = [...host.gridLabels().map(({ x, y, width, height }) => ({ x: x / size, y: y / size, width: width / size, height: height / size })), ...names];
    // The lattice divides the grid's squares, so its marks stand between the lines and move with the paper.
    const square = gridStepMeters(pixelsPerMeter) * pixelsPerMeter;
    const spacing = square / Math.max(1, Math.round(square / ARROW_SPACING_PIXELS));
    const zero = worldToScreen(editor.grid.zeroMeters, viewport);
    const isFree = (x: number, y: number, reach: number): boolean => circles.every((circle) => Math.hypot(circle.x - x, circle.y - y) > circle.reach) &&
      numbers.every((number) => x < number.x - reach || x > number.x + number.width + reach || y < number.y - reach || y > number.y + number.height + reach) &&
      findBodyAt(others, screenToWorld({ x, y }, viewport)) === undefined;
    const aroundSources = (of: readonly SceneDefinition["bodies"][number][]) => {
      const edges = of.map((body) => {
        const own = sizeAround(body, pixelsPerMeter * size);
        const radius = body.shape.kind === "circle" ? circleReachPixels(body, body.shape.radiusMeters, pixelsPerMeter, host.detailOf(body) / size) : 0;
        return { ...worldToScreen(body.pose.positionMeters, viewport), radius, size: own / size, share: shareOf(own) };
      });
      return (x: number, y: number): number => Math.max(...edges.map((edge) => edge.share * Math.max(0, Math.min(1, (ARROWS_GONE_PIXELS * edge.size - Math.hypot(edge.x - x, edge.y - y) + edge.radius) / ((ARROWS_GONE_PIXELS - ARROWS_FULL_PIXELS) * edge.size)))));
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
    // A region's own drawing shows its field, so no arrow stands in one or across its edge.
    const inRegion = (point: Vector2): boolean => regions.some((region) =>
      Math.abs(point.x - region.centerMeters.x) * pixelsPerMeter <= region.widthMeters * pixelsPerMeter / 2 + ARROW_HALF_PIXELS && Math.abs(point.y - region.centerMeters.y) * pixelsPerMeter <= region.heightMeters * pixelsPerMeter / 2 + ARROW_HALF_PIXELS);
    const charges = sources.filter((body) => (body.chargeCoulombs ?? 0) !== 0);
    const outsideRegions = (near: (x: number, y: number) => number) => (x: number, y: number, point: Vector2): number => inRegion(point) ? 0 : near(x, y);
    const hasElectric = charges.length > 0 || regions.some((region) => region.electricFieldNewtonsPerCoulomb !== undefined);
    const planets = sources.filter((body) => "attractingMassKilograms" in body);

    if (charges.length > 0) {
      const arrows: Parameters<typeof drawArrows>[0][number][] = [];
      eachPlace(0.5, 0.5, 8, outsideRegions(aroundSources(charges)), (x, y, { electricFieldNewtonsPerCoulomb: field }, _point, shown) => {
        if (field.x !== 0 || field.y !== 0) {
          arrows.push({ x, y, field, shown });
        }
      });
      drawArrows(arrows, inks, inks.ink);
    }

    if (planets.length > 0) {
      const arrows: Parameters<typeof drawArrows>[0][number][] = [];
      eachPlace(hasElectric ? 0 : 0.5, 0.5, 8, outsideRegions(aroundSources(planets)), (x, y, { gravityMetersPerSecondSquared: field }, _point, shown) => arrows.push({ x, y, field, shown }));
      drawArrows(arrows, inks, inks.gravity);
    }
  }

  // Whether a point is inside a closed line.
  function surrounds(line: readonly number[], x: number, y: number): boolean {
    let inside = false;

    for (let index = 0, last = line.length - 2; index < line.length; last = index, index += 2) {
      const [x1, y1, x2, y2] = [line[index] as number, line[index + 1] as number, line[last] as number, line[last + 1] as number];

      if (y1 > y !== y2 > y && x < x1 + (x2 - x1) * (y - y1) / (y2 - y1)) {
        inside = !inside;
      }
    }

    return inside;
  }

  // Fills what closed lines hold; a line inside an odd number of others bounds a hole.
  function fillWithin(graphic: Graphics, closed: readonly number[][], style: { readonly color: number; readonly alpha: number }): void {
    const depths = closed.map((line) => closed.filter((other) => other !== line && surrounds(other, line[0] as number, line[1] as number)).length);

    for (const [index, line] of closed.entries()) {
      const depth = depths[index] as number;

      if (depth % 2 === 0) {
        graphic.poly(line).fill(style);

        for (const [place, hole] of closed.entries()) {
          if (depths[place] === depth + 1 && surrounds(line, hole[0] as number, hole[1] as number)) {
            graphic.poly(hole).cut();
          }
        }
      }
    }
  }

  // Hills round a plus charge and wells round a minus one in stepped colour; round a planet, rings alone.
  function lineStyle(stepped: boolean, level: number, outer: boolean, inks: Inks) {
    const color = stepped ? level > 0 ? inks.positive : inks.negative : inks.dark ? 0xbcd0fa : 0x5a6b96;
    return { color, width: outer ? 1.8 : 1.1, alpha: outer ? .9 : stepped ? .5 : .65 };
  }

  const stepColors = (level: number, inks: Inks) => STEP_COLORS[inks.dark ? "dark" : "light"][level > 0 ? "plus" : "minus"];

  // Alone, a source has a circle for each value. Which values follows from the source alone, so a circle keeps its place at every zoom.
  function drawRings(rings: Graphics, { strength, radiusMeters }: PotentialSource, stepped: boolean, reach: number, alpha: number, pixelsPerMeter: number): void {
    const inks = inksAt(pixelsPerMeter);
    rings.clear();
    // From the outermost in.
    const levels = contourLevels(0, Math.abs(strength) / radiusMeters)
      .map((level) => ({ level: level * Math.sign(strength), radius: Math.abs(strength) / level * pixelsPerMeter }))
      .filter(({ radius }) => radius <= reach * radiusMeters * pixelsPerMeter)
      .sort((a, b) => b.radius - a.radius);

    for (const [index, { level, radius }] of levels.entries()) {
      if (stepped) {
        // A band as wide as the step, so no two lie over each other.
        const inner = levels[index + 1]?.radius ?? 0;
        const [color, from, to] = stepColors(level, inks);
        rings.circle(0, 0, (radius + inner) / 2).stroke({ color, width: radius - inner, alpha: alpha * stepShare(from, to, index, levels.length) });
      }

      const style = lineStyle(stepped, level, index === 0, inks);
      rings.circle(0, 0, radius).stroke({ ...style, alpha: alpha * style.alpha });
    }
  }

  // `full` is the view they are laid out in, `size` times larger than they are seen.
  function drawLines(sources: readonly PotentialSource[], stepped: boolean, reach: number, alpha: number, full: ViewportTransform, size: number): void {
    const inks = inksAt(full.pixelsPerMeter * size);
    const edgesIn = (view: ViewportTransform) => sources.map(({ position, radiusMeters }) => ({ ...worldToScreen(position, view), reach: reach * radiusMeters * view.pixelsPerMeter }));
    // Only the part of the canvas they can reach, one cell wider.
    const all = edgesIn(full);
    const [left, right] = [Math.max(0, Math.min(...all.map((edge) => edge.x - edge.reach)) - 14), Math.min(full.widthPixels, Math.max(...all.map((edge) => edge.x + edge.reach)) + 14)];
    const [top, bottom] = [Math.max(0, Math.min(...all.map((edge) => edge.y - edge.reach)) - 14), Math.min(full.heightPixels, Math.max(...all.map((edge) => edge.y + edge.reach)) + 14)];

    if (left >= right || top >= bottom) {
      return;
    }

    const view = { widthPixels: right - left, heightPixels: bottom - top, pixelsPerMeter: full.pixelsPerMeter, centerWorldMeters: screenToWorld({ x: (left + right) / 2, y: (top + bottom) / 2 }, full) };
    const edges = edgesIn(view);
    const staysNear = (x: number, y: number): boolean => edges.some((edge) => (edge.x - x) ** 2 + (edge.y - y) ** 2 <= edge.reach ** 2);
    const strongest = sources.map(({ strength, radiusMeters }) => strength / radiusMeters);
    const contours = [...potentialGrid(sources, view).contours(contourLevels(Math.min(0, ...strongest), Math.max(0, ...strongest)), staysNear)].filter(([, segments]) => segments.length > 0);
    const placed = (line: readonly number[]): number[] => line.map((value, index) => size * (value + (index % 2 === 0 ? left : top)));

    for (const way of [1, -1]) {
      // From the outermost in, each step laid over the ones around it.
      const levels = contours.filter(([level]) => Math.sign(level) === way).sort(([a], [b]) => Math.abs(a) - Math.abs(b));
      let covered = 0;

      for (const [index, [level, segments]] of levels.entries()) {
        const closed = closedLines(segments).map((line) => placed(rounded(line)));

        if (stepped) {
          const [color, from, to] = stepColors(level, inks);
          const share = alpha * stepShare(from, to, index, levels.length);
          fillWithin(lines, closed, { color, alpha: Math.max(0, 1 - (1 - share) / (1 - covered)) });
          covered = share;
        }

        const style = lineStyle(stepped, level, index === 0, inks);

        for (const line of closed) {
          lines.poly(line).stroke({ ...style, alpha: alpha * style.alpha });
        }
      }
    }
  }

  function redrawLines(sources: readonly Body[], viewport: ViewportTransform): void {
    const { pixelsPerMeter } = viewport;
    const placed = placedAt(sources);
    const { size, full } = fullView(placed, viewport);
    const alpha = shareOf(size);
    clearDrawing(lines);

    for (const kind of lineKinds) {
      const { of, stepped, reach, rings } = kind;
      const shown = placed.flatMap((body) => of([body]).map((source) => isParticle(body) || isPoint(body) ? { ...source, radiusMeters: Math.max(source.radiusMeters, PARTICLE_ROOM_SHARE * host.surroundingsMeters(body)) } : source));
      const alone = shown.length === 1 && shown[0] !== undefined && reach * shown[0].radiusMeters * pixelsPerMeter < LONG_LINE_PIXELS ? shown[0] : undefined;
      rings.visible = alone !== undefined;

      if (alone !== undefined) {
        const at = worldToScreen(alone.position, viewport);
        const ringsFor = [alone.strength, alone.radiusMeters, pixelsPerMeter, alpha];
        rings.position.set(at.x, at.y);

        if (!sameValues(ringsFor, kind.ringsFor)) {
          kind.ringsFor = ringsFor;
          drawRings(rings, alone, stepped, reach, alpha, pixelsPerMeter);
        }
      } else if (shown.length > 0) {
        drawLines(shown, stepped, reach, alpha, full, size);
      }
    }
  }

  function cutRegions(scene: SceneDefinition, viewport: ViewportTransform): void {
    const { pixelsPerMeter } = viewport;
    const rects = (scene.regions ?? []).filter((region) => region.electricFieldNewtonsPerCoulomb !== undefined).flatMap(({ centerMeters, widthMeters, heightMeters }) => {
      const { x, y } = worldToScreen(centerMeters, viewport);
      const [width, height] = [widthMeters * pixelsPerMeter, heightMeters * pixelsPerMeter];
      return [x - width / 2, y - height / 2, width, height];
    });

    if (sameValues(rects, holesFor)) {
      return;
    }

    holesFor = rects;
    holes.clear();
    holes.visible = rects.length > 0;

    if (rects.length === 0) {
      potentials.mask = null;
      isCut = false;
      return;
    }

    for (let index = 0; index < rects.length; index += 4) {
      const [x = 0, y = 0, width = 0, height = 0] = rects.slice(index, index + 4);
      holes.rect(x, y, width, height).fill(0xffffff);
    }

    // Set once; moving the view only redraws the holes.
    if (!isCut) {
      isCut = true;
      potentials.setMask({ mask: holes, inverse: true });
    }
  }

  return {
    graphic,
    draw(viewport: ViewportTransform, editor: LabEditorState): void {
      const scene = host.shown();
      cutRegions(scene, viewport);
      const sources = sourcesOf(scene).filter((body) => sizeAround(body, viewport.pixelsPerMeter) > FADE.gone);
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
      const { size, full } = arrowSources.length === 0 ? { size: 1, full: viewport } : fullView(arrowSources, viewport);
      const inTheWay = arrowSources.length === 0 ? [] : bodiesInTheWay(scene, full, arrowSources, size);
      const newMarksFor = arrowSources.length === 0 ? [] : [...view, editor.grid.zeroMeters, host.gridLabels(), fieldArrows, labels, ...placesOf(arrowSources), ...placesOf(inTheWay)];

      if (sameValues(newMarksFor, marksFor)) {
        return;
      }

      marksFor = newMarksFor;
      pools.forEach((pool) => { pool.used = 0; });

      if (newMarksFor.length > 0) {
        drawMarks(scene, placedAt(arrowSources), placedAt(inTheWay), full, size, editor);
      }

      for (const { items, used } of pools.values()) {
        items.forEach((item, index) => { item.visible = index < used; });
      }
    },
  };
}
