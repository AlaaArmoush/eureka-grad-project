// Draws the bodies' trails. A trail mostly grows by one point per tick, so instead of drawing it all again each frame, this keeps
// every body's line on the GPU and adds only the new piece. The line is cut into chunks of fixed size: new joins go to the newest
// chunk, erasing blanks the oldest one, and the two rounded ends are written again behind the newest join. Pixi's own line builder
// makes the triangles, so the result is the same as one stroke through all the points; their order does not matter in one colour.
// Each trail is two such lines, a halo and its colour, and one dot for every equal piece of time, all dots drawn as particles.
import { Buffer, BufferUsage, buildLine, Container, Geometry, Mesh, Particle, ParticleContainer, Texture } from "pixi.js";
import type { Vector2 } from "@eureka/contracts";

const CHUNK_VERTICES = 2048;
// Pixi's line builder skips triangles thinner than this.
const MINIMUM_TRIANGLE = 1e-4 * 1e-4;
// A pair of vertices, one on each side of the line, as four numbers.
const PAIR = 4;
// Dots are this far apart at a flight's top speed, and one that would touch the last is left out.
const DOT_SPACING_PIXELS = 40;
// Closer than this a dot would lie on the last one. Slow ones may touch: the time between dots is always the same.
const DOT_CLEAR_PIXELS = 1.5;
const DOT_RADIUS_PIXELS = 3.3;
const DOT_HALO_PIXELS = 4.6;
const DOT_TEXTURE_PIXELS = 32;

export interface TrailPoint {
  readonly tick: number;
  readonly positionMeters: Vector2;
}

// The line through points[from] up to, not including, points[to]. Fewer than two points draw nothing.
export interface Trail {
  readonly id: string;
  readonly points: readonly TrailPoint[];
  readonly from: number;
  readonly to: number;
  readonly color: number;
  readonly halo: number;
  readonly alpha: number;
  // How large its dots are: 1 beside a body drawn large.
  readonly dots: number;
}

// The coordinates a trail is built in, whose size suits the view: the line builder and the GPU's numbers have fixed tolerances.
export interface TrailPen {
  readonly unitMeters: number;
  readonly zeroMeters: Vector2;
  // The widths of the line and of its halo in that unit.
  readonly width: number;
  readonly haloWidth: number;
  readonly pixelsPerUnit: number;
}

export interface TrailLayer {
  readonly graphic: Container;
  // Draws exactly these trails, the first at the bottom.
  draw(trails: readonly Trail[], pen: TrailPen): void;
  // Frees the GPU buffers; call before the graphic is destroyed.
  destroy(): void;
}

// Where one join's triangles start among the chunk's indices; those of the segment leading to it come just before.
interface TrailJoin {
  readonly tick: number;
  readonly joinStart: number;
}

interface TrailChunk {
  readonly mesh: Mesh<Geometry>;
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly positionBuffer: Buffer;
  readonly indexBuffer: Buffer;
  joins: TrailJoin[];
  // Erased from the oldest on: this many joins, and every index before the second number.
  erasedJoins: number;
  erasedIndices: number;
  // What the joins fill; the two ends come after that, in the newest chunk only.
  vertexCount: number;
  indexCount: number;
  // What the GPU does not have yet: every vertex from the first number on, and the indices between the other two.
  changedVertex: number;
  changedIndexStart: number;
  changedIndexEnd: number;
}

interface TrailLine {
  readonly root: Container;
  draw(trail: Trail, pen: TrailPen): void;
  clear(): void;
  destroy(): void;
}

// The dots of one trail. Its interval only shrinks as the flight gets faster, so dots are added and never move.
interface TrailDots {
  particles: Particle[];
  // Draws the dots up to the trail's end; true when they are not the ones drawn last.
  draw(trail: Trail, pen: TrailPen): boolean;
  clear(): boolean;
}

interface TrailDot {
  readonly tick: number;
  readonly x: number;
  readonly y: number;
  readonly parts: readonly [Particle, Particle];
}

