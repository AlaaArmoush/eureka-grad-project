import { memo, type ReactNode } from "react";
import { ICON_BOX, iconPieces } from "./art/icons.js";
import type { BallShape } from "./authoring.js";
import type { FieldObjectKind } from "./field-objects.js";
import { PieceArt } from "./PieceArt.js";

export type ObjectIconKind = BallShape | "box" | "platform" | "ground" | "ramp" | "trackSlope" | "trackValley" | "trackHill" | "target" | "pin" | "rope" | "spring" | "rod" | "pulley" | "wheel" | FieldObjectKind | "positron" | "negative-ball";

// Each picture is made once; a long list shows the same ones many times.
const drawings = new Map<string, ReactNode>();

// The drawing of one kind of object, for the library, the outline and anywhere else a small picture is needed: the same one as on the canvas,
// in `color` or its natural colour.
export const ObjectIcon = memo(function ObjectIcon({ kind, size = 22, color }: { readonly kind: ObjectIconKind; readonly size?: number; readonly color?: number | undefined }) {
  const key = `${kind} ${color}`;
  let drawing = drawings.get(key);

  if (drawing === undefined) {
    drawing = <PieceArt pieces={iconPieces(kind, color)} />;
    drawings.set(key, drawing);
  }

  return <svg className="object-icon" viewBox={`0 0 ${ICON_BOX} ${ICON_BOX}`} width={size} height={size} aria-hidden="true" focusable="false">{drawing}</svg>;
});
