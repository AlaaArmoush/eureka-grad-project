// Draws the ruler's dimensions over the scene, places new ones with snapping and moves, slides or removes the selected one; they live in the editor store in world metres, so they follow pan and zoom and never touch the scene.
import { Container, Graphics, type Text } from "pixi.js";
import type { Vector2 } from "@eureka/contracts";
import { clipLine, screenToWorld, worldToScreen, type ViewportTransform } from "./coordinates.js";
import { dimensionNormal, endPosition, formatLength, lengthDecimals, rulerReading, snapPoint, type Dimension, type MeasureEnd, type SnapBody, type SnapKind } from "./measure-readings.js";
import { gridStepMeters } from "./length-units.js";
import { Quantity } from "./arrow-labels.js";
import { guidePieces, snapMarkPieces } from "./art/notes.js";
import { inksAt, type Inks } from "./art/palette.js";
import { dot, fill, line, paintPieces } from "./art/pieces.js";
import { rect, type Point } from "./art/geometry.js";
import { clearDrawing, notebookLabel, tintLabel } from "./sketchbook.js";
import { labStore, type LabEditorState } from "./store.js";

const SNAP_PIXELS = 10;
const GRAB_PIXELS = 7;
const NEW_OFFSET_PIXELS = 28;

// What the overlay needs from the renderer: the shown scene's bodies where they are now, and a redraw.
export interface MeasureHost {
  bodies(): readonly SnapBody[];
  requestRender(): void;
}

export interface MeasureOverlay {
  readonly graphic: Container;
  draw(viewport: ViewportTransform, state: LabEditorState): void;
  // True when the click was the ruler's: a placing click, or a click on a dimension.
  pointerDown(global: Vector2, pointerId: number, viewport: ViewportTransform, shiftKey: boolean): boolean;
  pointerMove(global: Vector2, pointerId: number, buttons: number, viewport: ViewportTransform, shiftKey: boolean): void;
  pointerUp(pointerId?: number): void;
  pointerLeave(): void;
  // Drops a half-placed dimension and any drag; used when the tool changes or the browser loses focus.
  cancel(): void;
  // Escape: true when it did something here.
  escape(): boolean;
  // Delete or Backspace: true when a dimension was selected and is now gone.
  deleteSelected(): boolean;
}

// Where a dimension was drawn last frame, in metres and pixels, for picking and dragging it.
interface Geometry {
  readonly a: Vector2;
  readonly b: Vector2;
  readonly screen: { readonly a: Vector2; readonly b: Vector2; readonly a2: Vector2; readonly b2: Vector2; readonly grip: Vector2; readonly label: Vector2; readonly labelHalfWidth: number };
}

interface Drag {
  readonly id: string;
  readonly pointerId: number;
  readonly part: "move" | "offset";
  readonly startWorld: Vector2;
  readonly a: Vector2;
  readonly b: Vector2;
}

