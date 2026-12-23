// Draws what can be seen of the fields: arrows around each charge and planet, the marks inside field regions, lines of equal potential, and
// the probe with its pinned readings. It redraws only when the view or something that makes a field changed. Pins live in the
// editor store in world metres, so they follow pan and zoom and never touch the scene.
import { Container, Graphics, GraphicsContext, type Text } from "pixi.js";
import type { FieldSample, SceneDefinition, SnapshotBody, Vector2 } from "@eureka/contracts";
import { sampleField } from "@eureka/engine";
import { findBodyAt } from "./authoring.js";
import { screenToWorld, worldToScreen, type ViewportTransform } from "./coordinates.js";
import { contourLevels, drawnSources, electricSources, gravitySources, potentialAt, potentialGrid, readingText, type PotentialSource, type ProbePin } from "./field-readings.js";
import { gridStepMeters } from "./length-units.js";
import { objectName } from "./lab-messages.js";
import { circleReachPixels, sceneColors } from "./materials.js";
import { notebookLabel, type LabelBox } from "./sketchbook.js";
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
  // The shown scene with every body where it is drawn now.
  scene(): SceneDefinition;
  // The numbers written on the grid.
  gridLabels(): readonly LabelBox[];
  requestRender(): void;
}

function placedBodies(scene: SceneDefinition): SnapshotBody[] {
  return scene.bodies.map(({ id, pose, ...rest }) => ({ id, pose, velocity: "velocity" in rest ? rest.velocity : { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 } }));
}

