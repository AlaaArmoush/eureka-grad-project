import type { Shape } from "./art/geometry.js";
import type { Piece } from "./art/pieces.js";
import { cssColor } from "./object-style.js";

const pathOf = (shape: Shape, closed: boolean) => shape.length < 2 ? "" : `M${shape.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join("L")}${closed ? "Z" : ""}`;

// A drawing's pieces as SVG, painted as `paintPieces` paints them on the canvas.
export function PieceArt({ pieces }: { readonly pieces: readonly Piece[] }) {
  return pieces.map((piece, index) => {
    const color = cssColor(piece.color);

    if (piece.kind === "dot") {
      return <circle key={index} cx={piece.x} cy={piece.y} r={piece.radius} fill={color} fillOpacity={piece.alpha} />;
    }

    if (piece.kind === "ring") {
      return <circle key={index} cx={piece.x} cy={piece.y} r={piece.radius} fill="none" stroke={color} strokeWidth={piece.width} strokeOpacity={piece.alpha} />;
    }

    if (piece.kind === "line") {
      return <path key={index} d={pathOf(piece.shape, piece.closed === true)} fill="none" stroke={color} strokeWidth={piece.width} strokeOpacity={piece.alpha} strokeLinecap={piece.flatEnds === true ? "butt" : "round"} strokeLinejoin="round" />;
    }

    return <path key={index} d={pathOf(piece.shape, true) + (piece.hole === undefined ? "" : pathOf(piece.hole, true))} fill={color} fillOpacity={piece.alpha} fillRule="evenodd" />;
  });
}
