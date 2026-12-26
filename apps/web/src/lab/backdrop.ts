// The picture behind the scene: one per look, fixed to the screen, cross-faded when the zoom changes the look.
import { Container, ImageSource, Sprite, Texture, type Renderer } from "pixi.js";
import type { LookName } from "./art/palette.js";

const FADE_MILLISECONDS = 250;

// Each picture's average colour, shown until the picture is there.
export const BACKDROP_COLORS: Readonly<Record<LookName, number>> = { lab: 0x17454f, city: 0x17454f, space: 0x1a2232, small: 0x182635 };

export function createBackdrop(renderer: Renderer, requestRender: () => void) {
  const graphic = new Container({ label: "backdrop", eventMode: "none" });
  const layers = new Map<LookName, Sprite>();
  const loading = new Set<LookName>();
  let over: Sprite | null = null;
  let under: Sprite | null = null;
  let fadeStart = 0;
  let disposed = false;

  async function load(look: LookName): Promise<void> {
    if (loading.has(look)) return;
    loading.add(look);

    try {
      const response = await fetch(`/backdrops/${look}.webp`);
      if (!response.ok) throw new Error(`${response.status}`);
      // A decoded bitmap, never a 2D canvas: Firefox may upload a canvas with red and blue swapped.
      const bitmap = await createImageBitmap(await response.blob());
      if (disposed) {
        bitmap.close();
        return;
      }
      const texture = new Texture({ source: new ImageSource({ resource: bitmap, autoGenerateMipmaps: true }) });
      // Upload now, so the first frame of a cross-fade does not wait for it.
      renderer.texture.initSource(texture.source);
      const sprite = layerFor(look);
      sprite.texture = texture;
      sprite.tint = 0xffffff;
      requestRender();
    } catch (error) {
      // The average colour stays.
      console.warn(`The ${look} backdrop could not be loaded.`, error);
    }
  }

  // The other looks are fetched one by one while the browser has nothing else to do.
  async function loadRest(): Promise<void> {
    for (const look of Object.keys(BACKDROP_COLORS) as LookName[]) {
      await new Promise<void>((done) => "requestIdleCallback" in window ? window.requestIdleCallback(() => done()) : setTimeout(done, 300));
      if (disposed) return;
      await load(look);
    }
  }

  function layerFor(look: LookName): Sprite {
    let sprite = layers.get(look);
    if (sprite === undefined) {
      sprite = new Sprite({ texture: Texture.WHITE, tint: BACKDROP_COLORS[look], anchor: { x: .5, y: 1 }, visible: false });
      layers.set(look, sprite);
      graphic.addChild(sprite);
    }
    return sprite;
  }

  // Covers the canvas without distortion, with the picture's bottom on the canvas bottom.
  function place(sprite: Sprite, width: number, height: number): void {
    const { width: across, height: down } = sprite.texture;
    const cover = Math.max(width / across, height / down);
    if (sprite.texture === Texture.WHITE) {
      sprite.scale.set(width / across, height / down);
    } else {
      sprite.scale.set(cover);
    }
    sprite.position.set(width / 2, height);
  }

  // Draws the look in view and says whether a cross-fade still needs frames.
  function update(look: LookName, width: number, height: number, now: number): boolean {
    const next = layerFor(look);

    if (next !== over) {
      const shown = Math.min(1, (now - fadeStart) / FADE_MILLISECONDS);
      // Turning back mid-fade carries on from the same mixture.
      fadeStart = over === null ? now - FADE_MILLISECONDS : next === under ? now - (1 - shown) * FADE_MILLISECONDS : now;
      under = over;
      over = next;
      graphic.addChild(next);
      if (!loading.has(look)) void load(look).then(under === null ? loadRest : undefined);
    }

    const alpha = Math.min(1, (now - fadeStart) / FADE_MILLISECONDS);
    if (alpha === 1) under = null;

    for (const sprite of layers.values()) {
      sprite.visible = sprite === over || sprite === under;
      if (sprite.visible) {
        sprite.alpha = sprite === over ? alpha : 1;
        place(sprite, width, height);
      }
    }

    return alpha < 1;
  }

  function destroy(): void {
    disposed = true;
    for (const sprite of layers.values()) {
      if (sprite.texture !== Texture.WHITE) {
        const bitmap = sprite.texture.source.resource as ImageBitmap;
        sprite.texture.destroy(true);
        bitmap.close();
      }
    }
    graphic.destroy({ children: true });
  }

  return { graphic, update, destroy };
}
