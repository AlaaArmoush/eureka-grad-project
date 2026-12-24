// Draws the ruler's dimensions over the scene, places new ones with snapping and moves, slides or removes the selected one; they live in the editor store in world metres, so they follow pan and zoom and never touch the scene.
import { Container, Graphics, type Text } from "pixi.js";
import type { Vector2 } from "@eureka/contracts";
import { clipLine, screenToWorld, worldToScreen, type ViewportTransform } from "./coordinates.js";
import { dimensionNormal, endPosition, formatLength, lengthDecimals, rulerReading, snapPoint, type Dimension, type MeasureEnd, type SnapBody, type SnapKind } from "./measure-readings.js";
import { sceneColors } from "./materials.js";
import { gridStepMeters } from "./length-units.js";
import { clearDrawing, notebookLabel } from "./sketchbook.js";
import { labStore, type LabEditorState } from "./store.js";

const SNAP_PIXELS = 10;
const GRAB_PIXELS = 7;
const NEW_OFFSET_PIXELS = 28;
const DASH_PIXELS = 6;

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
  readonly screen: { readonly a: Vector2; readonly b: Vector2; readonly a2: Vector2; readonly b2: Vector2; readonly label: Vector2; readonly labelHalfWidth: number };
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

  function label(text: string, position: Vector2, rotation = 0, size = 14, color: number = sceneColors.ink): Text {
    let item = labels[usedLabels];

    if (item === undefined) {
      item = notebookLabel("", color, size);
      item.anchor.set(0.5);
      labels.push(item);
      graphic.addChild(item);
    }
    usedLabels += 1;
    item.text = text;
    item.style.fill = color;
    item.style.fontSize = size;
    item.position.set(position.x, position.y);
    item.rotation = rotation;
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

  function marker(at: Vector2, kind: SnapKind): void {
    switch (kind) {
      case "centre": lines.circle(at.x, at.y, 5); break;
      case "corner": lines.rect(at.x - 5, at.y - 5, 10, 10); break;
      case "midpoint": lines.poly([{ x: at.x, y: at.y - 6 }, { x: at.x + 6, y: at.y + 5 }, { x: at.x - 6, y: at.y + 5 }]); break;
      case "surface": lines.moveTo(at.x - 5, at.y - 5).lineTo(at.x + 5, at.y + 5).moveTo(at.x + 5, at.y - 5).lineTo(at.x - 5, at.y + 5); break;
      case "grid": lines.moveTo(at.x - 6, at.y).lineTo(at.x + 6, at.y).moveTo(at.x, at.y - 6).lineTo(at.x, at.y + 6); break;
    }
    lines.stroke({ color: sceneColors.ink, width: 1.75, cap: "round", join: "round" });
  }

  function dashed(start: Vector2, end: Vector2, viewport: ViewportTransform): void {
    const [from, to] = clipLine([start, end], viewport)[0] ?? [];

    if (from === undefined || to === undefined) {
      return;
    }

    const length = Math.hypot(to.x - from.x, to.y - from.y);

    for (let along = 0; along < length; along += DASH_PIXELS * 2) {
      const end = Math.min(along + DASH_PIXELS, length);
      lines.moveTo(from.x + (to.x - from.x) * along / length, from.y + (to.y - from.y) * along / length).lineTo(from.x + (to.x - from.x) * end / length, from.y + (to.y - from.y) * end / length);
    }
    lines.stroke({ color: sceneColors.muted, width: 1.25, alpha: 0.7, cap: "round" });
  }

  // Extension lines from both points, the dimension line between them with an arrow at each end, the distance written along it, and on request the level and plumb legs.
  function drawDimension(id: string | null, a: Vector2, b: Vector2, offsetMeters: number, color: number, legs: boolean, grip: boolean, viewport: ViewportTransform): void {
    const { distance, dx, dy } = rulerReading(a, b);
    const { unit } = state().grid;
    const decimals = lengthDecimals(viewport.pixelsPerMeter * unit.meters);
    const normal = dimensionNormal(a, b);
    const pointA = worldToScreen(a, viewport);
    const pointB = worldToScreen(b, viewport);
    const lineA = worldToScreen({ x: a.x + normal.x * offsetMeters, y: a.y + normal.y * offsetMeters }, viewport);
    const lineB = worldToScreen({ x: b.x + normal.x * offsetMeters, y: b.y + normal.y * offsetMeters }, viewport);

    for (const [from, to] of [[pointA, lineA], [pointB, lineB]] as const) {
      const length = Math.hypot(to.x - from.x, to.y - from.y);

      if (length > 1) {
        const ux = (to.x - from.x) / length;
        const uy = (to.y - from.y) / length;
        const gap = Math.min(3, length);
        lines.moveTo(from.x + ux * gap, from.y + uy * gap).lineTo(to.x + ux * 5, to.y + uy * 5);
      }
    }
    lines.stroke({ color, width: 1, alpha: 0.75, cap: "round" });

    const span = Math.hypot(lineB.x - lineA.x, lineB.y - lineA.y);
    const along = span === 0 ? { x: 1, y: 0 } : { x: (lineB.x - lineA.x) / span, y: (lineB.y - lineA.y) / span };
    const across = { x: -along.y, y: along.x };
    lines.moveTo(lineA.x, lineA.y).lineTo(lineB.x, lineB.y).stroke({ color, width: 1.5, cap: "round" });

    if (span > 4) {
      const size = Math.min(9, span / 3);
      for (const [tip, direction] of [[lineA, 1], [lineB, -1]] as const) {
        const base = { x: tip.x + along.x * size * direction, y: tip.y + along.y * size * direction };
        lines.poly([tip, { x: base.x + across.x * size * 0.3, y: base.y + across.y * size * 0.3 }, { x: base.x - across.x * size * 0.3, y: base.y - across.y * size * 0.3 }]).fill({ color });
      }
    }

    // Upright text along the line, on the side it faces.
    let turn = Math.atan2(along.y, along.x);
    turn = turn > Math.PI / 2 || turn <= -Math.PI / 2 ? turn + Math.PI : turn;
    const middle = { x: (lineA.x + lineB.x) / 2, y: (lineA.y + lineB.y) / 2 };
    const labelAt = { x: middle.x + Math.sin(turn) * 11, y: middle.y - Math.cos(turn) * 11 };
    const text = label(`${formatLength(distance / unit.meters, decimals)} ${unit.symbol}`, labelAt, turn, 14, color);

    if (id !== null) {
      geometry.set(id, { a, b, screen: { a: pointA, b: pointB, a2: lineA, b2: lineB, label: labelAt, labelHalfWidth: text.width / 2 } });
    }

    if (legs && Math.abs(pointB.x - pointA.x) > 3 && Math.abs(pointB.y - pointA.y) > 3) {
      const corner = worldToScreen({ x: b.x, y: a.y }, viewport);
      const mid = { x: (pointA.x + pointB.x) / 2, y: (pointA.y + pointB.y) / 2 };
      dashed(pointA, corner, viewport);
      dashed(corner, pointB, viewport);
      label(`\u0394x ${formatLength(dx / unit.meters, decimals)}`, { x: (pointA.x + corner.x) / 2, y: corner.y + (corner.y >= mid.y ? 12 : -12) }, 0, 12, sceneColors.muted);
      label(`\u0394y ${formatLength(dy / unit.meters, decimals)}`, { x: corner.x + (corner.x >= mid.x ? 30 : -30), y: (corner.y + pointB.y) / 2 }, 0, 12, sceneColors.muted);
    }

    if (grip) {
      lines.rect(middle.x - 4, middle.y - 4, 8, 8).fill({ color: sceneColors.paper }).stroke({ color, width: 1.5 });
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

      const { a, b, a2, b2, label: labelAt, labelHalfWidth } = known.screen;

      if (dimension.id === selectedId && Math.hypot((a2.x + b2.x) / 2 - global.x, (a2.y + b2.y) / 2 - global.y) <= GRAB_PIXELS + 2) {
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
        const color = active || dimension.id === hoveredId ? sceneColors.ink : sceneColors.muted;
        drawDimension(dimension.id, a, b, dimension.offsetMeters, color, active || dimension.id === hoveredId, active, viewport);

        for (const [end, point] of [[dimension.start, a], [dimension.end, b]] as const) {
          if (end.attached !== undefined) {
            const at = worldToScreen(point, viewport);
            lines.circle(at.x, at.y, 2.5).fill({ color });
          }
        }
      }

      if (toolKind() === "ruler" && cursor !== null) {
        const start = pending === null ? undefined : endPosition(pending, bodies);
        const target = placement(cursor.global, viewport, cursor.shift, start ?? null);

        if (start !== undefined) {
          const at = worldToScreen(start, viewport);
          lines.circle(at.x, at.y, 3).fill({ color: sceneColors.ink });
          drawDimension(null, start, target.end.world, NEW_OFFSET_PIXELS / viewport.pixelsPerMeter, sceneColors.ink, false, false, viewport);
        }
        if (target.kind !== undefined) {
          marker(worldToScreen(target.end.world, viewport), target.kind);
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

      if (tool !== "select" && tool !== "move") {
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
        const next = buttons === 0 && (toolKind() === "select" || toolKind() === "move") ? hit(global)?.id ?? null : null;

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
