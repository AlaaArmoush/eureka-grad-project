// The field a text is typed in, laid over the canvas exactly where the text stands: same letters, size, angle and colour. The canvas
// leaves the text out meanwhile. It follows the camera and grows with what is typed.
import { useState } from "react";
import { useStore } from "zustand";
import { TEXT_LIMIT, type SceneText } from "@eureka/contracts";
import { inksAt } from "./art/palette.js";
import { worldToScreen } from "./coordinates.js";
import { textColor } from "./materials.js";
import { NameInput } from "./NameInput.js";
import { cssColor } from "./object-style.js";
import { labStore } from "./store.js";
import { edgePixels, LINE_HEIGHT, lineSize, TEXT_FONTS, TEXT_WEIGHT } from "./text-objects.js";

// Smaller letters cannot be read while typing.
const SMALLEST_TYPED_PIXELS = 12;

export function TextEditor({ line, onDone }: { readonly line: SceneText; onDone(text: string | null, byKey: boolean): void }) {
  const [typed, setTyped] = useState(line.text);
  const pixelsPerMeter = useStore(labStore, (state) => state.pixelsPerMeter);
  const centerWorldMeters = useStore(labStore, (state) => state.cameraCenterWorldMeters);
  const widthPixels = useStore(labStore, (state) => state.canvasWidthPixels);
  const heightPixels = useStore(labStore, (state) => state.canvasHeightPixels);
  const { x, y } = worldToScreen(line.positionMeters, { widthPixels, heightPixels, pixelsPerMeter, centerWorldMeters });
  const size = Math.max(SMALLEST_TYPED_PIXELS, line.heightMeters * pixelsPerMeter);

  return (
    <div className="text-editor">
      <NameInput
        className=""
        label="Text"
        name={line.text}
        limit={TEXT_LIMIT}
        style={{
          left: x,
          top: y,
          // Room for the caret after the last letter.
          width: lineSize(typed).width * size + 4,
          height: LINE_HEIGHT * size,
          transform: `translate(-50%, -50%) rotate(${-line.angleRadians}rad)`,
          color: textColor(line.color),
          WebkitTextStroke: `${edgePixels(size)}px ${cssColor(inksAt(pixelsPerMeter).halo)}`,
          paintOrder: "stroke",
          font: `${TEXT_WEIGHT} ${size}px ${TEXT_FONTS}`,
        }}
        onInput={setTyped}
        onDone={onDone}
      />
    </div>
  );
}