export function createFieldOverlay(host: FieldOverlayHost) {
  const lines = new Graphics();
  const marks = new Container();
  // Under the bodies and their paths.
  const under = new Container({ eventMode: "none", children: [lines, marks] });
  const pinLines = new Graphics();
  const pinGraphic = new Graphics();
  const over = new Container({ eventMode: "none" });
  const pools = new Map<GraphicsContext, { readonly items: Graphics[]; used: number }>();
  const texts: Text[] = [];
  let usedTexts = 0;
  let linesKey = "";
  let marksKey = "";
  let cursor: Vector2 | null = null;
  let drag: { readonly id: string; readonly pointerId: number } | null = null;
  let nextId = 1;
  under.addChild(pinLines);
  over.addChild(pinGraphic);

  const state = () => labStore.getState();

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

  function drawMarks(scene: SceneDefinition, viewport: ViewportTransform, editor: LabEditorState): void {
    const { widthPixels, heightPixels, pixelsPerMeter } = viewport;
    const sources = editor.overlayVisibility.fieldArrows ? drawnSources(scene) : [];
    const regions = scene.regions ?? [];

    if (sources.length === 0 && regions.length === 0) {
      return;
    }

    // Planets alone, without the uniform gravity, which is the same everywhere and needs no arrows.
    const sampled: SceneDefinition = { ...scene, bodies: sources, environment: { ...scene.environment, gravityMetersPerSecondSquared: { x: 0, y: 0 } } };
    const placed = placedBodies(sampled);
    const circles = scene.bodies.flatMap((body) => body.shape.kind === "circle" ? [{ ...worldToScreen(body.pose.positionMeters, viewport), reach: circleReachPixels(body, body.shape.radiusMeters, pixelsPerMeter) + ARROW_HALF_PIXELS + 2 }] : []);
    const others = { ...scene, bodies: scene.bodies.filter((body) => body.shape.kind !== "circle") };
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
    const hasElectric = charges.length > 0 || regions.some((region) => region.electricFieldNewtonsPerCoulomb !== undefined);
    const planets = sources.filter((body) => "attractingMassKilograms" in body);
    const hasPlanet = planets.length > 0;

    if (hasElectric) {
      const arrows: Parameters<typeof drawArrows>[0][number][] = [];
      const nearCharges = aroundSources(charges);
      eachPlace(0.5, 0.5, 8, (x, y, point) => inRegion(point, true, 0) ? 1 : nearCharges(x, y), (x, y, { electricFieldNewtonsPerCoulomb: field }, point, shown) => {
        // None across a region's edge, where the field changes at once.
        if ((field.x !== 0 || field.y !== 0) && inRegion(point, true, ARROW_HALF_PIXELS) === inRegion(point, true, -ARROW_HALF_PIXELS)) {
          arrows.push({ x, y, field, color: inRegion(point, true, 0) ? sceneColors.electricRegion : sceneColors.ink, shown });
        }
      });
      drawArrows(arrows);
    }

    if (hasPlanet) {
      const arrows: Parameters<typeof drawArrows>[0][number][] = [];
      eachPlace(hasElectric ? 0 : 0.5, 0.5, 8, aroundSources(planets), (x, y, { gravityMetersPerSecondSquared: field }, _point, shown) => arrows.push({ x, y, field, color: sceneColors.planet, shown }));
      drawArrows(arrows);
    }

    if (regions.some((region) => region.magneticFieldTeslas !== undefined)) {
      // Between the arrows where there are any.
      eachPlace(0.5, hasElectric || hasPlanet ? 0 : 0.5, 4, (_x, _y, point) => inRegion(point, false, MARK_GAP_PIXELS) ? 1 : 0, (x, y, { magneticFieldTeslas: field }) => {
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

  function gridOf(sources: readonly PotentialSource[], viewport: ViewportTransform) {
    return potentialGrid((x, y) => {
      const point = screenToWorld({ x, y }, viewport);
      return potentialAt(sources, point.x, point.y);
    }, viewport.widthPixels, viewport.heightPixels, sources.length);
  }

  function drawLines(scene: SceneDefinition, viewport: ViewportTransform, editor: LabEditorState): void {
    const drawn = editor.overlayVisibility.equipotentials ? drawnSources(scene) : [];

    for (const [of, color] of [[electricSources, sceneColors.ink], [gravitySources, sceneColors.planet]] as const) {
      // Lines start at the edge of what is drawn, so they keep their places while a small charge moves.
      const shown = of(drawn).map((source) => ({ ...source, radiusMeters: Math.max(source.radiusMeters, SMALLEST_RING_PIXELS / viewport.pixelsPerMeter) }));

      if (shown.length > 0) {
        const grid = gridOf(shown, viewport);
        const edges = shown.map(({ position, radiusMeters }) => ({ ...worldToScreen(position, viewport), radius: radiusMeters * viewport.pixelsPerMeter }));
        const staysNear = (contour: readonly number[]): boolean => {
          for (let index = 0; index + 1 < contour.length; index += 2) {
            const [x, y] = [contour[index] as number, contour[index + 1] as number];

            if (edges.every((edge) => Math.hypot(edge.x - x, edge.y - y) - edge.radius > LINES_REACH_PIXELS)) {
              return false;
            }
          }

          return true;
        };

        for (const level of contourLevels(grid.lowest, grid.highest)) {
          const contour = grid.contour(level);

          if (staysNear(contour)) {
            strokeContour(lines, contour, { color, width: 1, alpha: 0.3 });
          }
        }
      }

      const all = editor.probe.pins.length === 0 ? [] : of(scene.bodies);

      if (all.length > 0) {
        const grid = gridOf(all, viewport);

        for (const { pointMeters } of editor.probe.pins) {
          strokeContour(pinLines, grid.contour(potentialAt(all, pointMeters.x, pointMeters.y)), { color, width: 2, alpha: 0.85 });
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
      const scene = host.scene();
      const { fieldArrows, equipotentials } = editor.overlayVisibility;
      const makesField = (body: SceneDefinition["bodies"][number]) => (body.chargeCoulombs ?? 0) !== 0 || "attractingMassKilograms" in body;
      const sources = scene.bodies.filter(makesField);
      const quiet = sources.length === 0 && (scene.regions ?? []).length === 0;
      const keyOf = (bodies: SceneDefinition["bodies"], ...rest: unknown[]) => quiet ? "" : JSON.stringify([viewport, scene.regions, rest, bodies.map(({ id, pose, shape, ...body }) => [id, pose, shape, body.chargeCoulombs, "attractingMassKilograms" in body && body.attractingMassKilograms])]);
      const newLinesKey = keyOf(sources, equipotentials, editor.probe.pins);

      if (newLinesKey !== linesKey) {
        linesKey = newLinesKey;
        lines.clear();
        pinLines.clear();
        drawLines(scene, viewport, editor);
      }

      // Any body in the way of a mark counts, but only while there is a field to draw.
      const newMarksKey = keyOf(scene.bodies, editor.grid.zeroMeters, fieldArrows, editor.overlayVisibility.labels);

      if (newMarksKey === marksKey) {
        return;
      }

      marksKey = newMarksKey;
      pools.forEach((pool) => { pool.used = 0; });
      drawMarks(scene, viewport, editor);

      for (const { items, used } of pools.values()) {
        items.forEach((item, index) => { item.visible = index < used; });
      }
    },
    drawOver(viewport: ViewportTransform, editor: LabEditorState): void {
      pinGraphic.clear();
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
