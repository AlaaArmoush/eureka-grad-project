// The section pressed in Readouts, drawn on the selected body: its arrows with a letter each, and its equations worked out in one list.
// All that move start from the speed arrow: a momentum is that arrow m times over, a kinetic energy half the square on it, and the two
// parts of a velocity make a triangle with it. A spin is an arc over the body. The forces are the renderer's own arrows; only their writing is here.
import { Circle, Container, Graphics, Rectangle, type Text, type FederatedPointerEvent } from "pixi.js";
import type { DynamicBody, Vector2 } from "@eureka/contracts";
import { lineMeetsBox } from "./arrow-labels.js";
import { arrowPieces, dashPieces, handlePieces, noteShare, noteText, noteWeight, rightAngle, spinPieces } from "./art/notes.js";
import type { Inks } from "./art/palette.js";
import { fill, line, paintPieces } from "./art/pieces.js";
import type { MotionChange } from "./controller.js";
import type { EquationTexts } from "./equations.js";
import { clearDrawing, notebookLabel, tintLabel, type LabelBox } from "./sketchbook.js";
import type { SectionId } from "./store.js";

export interface MotionHandlers {
  isAllowed(): boolean;
  begin(pauses: boolean): void;
  edit(bodyId: string, change: MotionChange): void;
  end(): void;
}

// One of the body's force arrows as it is drawn.
export interface DrawnForce {
  readonly kind: string;
  readonly symbol: readonly [string, string?];
  readonly color: number;
  readonly start: Vector2;
  readonly tip: Vector2;
  readonly text: string;
}

export interface OpenedBody {
  readonly section: SectionId;
  readonly body: DynamicBody;
  readonly centre: Vector2;
  readonly reach: number;
  // 0 for one that is only a point.
  readonly reachMeters: number;
  // How far from the centre its arrows start.
  readonly gap: number;
  // Of its notes: see noteSize.
  readonly size: number;
  // As drawn this frame, y up; undefined at rest.
  readonly velocity: Vector2 | undefined;
  readonly forces: readonly DrawnForce[];
  // Whether its weight is m times one g: not beside a planet.
  readonly hasWeight: boolean;
  readonly texts: EquationTexts;
  // Its angular acceleration, as Readouts writes it; undefined where it is not known.
  readonly spinUp: string | undefined;
  readonly speedUnit: "m/s" | "km/s";
  readonly isRunning: boolean;
  readonly isStart: boolean;
}

export interface OverlayFrame {
  readonly opened: OpenedBody | undefined;
  readonly inks: Inks;
  readonly width: number;
  readonly height: number;
  // The toolbar, the axis numbers and the scale bar, each from its upper left corner.
  readonly taken: readonly LabelBox[];
  readonly toolbar: LabelBox;
  // All bodies, each from its middle.
  findBodies(): readonly LabelBox[];
  readonly draggable: boolean;
}

const SECTIONS: readonly SectionId[] = ["velocity", "rotation", "momentum", "energy", "forces"];
const MASS_COLOR = 0xffa3cf;
const ENERGY_COLOR = 0xf7d774;
// Every length down to EDGE is for notes of size 1. The speed arrow is true to scale: this long per m/s, longer on a body smaller than
// FAMILIAR, and shorter where the fastest the body has been would not fit.
const PIXELS_PER_METER_PER_SECOND = 14;
const FAMILIAR_REACH_METERS = 0.4;
const LONGEST_PIXELS = 150;
const LONGEST_MULTIPLE_PIXELS = 200;
// So much canvas a drawing of size 1 needs.
const CANVAS_PIXELS = 430;
// Free space: between the speed and the momentum, from a line to its number, and around the body.
const BESIDE_PIXELS = 34;
const LINE_GAP_PIXELS = 17;
const BODY_GAP_PIXELS = 24;
const EDGE_PIXELS = 14;
const UNFOLD_MILLISECONDS = 90;
const GLIDE_MILLISECONDS = 80;
// A number whose place jumps further than this in one frame fades over to it, so it never crosses the drawing.
const FAR_PIXELS = 40;

// A line of the list; "at" is the letter that stands at an arrow.
type TagId = "m" | "v" | "vx" | "vy" | "θ" | "ω" | "α" | "½mv²" | "½Iω²" | "= v" | "= p" | "= K" | "= W" | `force ${string}` | `at ${string}`;
type Segment = readonly [text: string, color: number, share?: number, drop?: number];

// A line of writing in several colours and sizes on one baseline, from its middle. Its texts are used again as it changes.
class Writing extends Container {
  boxWidth = 0;
  private readonly texts: Text[] = [];

  // Gives how wide the first `count` pieces are.
  write(segments: readonly Segment[], count: number, pixels: number, halo: number): number {
    let [x, lead] = [0, 0];

    for (const [index, [content, color, share = 1, drop = 0]] of segments.entries()) {
      let text = this.texts[index];

      if (text === undefined) {
        text = notebookLabel(content, color, pixels * share);
        text.anchor.set(0, 0.5);
        this.texts.push(text);
        this.addChild(text);
      }

      if (text.text !== content) {
        text.text = content;
      }

      if (text.style.fontSize !== pixels * share) {
        text.style.fontSize = pixels * share;
      }
      tintLabel(text, color, halo);
      text.visible = true;
      text.position.set(x - 2, pixels * (0.37 * (1 - share) + drop));
      // Half of each side of a text's width is its outline.
      x += text.width - 3;
      lead = index < count ? x : lead;
    }

    for (const text of this.texts.slice(segments.length)) {
      text.visible = false;
    }
    this.boxWidth = x;
    this.pivot.x = x / 2;
    return lead;
  }
}

