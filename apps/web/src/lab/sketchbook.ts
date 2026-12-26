// Camera-calibrated grid, axes, numbers and scale bar; never reads or advances engine state.
import { Container, Graphics, Text } from "pixi.js";
import { inksAt, lookAt, type Inks } from "./art/palette.js";
import { worldToScreen, type ViewportTransform } from "./coordinates.js";
import { gridStepMeters, type GridFrame } from "./length-units.js";

// How far from the right edge the toolbar over the canvas may reach.
const TOOLBAR_PIXELS = 400;
// A ground deeper than this leaves no room for the numbers under it.
const DEEPEST_GROUND_PIXELS = 40;

export function notebookLabel(text: string, color: number = inksAt(60).ink, size = 17): Text {
  return new Text({
    text,
    eventMode: "none",
    style: {
      fontFamily: ["Outfit", '"Eureka Plex Sans"', "sans-serif"],
      fontSize: size,
      fontWeight: "600",
      fill: color,
      stroke: { color: inksAt(60).halo, width: 4, join: "round" },
    },
  });
}

// Writing a style again draws the text again, so only a change is written.
export function tintLabel(label: Text, color: number, halo: number): void {
  const { fill, stroke } = label.style;

  if (fill !== color) {
    label.style.fill = color;
  }

  if (typeof stroke === "object" && stroke !== null && "color" in stroke && stroke.color !== halo) {
    label.style.stroke = { color: halo, width: 4, join: "round" };
  }
}