// The index of the first point later than the tick; the points are in tick order.
export function firstPointAfter(points: readonly TrailPoint[], tick: number): number {
  let low = 0;
  let high = points.length;

  while (low < high) {
    const middle = (low + high) >> 1;

    if ((points[middle]?.tick ?? Infinity) > tick) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }

  return low;
}

// Pixi's strip of triangles along a line, as x, y, x, y: a pair of vertices at each end, with any round caps outside them.
function lineVertices(line: number[], width: number, cap: "round" | "butt"): number[] {
  const vertices: number[] = [];
  buildLine(line, { width, alignment: 0.5, cap, join: "round", miterLimit: 10 }, false, false, vertices, []);
  return vertices;
}

// The join at one point, between the plain pairs of its two neighbours.
function joinVertices(points: readonly TrailPoint[], index: number, pen: TrailPen): number[] {
  const before = pointAt(points, index - 1, pen);
  const middle = pointAt(points, index, pen);
  const after = pointAt(points, index + 1, pen);
  return lineVertices([before.x, before.y, middle.x, middle.y, after.x, after.y], pen.width, "butt");
}

// The segment that starts at one point, with both ends round.
function segmentVertices(points: readonly TrailPoint[], index: number, pen: TrailPen): number[] {
  const start = pointAt(points, index, pen);
  const end = pointAt(points, index + 1, pen);
  return lineVertices([start.x, start.y, end.x, end.y], pen.width, "round");
}

function pointAt(points: readonly TrailPoint[], index: number, { unitMeters, zeroMeters }: TrailPen): Vector2 {
  const { x, y } = (points[index] as TrailPoint).positionMeters;
  return { x: (x - zeroMeters.x) / unitMeters, y: (y - zeroMeters.y) / unitMeters };
}

// Where the start pair of a segment begins: its cap goes once round from the pair's first vertex, which is the cap's second.
function startPairOffset(vertices: readonly number[]): number {
  let offset = PAIR;

  while (offset < vertices.length && (vertices[offset] !== vertices[2] || vertices[offset + 1] !== vertices[3])) {
    offset += 2;
  }

  return offset;
}

function replacePair(vertices: number[], offset: number, source: readonly number[], sourceOffset: number): void {
  for (let index = 0; index < PAIR; index += 1) {
    vertices[offset + index] = source[sourceOffset + index] as number;
  }
}

function createChunk(color: number, uvBuffer: Buffer): TrailChunk {
  const positions = new Float32Array(2 * CHUNK_VERTICES);
  const indices = new Uint32Array(3 * CHUNK_VERTICES);
  const positionBuffer = new Buffer({ data: positions, usage: BufferUsage.VERTEX | BufferUsage.COPY_DST });
  const indexBuffer = new Buffer({ data: indices, usage: BufferUsage.INDEX | BufferUsage.COPY_DST });
  const geometry = new Geometry({ attributes: { aPosition: { buffer: positionBuffer, format: "float32x2" }, aUV: { buffer: uvBuffer, format: "float32x2" } }, indexBuffer });
  const mesh = new Mesh({ geometry, texture: Texture.WHITE, tint: color, eventMode: "none" });
  return { mesh, positions, indices, positionBuffer, indexBuffer, joins: [], erasedJoins: 0, erasedIndices: 0, vertexCount: 0, indexCount: 0, changedVertex: 0, changedIndexStart: Infinity, changedIndexEnd: 0 };
}

