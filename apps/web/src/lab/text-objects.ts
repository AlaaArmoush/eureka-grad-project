// Texts on the canvas as the editor sees them: what a new one starts with, how much room its line takes, and the edits only texts have.
// Everything here turns one scene into another; the controller sends the difference to the engine.
import { TEXT_LIMIT, type SceneDefinition, type SceneText, type Vector2 } from "@eureka/contracts";

export const TEXT_FONTS = 'Outfit, "Eureka Plex Sans", sans-serif';
export const TEXT_WEIGHT = 700;
export const TEXT_COLOR = "#f4ecdc";
const NEW_TEXT = "Text";
const NEW_HEIGHT_METERS = 1;
// The box of a line, in font sizes. Letters with and without tails stand well in it.
export const LINE_HEIGHT = 1.2;

// Measured at this font size.
const MEASURED_PIXELS = 100;
export const measuredFont = `${TEXT_WEIGHT} ${MEASURED_PIXELS}px ${TEXT_FONTS}`;

// The dark edge that keeps letters readable on a bright window, as the canvas's own numbers have it; half of it shows.
export const edgePixels = (sizePixels: number): number => Math.min(4, sizePixels / 5);

interface LineSize {
  readonly width: number;
  // From the middle of the line down to the letters' feet.
  readonly baseline: number;
}

let measuring: CanvasRenderingContext2D | null = null;
const lineSizes = new Map<string, LineSize>();

// A line's size in font sizes. Until its letters are loaded they are measured in another font, so that is not kept.
export function lineSize(text: string): LineSize {
  const known = lineSizes.get(text);

  if (known !== undefined) {
    return known;
  }

  measuring ??= document.createElement("canvas").getContext("2d");

  if (measuring === null) {
    return { width: text.length / 2, baseline: .37 };
  }

  measuring.font = measuredFont;
  const { width, fontBoundingBoxAscent, fontBoundingBoxDescent } = measuring.measureText(text);
  const size = { width: width / MEASURED_PIXELS, baseline: (fontBoundingBoxAscent - fontBoundingBoxDescent) / 2 / MEASURED_PIXELS };

  if (document.fonts.check(measuredFont, text)) {
    lineSizes.set(text, size);
  }

  return size;
}

// A text with the shape and pose every other object has, so selecting, moving and drawing treat it alike.
export interface TextObject {
  readonly kind: "text";
  readonly id: string;
  readonly shape: { readonly kind: "box"; readonly widthMeters: number; readonly heightMeters: number };
  readonly pose: { readonly positionMeters: Vector2; readonly angleRadians: number };
  readonly line: SceneText;
}

export function textObject(line: SceneText): TextObject {
  return {
    kind: "text",
    id: line.id,
    shape: { kind: "box", widthMeters: lineSize(line.text).width * line.heightMeters, heightMeters: LINE_HEIGHT * line.heightMeters },
    pose: { positionMeters: line.positionMeters, angleRadians: line.angleRadians },
    line,
  };
}

// What a typed text sets; an empty one keeps the text there was.
export function typedText(typed: string, before: string): string {
  return typed.replace(/\s+/g, " ").trim().slice(0, TEXT_LIMIT).trim() || before;
}

// Texts are added in the middle of the view, so one that would cover another goes on the next line below it.
export function addText(scene: SceneDefinition, id: string, { x, y }: Vector2): SceneDefinition {
  const texts = scene.texts ?? [];
  const positionMeters = { x, y };

  while (texts.some(({ positionMeters: at }) => Math.hypot(at.x - x, at.y - positionMeters.y) < NEW_HEIGHT_METERS / 2)) {
    positionMeters.y -= LINE_HEIGHT * NEW_HEIGHT_METERS;
  }

  return { ...scene, texts: [...texts, { id, text: NEW_TEXT, positionMeters, heightMeters: NEW_HEIGHT_METERS, angleRadians: 0, color: TEXT_COLOR }] };
}

export function editTextInScene(scene: SceneDefinition, line: SceneText): SceneDefinition {
  return { ...scene, revision: scene.revision + 1, texts: (scene.texts ?? []).map((old) => old.id === line.id ? line : old) };
}
