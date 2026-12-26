// The one shadow: what light from straight above leaves dark on the first surface below, as wide as the object, fading with distance, in
// the surface's own darkened colour and lying on its top strip. Also the plain earth under the scene's ground.
import type { Body, SceneDefinition, Vector2 } from "@eureka/contracts";
import { Container, Graphics, Matrix, Sprite, Texture } from "pixi.js";
import { inksAt, mix } from "./art/palette.js";
import { paintPieces } from "./art/pieces.js";
import { earthPieces, groundTop, railSize, spineSide, wallLook, wallTop } from "./art/surfaces.js";
import { worldToScreen, type ViewportTransform } from "./coordinates.js";
import { hasGravity, isPlanet, isPoint, isSatellite, particleOf } from "./field-objects.js";
import { groundOf } from "./field-paint.js";
import { bodyTone, drawnRadiusPixels, groundColors, HUGE_PIXELS, isQuay, trackColors } from "./materials.js";
import { isGroundPlane } from "./sizes.js";
import { sameValues } from "./sketchbook.js";
import { trackLengthMeters, trackLinePixels } from "./tracks.js";

export interface Posed {
  readonly entityId: string;
  readonly positionMeters: Vector2;
  readonly angleRadians: number;
  readonly graphic: Container;
}

// One straight piece of an upper face: from left to right, with the step down into the surface it covers.
interface Face {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly inX: number;
  readonly inY: number;
  readonly color: number;
  readonly owner: string;
  // Walls, ramps and tracks take no shadow from each other.
  readonly fixed: boolean;
}

// Something that throws a shadow: how far down it reaches at each x.
interface Caster {
  readonly x0: number;
  readonly x1: number;
  readonly low: (x: number) => number;
  readonly owner: string;
  readonly long: boolean;
}

interface Quad {
  readonly face: Face;
  readonly from: number;
  to: number;
  readonly tone: number;
}

const BUCKET = 96;
// A planet's ground is caught in straight pieces this wide.
const PLANET_FACE_PIXELS = 48;
const strength = (gap: number) => gap < 40 ? .42 - .3 * gap / 40 : .12 - .06 * Math.min(1, (gap - 40) / 360);

function lowestOf(corners: readonly Vector2[]) {
  return (x: number) => {
    let low = -Infinity;

    for (let index = 0; index < corners.length; index++) {
      const a = corners[index];
      const b = corners[(index + 1) % corners.length];

      if (a !== undefined && b !== undefined && x >= Math.min(a.x, b.x) - .01 && x <= Math.max(a.x, b.x) + .01) {
        low = Math.max(low, Math.abs(b.x - a.x) < .01 ? Math.max(a.y, b.y) : a.y + (b.y - a.y) * Math.max(0, Math.min(1, (x - a.x) / (b.x - a.x))));
      }
    }

    return low;
  };
}

// Particles, planets and satellites have none.
const hasShadow = (body: Body): boolean => !isPlanet(body) && !isPoint(body) && !isSatellite(body) && particleOf(body) === undefined;

// The planet whose ground is drawn as the floor under this view, when the scene has no gravity of its own.
export function planetUnderfoot(scene: SceneDefinition, viewport: ViewportTransform): { readonly body: Body; readonly top: Vector2; readonly radius: number } | undefined {
  if (hasGravity(scene)) {
    return undefined;
  }

  for (const body of scene.bodies) {
    if (isPlanet(body) && 2 * body.shape.radiusMeters * viewport.pixelsPerMeter > HUGE_PIXELS) {
      const { x, y } = body.pose.positionMeters;
      const top = worldToScreen({ x, y: y + body.shape.radiusMeters }, viewport);
      const radius = body.shape.radiusMeters * viewport.pixelsPerMeter;

      // Near its top, where down is down the screen.
      if (Math.abs(top.x - viewport.widthPixels / 2) < radius / 5 && top.y > 0 && top.y < 2 * viewport.heightPixels) {
        return { body, top, radius };
      }
    }
  }

  return undefined;
}