interface Tag {
  readonly id: TagId;
  readonly root: Container;
  readonly heads: Graphics;
  readonly writing: Writing;
  // What it was last written from.
  written: string;
  half: Vector2;
  // From its left end to its equals sign.
  lead: number;
  // From the body's centre: where it is, and where it goes.
  offset: Vector2;
  goal: Vector2;
  // From 0 to 1 as it comes out of the body.
  open: number;
  // From 1 to 0 and back while it changes to a place across the drawing.
  seen: number;
  isLeaving: boolean;
}

// Beside a point of the drawing, on the side it looks to.
type Home = readonly [at: Vector2, out: Vector2, gap?: number];

// Where numbers belong, the best place first. Several at one place stand there as a list.
interface Spot {
  readonly ids: readonly TagId[];
  readonly homes: readonly Home[];
}

interface Placed extends Vector2 {
  readonly rows: readonly Tag[];
  readonly half: Vector2;
  // To which side of the body its rows are lined up; in the list their equals signs stand this far from its left end.
  readonly out: Vector2;
  readonly values?: number;
}

type Line = readonly [from: Vector2, to: Vector2];

// Where everything belongs in one frame, in pixels.
interface Layout {
  readonly reading: OpenedBody;
  readonly inks: Inks;
  // One length of size 1.
  readonly unit: number;
  readonly speed: number;
  // Along the speed arrow, and from it towards the square or the momentum: as drawn, and where that goes.
  readonly u: Vector2;
  readonly n: Vector2;
  readonly over: Vector2;
  readonly origin: Vector2;
  readonly whole: number;
  readonly isCounted: boolean;
  // The momentum on the side of a normal.
  momentumAt(normal: Vector2): Line;
}

const ORIGIN: Vector2 = { x: 0, y: 0 };
const [RIGHT, LEFT, ABOVE, BELOW]: readonly [Vector2, Vector2, Vector2, Vector2] = [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: -1 }, { x: 0, y: 1 }];
// The steps in which a number looks for a free place round where it belongs.
const TURNS = Array.from({ length: 12 }, (_, index): Vector2 => ({ x: Math.cos(index * Math.PI / 6), y: Math.sin(index * Math.PI / 6) }));
const add = (a: Vector2, b: Vector2, share = 1): Vector2 => ({ x: a.x + b.x * share, y: a.y + b.y * share });
const dot = (a: Vector2, b: Vector2): number => a.x * b.x + a.y * b.y;
const unitOf = (a: Vector2): Vector2 => add(ORIGIN, a, 1 / (Math.hypot(a.x, a.y) || 1));
const pair = ({ x, y }: Vector2): [number, number] => [x, y];
const between = (value: number, least: number, most: number): number => Math.min(most, Math.max(least, value));
// On the way to a value, and there once it is near.
const approach = (from: number, to: number, times: number, near = 0.01): number => Math.abs(to - from) < near ? to : from + (to - from) * (1 - Math.exp(-times));
// How far two spans lie over each other, from the distance of their middles.
const overlap = (distance: number, halves: number, most: number): number => between(halves - Math.abs(distance), 0, most);
// A body drawn larger than this has room for the numbers on it.
const clearReach = (reach: number): number => reach > 100 ? 40 : reach;

