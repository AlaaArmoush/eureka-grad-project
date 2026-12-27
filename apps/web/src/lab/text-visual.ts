// Draws one text of the scene. Its letters are painted onto a small canvas of their own, already turned and at exactly the size the
// zoom asks for, so they are as sharp as the browser's text. They are painted again only when the zoom, the angle or the text changes;
// panning only moves them. Of a text far larger than the view only the part near the view is painted.
import { CanvasSource, Container, Graphics, Polygon, Sprite, Texture } from "pixi.js";
import { ringSize } from "./art/notes.js";
import { inksAt } from "./art/palette.js";
import type { Vector2 } from "@eureka/contracts";
import { HUGE_PIXELS, textColor } from "./materials.js";
import { cssColor } from "./object-style.js";
import { sameValues } from "./sketchbook.js";
import { labStore } from "./store.js";
import { edgePixels, LINE_HEIGHT, lineSize, measuredFont, TEXT_FONTS, TEXT_WEIGHT, type TextObject } from "./text-objects.js";

// A text wider or taller than this is painted only near the view, in steps of this many pixels.
const LARGEST_PIXELS = 2048;
const CLIP_PIXELS = 256;
const SELECTION_GAP_PIXELS = 5;
// Below this it is only a speck.
const SMALLEST_PIXELS = 1.5;

// The part of [from, to] that reaches into the view, widened to whole steps.
function clipped(from: number, to: number, viewFrom: number, viewTo: number): readonly [number, number] {
  return to - from <= LARGEST_PIXELS ? [from, to] : [Math.max(from, Math.floor(viewFrom / CLIP_PIXELS) * CLIP_PIXELS), Math.min(to, Math.ceil(viewTo / CLIP_PIXELS) * CLIP_PIXELS)];
}

export function createTextVisual({ line }: TextObject) {
  // The same as the canvas around it.
  const resolution = Math.min(window.devicePixelRatio, 2);
  const graphic = new Container({ eventMode: "static", cursor: "pointer" });
  const source = new CanvasSource({ width: 1, height: 1, resolution });
  const texture = new Texture({ source, dynamic: true });
  const letters = new Sprite({ texture, eventMode: "none" });
  const selection = new Graphics({ eventMode: "none" });
  graphic.addChild(letters, selection);
  letters.once("destroyed", () => texture.destroy(true));
  let isLoaded = false;
  let drawnFor: readonly unknown[] = [];
  let paintedFor: readonly unknown[] = [];

  function paint(left: number, top: number, right: number, bottom: number, size: number, baseline: number, angle: number, edge: string): void {
    const { context2D: context } = source;
    source.resize(right - left, bottom - top);
    context.setTransform(resolution, 0, 0, resolution, -left * resolution, -top * resolution);
    context.clearRect(left, top, right - left, bottom - top);
    context.rotate(-angle);
    context.font = `${TEXT_WEIGHT} ${size}px ${TEXT_FONTS}`;
    context.textAlign = "center";
    context.lineWidth = edgePixels(size);
    context.lineJoin = "round";
    context.strokeStyle = edge;
    context.strokeText(line.text, 0, baseline * size);
    context.fillStyle = textColor(line.color);
    context.fillText(line.text, 0, baseline * size);
    source.update();
    letters.position.set(left, top);
  }

  function update(scale: number, angle: number, selected: boolean, _entry: unknown, _labels: boolean, position: Vector2, viewportWidth: number, viewportHeight: number): void {
    // Letters that are not loaded yet are painted again once they are.
    isLoaded ||= document.fonts.check(measuredFont, line.text);
    const isEdited = labStore.getState().editedTextId === line.id;
    const inputs = [scale, angle, selected, position.x, position.y, viewportWidth, viewportHeight, isEdited, isLoaded];

    if (sameValues(inputs, drawnFor)) {
      return;
    }

    drawnFor = inputs;
    const size = line.heightMeters * scale;
    // While it is typed, the field over the canvas shows it.
    graphic.visible = !isEdited && size >= SMALLEST_PIXELS && size <= HUGE_PIXELS;

    if (!graphic.visible) {
      return;
    }

    // On whole pixels, or the letters blur.
    const x = Math.round(position.x * resolution) / resolution;
    const y = Math.round(position.y * resolution) / resolution;
    graphic.position.set(x, y);
    const { width, baseline } = lineSize(line.text);
    const halfWidth = width * size / 2;
    const halfHeight = LINE_HEIGHT * size / 2;
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    // Tails and accents reach out of the box.
    const room = size / 4 + 2;
    const reachX = Math.ceil(Math.abs(cosine) * (halfWidth + room) + Math.abs(sine) * (halfHeight + room));
    const reachY = Math.ceil(Math.abs(sine) * (halfWidth + room) + Math.abs(cosine) * (halfHeight + room));
    const [left, right] = clipped(-reachX, reachX, -x, viewportWidth - x);
    const [top, bottom] = clipped(-reachY, reachY, -y, viewportHeight - y);
    letters.visible = left < right && top < bottom;
    const look = [scale, angle, isLoaded, left, right, top, bottom];

    if (letters.visible && !sameValues(look, paintedFor)) {
      paintedFor = look;
      paint(left, top, right, bottom, size, baseline, angle, cssColor(inksAt(scale).halo));
    }

    const corners = (gap: number): number[] => [[-1, -1], [1, -1], [1, 1], [-1, 1]].flatMap(([right = 0, down = 0]) => {
      const [u, v] = [right * (halfWidth + gap), down * (halfHeight + gap)];
      return [u * cosine + v * sine, v * cosine - u * sine];
    });
    graphic.hitArea = new Polygon(corners(2));
    selection.clear();

    if (selected) {
      const inks = inksAt(scale);
      const ring = ringSize(size);
      selection.poly(corners(SELECTION_GAP_PIXELS * ring)).stroke({ color: inks.halo, width: 6.5 * ring, join: "round" });
      selection.poly(corners(SELECTION_GAP_PIXELS * ring)).stroke({ color: inks.ink, width: 2.8 * ring, join: "round" });
    }
  }

  return { graphic, update };
}