// Adds the vertices from start to end. They join on to the pair before start, if there is one; the chunk must already end with it.
function addStrip(chunk: TrailChunk, vertices: readonly number[], start: number, end: number): void {
  const { positions, indices } = chunk;
  const stripStart = Math.max(0, start - PAIR);
  const indexStart = chunk.indexCount;
  let vertex = chunk.vertexCount - (start - stripStart) / 2;
  chunk.changedVertex = Math.min(chunk.changedVertex, chunk.vertexCount);

  for (let offset = start; offset < end; offset += 2) {
    positions[2 * chunk.vertexCount] = vertices[offset] as number;
    positions[2 * chunk.vertexCount + 1] = vertices[offset + 1] as number;
    chunk.vertexCount += 1;
  }

  for (let offset = stripStart; offset + 6 <= end; offset += 2) {
    const y0 = vertices[offset + 1] as number;
    const y1 = vertices[offset + 3] as number;
    const y2 = vertices[offset + 5] as number;
    const area = (vertices[offset] as number) * (y1 - y2) + (vertices[offset + 2] as number) * (y2 - y0) + (vertices[offset + 4] as number) * (y0 - y1);

    if (Math.abs(area) >= MINIMUM_TRIANGLE) {
      indices[chunk.indexCount] = vertex;
      indices[chunk.indexCount + 1] = vertex + 1;
      indices[chunk.indexCount + 2] = vertex + 2;
      chunk.indexCount += 3;
    }

    vertex += 1;
  }

  markIndices(chunk, indexStart, chunk.indexCount);
}

function markIndices(chunk: TrailChunk, start: number, end: number): void {
  chunk.changedIndexStart = Math.min(chunk.changedIndexStart, start);
  chunk.changedIndexEnd = Math.max(chunk.changedIndexEnd, end);
}

// Blank every join before the line's first one, and the segment leading to that one, which is drawn with the start.
function eraseBefore(chunk: TrailChunk, tick: number): void {
  while ((chunk.joins[chunk.erasedJoins]?.tick ?? Infinity) < tick) {
    chunk.erasedJoins += 1;
  }

  const kept = chunk.joins[chunk.erasedJoins];
  const end = kept?.joinStart ?? chunk.indexCount;

  if (end > chunk.erasedIndices) {
    chunk.indices.fill(0, chunk.erasedIndices, end);
    markIndices(chunk, chunk.erasedIndices, end);
    chunk.erasedIndices = end;
  }
}

// Send what changed and draw what the chunk holds now.
function uploadChunk(chunk: TrailChunk): void {
  if (chunk.changedVertex < chunk.vertexCount) {
    chunk.positionBuffer.update(8 * (chunk.vertexCount - chunk.changedVertex), 8 * chunk.changedVertex);
  }

  if (chunk.changedIndexStart < chunk.changedIndexEnd) {
    chunk.indexBuffer.update(4 * (chunk.changedIndexEnd - chunk.changedIndexStart), 4 * chunk.changedIndexStart);
  }

  chunk.mesh.geometry.indexCount = chunk.indexCount;
  chunk.changedVertex = chunk.vertexCount;
  chunk.changedIndexStart = Infinity;
  chunk.changedIndexEnd = 0;
}