export function createEquationOverlay(host: HTMLElement, requestRender: () => void, handlers: MotionHandlers) {
  const drawing = new Graphics({ eventMode: "none" });
  const tagLayer = new Container();
  const grip = new Graphics({ eventMode: "static", cursor: "grab", hitArea: new Circle(0, 0, 16), visible: false });
  paintPieces(grip, handlePieces(false, false, { ink: 0xf4ecdc, halo: 0x0a242b } as Inks));
  const spinArc = new Graphics({ eventMode: "none" });
  const layer = new Container({ label: "opened-sections", visible: false, children: [drawing, spinArc, tagLayer, grip] });
  const tags = new Map<TagId, Tag>();

  let shown: OpenedBody | undefined;
  const shares: Record<SectionId, number> = { velocity: 0, rotation: 0, momentum: 0, energy: 0, forces: 0 };
  let lastAt = 0;
  let lastSize = 0;
  let hovered: string | null = null;
  let dragging = false;
  // While the arrow's tip is held, its scale stands still, so the tip stays under the pointer.
  let heldScale: number | null = null;
  let scale = 1;
  let arrow = ORIGIN;
  // The fastest the body has been in this run.
  let fastest = 0;
  // Pixels per m/s for size 1; it eases to a new value.
  let perSpeed: number | undefined;
  // Which side of the speed arrow is up, and on which the square or the momentum stands: where that goes, and as drawn.
  let upright = 1;
  let sideGoal = 1;
  let side = 1;
  // What the side was chosen for: it stays while that does.
  let arrangement = "";
  let arrangedBody: DynamicBody | undefined;
  let listedAs = "";
  let listSide: Vector2 = RIGHT;
  // How many rows it began with: more are added under them.
  let firstRows = 0;
  let listHalf = 0;
  // The forces the list of this run has had, so that one that comes back finds its row.
  let listedForces: TagId[] = [];

  // A line in its pieces, and how many of them stand before the equals sign. Each number has the colour of its quantity.
  function writingOf(id: TagId, { section, forces, texts, speedUnit, spinUp }: OpenedBody, inks: Inks): readonly [count: number, segments: readonly Segment[]] {
    const [quiet, speed, ink] = [inks.muted, inks.velocity, inks.ink];
    const [is, times, square]: readonly Segment[] = [[" = ", quiet], [" · ", quiet], ["²", quiet]] as const;
    const low = (letter: string, below: string, color: number): readonly Segment[] => [[letter, color], [below, color, 0.72, 0.2]];
    const size = (text: string) => text.replace("−", "");
    const half: Segment = ["½", quiet, 1.35];
    // Numbers of another unit, or in powers of ten, would not make a sum to follow.
    const isPlain = speedUnit === "m/s" && ![texts.m, texts.v, texts.vx, texts.vy, texts.I, texts.ω].some((text) => text.includes("×"));
    const line = (left: readonly Segment[], ...right: readonly Segment[]) => [left.length, [...left, is as Segment, ...right]] as const;
    const sum = (...pieces: readonly Segment[]): readonly Segment[] => isPlain ? [...pieces, is as Segment] : [];
    const [dot, squared] = [times as Segment, square as Segment];

    switch (id) {
      case "m": return line([["m", MASS_COLOR]], [texts.m, ink], [" kg", quiet]);
      case "v": return line([["v", speed]], [texts.v, ink], [` ${speedUnit}`, quiet]);
      case "vx": case "vy": return line(low("v", id.slice(1), speed), [texts[id], ink], [` ${speedUnit}`, quiet]);
      case "θ": return line([["θ", speed]], [`${texts.θ}°`, ink]);
      case "ω": return line([["ω", speed]], [texts.ω, ink], [" rad/s", quiet]);
      case "α": return line([["α", speed]], [spinUp ?? "0", ink], [" rad/s²", quiet]);
      case "= v": return line([["v", speed]], ...sum(["√(", quiet], [size(texts.vx), speed], squared, [" + ", quiet], [size(texts.vy), speed], squared, [")", quiet]), [texts.v, ink], [` ${speedUnit}`, quiet]);
      case "= p": return line([["p", inks.momentum]], ["m", MASS_COLOR], ["v", speed], is as Segment, ...sum([texts.m, MASS_COLOR], dot, [texts.v, speed]), [texts.p, inks.momentum], [" kg·m/s", quiet]);
      case "½mv²": return line([half, ["m", MASS_COLOR], ["v", speed], squared], ...sum(half, dot, [texts.m, MASS_COLOR], dot, [texts.v, speed], squared), [texts.Kv, ink], [" J", quiet]);
      case "½Iω²": return line([half, ["I", ink], ["ω", speed], squared], ...sum(half, dot, [texts.I, ink], dot, [size(texts.ω), speed], squared), [texts.Kω, ink], [" J", quiet]);
      case "= K": return line([["K", ENERGY_COLOR]], ...sum([texts.Kv, ink], [" + ", quiet], [texts.Kω, ink]), [texts.K, ENERGY_COLOR], [" J", quiet]);
      case "= W": return line([["W", inks.gravity]], ["m", MASS_COLOR], ["g", ink], is as Segment, ...sum([texts.m, MASS_COLOR], dot, [texts.g, ink]), [texts.W, inks.gravity], [" N", quiet]);
      case "at v": return [0, [["v", speed]]];
      case "at vx": case "at vy": return [0, low("v", id.slice(4), speed)];
      case "at θ": return [0, [["θ", speed]]];
      case "at ω": return [0, [["ω", speed]]];
      case "at p": return [0, [["p", inks.momentum]]];
      case "at K": return [0, [["K", ENERGY_COLOR]]];
    }

    const force = forces.find(({ kind }) => id.endsWith(` ${kind}`));
    const [letter = "", below] = force?.symbol ?? [];
    const symbol: readonly Segment[] = below === undefined ? [[letter, force?.color ?? ink]] : low(letter, below, force?.color ?? ink);
    return id.startsWith("at ") || section !== "forces" ? [0, symbol] : line(symbol, [force?.text ?? "", ink], [" N", quiet]);
  }

  // The line as it is written in this frame.
  function tagFor(id: TagId, reading: OpenedBody, inks: Inks): Tag {
    let tag = tags.get(id);

    if (tag === undefined) {
      const root = new Container({ visible: false });
      tag = { id, root, heads: new Graphics({ eventMode: "none", visible: false }), writing: new Writing(), written: "", half: ORIGIN, lead: 0, offset: ORIGIN, goal: ORIGIN, open: 0, seen: 1, isLeaving: false };
      root.addChild(tag.heads, tag.writing);
      tagLayer.addChild(root);
      tags.set(id, tag);

      if (id === "m" || id === "v" || id === "= v") {
        makeDraggable(tag, id === "m" ? "m" : "v");
      }
    }

    const pixels = noteText(reading.size);
    const [count, segments] = writingOf(id, reading, inks);
    const written = `${pixels} ${inks.halo} ${segments.map(([content, color]) => `${content}${color}`).join()}`;

    if (tag.written !== written) {
      tag.lead = tag.writing.write(segments, count, pixels, inks.halo);
      tag.half = { x: tag.writing.boxWidth / 2, y: 0.65 * pixels };
      tag.written = written;
    }
    return tag;
  }

  // A number is pulled sideways to change it; pointed at, it shows two small arrowheads.
  function makeDraggable(tag: Tag, quantity: "m" | "v"): void {
    const { id, root, heads } = tag;
    root.eventMode = "static";
    root.on("pointerover", () => { hovered = id; requestRender(); });
    root.on("pointerout", () => { hovered = hovered === id ? null : hovered; requestRender(); });
    root.onRender = () => {
      const isOpen = handlers.isAllowed();
      const { x, y } = tag.half;
      root.cursor = isOpen ? "ew-resize" : "default";
      root.hitArea = new Rectangle(-x - 15, -y - 4, 2 * x + 30, 2 * y + 8);
      heads.visible = hovered === id && isOpen;

      if (heads.visible) {
        heads.clear();
        paintPieces(heads, [-1, 1].map((way) => line([[way * (x + 9), -4], [way * (x + 13), 0], [way * (x + 9), 4]], 0xf4ecdc, 2)));
      }
    };
    root.on("pointerdown", (event: FederatedPointerEvent) => {
      if (shown === undefined) {
        return;
      }

      const { body: { massKilograms }, velocity = ORIGIN } = shown;
      const speed = Math.hypot(velocity.x, velocity.y);
      const along = speed === 0 ? { x: 1, y: 0 } : unitOf(velocity);
      // 150 pixels double it.
      startDrag(event, quantity === "v", (moved) => {
        if (quantity === "m") {
          return { massKilograms: Number((massKilograms * 2 ** (moved.x / 150)).toPrecision(moved.x === 0 ? 15 : 3)) };
        }

        const next = Number(Math.max(0, speed + Math.max(speed, 2) * moved.x / 150).toPrecision(3));
        return { velocityMetersPerSecond: { x: along.x * next, y: along.y * next } };
      }, "ew-resize");
    });
  }

  grip.on("pointerover", () => { hovered = "grip"; requestRender(); });
  grip.on("pointerout", () => { hovered = hovered === "grip" ? null : hovered; requestRender(); });
  grip.on("pointerdown", (event: FederatedPointerEvent) => {
    const from = arrow;
    startDrag(event, true, (moved) => {
      const to = add(from, moved);
      const speed = Number((Math.hypot(to.x, to.y) / scale).toPrecision(4));
      const direction = Math.round(Math.atan2(-to.y, to.x) * 1800 / Math.PI) * Math.PI / 1800;
      return { velocityMetersPerSecond: { x: speed * Math.cos(direction), y: speed * Math.sin(direction) } };
    }, "grabbing");
    heldScale = dragging ? scale : null;
  });

  // At most one edit a frame, however often the pointer reports.
  function startDrag(event: FederatedPointerEvent, pauses: boolean, changeAt: (moved: Vector2) => MotionChange, cursor: string): void {
    const bodyId = shown?.body.id;

    if (event.button !== 0 || !event.isPrimary || bodyId === undefined || !handlers.isAllowed()) {
      return;
    }

    event.stopPropagation();
    const start = { x: event.clientX, y: event.clientY };
    let moved: Vector2 | undefined;
    let frame = 0;
    const apply = () => {
      frame = 0;

      if (moved !== undefined) {
        handlers.edit(bodyId, changeAt(moved));
      }
    };
    const move = (to: PointerEvent) => {
      moved = { x: to.clientX - start.x, y: to.clientY - start.y };
      frame ||= requestAnimationFrame(apply);
    };
    const end = () => {
      cancelAnimationFrame(frame);

      if (frame !== 0) {
        apply();
      }

      for (const [type, listener] of listeners) {
        window.removeEventListener(type, listener as EventListener);
      }
      dragging = false;
      heldScale = null;
      host.style.removeProperty("--hold-cursor");
      host.classList.remove("is-panning");
      handlers.end();
      requestRender();
    };
    const listeners = [["pointermove", move], ["pointerup", end], ["pointercancel", end], ["blur", end]] as const;

    for (const [type, listener] of listeners) {
      window.addEventListener(type, listener as EventListener);
    }
    dragging = true;
    host.style.setProperty("--hold-cursor", cursor);
    host.classList.add("is-panning");
    handlers.begin(pauses);
  }

  // Draws one frame and says whether another must follow.
  function draw(frame: OverlayFrame): boolean {
    const { opened } = frame;
    const now = performance.now();
    const elapsed = Math.min(50, now - lastAt);
    lastAt = now;

    // What is open on one body goes back into it before it comes out of another.
    if (!layer.visible && shown?.body.id !== opened?.body.id) {
      perSpeed = undefined;
    }

    if (!layer.visible || shown?.body.id === opened?.body.id) {
      shown = opened;
    }

    const section = shown === opened ? shown?.section : undefined;
    let isMoving = false;

    for (const id of SECTIONS) {
      const goal = id === section ? 1 : 0;
      shares[id] = approach(shares[id], goal, elapsed / (goal === 1 ? UNFOLD_MILLISECONDS : UNFOLD_MILLISECONDS / 2));
      isMoving ||= shares[id] !== goal;
    }

    clearDrawing(drawing);
    grip.visible = false;

    if (shown !== undefined) {
      const { layout, isSettled } = layOut(shown, frame, elapsed);
      paint(layout, frame.draggable);
      const listing = `${shown.body.id} ${section} ${shown.isRunning}`;
      const isAnew = listing !== listedAs || (!shown.isRunning && shown.body !== arrangedBody);
      listedForces = isAnew ? [] : listedForces;
      const places = section === undefined ? { list: [], spots: [], drawn: [] } : spotsIn(layout);
      isMoving = placeTags(layout, places, frame, elapsed, isAnew) || isMoving || !isSettled;
      [lastSize, listedAs, arrangedBody] = [shown.size, listing, shown.body];
    }
    layer.visible = shown !== undefined && (SECTIONS.some((id) => shares[id] > 0) || [...tags.values()].some(({ open }) => open > 0));
    return isMoving || shown?.body.id !== opened?.body.id;
  }

  function layOut(reading: OpenedBody, { inks, width, height }: OverlayFrame, elapsed: number): { readonly layout: Layout; readonly isSettled: boolean } {
    const { section, centre, size, body: { id, massKilograms: mass }, velocity = ORIGIN, isRunning } = reading;
    const unit = Math.min(size, Math.min(width, height) / CANVAS_PIXELS);
    const speed = Math.hypot(velocity.x, velocity.y);
    const u = speed === 0 ? RIGHT : unitOf({ x: velocity.x, y: -velocity.y });
    const origin = add(centre, u, reading.gap);

    // How long the speed arrow is, so that m times as much still fits.
    const isCounted = mass >= 0.4 && mass <= 4.4;
    const longest = section === "momentum" && isCounted ? Math.min(LONGEST_PIXELS, LONGEST_MULTIPLE_PIXELS / mass) : LONGEST_PIXELS;
    fastest = reading.isStart || arrangedBody?.id !== id ? speed : Math.max(fastest, speed);
    const natural = Math.min(PIXELS_PER_METER_PER_SECOND * Math.max(1, FAMILIAR_REACH_METERS / reading.reachMeters), longest / (fastest || 1));
    perSpeed = heldScale === null ? approach(perSpeed ?? natural, natural, elapsed / GLIDE_MILLISECONDS, natural * 0.003) : heldScale / unit;
    scale = heldScale ?? natural * unit;
    const whole = speed * perSpeed * unit;
    const many = whole * (isCounted ? mass : mass > 1 ? LONGEST_MULTIPLE_PIXELS / LONGEST_PIXELS : 0.6);
    const isShort = whole < 6 * unit;
    arrow = add(ORIGIN, u, whole);

    // The square or the momentum stands over the arrow, or under it where only that has room. The side is chosen for what is open, and
    // before a run for each new velocity too; else only while the arrow is too short to show it.
    const next = `${id} ${section} ${isRunning ? "" : `${velocity.x} ${velocity.y}`}`;
    const normalOn = (way: number): Vector2 => ({ x: u.y * way, y: -u.x * way });

    if (next !== arrangement || isShort) {
      upright = Math.abs(u.x) < 0.15 ? upright : Math.sign(u.x);
      const faults = (way: number): number => {
        const { x, y } = add(add(origin, arrow), normalOn(way), (section === "energy" ? whole : BESIDE_PIXELS * unit) + 70);
        return Math.max(0, 10 - x, x - width + 10, 10 - y, y - height + 10) + (way === upright ? 0 : 40);
      };
      // Under the pointer it changes only for a clearly better one.
      sideGoal = faults(sideGoal) > faults(-sideGoal) + (dragging ? 15 : 0) ? -sideGoal : sideGoal;
    }
    arrangement = next;
    side = approach(side, sideGoal, elapsed / UNFOLD_MILLISECONDS);

    // Beside the arrow, but never off the canvas.
    const momentumAt = (normal: Vector2): Line => {
      const from = add(origin, normal, BESIDE_PIXELS * unit);
      const tip = add(from, u, many);
      const inside = (one: number, other: number, most: number) => Math.max(0, EDGE_PIXELS - Math.min(one, other)) - Math.max(0, Math.max(one, other) - most + EDGE_PIXELS);
      const inward = { x: inside(from.x, tip.x, width), y: inside(from.y, tip.y, height) };
      return [add(from, inward), add(tip, inward)];
    };
    return {
      layout: { reading, inks, unit, speed, u, n: normalOn(side), over: normalOn(sideGoal), origin, whole, isCounted, momentumAt },
      isSettled: side === sideGoal && (perSpeed === natural || heldScale !== null),
    };
  }

  function paint({ reading, inks, unit, speed, u, n, origin, whole, momentumAt, isCounted }: Layout, isDraggable: boolean): void {
    const { size, reach, texts } = reading;
    const weight = noteWeight(size);
    const out = Math.max(shares.velocity, shares.momentum, shares.energy);
    const alphaOf = (share: number): number => Math.min(1, share * 2) * noteShare(size, "arrows");
    // A mark is gone before it is smaller than its own lines.
    const marked = between(whole / weight / 10 - 0.4, 0, 1);
    const tip = add(origin, u, whole * out);
    spinArc.visible = shares.energy > 0 && texts.turns;

    if (spinArc.visible) {
      // Round the back of the body, clear of the arrow.
      const turn = wayOf(reading);
      clearDrawing(spinArc);
      paintPieces(spinArc, spinPieces(0, 0, reach + 11 * weight, turn, inks.velocity, inks.halo, 0.7 * size, alphaOf(shares.energy)).pieces);
      spinArc.position.set(reading.centre.x, reading.centre.y);
      spinArc.rotation = Math.atan2(u.y, u.x) + (turn > 0 ? -1.8 : 1.92);
    }

    if (shares.rotation > 0 && texts.turns) {
      const { x, y } = reading.centre;
      paintPieces(drawing, spinPieces(x, y, arcRadius(reading), wayOf(reading), inks.velocity, inks.halo, size, alphaOf(shares.rotation)).pieces);
    }

    if (speed === 0 || out === 0) {
      return;
    }

    if (shares.energy > 0) {
      const [back, far] = [add(origin, n, whole * shares.energy), add(tip, n, whole * shares.energy)];
      const alpha = alphaOf(shares.energy) * marked;
      paintPieces(drawing, [
        fill([pair(origin), pair(tip), pair(far)], ENERGY_COLOR, { alpha: 0.34 * alpha }),
        ...dashPieces([pair(origin), pair(back), pair(far)], 5 * weight, 6 * weight, ENERGY_COLOR, 1.8 * weight, 0.7 * alpha),
        line([pair(tip), pair(far), pair(origin)], ENERGY_COLOR, 2.4 * weight, { alpha }),
      ]);
    }

    if (shares.momentum > 0) {
      const [from, to] = momentumAt(add(ORIGIN, n, Math.min(1, shares.momentum * 1.5)));
      const many = Math.hypot(to.x - from.x, to.y - from.y) * shares.momentum;
      const alpha = alphaOf(shares.momentum);
      paintPieces(drawing, arrowPieces(pair(from), pair(add(from, u, many)), inks.momentum, inks.halo, "momentum", size, alpha));

      // One mark for every length of the speed arrow.
      for (let count = 1; isCounted && marked === 1 && count * whole < many - 18 * weight; count += 1) {
        const at = add(from, u, count * whole);
        const mark = (reaches: number, color: number, thick: number) => line([pair(add(at, n, -reaches * weight)), pair(add(at, n, reaches * weight))], color, thick * weight, { alpha });
        paintPieces(drawing, [mark(7, inks.halo, 5), mark(6, inks.ink, 2)]);
      }
    }

    const narrow = Math.min(Math.abs(arrow.x), Math.abs(arrow.y)) / unit;

    if (shares.velocity > 0 && narrow > 6) {
      // It opens out of the arrow.
      const foot = add(origin, u, arrow.x * u.x * out);
      const corner = add(add(ORIGIN, foot, 1 - shares.velocity), { x: origin.x + arrow.x * out, y: origin.y }, shares.velocity);
      const alpha = alphaOf(shares.velocity) * between((narrow - 6) / 8, 0, 1);
      paintPieces(drawing, [
        fill([pair(origin), pair(corner), pair(tip)], inks.velocity, { alpha: 0.2 * alpha }),
        ...(shares.velocity === 1 ? rightAngle(pair(corner), Math.sign(u.x), Math.sign(u.y), inks.velocity, inks.halo, size, alpha) : []),
        ...arrowPieces(pair(origin), pair(corner), inks.velocity, inks.halo, "component", size, alpha),
        ...arrowPieces(pair(corner), pair(tip), inks.velocity, inks.halo, "component", size, alpha),
      ]);
    }

    if (shares.velocity > 0 && marked > 0) {
      // The direction, turned from the x axis.
      const [radius, turned, alpha] = [Math.min(26 * unit, whole / 2), Math.atan2(u.y, u.x), alphaOf(shares.velocity) * marked];
      const arc = Array.from({ length: 25 }, (_, index) => pair(add(origin, { x: Math.cos(turned * index / 24), y: Math.sin(turned * index / 24) }, radius)));
      paintPieces(drawing, [line(arc, inks.halo, 4 * weight, { alpha }), line(arc, inks.velocity, 1.8 * weight, { alpha })]);
    }

    paintPieces(drawing, arrowPieces(pair(origin), pair(tip), inks.velocity, inks.halo, "velocity", size, alphaOf(out)));
    grip.alpha = noteShare(size, "parts") * marked;
    grip.visible = isDraggable && out === 1 && grip.alpha > 0;
    grip.position.set(tip.x, tip.y);
    grip.scale.set(weight * (hovered === "grip" || heldScale !== null ? 1.35 : 1));
  }

  // Clockwise on screen is 1.
  const wayOf = ({ texts: { ω } }: OpenedBody): 1 | -1 => ω.startsWith("−") ? 1 : -1;

  // Clear of the line round the selected body, and off the canvas once the body is larger than it.
  const arcRadius = ({ reach, size }: OpenedBody): number => Math.min(reach, host.clientWidth + host.clientHeight) + 20 * noteWeight(size);

  // The lines of what is open, the letters at its arrows, those with the least choice of places first, and the lines they keep clear of.
  function spotsIn({ reading, unit, speed, u, over, origin, whole, momentumAt }: Layout): { readonly list: readonly TagId[]; readonly spots: readonly Spot[]; readonly drawn: readonly Line[] } {
    const { section, centre, forces, hasWeight, texts, spinUp, reachMeters } = reading;

    if (section === "forces") {
      const drawn = forces.map(({ start, tip }): Line => [start, tip]);
      const ids = forces.map(({ kind }): TagId => kind === "gravity" && hasWeight ? "= W" : `force ${kind}`);
      listedForces = [...new Set([...listedForces, ...ids.filter((id) => id === "= W"), ...ids])];
      const spots = forces.map(({ kind, start, tip }): Spot => {
        const along = unitOf(add(tip, start, -1));
        return { ids: [`at ${kind}`], homes: [[tip, along, 9], [tip, { x: along.y, y: -along.x }], [tip, { x: -along.y, y: along.x }]] };
      });
      return { list: listedForces, spots, drawn };
    }

    if (section === "rotation") {
      const radius = arcRadius(reading);
      const onArc = (degrees: number): Vector2 => add(centre, { x: Math.cos(degrees * Math.PI / 180), y: Math.sin(degrees * Math.PI / 180) }, radius);
      // The arc spans the top and ends in its head a little under the level of the centre.
      const [left, top, right] = [onArc(200), onArc(270), onArc(340)];
      return {
        list: ["ω", ...(spinUp === undefined ? [] : ["α"] as const)],
        spots: texts.turns ? [{ ids: ["at ω"], homes: [[top, ABOVE, 9]] }] : [],
        drawn: texts.turns ? [[left, onArc(235)], [onArc(235), top], [top, onArc(305)], [onArc(305), right]] : [],
      };
    }

    const list: readonly TagId[] = section === "velocity" ? ["= v", ...(texts.θ === "" ? [] : ["θ"] as const), "vx", "vy"] : section === "momentum" ? ["= p", "m", "v"] : reachMeters === 0 ? ["= K"] : ["½mv²", "½Iω²", "= K"];

    // Nearly at rest nothing is drawn that could have a letter.
    if (speed === 0 || whole < 24 * unit) {
      return { list, spots: [], drawn: [] };
    }

    const end = add(origin, arrow);
    const [middle, under] = [add(origin, arrow, 0.5), add(ORIGIN, over, -1)];

    if (section === "velocity") {
      const corner = { x: end.x, y: origin.y };
      const isOpen = Math.min(Math.abs(arrow.x), Math.abs(arrow.y)) > 16 * unit;
      const across = unitOf({ x: middle.x - corner.x, y: middle.y - corner.y });
      return {
        list,
        spots: isOpen ? [
          { ids: ["at v"], homes: [[middle, across, 12]] },
          { ids: ["at vy"], homes: [[{ x: end.x, y: middle.y }, { x: Math.sign(arrow.x), y: 0 }, 10]] },
          { ids: ["at vx"], homes: [[{ x: middle.x, y: origin.y }, { x: 0, y: -Math.sign(arrow.y) }, 10]] },
        ] : [{ ids: ["at v"], homes: [[end, u, 12]] }],
        drawn: [[origin, end], [origin, corner], [corner, end]],
      };
    }

    const speedSpot: Spot = { ids: ["at v"], homes: [[add(origin, arrow, 0.6), under, 12], [end, u, 12]] };

    if (section === "momentum") {
      const [from, to] = momentumAt(over);
      return { list, spots: [speedSpot, { ids: ["at p"], homes: [[to, u, 10], [add(add(ORIGIN, from, 0.5), to, 0.5), over]] }], drawn: [[origin, end], [from, to]] };
    }

    const [back, far] = [add(origin, over, whole), add(end, over, whole)];
    return { list, spots: [speedSpot, { ids: ["at K"], homes: [[add(end, over, whole / 2), u, 12], [add(middle, over, whole), over, 12]] }], drawn: [[origin, end], [end, far], [far, back], [back, origin], [origin, far]] };
  }

  // The list stands on the side where it hides least and nothing is on its way to, and stays there until it would leave the canvas.
  function placeList(rows: readonly Tag[], { reading, unit, u, speed }: Layout, drawn: readonly Line[], { width, height, taken, toolbar, findBodies }: OverlayFrame, isAnew: boolean): Placed {
    const { centre, reach, isRunning } = reading;
    const values = Math.max(...rows.map(({ lead }) => lead));
    const wide = (values + Math.max(...rows.map((tag) => 2 * tag.half.x - tag.lead))) / 2;
    // In one place it only gets wider, or it would twitch with every digit.
    listHalf = isAnew || reading.size !== lastSize ? wide : Math.max(listHalf, wide);
    const half = { x: listHalf, y: rows.length * rowPixels(reading) / 2 };
    const gap = clearReach(reach) + BODY_GAP_PIXELS * unit;
    firstRows = isAnew ? rows.length : firstRows;
    const at = (out: Vector2): Placed & { readonly outside: number } => {
      // Over and under the body its left edge stands still, whatever is written.
      const x = out.x === 0 ? centre.x - gap + half.x : centre.x + out.x * (gap + half.x);
      // Clear of the drawing too: in a run of where the momentum can be, or the list would swing with it.
      const past = isRunning ? reading.section === "momentum" ? (BESIDE_PIXELS + 14) * unit : 0 : Math.max(0, ...drawn.flat().map((end) => out.y * (end.y - centre.y))) + 14 * unit;
      const y = out.y === 0 ? centre.y + (rows.length - firstRows) / 2 * rowPixels(reading) : centre.y + out.y * (Math.max(gap, past) + half.y);
      const inside = { x: between(x, EDGE_PIXELS + half.x, width - EDGE_PIXELS - half.x), y: 0 };
      inside.y = between(y, EDGE_PIXELS + half.y + (inside.x + half.x > toolbar.x ? toolbar.height : 0), height - EDGE_PIXELS - half.y);
      return { rows, half, values, out: out.x === 0 ? RIGHT : out, ...inside, outside: out.x === 0 ? Math.abs(inside.y - y) : Math.abs(inside.x - x) };
    };

    if (isAnew || at(listSide).outside > 0) {
      const hides = [...findBodies(), ...taken.map((box) => ({ ...box, x: box.x + box.width / 2, y: box.y + box.height / 2 }))];
      const sides = [RIGHT, LEFT, ABOVE, BELOW];
      const costs = sides.map((out, index) => {
        const { x, y, outside } = at(out);
        const hidden = hides.reduce((sum, body) => sum + overlap(x - body.x, half.x + body.width / 2, 2 * Math.min(half.x, body.width / 2)) * overlap(y - body.y, half.y + body.height / 2, 2 * Math.min(half.y, body.height / 2)), 0);
        // Once it moves, its path lies beside the body.
        return 5 * index + (speed > 0 && (isRunning || !reading.isStart) && out.y === 0 ? 90 : 0) + 50 * outside + 200 * hidden / (4 * half.x * half.y) + (speed > 0 ? 70 * Math.abs(dot(out, u)) + 50 * Math.max(0, dot(out, u)) : 0)
          + drawn.reduce((sum, [from, to]) => sum + (isRunning ? 60 * Math.max(0, dot(out, unitOf(add(to, from, -1)))) : lineMeetsBox(from, to, x, y, half.x, half.y) ? 150 : 0), 0);
      });
      listSide = sides[costs.indexOf(Math.min(...costs))] ?? RIGHT;
    }
    return at(listSide);
  }

  const rowPixels = ({ size }: OpenedBody): number => 1.4 * noteText(size);

  // Puts each number to the best of its places that hides nothing drawn, no other number and little of the scene.
  function placeSpots(spots: readonly Spot[], placed: Placed[], { reading, inks, unit }: Layout, drawn: readonly Line[], { width, height, taken, findBodies }: OverlayFrame): void {
    const { centre, reach, isRunning } = reading;
    const bodies = spots.length === 0 ? [] : findBodies();
    const clear = clearReach(reach) + 6 * unit;
    const apart = 0.35 * noteText(reading.size);
    const grown = reading.size / (lastSize || reading.size);

    for (const { ids, homes } of spots) {
      const rows = ids.map((id) => tagFor(id, reading, inks));
      const half = { x: Math.max(...rows.map((tag) => tag.half.x)), y: rows.length === 1 ? rows[0]?.half.y ?? 0 : rows.length * rowPixels(reading) / 2 };
      const [first] = rows;
      const last = first === undefined || first.open === 0 ? undefined : add(centre, first.goal, grown);
      const meets = (x: number, y: number, box: { readonly x: number; readonly y: number }, halfWidth: number, halfHeight: number) => Math.abs(x - box.x) < half.x + halfWidth && Math.abs(y - box.y) < half.y + halfHeight;
      const costAt = (x: number, y: number): number =>
        (Math.abs(x - width / 2) > width / 2 - EDGE_PIXELS - half.x || Math.abs(y - height / 2) > height / 2 - EDGE_PIXELS - half.y ? 1000 : 0)
        + (lineMeetsBox(centre, centre, x, y, half.x + clear, half.y + clear) ? 200 : 0)
        + drawn.reduce((sum, [from, to]) => sum + (lineMeetsBox(from, to, x, y, half.x + 5, half.y + 3) ? 150 : 0) + (lineMeetsBox(to, to, x, y, half.x + 10, half.y + 8) ? 150 : 0), 0)
        + placed.reduce((sum, other) => sum + (meets(x, y, other, other.half.x + 2 * apart, other.half.y + apart) ? 400 : 0), 0)
        + taken.reduce((sum, box) => sum + (meets(x, y, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, box.width / 2 + 4, box.height / 2 + 2) ? 60 : 0), 0)
        + Math.min(24, 8 * bodies.filter((body) => meets(x, y, body, body.width / 2, body.height / 2)).length)
        + (last === undefined ? 0 : 0.1 * Math.hypot(x - last.x, y - last.y));
      let best = { cost: Infinity, x: 0, y: 0, out: RIGHT as Vector2 };

      // In a run each letter keeps to its arrow, or it would hop about.
      for (const [index, [at, out, gap = LINE_GAP_PIXELS]] of (isRunning ? homes.slice(0, 1) : homes).entries()) {
        const { x, y } = add(at, out, gap * unit + Math.abs(out.x) * half.x + Math.abs(out.y) * half.y);

        for (let away = 0; away <= (isRunning ? 0 : 60) && 10 * index + away < best.cost; away += 8) {
          for (const turn of away === 0 ? [ORIGIN] : TURNS) {
            const to = { x: x + away * turn.x, y: y + away * turn.y };
            const cost = 10 * index + away + costAt(to.x, to.y);

            if (cost < best.cost) {
              best = { cost, ...to, out };
            }
          }
        }
      }
      placed.push({ rows, half, out: best.out, x: best.x, y: best.y });
    }
  }

  function placeTags(layout: Layout, { list, spots, drawn }: ReturnType<typeof spotsIn>, frame: OverlayFrame, elapsed: number, isAnew: boolean): boolean {
    const { reading, inks } = layout;
    const { centre, size } = reading;
    const row = rowPixels(reading);
    const isGone = (id: TagId) => id.startsWith("force") && !reading.forces.some(({ kind }) => id === `force ${kind}`);
    const placed = list.length === 0 ? [] : [placeList(list.map((id) => (isGone(id) ? tags.get(id) : undefined) ?? tagFor(id, reading, inks)), layout, drawn, frame, isAnew)];
    placeSpots(spots, placed, layout, drawn, frame);
    const wanted = new Set<Tag>();

    for (const { tag, x, y } of placed.flatMap(({ rows, half, values, out, x, y }) => rows.map((tag, index) => ({ tag, x: values === undefined ? x - out.x * (half.x - tag.half.x) : x - half.x + values - tag.lead + tag.half.x, y: y + (index - (rows.length - 1) / 2) * row })))) {
      const goal = { x: x - centre.x, y: y - centre.y };

      // A force that is gone keeps its row.
      if (isGone(tag.id)) {
        continue;
      }
      wanted.add(tag);

      if (tag.open === 0) {
        Object.assign(tag, { offset: goal, goal, seen: 1, isLeaving: false });
      }
      tag.isLeaving = !dragging && (tag.isLeaving || Math.hypot(goal.x - tag.goal.x, goal.y - tag.goal.y) > FAR_PIXELS);
      tag.goal = goal;
    }

    // While the view is zoomed the numbers stay with the drawing, without delay.
    const follow = size === lastSize ? elapsed / (dragging ? GLIDE_MILLISECONDS / 2 : GLIDE_MILLISECONDS) : Infinity;
    let isGliding = false;

    for (const tag of tags.values()) {
      const goal = wanted.has(tag) ? 1 : 0;
      tag.open = approach(tag.open, goal, elapsed / (goal === 1 ? UNFOLD_MILLISECONDS : UNFOLD_MILLISECONDS / 2));
      tag.seen = between(tag.seen + (tag.isLeaving ? -1 : 1) * elapsed / UNFOLD_MILLISECONDS, 0, 1);

      if (!tag.isLeaving) {
        tag.offset = { x: approach(tag.offset.x, tag.goal.x, follow, 0.3), y: approach(tag.offset.y, tag.goal.y, follow, 0.3) };
      } else if (tag.seen === 0) {
        tag.offset = tag.goal;
        tag.isLeaving = false;
      }

      const { root, open, seen, offset, id } = tag;
      const { x, y } = add(centre, offset);
      root.position.set(x, y);
      root.alpha = seen * Math.max(0, open * 1.5 - 0.5) * noteShare(size, id.startsWith("at ") ? "parts" : "numbers");
      root.visible = root.alpha > 0;
      isGliding ||= open !== goal || seen < 1 || offset.x !== tag.goal.x || offset.y !== tag.goal.y;
    }
    return isGliding;
  }

  return {
    layer,
    draw,
    // How far each section is out.
    shares: shares as Readonly<Record<SectionId, number>>,
  };
}