// Whether a drawing made for one list of values also serves for the other.
export function sameValues(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

// Pixi works a cleared graphic out again even if it was empty.
export function clearDrawing(graphic: Graphics): void {
  if (graphic.context.instructions.length > 0) {
    graphic.clear();
  }
}

// Where a number stands on the canvas, in pixels.
export interface LabelBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

// Reuse text objects; panning only moves what was drawn, and lines are redrawn when the square or the look changes.
export function createNotebookGrid() {
  const root = new Container({ eventMode: "none" });
  // Numbers, names, the scale bar and the x axis's arrowhead go over the objects, so nothing cuts them.
  const front = new Container({ eventMode: "none" });
  const arrowhead = new Graphics();
  const lines = new Graphics();
  const axisX = new Graphics();
  const axisY = new Graphics();
  const bar = new Graphics();
  root.addChild(lines, axisX, axisY);
  front.addChild(arrowhead, bar);
  const labels: Text[] = [];
  const named = () => {
    const label = notebookLabel("", inksAt(60).ink, 13.5);
    label.style.fontWeight = "700";
    return label;
  };
  const xName = named();
  const yName = named();
  const barName = notebookLabel("", inksAt(60).ink, 13);
  front.addChild(xName, yName, barName);
  let drawnFor: readonly unknown[] = [];
  let linesFor: readonly unknown[] = [];
  let boxes: LabelBox[] = [];

  function drawLines(width: number, height: number, step: number, inks: Inks): void {
    lines.clear();
    const columns = Math.ceil(width / step) + 1;
    const rows = Math.ceil(height / step) + 1;
    for (let column = 0; column <= columns; column++) {
      lines.moveTo(column * step, 0).lineTo(column * step, rows * step);
    }
    for (let row = 0; row <= rows; row++) {
      lines.moveTo(0, row * step).lineTo(columns * step, row * step);
    }
    lines.stroke({ color: inks.grid, width: 1, alpha: .5 });
    // The half squares are only dots, so the page stays quiet.
    if (step > 44) {
      for (let column = 0; column < columns; column++) {
        for (let row = 0; row < rows; row++) {
          lines.circle((column + .5) * step, (row + .5) * step, 1.5);
        }
      }
      lines.fill({ color: inks.grid, alpha: .6 });
    }
  }

  function drawFixed(width: number, height: number, step: number, inks: Inks): void {
    axisX.clear().moveTo(0, 0).lineTo(width, 0).stroke({ color: inks.axisX, width: 2 });
    arrowhead.clear().poly([width - 2, 0, width - 14, -6, width - 14, 6]).stroke({ color: inks.halo, width: 3, join: "round" }).fill({ color: inks.axisX });
    axisY.clear().moveTo(0, 0).lineTo(0, height).stroke({ color: inks.axisY, width: 2 });
    axisY.poly([0, 1, -5, 12, 5, 12]).fill({ color: inks.axisY });
    const x = width - 24 - step;
    const y = height - 22;
    bar.clear().rect(x - 2, y - 4.5, step + 4, 9).fill({ color: inks.halo });
    for (let part = 0; part < 4; part++) {
      bar.rect(x + step * part / 4, y - 2.5, step / 4, 5).fill({ color: part % 2 === 1 ? inks.halo : inks.ink });
    }
    bar.rect(x, y - 2.5, step, 5).stroke({ color: inks.ink, width: 1.2 });
  }

  // Puts a text by its middle height, `anchor` of the way along it, and records where it stands.
  function write(label: Text, text: string, color: number, halo: number, anchor: number, x: number, y: number): void {
    label.text = text;
    tintLabel(label, color, halo);
    label.anchor.set(anchor, .5);
    label.position.set(x, y);
    label.visible = true;
    boxes.push({ x: x - anchor * label.width, y: y - label.height / 2 + 2, width: label.width, height: label.height - 4 });
  }

  // `groundPixels` is how deep the ground under the x axis is drawn, or null where there is none.
  function update(worldViewport: ViewportTransform, visible: boolean, { unit, zeroMeters }: GridFrame, groundPixels: number | null): void {
    // Everything is measured from the grid's own zero, so lines and numbers stay exact far from the scene's.
    const center = { x: worldViewport.centerWorldMeters.x - zeroMeters.x, y: worldViewport.centerWorldMeters.y - zeroMeters.y };
    const viewport = { ...worldViewport, centerWorldMeters: center };
    const { widthPixels: width, heightPixels: height, pixelsPerMeter: scale } = viewport;
    const inputs = [width, height, scale, center.x, center.y, visible, unit.symbol, groundPixels];
    if (sameValues(inputs, drawnFor)) return;
    drawnFor = inputs;
    const inks = inksAt(scale);
    const stepMeters = gridStepMeters(scale);
    const step = stepMeters * scale;
    const format = (value: number) => String(Number((value / unit.meters).toPrecision(6))).replace("-", "\u2212");
    const sizes = [width, height, step, lookAt(scale)];
    if (!sameValues(sizes, linesFor)) {
      linesFor = sizes;
      drawLines(width, height, step, inks);
      drawFixed(width, height, step, inks);
    }
    let used = 0;
    boxes = [];
    const number = (value: number, anchor: number, x: number, y: number, color: number) => {
      let item = labels[used];
      if (item === undefined) {
        item = notebookLabel("", color, 13);
        labels.push(item);
        front.addChild(item);
      }
      used += 1;
      write(item, format(value), color, inks.halo, anchor, x, y);
    };
    const origin = worldToScreen({ x: 0, y: 0 }, viewport);
    const xAxisVisible = origin.y > 80 && origin.y < height - 50;
    const yAxisVisible = origin.x > 36 && origin.x < width - 60;
    const below = xAxisVisible && groundPixels !== null && groundPixels <= DEEPEST_GROUND_PIXELS && origin.y + groundPixels < height - 62;
    // The middle height of the x numbers and of the x axis's name.
    const row = below ? origin.y + Math.max(groundPixels, 8) + 13 : xAxisVisible ? origin.y - 13 : height - 45;
    lines.visible = visible;
    axisX.visible = visible && origin.y >= 0 && origin.y <= height;
    arrowhead.visible = axisX.visible;
    axisY.visible = visible && origin.x >= 0 && origin.x <= width;
    xName.visible = false;
    yName.visible = false;

    if (visible) {
      const left = center.x - width / (2 * scale);
      const bottom = center.y - height / (2 * scale);
      // Integer indices avoid accumulating floating-point error along the grid.
      const firstX = Math.ceil(left / stepMeters);
      const firstY = Math.ceil(bottom / stepMeters);
      const firstColumn = worldToScreen({ x: firstX * stepMeters, y: 0 }, viewport).x;
      const lowestRow = worldToScreen({ x: 0, y: firstY * stepMeters }, viewport).y;
      lines.position.set(firstColumn - step, lowestRow - step * Math.ceil(lowestRow / step));
      axisX.position.set(0, origin.y);
      arrowhead.position.set(0, origin.y);
      axisY.position.set(origin.x, 0);

      for (let column = 0; firstColumn + column * step < width - 92 - 6 * (unit.symbol.length - 1); column++) {
        const x = firstColumn + column * step;
        if (x <= 24) continue;
        const value = (firstX + column) * stepMeters;
        if (below) {
          // Zero stands clear of the y axis.
          number(value, .5, firstX + column === 0 ? x - 16 : x, row, inks.ink);
        } else {
          number(value, 0, x + 5, row, inks.muted);
        }
      }
      // The y axis is named at the top, and lower where the toolbar floats.
      const nameX = yAxisVisible ? origin.x + 10 : 8;
      const nameY = nameX < width - TOOLBAR_PIXELS ? 16 : 86;
      for (let index = 0; lowestRow - index * step > nameY + 20; index++) {
        const y = lowestRow - index * step;
        if (firstY + index !== 0 && y < height - 40) {
          number((firstY + index) * stepMeters, yAxisVisible ? 1 : 0, yAxisVisible ? origin.x - 6 : 8, y, inks.muted);
        }
      }
      write(xName, `x (${unit.symbol})`, inks.axisX, inks.halo, 1, width - 16, below ? row : row - 2);
      write(yName, `y (${unit.symbol})`, inks.axisY, inks.halo, 0, nameX, nameY);
    }
    write(barName, `${format(stepMeters)} ${unit.symbol}`, inks.ink, inks.halo, 1, width - 33 - step, height - 22);
    for (let index = used; index < labels.length; index++) {
      const item = labels[index];
      if (item !== undefined) item.visible = false;
    }
  }

  return { root, front, update, labelBoxes: (): readonly LabelBox[] => boxes };
}