// One body's line.
function createTrailLine(uvBuffer: Buffer): TrailLine {
  const root = new Container({ eventMode: "none" });
  const chunks: TrailChunk[] = [];
  const spareChunks: TrailChunk[] = [];
  let drawnColor = 0;
  let drawnPen: TrailPen = { unitMeters: 1, zeroMeters: { x: 0, y: 0 }, width: 0, haloWidth: 0, pixelsPerUnit: 1 };
  // Room each chunk keeps for the two ends, which are rounder the wider the line is in the pen's unit.
  let endVertices = 0;
  let drawnStart: TrailPoint | undefined;
  let drawnEnd: TrailPoint | undefined;
  // The newest join's last two vertices, not yet rounded to the GPU's precision.
  const endPair: number[] = [0, 0, 0, 0];

  function startChunk(): TrailChunk {
    let chunk = spareChunks.pop();

    if (chunk === undefined) {
      chunk = createChunk(drawnColor, uvBuffer);
      root.addChild(chunk.mesh);
    }

    Object.assign(chunk, { joins: [], erasedJoins: 0, erasedIndices: 0, vertexCount: 0, indexCount: 0, changedVertex: 0, changedIndexStart: Infinity, changedIndexEnd: 0 });
    chunk.mesh.visible = true;
    chunks.push(chunk);
    addStrip(chunk, endPair, 0, PAIR);
    return chunk;
  }

  function releaseOldestChunk(): void {
    const chunk = chunks.shift();

    if (chunk !== undefined) {
      chunk.mesh.visible = false;
      spareChunks.push(chunk);
    }
  }

  function clear(): void {
    while (chunks.length > 0) {
      releaseOldestChunk();
    }

    drawnEnd = undefined;
  }

  function addJoin(points: readonly TrailPoint[], index: number): void {
    const vertices = joinVertices(points, index, drawnPen);
    const joinEnd = vertices.length - PAIR;
    const newest = chunks.at(-1);
    const chunk = newest === undefined || newest.vertexCount + vertices.length / 2 + endVertices > CHUNK_VERTICES ? startChunk() : newest;
    replacePair(vertices, 0, endPair, 0);
    addStrip(chunk, vertices, PAIR, 2 * PAIR);
    chunk.joins.push({ tick: (points[index] as TrailPoint).tick, joinStart: chunk.indexCount });
    addStrip(chunk, vertices, 2 * PAIR, joinEnd);
    replacePair(endPair, 0, vertices, joinEnd - PAIR);
  }

  // Both ends change every tick, so they are written over the last ones, behind the newest join.
  function addEnds(chunk: TrailChunk, points: readonly TrailPoint[], from: number, to: number): void {
    const start = segmentVertices(points, from, drawnPen);

    if (to - from === 2) {
      addStrip(chunk, start, 0, start.length);
      return;
    }

    const end = segmentVertices(points, to - 2, drawnPen);
    const endOffset = startPairOffset(end);
    replacePair(end, endOffset, endPair, 0);
    addStrip(chunk, end, endOffset + PAIR, end.length);
    // The first segment runs into the first join, so it ends with that join's first pair.
    const secondPair = startPairOffset(start) + PAIR;
    replacePair(start, secondPair, joinVertices(points, from + 1, drawnPen), PAIR);
    addStrip(chunk, start, 0, secondPair + PAIR);
  }

  function draw({ points, from, to, color, alpha }: Trail, pen: TrailPen): void {
    root.alpha = alpha;
    const start = points[from];
    const end = points[to - 1];

    if (start === undefined || end === undefined || to - from < 2) {
      clear();
      return;
    }

    if (color !== drawnColor) {
      drawnColor = color;
      [...chunks, ...spareChunks].forEach((chunk) => { chunk.mesh.tint = color; });
    }

    // The line drawn last can go on only if its end is still a point of this one and nothing older has to come back.
    const endIndex = drawnEnd === undefined ? -1 : firstPointAfter(points, drawnEnd.tick) - 1;
    const goesOn = drawnEnd !== undefined && points[endIndex] === drawnEnd && endIndex > from && endIndex < to && start.tick >= (drawnStart?.tick ?? Infinity) && pen.width === drawnPen.width && pen.unitMeters === drawnPen.unitMeters && pen.zeroMeters.x === drawnPen.zeroMeters.x && pen.zeroMeters.y === drawnPen.zeroMeters.y;

    if (goesOn && start === drawnStart && end === drawnEnd) {
      return;
    }

    if (!goesOn) {
      clear();
      drawnPen = pen;
      const first = segmentVertices(points, from, pen);
      // A segment with both ends, and the pairs that join them to the line.
      endVertices = first.length / 2 + 2 * PAIR;
      replacePair(endPair, 0, first, startPairOffset(first));
    }

    drawnStart = start;
    drawnEnd = end;

    for (let index = goesOn ? endIndex : from + 1; index < to - 1; index += 1) {
      addJoin(points, index);
    }

    const firstJoinTick = points[from + 1]?.tick ?? 0;

    while (chunks.length > 1 && (chunks[0]?.joins.at(-1)?.tick ?? 0) < firstJoinTick) {
      releaseOldestChunk();
    }

    const newest = chunks.at(-1) ?? startChunk();
    eraseBefore(chunks[0] ?? newest, firstJoinTick);
    const { vertexCount, indexCount } = newest;
    addEnds(newest, points, from, to);
    chunks.forEach(uploadChunk);
    Object.assign(newest, { vertexCount, indexCount, changedVertex: vertexCount });
  }

  function destroy(): void {
    for (const { mesh, positionBuffer, indexBuffer } of [...chunks, ...spareChunks]) {
      const { geometry } = mesh;
      mesh.destroy();
      geometry.destroy();
      positionBuffer.destroy();
      indexBuffer.destroy();
    }

    root.destroy();
  }

  // An empty chunk, so the GPU has the shader and the first buffers before a run needs them.
  startChunk();

  return { root, draw, clear, destroy };
}

