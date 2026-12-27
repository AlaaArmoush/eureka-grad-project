// Shows the joints on the canvas. A rope is one baked texture on a bent mesh, a spring a mesh of fixed triangles,
// and a rod, pin or ring a drawing that is moved and turned, so hardly anything is redrawn while bodies swing.
import type { Vector2 } from "@eureka/contracts";
import { Container, Graphics, GraphicsContext, Mesh, MeshGeometry, MeshRope, Point, Rectangle, RopeGeometry, Sprite, Texture, type Renderer } from "pixi.js";
import { clipLine, LONG_LINE_PIXELS, type ViewportTransform } from "./coordinates.js";
import { axlePieces, coilStrands, eyePieces, knotPieces, pinPieces, ropeColours, ropeTilePieces, rodPieces, selectionPieces, springColours } from "./art/joints.js";
import type { Point as Place, Shape } from "./art/geometry.js";
import type { Inks } from "./art/palette.js";
import { clearDrawing } from "./sketchbook.js";
import { line, paintPieces, type Piece } from "./art/pieces.js";

export interface Eye {
  readonly at: Vector2;
  readonly radius: number;
}

// `ring` is how bold the line round a selected one is, 0 for none.
export type JointShape = { readonly ring: number } & (
  | { readonly kind: "rope"; readonly path: readonly Vector2[]; readonly width: number; readonly eyes: readonly Eye[] }
  | { readonly kind: "spring"; readonly path: readonly Vector2[]; readonly half: number; readonly turns: number; readonly eyes: readonly Eye[] }
  | { readonly kind: "rod"; readonly path: readonly Vector2[]; readonly width: number; readonly eyes: readonly Eye[] }
  // `centre` is the body's, joined to the pivot by a thin arm when it is elsewhere. A pulley turns on a bolt.
  | { readonly kind: "pin"; readonly pivot: Vector2; readonly centre: Vector2 | null; readonly axleRadius: number | null; readonly size: number }
);

// Points of a strand, then of the fan that rounds each of its ends.
const ALONG = 11;
const CAP = 7;
const STRAND_VERTICES = 2 * ALONG + 2 * (CAP + 1);
const HEAD: Place = [16, -29.3];

const places = (path: readonly Vector2[]): Place[] => path.map(({ x, y }) => [x, y]);

function strandIndices(count: number): Uint32Array {
  const indices: number[] = [];

  for (let strand = 0; strand < count; strand++) {
    const first = strand * STRAND_VERTICES;

    for (let index = 0; index < ALONG - 1; index++) {
      const at = first + 2 * index;
      indices.push(at, at + 1, at + 2, at + 2, at + 1, at + 3);
    }

    for (const centre of [first + 2 * ALONG, first + 2 * ALONG + CAP + 1]) {
      for (let index = 1; index < CAP; index++) {
        indices.push(centre, centre + index, centre + index + 1);
      }
    }
  }

  return new Uint32Array(indices);
}

// The half turn of a cap, from one side of a ribbon round its end to the other.
const FAN = Array.from({ length: CAP }, (_, step): Place => [Math.cos(step * Math.PI / (CAP - 1)), Math.sin(step * Math.PI / (CAP - 1))]);

