// Supplies the portable x/y coordinate shape.
import type { Vector2 } from "@eureka/contracts";

export interface ViewportTransform {
  readonly widthPixels: number;
  readonly heightPixels: number;
  readonly pixelsPerMeter: number;
  readonly centerWorldMeters: Vector2;
}

export interface CameraView {
  readonly centerWorldMeters: Vector2;
  readonly widthMeters: number;
  readonly heightMeters: number;
  readonly pixelsPerMeter: number;
}

// Fit a saved world view into the real canvas instead of imposing desktop zoom on a narrow screen.
export function fitCameraView(view: CameraView, widthPixels: number, heightPixels: number): Pick<ViewportTransform, "centerWorldMeters" | "pixelsPerMeter"> {
  return {
    centerWorldMeters: { ...view.centerWorldMeters },
    pixelsPerMeter: Math.max(.01, Math.min(
      view.pixelsPerMeter,
      Math.max(1, widthPixels - 64) / view.widthMeters,
      Math.max(1, heightPixels - 112) / view.heightMeters,
    )),
  };
}

export function worldToScreen(
  worldPoint: Vector2,
  viewport: ViewportTransform
): Vector2 {
  return {
    // Measure from the camera center, convert metres to pixels,
    // then position relative to the canvas center.
    // Subtract the y offset because world y increases up, but screen y increases down.
    x:
      viewport.widthPixels / 2 +
      (worldPoint.x - viewport.centerWorldMeters.x) *
      viewport.pixelsPerMeter,
    y:
      viewport.heightPixels / 2 -
      (worldPoint.y - viewport.centerWorldMeters.y) *
      viewport.pixelsPerMeter
  };
}

export function screenToWorld(
  screenPoint: Vector2,
  viewport: ViewportTransform
): Vector2 {
  // reverse previous function to recover the world position in metres.
  return {
    x:
      viewport.centerWorldMeters.x +
      (screenPoint.x - viewport.widthPixels / 2) /
      viewport.pixelsPerMeter,
    y:
      viewport.centerWorldMeters.y -
      (screenPoint.y - viewport.heightPixels / 2) /
      viewport.pixelsPerMeter
  };
}

// Lines longer than this are cut to the canvas, because the GPU loses precision and dashes would never end.
export const LONG_LINE_PIXELS = 5000;
const CLIP_MARGIN_PIXELS = 40;

// The parts of a screen line on the canvas or just outside it; a line of ordinary length is returned whole.
export function clipLine(points: readonly Vector2[], { widthPixels, heightPixels }: Pick<ViewportTransform, "widthPixels" | "heightPixels">): Vector2[][] {
  const xs = points.map(({ x }) => x);
  const ys = points.map(({ y }) => y);

  if (Math.max(...xs) - Math.min(...xs) <= LONG_LINE_PIXELS && Math.max(...ys) - Math.min(...ys) <= LONG_LINE_PIXELS) {
    return [[...points]];
  }

  const lines: Vector2[][] = [];

  for (const [index, to] of points.entries()) {
    const from = points[index - 1];

    if (from === undefined) {
      continue;
    }

    const dx = to.x - from.x;
    const dy = to.y - from.y;
    let enter = 0;
    let leave = 1;

    // Liang-Barsky: how far along the segment it crosses each edge.
    for (const [change, room] of [[-dx, from.x + CLIP_MARGIN_PIXELS], [dx, widthPixels + CLIP_MARGIN_PIXELS - from.x], [-dy, from.y + CLIP_MARGIN_PIXELS], [dy, heightPixels + CLIP_MARGIN_PIXELS - from.y]] as const) {
      if (change < 0) {
        enter = Math.max(enter, room / change);
      } else if (change > 0) {
        leave = Math.min(leave, room / change);
      } else if (room < 0) {
        leave = -1;
      }
    }

    if (enter > leave) {
      continue;
    }

    const end = leave === 1 ? to : { x: from.x + dx * leave, y: from.y + dy * leave };
    const line = lines.at(-1);

    if (enter === 0 && line?.at(-1) === from) {
      line.push(end);
    } else {
      lines.push([enter === 0 ? from : { x: from.x + dx * enter, y: from.y + dy * enter }, end]);
    }
  }

  return lines;
}