function createTrailDots(texture: Texture): TrailDots {
  let dots: TrailDot[] = [];
  let points: readonly TrailPoint[] | undefined;
  let anchorTick = 0;
  // In the pen's unit for each tick, over all that is recorded up to the scanned tick.
  let topSpeed = 0;
  let scannedTick = -Infinity;
  let unit = 0;
  // What the dots drawn now were made with.
  let madeFor = "";
  // The next tick to try a dot at.
  let nextTick = 0;

  const state: TrailDots = { particles: [], draw, clear };

  function clear(): boolean {
    const had = dots.length > 0;
    dots = [];
    state.particles = [];
    madeFor = "";
    return had;
  }

  function scan(trail: Trail, { unitMeters }: TrailPen): void {
    if (trail.points !== points || unit !== unitMeters) {
      points = trail.points;
      unit = unitMeters;
      anchorTick = points[0]?.tick ?? 0;
      topSpeed = 0;
      scannedTick = -Infinity;
    }

    for (let index = Math.max(1, firstPointAfter(points, scannedTick)); index < points.length; index += 1) {
      const [before, point] = [points[index - 1] as TrailPoint, points[index] as TrailPoint];
      const away = Math.hypot(point.positionMeters.x - before.positionMeters.x, point.positionMeters.y - before.positionMeters.y) / unitMeters;
      topSpeed = Math.max(topSpeed, away / Math.max(1, point.tick - before.tick));
      scannedTick = point.tick;
    }
  }

  function draw(trail: Trail, pen: TrailPen): boolean {
    scan(trail, pen);
    const { from, to, color, halo, alpha, dots: dotSize } = trail;
    const first = trail.points[from];
    const last = trail.points[to - 1];

    // A dot no wider than the line is none.
    if (first === undefined || last === undefined || topSpeed === 0 || dotSize * DOT_RADIUS_PIXELS <= 1) {
      return clear();
    }

    const interval = 2 ** Math.max(0, Math.ceil(Math.log2(DOT_SPACING_PIXELS / (topSpeed * pen.pixelsPerUnit))));
    const key = `${interval} ${pen.pixelsPerUnit} ${pen.zeroMeters.x} ${pen.zeroMeters.y} ${color} ${halo} ${alpha} ${dotSize} ${anchorTick}`;
    let changed = false;

    // A seek backwards, or a tail that has to come back, starts again.
    if (key !== madeFor || (dots[0]?.tick ?? Infinity) > first.tick + interval) {
      changed = clear();
      madeFor = key;
      nextTick = anchorTick + Math.ceil((first.tick - anchorTick) / interval) * interval;
    }

    while ((dots[0]?.tick ?? Infinity) < first.tick) {
      dots.shift();
      changed = true;
    }

    while ((dots.at(-1)?.tick ?? -Infinity) > last.tick) {
      dots.pop();
      changed = true;
    }

    nextTick = Math.min(nextTick, anchorTick + (Math.floor((last.tick - anchorTick) / interval) + 1) * interval);

    for (let index = firstPointAfter(trail.points, nextTick - 1); nextTick <= last.tick; nextTick += interval) {
      while ((trail.points[index]?.tick ?? Infinity) < nextTick) {
        index += 1;
      }

      const end = pointAt(trail.points, index, pen);
      const endTick = (trail.points[index] as TrailPoint).tick;
      const start = endTick === nextTick ? end : pointAt(trail.points, index - 1, pen);
      const share = endTick === nextTick ? 0 : (nextTick - (trail.points[index - 1] as TrailPoint).tick) / (endTick - (trail.points[index - 1] as TrailPoint).tick);
      const x = start.x + (end.x - start.x) * share;
      const y = start.y + (end.y - start.y) * share;
      const before = dots.at(-1);

      if (before !== undefined && Math.hypot(x - before.x, y - before.y) * pen.pixelsPerUnit < DOT_CLEAR_PIXELS) {
        continue;
      }

      const part = (radius: number, tint: number) => {
        const size = 2 * dotSize * radius / DOT_TEXTURE_PIXELS / pen.pixelsPerUnit;
        return new Particle({ texture, x, y, tint, alpha, scaleX: size, scaleY: size, anchorX: 0.5, anchorY: 0.5 });
      };
      dots.push({ tick: nextTick, x, y, parts: [part(DOT_HALO_PIXELS, halo), part(DOT_RADIUS_PIXELS, color)] });
      changed = true;
    }

    if (changed) {
      state.particles = dots.flatMap(({ parts }) => parts);
    }

    return changed;
  }

  return state;
}