// Writes round-ended ribbons along the strands, each with its own half width. It runs every frame for a swinging spring, so it allocates nothing.
function writeStrands(positions: Float32Array, strands: readonly Shape[], halfOf: (strand: number) => number): void {
  let next = 0;

  for (let place = 0; place < strands.length; place++) {
    const strand = strands[place] ?? [];
    const half = halfOf(place);
    const count = strand.length;
    // A lead has only its two ends, so the points between are spaced along it.
    const spaced = count === 2;
    const x = (index: number) => spaced ? (strand[0]?.[0] ?? 0) + ((strand[1]?.[0] ?? 0) - (strand[0]?.[0] ?? 0)) * index / (ALONG - 1) : strand[index]?.[0] ?? 0;
    const y = (index: number) => spaced ? (strand[0]?.[1] ?? 0) + ((strand[1]?.[1] ?? 0) - (strand[0]?.[1] ?? 0)) * index / (ALONG - 1) : strand[index]?.[1] ?? 0;
    const cap = next + 4 * ALONG;

    for (let index = 0; index < ALONG; index++) {
      const [before, after] = [Math.max(0, index - 1), Math.min(ALONG - 1, index + 1)];
      const [alongX, alongY] = [x(after) - x(before), y(after) - y(before)];
      const scale = half / (Math.sqrt(alongX * alongX + alongY * alongY) || 1);
      const [px, py, sideX, sideY] = [x(index), y(index), -alongY * scale, alongX * scale];
      positions[next++] = px + sideX;
      positions[next++] = py + sideY;
      positions[next++] = px - sideX;
      positions[next++] = py - sideY;

      // A fan at each end: from its side, through the point beyond the end, to the other side.
      if (index === 0 || index === ALONG - 1) {
        const way = index === 0 ? 1 : -1;
        let at = cap + (index === 0 ? 0 : 2 * (CAP + 1));
        positions[at++] = px;
        positions[at++] = py;

        for (const [cosine, sine] of FAN) {
          positions[at++] = px + way * (sideX * cosine - sideY * sine);
          positions[at++] = py + way * (sideX * sine + sideY * cosine);
        }
      }
    }

    next += 4 * (CAP + 1);
  }
}

function strandMesh(count: number): { readonly mesh: Mesh; readonly positions: Float32Array } {
  const positions = new Float32Array(count * STRAND_VERTICES * 2);
  const geometry = new MeshGeometry({ positions, uvs: new Float32Array(positions.length), indices: strandIndices(count) });
  return { mesh: new Mesh({ geometry, texture: Texture.WHITE }), positions: geometry.positions };
}

