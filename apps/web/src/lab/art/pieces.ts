// A drawing is a list of flat pieces in pixels around its own origin. The canvas paints the list with Pixi and the panels show it as SVG,
// so an object looks the same in both.
import type { Graphics, GraphicsContext } from "pixi.js";
import type { Shape } from "./geometry.js";

interface Paint {
  readonly alpha?: number;
}

export type Piece = Paint & (
  // `hole` is cut out of the shape.
  | { readonly kind: "fill"; readonly shape: Shape; readonly color: number; readonly hole?: Shape }
  | { readonly kind: "line"; readonly shape: Shape; readonly color: number; readonly width: number; readonly closed?: boolean; readonly flatEnds?: boolean }
  | { readonly kind: "dot"; readonly x: number; readonly y: number; readonly radius: number; readonly color: number }
  | { readonly kind: "ring"; readonly x: number; readonly y: number; readonly radius: number; readonly color: number; readonly width: number }
);

export const fill = (shape: Shape, color: number, more: Paint & { readonly hole?: Shape } = {}): Piece => ({ kind: "fill", shape, color, ...more });
export const line = (shape: Shape, color: number, width: number, more: Paint & { readonly closed?: boolean; readonly flatEnds?: boolean } = {}): Piece => ({ kind: "line", shape, color, width, ...more });
export const dot = (x: number, y: number, radius: number, color: number, more: Paint = {}): Piece => ({ kind: "dot", x, y, radius, color, ...more });
export const ring = (x: number, y: number, radius: number, color: number, width: number, more: Paint = {}): Piece => ({ kind: "ring", x, y, radius, color, width, ...more });

export function paintPieces(target: Graphics | GraphicsContext, pieces: readonly Piece[], x = 0, y = 0): void {
  const flat = (shape: Shape) => shape.flatMap(([px, py]) => [x + px, y + py]);

  for (const piece of pieces) {
    const { color, alpha = 1 } = piece;

    if (piece.kind === "dot") {
      target.circle(x + piece.x, y + piece.y, piece.radius).fill({ color, alpha });
    } else if (piece.kind === "ring") {
      target.circle(x + piece.x, y + piece.y, piece.radius).stroke({ color, alpha, width: piece.width });
    } else if (piece.kind === "line") {
      if (piece.shape.length > 1) {
        target.poly(flat(piece.shape), piece.closed === true).stroke({ color, alpha, width: piece.width, cap: piece.flatEnds === true ? "butt" : "round", join: "round" });
      }
    } else if (piece.shape.length > 2) {
      target.poly(flat(piece.shape)).fill({ color, alpha });

      if (piece.hole !== undefined && piece.hole.length > 2) {
        target.poly(flat(piece.hole)).cut();
      }
    }
  }
}