// A white disc to tint.
function createDotTexture(): Texture {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = DOT_TEXTURE_PIXELS;
  const context = canvas.getContext("2d");

  if (context !== null) {
    context.fillStyle = "#fff";
    context.arc(DOT_TEXTURE_PIXELS / 2, DOT_TEXTURE_PIXELS / 2, DOT_TEXTURE_PIXELS / 2 - 1, 0, 2 * Math.PI);
    context.fill();
  }

  return Texture.from(canvas);
}

export function createTrailLayer(): TrailLayer {
  const graphic = new Container({ label: "projectile-trails", eventMode: "none" });
  const linesLayer = new Container({ eventMode: "none" });
  const dotTexture = createDotTexture();
  const dotLayer = new ParticleContainer({ texture: dotTexture, eventMode: "none" });
  graphic.addChild(linesLayer, dotLayer);
  // Trails are plain colour, so every vertex reads the same corner of a white texture.
  const uvBuffer = new Buffer({ data: new Float32Array(2 * CHUNK_VERTICES), usage: BufferUsage.VERTEX | BufferUsage.COPY_DST });

  function createParts() {
    const halo = createTrailLine(uvBuffer);
    const line = createTrailLine(uvBuffer);
    return { root: new Container({ eventMode: "none", children: [halo.root, line.root] }), halo, line, dots: createTrailDots(dotTexture) };
  }

  const lines = new Map<string, ReturnType<typeof createParts>>();
  // Lines whose trail is gone, for the next ones.
  const spareLines = [createParts()];
  linesLayer.addChild(...spareLines.map((parts) => parts.root));

  function draw(trails: readonly Trail[], pen: TrailPen): void {
    const shownIds = new Set(trails.map((trail) => trail.id));
    let dotsChanged = false;

    for (const [id, parts] of lines) {
      if (!shownIds.has(id)) {
        parts.halo.clear();
        parts.line.clear();
        dotsChanged = parts.dots.clear() || dotsChanged;
        spareLines.push(parts);
        lines.delete(id);
      }
    }

    trails.forEach((trail, index) => {
      const parts = lines.get(trail.id) ?? spareLines.pop() ?? createParts();
      lines.set(trail.id, parts);

      if (linesLayer.children[index] !== parts.root) {
        linesLayer.addChildAt(parts.root, index);
      }

      parts.halo.draw({ ...trail, color: trail.halo }, { ...pen, width: pen.haloWidth });
      parts.line.draw(trail, pen);
      dotsChanged = parts.dots.draw(trail, pen) || dotsChanged;
    });

    if (dotsChanged) {
      dotLayer.particleChildren = [...lines.values()].flatMap((parts) => parts.dots.particles);
      dotLayer.update();
    }
  }

  function destroy(): void {
    [...lines.values(), ...spareLines].forEach(({ halo, line }) => {
      halo.destroy();
      line.destroy();
    });
    lines.clear();
    dotLayer.destroy();
    dotTexture.destroy(true);
    uvBuffer.destroy();
  }

  return { graphic, draw, destroy };
}