export function createShadowLayer() {
  // Below the grid, so its numbers stay on top.
  const earth = new Graphics({ eventMode: "none" });
  const shadows = new Container({ eventMode: "none", isRenderGroup: true });
  const pool: Sprite[] = [];
  const matrix = new Matrix();
  let used = 0;
  let bodies: { readonly of: SceneDefinition; readonly byId: ReadonlyMap<string, Body> } | undefined;
  let earthFor: readonly unknown[] = [];

  function drawEarth(viewport: ViewportTransform, items: ReadonlyMap<string, Body>, item: Posed | undefined): void {
    const { pixelsPerMeter: scale, widthPixels: width, heightPixels: height } = viewport;
    const body = item === undefined ? undefined : items.get(item.entityId);
    let inputs: readonly unknown[] = [];

    if (item !== undefined && body?.shape.kind === "box") {
      const center = worldToScreen(item.positionMeters, viewport);
      const half = body.shape.widthMeters * scale / 2;
      const top = center.y - body.shape.heightMeters * scale / 2;
      const bottom = center.y + body.shape.heightMeters * scale / 2;
      const [left, right] = [Math.max(-24, center.x - half), Math.min(width + 24, center.x + half)];

      // From farther away the ground is only a line, with no earth to fill the canvas.
      if (bottom < height && left < right && 2 * half >= width) {
        const colors = groundColors(body, inksAt(scale).dark);
        inputs = [left, right, height - top, Math.max(left, Math.min(right, center.x + 240)), colors.soil, colors.layer];
        earth.position.set(0, top);
      }
    }

    earth.visible = inputs.length > 0;

    if (earth.visible && !sameValues(inputs, earthFor)) {
      earthFor = inputs;
      const [left, right, depth, fault, soil, layer] = inputs as number[];
      paintPieces(earth.clear(), earthPieces(left ?? 0, right ?? 0, depth ?? 0, fault ?? 0, { soil: soil ?? 0, layer: layer ?? 0 }));
    }
  }

  // The upper faces and casters of these objects, in screen pixels.
  function measure(viewport: ViewportTransform, byId: ReadonlyMap<string, Body>, posed: readonly Posed[], ballColours: ReadonlyMap<string, number>, faces: Face[], casters: Caster[]): void {
    const { pixelsPerMeter: scale, widthPixels: width, heightPixels: height } = viewport;
    const { dark } = inksAt(scale);

    for (const item of posed) {
      const body = byId.get(item.entityId);

      if (body === undefined) {
        continue;
      }

      const at = worldToScreen(item.positionMeters, viewport);
      const owner = body.id;
      const addFace = (x0: number, y0: number, x1: number, y1: number, inX: number, inY: number, color: number, fixed: boolean) => {
        if (Math.max(x0, x1) > 0 && Math.min(x0, x1) < width) {
          faces.push({ x0, y0, x1, y1, inX, inY, color, owner, fixed });
        }
      };
      const addCaster = (x0: number, x1: number, low: (x: number) => number, long: boolean) => {
        if (x1 > 0 && x0 < width) {
          casters.push({ x0, x1, low, owner, long });
        }
      };

      if (body.shape.kind === "circle") {
        const radius = drawnRadiusPixels(body.shape.radiusMeters, scale);
        addCaster(at.x - radius, at.x + radius, (x) => at.y + Math.sqrt(Math.max(0, radius * radius - (x - at.x) ** 2)), false);
      } else if (body.shape.kind === "box") {
        const [cosine, sine] = [Math.cos(item.angleRadians), -Math.sin(item.angleRadians)];
        const [halfWidth, halfHeight] = [body.shape.widthMeters * scale / 2, body.shape.heightMeters * scale / 2];
        const corner = (u: number, v: number) => ({ x: at.x + u * cosine - v * sine, y: at.y + u * sine + v * cosine });
        const corners = [corner(-halfWidth, -halfHeight), corner(halfWidth, -halfHeight), corner(halfWidth, halfHeight), corner(-halfWidth, halfHeight)];
        const isFixed = body.kind === "static";
        const xs = corners.map(({ x }) => x);

        if (Math.min(...corners.map(({ y }) => y)) > height) {
          continue;
        }

        if (!isQuay(body)) {
          addCaster(Math.min(...xs), Math.max(...xs), lowestOf(corners), isFixed);
        }

        // Fixed boxes catch on whichever long face looks up; a crate only while it lies flat.
        if (isFixed ? Math.abs(cosine) >= .2 : Math.abs(sine) < .02 || Math.abs(cosine) < .02) {
          let upward: readonly [Vector2, Vector2] | undefined;

          for (const [index, from] of corners.entries()) {
            const to = corners[(index + 1) % 4] ?? from;

            if ((!isFixed || index % 2 === 0) && Math.abs(to.x - from.x) > .5 && (upward === undefined || from.y + to.y < upward[0].y + upward[1].y)) {
              upward = [from, to];
            }
          }

          if (upward !== undefined) {
            const [from, to] = upward[0].x < upward[1].x ? upward : [upward[1], upward[0]];
            const depth = isQuay(body) ? groundTop(2 * halfHeight) : isFixed ? wallTop(2 * halfHeight) : Math.max(2, Math.min(6, Math.min(halfWidth, halfHeight) * .12));
            const length = Math.hypot(to.x - from.x, to.y - from.y);
            const tone = isQuay(body) ? undefined : bodyTone(body, ballColours.get(body.id) ?? 0);
            const color = tone === undefined ? groundColors(body, dark).top : isFixed ? wallLook(tone, dark).top : mix(tone.rim, tone.lit, .3);
            addFace(from.x, from.y, to.x, to.y, -(to.y - from.y) / length * depth, (to.x - from.x) / length * depth, color, isFixed && !isQuay(body));
          }
        }
      } else {
        const line = trackLinePixels(body.shape, item.angleRadians, scale).map(({ x, y }) => [at.x + x, at.y + y] as const);
        const below = spineSide(line);
        const size = railSize(trackLengthMeters(body.shape) * scale);
        const { top } = trackColors(body, dark);

        for (const [index, [x, y]] of line.entries()) {
          const next = line[index + 1];

          if (next === undefined || Math.abs(next[0] - x) < .5) {
            continue;
          }

          const [a, b] = x < next[0] ? [[x, y] as const, next] : [next, [x, y] as const];
          // The shadow lies on the rail where the rail is under the riding line; the spine hangs a little lower.
          addFace(a[0], a[1], b[0], b[1], 0, below * 4.3 * size, top, true);
          addCaster(a[0], b[0], (place) => a[1] + (b[1] - a[1]) * (place - a[0]) / (b[0] - a[0]) + 19 * size, true);
        }
      }
    }
  }

  // What stays where it is, and the shadows it throws on the rest of what stays, is worked out again only when it or the camera moves.
  let still: { readonly inputs: readonly unknown[]; readonly faces: readonly Face[]; readonly buckets: Face[][]; readonly quads: readonly Quad[] } | undefined;

  function update(viewport: ViewportTransform, scene: SceneDefinition, items: Iterable<Posed>, ballColours: ReadonlyMap<string, number>): void {
    if (bodies?.of !== scene) {
      bodies = { of: scene, byId: new Map(scene.bodies.map((body) => [body.id, body])) };
    }

    const { byId } = bodies;
    const planet = planetUnderfoot(scene, viewport);
    const weightless = !hasGravity(scene) && planet === undefined;
    const { pixelsPerMeter: scale, centerWorldMeters: center, widthPixels: width, heightPixels: height } = viewport;
    const fixed: Posed[] = [];
    const moving: Posed[] = [];
    const inputs: unknown[] = [scene, scale, center.x, center.y, width, height, weightless];
    let ground: Posed | undefined;

    for (const item of items) {
      const body = byId.get(item.entityId);

      if (body === undefined) {
        continue;
      }

      if (ground === undefined && isGroundPlane(body)) {
        ground = item;
      }

      if (weightless || !item.graphic.visible || !hasShadow(body)) {
        continue;
      }

      if (body.kind === "static") {
        fixed.push(item);
        inputs.push(item.positionMeters.x, item.positionMeters.y, item.angleRadians);
      } else {
        moving.push(item);
      }
    }

    drawEarth(viewport, byId, ground);

    if (still === undefined || !sameValues(inputs, still.inputs)) {
      const faces: Face[] = [];
      const casters: Caster[] = [];
      measure(viewport, byId, fixed, ballColours, faces, casters);

      if (planet !== undefined) {
        const { top, radius, body } = planet;
        const depth = (x: number) => top.y + (x - top.x) ** 2 / (radius + Math.sqrt(Math.max(0, radius ** 2 - (x - top.x) ** 2)));
        const color = groundOf(body).top;

        for (let x = 0; x < width; x += PLANET_FACE_PIXELS) {
          faces.push({ x0: x, y0: depth(x), x1: x + PLANET_FACE_PIXELS, y1: depth(x + PLANET_FACE_PIXELS), inX: 0, inY: 9, color, owner: body.id, fixed: false });
        }
      }

      const buckets = bucketed(faces, width);
      still = { inputs, faces, buckets, quads: cast(buckets, casters, width) };
    }

    const faces: Face[] = [];
    const casters: Caster[] = [];
    measure(viewport, byId, moving, ballColours, faces, casters);
    const buckets = faces.length === 0 ? still.buckets : bucketed(faces, width, still.buckets);
    // Where two shadows fall together the darker one shows.
    show([...still.quads, ...cast(buckets, casters, width)].sort((a, b) => a.tone - b.tone));
  }

  function bucketed(faces: readonly Face[], width: number, under?: readonly Face[][]): Face[][] {
    const buckets: Face[][] = Array.from({ length: Math.ceil(width / BUCKET) }, (_, index) => [...under?.[index] ?? []]);

    for (const face of faces) {
      const last = Math.min(buckets.length - 1, Math.floor(face.x1 / BUCKET));

      for (let index = Math.max(0, Math.floor(face.x0 / BUCKET)); index <= last; index++) {
        buckets[index]?.push(face);
      }
    }

    return buckets;
  }

  function cast(buckets: readonly Face[][], casters: readonly Caster[], width: number): Quad[] {
    const quads: Quad[] = [];

    for (const { x0, x1, low, owner, long } of casters) {
      const [from, to] = [Math.max(0, x0), Math.min(width, x1)];
      const count = Math.max(2, Math.min(long ? 64 : 16, Math.ceil((to - from) / 4)));
      const step = (to - from) / count;
      let run: Quad | undefined;

      for (let column = 0; column < count && step > .05; column++) {
        const x = from + (column + .5) * step;
        const under = low(x);
        let best: Face | undefined;
        let top = Infinity;

        for (const face of buckets[Math.floor(x / BUCKET)] ?? []) {
          if (x < face.x0 || x > face.x1 || face.owner === owner || (long && face.fixed)) {
            continue;
          }

          const y = face.y0 + (face.y1 - face.y0) * (x - face.x0) / (face.x1 - face.x0);

          if (y >= under - 3 && y < top) {
            top = y;
            best = face;
          }
        }

        const gap = Math.max(0, top - under);
        // A long fixed thing only shades what is right below it.
        const tone = best === undefined ? 0 : Math.round(40 * (long ? .14 * Math.max(0, 1 - gap / 60) : strength(gap))) / 40;

        if (run !== undefined && run.face === best && run.tone === tone) {
          run.to = x + step / 2;
        } else {
          const left = x - step / 2;
          // Where two faces meet between columns, the shadow goes on without a gap.
          const isJoined = run !== undefined && best !== undefined && Math.abs(run.to - left) < .01 && Math.abs(run.face.x1 - best.x0) < .1;

          if (isJoined && run !== undefined) {
            run.to = run.face.x1;
          }

          run = best === undefined || tone === 0 ? undefined : { face: best, from: isJoined ? best.x0 : Math.max(best.x0, left), to: x + step / 2, tone };

          if (run !== undefined) {
            quads.push(run);
          }
        }
      }
    }

    return quads;
  }

  // Sprites are only moved and tinted. Unused ones shrink to nothing, so the layer's list never changes.
  function show(quads: readonly Quad[]): void {
    for (const [index, { face, from, to, tone }] of quads.entries()) {
      let sprite = pool[index];

      if (sprite === undefined) {
        sprite = new Sprite(Texture.WHITE);
        pool.push(sprite);
        shadows.addChild(sprite);
      }

      const slope = (face.y1 - face.y0) / (face.x1 - face.x0);
      const length = Math.min(to, face.x1) - from;
      const y = face.y0 + slope * (from - face.x0);

      if (slope === 0 && face.inX === 0 && face.inY > 0) {
        sprite.position.set(from, y);
        sprite.scale.set(length / Texture.WHITE.width, face.inY / Texture.WHITE.height);
        sprite.skew.set(0, 0);
        sprite.rotation = 0;
      } else {
        matrix.set(length / Texture.WHITE.width, length * slope / Texture.WHITE.width, face.inX / Texture.WHITE.height, face.inY / Texture.WHITE.height, from, y);
        sprite.setFromMatrix(matrix);
      }

      sprite.tint = mix(face.color, 0x1a1020, tone);
    }

    for (let index = quads.length; index < used; index++) {
      pool[index]?.scale.set(0);
    }

    used = quads.length;
  }

  function destroy(): void {
    earth.destroy();
    shadows.destroy({ children: true });
  }

  return { earth, shadows, update, destroy };
}