export function createMeasureOverlay(host: MeasureHost): MeasureOverlay {
  const lines = new Graphics({ eventMode: "none" });
  const graphic = new Container({ eventMode: "none" });
  graphic.addChild(lines);
  const labels: Text[] = [];
  // The legs' names: across and up.
  const legs = [new Quantity("Δx"), new Quantity("Δy")] as const;
  graphic.addChild(...legs);
  const geometry = new Map<string, Geometry>();
  // The last place each attached end was seen, so a body that vanishes leaves its end there.
  const lastSeen = new Map<string, Vector2>();
  let usedLabels = 0;
  let pending: MeasureEnd | null = null;
  let cursor: { readonly global: Vector2; readonly shift: boolean } | null = null;
  let hoveredId: string | null = null;
  let drag: Drag | null = null;
  let nextId = 1;

  const state = () => labStore.getState();
  const toolKind = () => state().activeTool.kind;

  function label(text: string, position: Vector2, color: number, halo: number, pixels: number): Text {
    let item = labels[usedLabels];

    if (item === undefined) {
      item = notebookLabel("", color, 17);
      item.anchor.set(0.5);
      labels.push(item);
      graphic.addChild(item);
    }
    usedLabels += 1;

    if (item.style.fontSize !== pixels) {
      item.style.fontSize = pixels;
    }
    item.text = text;
    tintLabel(item, color, halo);
    item.position.set(position.x, position.y);
    item.visible = true;
    return item;
  }

  // A click or hover point in the world: snapped to the nearest snap point, or locked level or plumb from `from` with Shift.
  function placement(global: Vector2, viewport: ViewportTransform, shift: boolean, from: Vector2 | null): { readonly end: MeasureEnd; readonly kind?: SnapKind } {
    const free = screenToWorld(global, viewport);
    const snap = snapPoint(free, host.bodies(), gridStepMeters(viewport.pixelsPerMeter) / 2, SNAP_PIXELS / viewport.pixelsPerMeter, state().grid.zeroMeters);

    if (shift && from !== null) {
      const base = snap?.world ?? free;
      return { end: { world: Math.abs(base.x - from.x) >= Math.abs(base.y - from.y) ? { x: base.x, y: from.y } : { x: from.x, y: base.y } } };
    }

    if (snap === undefined) {
      return { end: { world: free } };
    }

    return { end: snap.attached === undefined ? { world: snap.world } : { world: snap.world, attached: snap.attached }, kind: snap.kind };
  }

  function marker(at: Vector2, kind: SnapKind, inks: Inks): void {
    paintPieces(lines, snapMarkPieces(at.x, at.y, kind, inks));
  }

  function dashed(start: Vector2, end: Vector2, viewport: ViewportTransform): void {
    const [from, to] = clipLine([start, end], viewport)[0] ?? [];

    if (from !== undefined && to !== undefined) {
      const inks = inksAt(viewport.pixelsPerMeter);
      paintPieces(lines, guidePieces([[from.x, from.y], [to.x, to.y]], inks.muted, inks.halo, 1.8, 6, 5));
    }
  }

  // Extension lines from both points, the dimension line between them, broken for the distance and marked once a unit, with an
  // arrow at each end, and on request the level and plumb legs.
  function drawDimension(id: string | null, a: Vector2, b: Vector2, offsetMeters: number, active: boolean, showLegs: boolean, grip: boolean, viewport: ViewportTransform): void {
    const { distance, dx, dy } = rulerReading(a, b);
    const { unit } = state().grid;
    const unitPixels = viewport.pixelsPerMeter * unit.meters;
    const decimals = lengthDecimals(unitPixels);
    const inks = inksAt(viewport.pixelsPerMeter);
    const color = active ? inks.ink : inks.muted;
    const normal = dimensionNormal(a, b);
    const pointA = worldToScreen(a, viewport);
    const pointB = worldToScreen(b, viewport);
    const lineA = worldToScreen({ x: a.x + normal.x * offsetMeters, y: a.y + normal.y * offsetMeters }, viewport);
    const lineB = worldToScreen({ x: b.x + normal.x * offsetMeters, y: b.y + normal.y * offsetMeters }, viewport);

    const span = Math.hypot(lineB.x - lineA.x, lineB.y - lineA.y);
    // A short line has smaller marks, and in the end no number.
    const size = Math.min(1, span / 60);

    for (const [from, to] of [[pointA, lineA], [pointB, lineB]] as const) {
      const length = Math.hypot(to.x - from.x, to.y - from.y);

      if (length > 1) {
        const ux = (to.x - from.x) / length;
        const uy = (to.y - from.y) / length;
        const gap = Math.min(4 * size, length);
        paintPieces(lines, [line([[from.x + ux * gap, from.y + uy * gap], [to.x + ux * 6 * size, to.y + uy * 6 * size]], color, 1.3)]);
      }
    }

    const along = span === 0 ? { x: 1, y: 0 } : { x: (lineB.x - lineA.x) / span, y: (lineB.y - lineA.y) / span };
    const across = { x: -along.y, y: along.x };
    const middle = { x: (lineA.x + lineB.x) / 2, y: (lineA.y + lineB.y) / 2 };
    // While it is being drawn its number stays.
    const text = label(`${formatLength(distance / unit.meters, decimals)} ${unit.symbol}`, middle, color, inks.halo, Math.round(Math.max(12, 17 * size)));
    text.alpha = id === null ? 1 : Math.max(0, Math.min(1, (span - 24) / 12));
    const room = text.alpha === 0 ? 0 : Math.min(span * 0.32, Math.abs(along.x) > 0.26 ? (text.width / 2 + 6) / Math.abs(along.x) : 17);
    const at = (away: number, off = 0): Point => [lineA.x + along.x * away + across.x * off, lineA.y + along.y * away + across.y * off];
    const halves = [[at(0), at(span / 2 - room)], [at(span / 2 + room), at(span)]];
    paintPieces(lines, [...halves.map((half) => line(half, inks.halo, 5)), ...halves.map((half) => line(half, color, 2))]);

    // Only marks that can be told apart, and only as many as a canvas holds.
    if (unitPixels > 7 && span / unitPixels < 200) {
      for (let away = unitPixels; away < span - 2; away += unitPixels) {
        if (Math.abs(away - span / 2) > room + 4) {
          paintPieces(lines, [line([at(away), at(away, -5)], color, 1.3)]);
        }
      }
    }

    if (span > 4) {
      const [long, wide] = [9 * size, 3.6 * size];
      paintPieces(lines, [fill([at(0), at(long, wide), at(long, -wide)], color), fill([at(span), at(span - long, wide), at(span - long, -wide)], color)]);
    }

    // The grip that slides the line stands beyond the distance, on the side away from what is measured.
    const out = offsetMeters < 0 ? -1 : 1;
    const outward = { x: normal.x * out, y: -normal.y * out };
    const clear = text.alpha === 0 ? 10 : Math.abs(outward.x) * (text.width / 2 + 8) + Math.abs(outward.y) * 18;
    const gripAt = { x: middle.x + outward.x * clear, y: middle.y + outward.y * clear };

    if (id !== null) {
      geometry.set(id, { a, b, screen: { a: pointA, b: pointB, a2: lineA, b2: lineB, grip: gripAt, label: middle, labelHalfWidth: text.width / 2 } });
    }

    if (showLegs && Math.abs(pointB.x - pointA.x) > 3 && Math.abs(pointB.y - pointA.y) > 3) {
      const corner = worldToScreen({ x: b.x, y: a.y }, viewport);
      const mid = { x: (pointA.x + pointB.x) / 2, y: (pointA.y + pointB.y) / 2 };
      dashed(pointA, corner, viewport);
      dashed(corner, pointB, viewport);
      const [acrossLeg, upLeg] = legs;

      for (const [leg, value] of [[acrossLeg, dx], [upLeg, dy]] as const) {
        leg.colour(inks.muted, { text: inks.ink, halo: inks.halo });
        leg.text = `${formatLength(value / unit.meters, decimals)} ${unit.symbol}`;
        leg.alpha = text.alpha;
        leg.setTextPixels(Math.round(Math.max(12, 16 * size)));
        leg.visible = true;
      }
      acrossLeg.position.set((pointA.x + corner.x) / 2, corner.y + (corner.y >= mid.y ? 16 : -16));
      upLeg.position.set(corner.x + (corner.x >= mid.x ? 1 : -1) * (upLeg.boxWidth / 2 + 10), (corner.y + pointB.y) / 2);
    }

    if (grip) {
      const held = Math.max(0.5, size);
      paintPieces(lines, [fill(rect(gripAt.x, gripAt.y, 13 * held, 13 * held, 3 * held), inks.ink), fill(rect(gripAt.x, gripAt.y, 7.5 * held, 7.5 * held, 1.5 * held), inks.halo)]);
    }
  }

  // The dimension the pointer is on: the offset grip of the selected one, else the dimension line, an extension line or the text of any.
  function hit(global: Vector2): { readonly id: string; readonly part: "move" | "offset" } | null {
    const selectedId = state().measure.selectedId;
    const near = (from: Vector2, to: Vector2) => {
      const abx = to.x - from.x;
      const aby = to.y - from.y;
      const lengthSquared = abx * abx + aby * aby;
      const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((global.x - from.x) * abx + (global.y - from.y) * aby) / lengthSquared));
      return Math.hypot(from.x + abx * t - global.x, from.y + aby * t - global.y) <= GRAB_PIXELS;
    };
    const ordered = [...state().measure.dimensions].sort((first, second) => Number(second.id === selectedId) - Number(first.id === selectedId));

    for (const dimension of ordered) {
      const known = geometry.get(dimension.id);

      if (known === undefined) {
        continue;
      }

      const { a, b, a2, b2, grip, label: labelAt, labelHalfWidth } = known.screen;

      if (dimension.id === selectedId && Math.hypot(grip.x - global.x, grip.y - global.y) <= GRAB_PIXELS + 2) {
        return { id: dimension.id, part: "offset" };
      }

      if (near(a2, b2) || near(a, a2) || near(b, b2) || Math.hypot(labelAt.x - global.x, labelAt.y - global.y) <= labelHalfWidth) {
        return { id: dimension.id, part: "move" };
      }
    }

    return null;
  }

  function edit(id: string, change: (dimension: Dimension) => Dimension): void {
    const measure = state().measure;
    state().setMeasure({ ...measure, dimensions: measure.dimensions.map((dimension) => dimension.id === id ? change(dimension) : dimension) });
  }

  return {
    graphic,
    draw(viewport, editor) {
      const { dimensions, selectedId } = editor.measure;
      clearDrawing(lines);
      usedLabels = 0;
      geometry.clear();
      legs.forEach((leg) => { leg.visible = false; });
      const inks = inksAt(viewport.pixelsPerMeter);
      const bodies = dimensions.length === 0 && toolKind() !== "ruler" ? [] : host.bodies();
      // An end whose body is gone is detached where it was last seen.
      let detached = dimensions;

      for (const dimension of dimensions) {
        const [a, b] = [dimension.start, dimension.end].map((end, index) => {
          const key = `${dimension.id}:${index}`;
          const position = endPosition(end, bodies);

          if (position === undefined) {
            const left = lastSeen.get(key) ?? end.world;
            detached = detached.map((candidate) => candidate.id !== dimension.id ? candidate : { ...candidate, [index === 0 ? "start" : "end"]: { world: left } });
            return left;
          }

          lastSeen.set(key, position);
          return position;
        }) as [Vector2, Vector2];
        const active = dimension.id === selectedId;
        const lit = active || dimension.id === hoveredId;
        drawDimension(dimension.id, a, b, dimension.offsetMeters, lit, lit, active, viewport);

        for (const [end, point] of [[dimension.start, a], [dimension.end, b]] as const) {
          if (end.attached !== undefined) {
            const at = worldToScreen(point, viewport);
            const size = Math.min(1, Math.hypot(b.x - a.x, b.y - a.y) * viewport.pixelsPerMeter / 60);
            paintPieces(lines, [dot(at.x, at.y, size * (lit ? 4.5 : 4), lit ? inks.ink : inks.muted)]);
          }
        }
      }

      if (toolKind() === "ruler" && cursor !== null) {
        const start = pending === null ? undefined : endPosition(pending, bodies);
        const target = placement(cursor.global, viewport, cursor.shift, start ?? null);

        if (start !== undefined) {
          const at = worldToScreen(start, viewport);
          paintPieces(lines, [dot(at.x, at.y, 4.5, inks.ink)]);
          drawDimension(null, start, target.end.world, NEW_OFFSET_PIXELS / viewport.pixelsPerMeter, true, false, false, viewport);
        }
        if (target.kind !== undefined) {
          marker(worldToScreen(target.end.world, viewport), target.kind, inks);
        }
      }

      for (let index = usedLabels; index < labels.length; index += 1) {
        const item = labels[index];

        if (item !== undefined) {
          item.visible = false;
        }
      }

      if (detached !== dimensions) {
        state().setMeasure({ ...state().measure, dimensions: detached });
      }
    },
    pointerDown(global, pointerId, viewport, shiftKey) {
      const tool = toolKind();

      if (tool === "ruler") {
        const start = pending === null ? null : endPosition(pending, host.bodies()) ?? null;
        const { end } = placement(global, viewport, shiftKey, start);

        if (pending === null || start === null) {
          pending = end;
        } else if (Math.hypot(end.world.x - start.x, end.world.y - start.y) > 0) {
          const id = `dimension-${nextId}`;
          nextId += 1;
          const measure = state().measure;
          state().setMeasure({ dimensions: [...measure.dimensions, { id, start: pending, end, offsetMeters: NEW_OFFSET_PIXELS / viewport.pixelsPerMeter }], selectedId: id });
          pending = null;
          state().setActiveTool({ kind: "select" });
        }
        host.requestRender();
        return true;
      }

      if (tool !== "select") {
        return false;
      }

      const picked = hit(global);
      const known = picked === null ? undefined : geometry.get(picked.id);

      if (picked === null || known === undefined) {
        if (state().measure.selectedId !== null) {
          state().setMeasure({ ...state().measure, selectedId: null });
        }
        return false;
      }

      state().selectEntity(null);
      state().setMeasure({ ...state().measure, selectedId: picked.id });
      drag = { id: picked.id, pointerId, part: picked.part, startWorld: screenToWorld(global, viewport), a: known.a, b: known.b };
      return true;
    },
    pointerMove(global, pointerId, buttons, viewport, shiftKey) {
      if (toolKind() === "ruler") {
        cursor = { global: { x: global.x, y: global.y }, shift: shiftKey };
        host.requestRender();
        return;
      }

      if (drag === null) {
        const next = buttons === 0 && toolKind() === "select" ? hit(global)?.id ?? null : null;

        if (next !== hoveredId) {
          hoveredId = next;
          host.requestRender();
        }
        return;
      }

      if (drag.pointerId !== pointerId) {
        return;
      }

      if ((buttons & 1) === 0) {
        drag = null;
        return;
      }

      const world = screenToWorld(global, viewport);
      const { id, a, b, startWorld } = drag;

      if (drag.part === "offset") {
        const normal = dimensionNormal(a, b);
        edit(id, (dimension) => ({ ...dimension, offsetMeters: (world.x - a.x) * normal.x + (world.y - a.y) * normal.y }));
      } else if (world.x !== startWorld.x || world.y !== startWorld.y) {
        // Moved as a whole, its ends leave the bodies they were attached to.
        const shift = { x: world.x - startWorld.x, y: world.y - startWorld.y };
        edit(id, (dimension) => ({ ...dimension, start: { world: { x: a.x + shift.x, y: a.y + shift.y } }, end: { world: { x: b.x + shift.x, y: b.y + shift.y } } }));
      }
    },
    pointerUp(pointerId) {
      if (pointerId === undefined || drag?.pointerId === pointerId) {
        drag = null;
      }
    },
    pointerLeave() {
      if (cursor !== null || hoveredId !== null) {
        cursor = null;
        hoveredId = null;
        host.requestRender();
      }
    },
    cancel() {
      pending = null;
      cursor = null;
      drag = null;
      host.requestRender();
    },
    escape() {
      if (toolKind() === "ruler") {
        if (pending !== null) {
          pending = null;
          host.requestRender();
        } else {
          state().setActiveTool({ kind: "select" });
        }
        return true;
      }

      if (state().measure.selectedId !== null) {
        state().setMeasure({ ...state().measure, selectedId: null });
        return true;
      }

      return false;
    },
    deleteSelected() {
      const measure = state().measure;

      if (measure.selectedId === null) {
        return false;
      }

      state().setMeasure({ dimensions: measure.dimensions.filter((dimension) => dimension.id !== measure.selectedId), selectedId: null });
      return true;
    },
  };
}