export function createJointLayer(renderer: () => Renderer) {
  const layer = new Container({ label: "joints", eventMode: "none" });
  const contexts = new Map<string, GraphicsContext>();
  const textures = new Map<string, Texture>();

  // Equal pins, bolts and rings share one drawing.
  function shared(key: string, pieces: () => readonly Piece[]): GraphicsContext {
    let context = contexts.get(key);

    if (context === undefined) {
      context = new GraphicsContext();
      paintPieces(context, pieces());
      contexts.set(key, context);
    }

    return context;
  }

  function baked(key: string, frame: Rectangle, pieces: () => readonly Piece[]): Texture {
    let texture = textures.get(key);

    if (texture === undefined) {
      const target = new Graphics();
      paintPieces(target, pieces());
      texture = renderer().textureGenerator.generateTexture({ target, frame, resolution: renderer().resolution, antialias: true });
      target.destroy(true);
      // Set before the first use: a rope repeats its tile.
      texture.source.style.addressMode = "repeat";
      texture.source.style.update();
      textures.set(key, texture);
    }

    return texture;
  }

  function createView() {
    const root = new Container();
    const selection = new Graphics();
    // Lines too long for a mesh, and the pin's arm.
    const plain = new Graphics();
    const body = new Container();
    const ends = new Container();
    root.addChild(selection, plain, body, ends);
    let rope: { readonly mesh: MeshRope; readonly knots: readonly [Sprite, Sprite]; points: Point[] } | undefined;
    let spring: { readonly behind: ReturnType<typeof strandMesh>; readonly front: ReturnType<typeof strandMesh>; readonly turns: number; made: string } | undefined;
    let rod: { readonly graphic: Graphics; made: string } | undefined;
    let dots: Graphics[] = [];

    // A drawing shared by equal things, kept at place `index` among the ends.
    function mark(index: number, key: string, pieces: () => readonly Piece[], at: Vector2, size = 1): void {
      let dotted = dots[index];

      if (dotted === undefined) {
        dotted = new Graphics(shared(key, pieces));
        dots[index] = dotted;
        ends.addChild(dotted);
      } else {
        dotted.context = shared(key, pieces);
      }

      dotted.position.copyFrom(at);
      dotted.scale.set(size);
      dotted.visible = true;
    }

    function showRope(path: readonly Vector2[], width: number, inks: Inks): void {
      const thick = width * 1.25;
      const size = Math.round(thick * 2.24);
      const key = `${thick} ${inks.dark}`;
      const tile = baked(`rope ${key}`, new Rectangle(0, 0, size, size), () => ropeTilePieces(thick, size, inks));
      const knot = baked(`knot ${key}`, new Rectangle(-2 * thick, -2 * thick, 5 * thick, 4.5 * thick), () => knotPieces(thick, inks));

      if (rope === undefined) {
        const points = path.map(({ x, y }) => new Point(x, y));
        // One repeat is as long as the tile is high, so the strands keep their size and start at end A.
        const mesh = new MeshRope({ texture: tile, points, textureScale: 1 });
        mesh.autoUpdate = false;
        rope = { mesh, points, knots: [new Sprite(), new Sprite()] };
        body.addChild(mesh, ...rope.knots);
      } else if (rope.points.length !== path.length) {
        rope.points = path.map(({ x, y }) => new Point(x, y));
        (rope.mesh.geometry as RopeGeometry).points = rope.points;
      } else {
        path.forEach(({ x, y }, index) => rope?.points[index]?.set(x, y));
      }

      rope.mesh.texture = tile;
      (rope.mesh.geometry as RopeGeometry).update();

      for (const [index, sprite] of rope.knots.entries()) {
        const [end, next] = index === 0 ? [path[0], path[1]] : [path.at(-1), path.at(-2)];

        if (end !== undefined && next !== undefined) {
          sprite.texture = knot;
          sprite.anchor.set(.4, 4 / 9);
          sprite.position.copyFrom(end);
          sprite.rotation = Math.atan2(next.y - end.y, next.x - end.x);
        }
      }
    }

    function showSpring(a: Vector2, b: Vector2, half: number, turns: number, inks: Inks): void {
      if (spring !== undefined && spring.turns !== turns) {
        for (const { mesh } of [spring.behind, spring.front]) {
          const { geometry } = mesh;
          mesh.destroy();
          geometry.destroy(true);
        }

        spring = undefined;
      }

      if (spring === undefined) {
        // The two straight leads are the first strands behind.
        spring = { behind: strandMesh(turns + 2), front: strandMesh(turns + 1), turns, made: "" };
        body.addChild(spring.behind.mesh, spring.front.mesh);
      }

      const length = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
      const made = `${length.toFixed(1)} ${half} ${inks.dark}`;
      body.position.copyFrom(a);
      body.rotation = Math.atan2(b.y - a.y, b.x - a.x);

      if (spring.made === made) {
        return;
      }

      spring.made = made;
      const { wire, leads, behind, front } = coilStrands(length, half, turns);
      const colours = springColours(inks);

      for (const [part, strands, halfOf, colour] of [
        [spring.behind, [...leads, ...behind], (place: number) => place < leads.length ? wire / 2 : wire * .425, colours.behind],
        [spring.front, front, () => wire / 2, colours.front],
      ] as const) {
        part.mesh.tint = colour;
        writeStrands(part.positions, strands, halfOf);
        part.mesh.geometry.getBuffer("aPosition").update();
      }
    }

    function showRod(a: Vector2, b: Vector2, width: number, inks: Inks): void {
      if (rod === undefined) {
        rod = { graphic: new Graphics(), made: "" };
        body.addChild(rod.graphic);
      }

      const length = Math.hypot(b.x - a.x, b.y - a.y);
      const made = `${length.toFixed(1)} ${width} ${inks.dark}`;
      body.position.copyFrom(a);
      body.rotation = Math.atan2(b.y - a.y, b.x - a.x);
      // The bright half stays on top, whichever way the bar leans.
      body.scale.y = b.x < a.x ? -1 : 1;

      if (rod.made !== made) {
        rod.made = made;
        rod.graphic.clear();
        paintPieces(rod.graphic, rodPieces(length, width, inks));
      }
    }

    function show(shape: JointShape | null, inks: Inks, viewport: ViewportTransform): void {
      root.visible = shape !== null;

      if (shape === null) {
        return;
      }

      clearDrawing(selection);
      clearDrawing(plain);
      dots.forEach((dotted) => dotted.visible = false);
      body.visible = true;

      if (shape.kind === "pin") {
        const { pivot, centre, axleRadius, size, ring } = shape;

        if (centre !== null) {
          paintPieces(plain, clipLine([pivot, centre], viewport).map((way) => line(places(way), inks.ink, 1.5, { alpha: .6 })));
        }

        const head: Place = axleRadius === null ? [pivot.x + HEAD[0] * size, pivot.y + HEAD[1] * size] : [pivot.x + .1, pivot.y];

        if (ring > 0) {
          paintPieces(selection, selectionPieces([[pivot.x, pivot.y], head], axleRadius === null ? 15 * size : axleRadius + 8 * ring, ring, inks));
        }

        if (axleRadius === null) {
          mark(0, `pin ${inks.halo}`, () => pinPieces(inks), pivot, size);
        } else {
          mark(0, `axle ${axleRadius.toFixed(1)} ${inks.ink}`, () => axlePieces(axleRadius, inks), pivot);
        }

        return;
      }

      const ways = clipLine(shape.path, viewport);

      if (shape.ring > 0) {
        const { ring } = shape;
        const radius = (shape.kind === "spring" ? shape.half : shape.width / 2) + (shape.kind === "rope" ? 10 : 12) * ring;
        ways.forEach((way) => paintPieces(selection, selectionPieces(places(way), radius, ring, inks)));
      }

      shape.eyes.forEach(({ at, radius }, index) => mark(index, `eye ${radius} ${inks.ink}`, () => eyePieces(0, 0, radius, inks), at));
      const [a, b] = [shape.path[0], shape.path.at(-1)];
      const xs = shape.path.map(({ x }) => x);
      const ys = shape.path.map(({ y }) => y);
      // A line far longer than the canvas is drawn plain and clipped.
      const huge = Math.max(...xs) - Math.min(...xs) > LONG_LINE_PIXELS || Math.max(...ys) - Math.min(...ys) > LONG_LINE_PIXELS;
      body.visible = !huge;

      if (a === undefined || b === undefined) {
        return;
      }

      if (huge) {
        const { edge, mid } = ropeColours(inks);
        const [outer, inner, width] = shape.kind === "rope" ? [edge, mid, shape.width * 1.25] : shape.kind === "rod" ? [0x4d5470, 0x97a1b5, shape.width] : [springColours(inks).behind, springColours(inks).front, 4];
        paintPieces(plain, ways.flatMap((way) => [line(places(way), outer, width), line(places(way), inner, width * .6)]));
      } else if (shape.kind === "rope") {
        showRope(shape.path, shape.width, inks);
      } else if (shape.kind === "spring") {
        showSpring(a, b, shape.half, shape.turns, inks);
      } else {
        showRod(a, b, shape.width, inks);
      }
    }

    // The shared drawings outlive the view; a mesh's geometry does not.
    function destroy(): void {
      const geometries = [rope?.mesh, spring?.behind.mesh, spring?.front.mesh].flatMap((mesh) => mesh === undefined ? [] : [mesh.geometry]);
      // Without options a Graphics frees its own context and leaves a shared one.
      [selection, plain, ...dots, rod?.graphic].forEach((graphic) => graphic?.destroy());
      root.destroy({ children: true });
      geometries.forEach((geometry) => geometry.destroy(true));
      dots = [];
    }

    return { root, show, destroy };
  }

  return {
    layer,
    createView,
    destroy(): void {
      contexts.forEach((context) => context.destroy());
      textures.forEach((texture) => texture.destroy(true));
      contexts.clear();
      textures.clear();
    },
  };
}

export type JointView = ReturnType<ReturnType<typeof createJointLayer>["createView"]>;
