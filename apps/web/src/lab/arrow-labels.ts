// The numbers beside the selected body's arrows. The renderer names each arrow and its text; this finds every number a place close to
// its arrow's tip and keeps it there. It also steadies the arrows of a run, so that a touch of a few ticks does not blink. Paused,
// stepped or moved along the timeline, everything is shown exactly as it is, at once.
import { Container, Graphics, type Text } from "pixi.js";
import type { Vector2 } from "@eureka/contracts";
import { sceneColors } from "./materials.js";
import { clearDrawing, type LabelBox } from "./sketchbook.js";

// In a run an arrow comes once it has been there this long, and goes once it has been missing this long.
const ARRIVE_MILLISECONDS = 100;
const LEAVE_MILLISECONDS = 200;
// How fast an arrow follows its force, and a label moves to a new place.
const FOLLOW_MILLISECONDS = 60;
// How long a label stays in a place that has become bad, or in one another label has taken; then how long until it is left out for want of any, and until it returns.
const PATIENCE_MILLISECONDS = { bad: 400, taken: 50, none: 150, leftOut: 400 };
const GAP_PIXELS = 4;
// A label clears the edge of a body its arrow ends in, if that is no further than this from the tip.
const CLEAR_BODY_PIXELS = 20;
const FULL_TEXT_PIXELS = 14;
const SMALLEST_TEXT_PIXELS = 11;

// The places by an arrow, best first: how far along it, as a share of its length, and to which side; without a side, past the tip.
const SPOTS = [
  { along: 1, side: 0, further: 0, cost: 0 },
  { along: 1, side: 1, further: 0, cost: 1 },
  { along: 1, side: -1, further: 0, cost: 1 },
  { along: 0.55, side: 1, further: 0, cost: 2 },
  { along: 0.55, side: -1, further: 0, cost: 2 },
  // One line of text further out, for arrows that end side by side.
  { along: 1, side: 0, further: 18, cost: 3 },
] as const;
type Spot = (typeof SPOTS)[number];
// What a label may hide if it must, and what it may not: rather than that, it is left out.
const HIDES_NUMBER = 2;
const HIDES_BODY = 4;
const HIDES_ARROW = 4;
const HIDES_LABEL = 100;
const LEFT_OUT = 90;
const CLEARLY_WORSE = 3;
// From the edge of a small body to its list, past the arrows it has.
const LIST_GAP_PIXELS = 18;
const LIST_LINE_PIXELS = 14;

interface Tag {
  readonly start: Vector2;
  readonly tip: Vector2;
  // How far the body reaches from the arrow's start.
  readonly reach: number;
}

interface Place {
  // Undefined when the label is left out.
  spot: Spot | undefined;
  badSince: number | undefined;
  // What is left of the way from its last place; the label turns with its arrow without delay.
  glide: Vector2;
}

const NOWHERE: Vector2 = { x: 0, y: 0 };

interface Steadied {
  shown: Vector2;
  exact: Vector2;
  presentMilliseconds: number;
  lastAt: number;
  arrived: boolean;
}

export interface ArrowFrame {
  readonly playing: boolean;
  readonly bodyId: string | null;
  readonly tick: number;
  // From 0 to 1: how large the arrows and labels are beside a body drawn small.
  readonly size: number;
}

export interface Obstacles {
  readonly width: number;
  readonly height: number;
  // By the middle of each, with its whole width and height.
  readonly bodies: readonly LabelBox[];
  // Numbers of the page, and readings that are not an arrow's; the latter must stay free.
  readonly numbers: readonly LabelBox[];
  readonly readings: readonly Text[];
  // Set beside a small body: its numbers then stand in a list next to it, which moves with it and keeps its order.
  readonly listBeside: { readonly x: number; readonly y: number; readonly reach: number } | undefined;
}

// Whether the line from a to b comes within a box around a point.
function lineMeetsBox(a: Vector2, b: Vector2, x: number, y: number, halfWidth: number, halfHeight: number): boolean {
  let from = 0;
  let to = 1;

  for (const [start, step, middle, half] of [[a.x, b.x - a.x, x, halfWidth], [a.y, b.y - a.y, y, halfHeight]] as const) {
    if (step === 0) {
      if (Math.abs(start - middle) > half) {
        return false;
      }
      continue;
    }

    const one = (middle - half - start) / step;
    const other = (middle + half - start) / step;
    from = Math.max(from, Math.min(one, other));
    to = Math.min(to, Math.max(one, other));
  }

  return from <= to;
}

// The labels are given in the order in which they choose their places.
export function createArrowLabels(labels: readonly Text[]) {
  const patches = new Graphics();
  const layer = new Container({ eventMode: "none", children: [patches, ...labels] });
  const steadied = new Map<string, Steadied>();
  const places = new Map<Text, Place>();
  const tags = new Map<Text, Tag>();
  let frame: ArrowFrame = { playing: false, bodyId: null, tick: 0, size: 1 };
  let now = 0;
  let elapsed = 0;
  // Whether this frame goes on from the last one of the same run.
  let running = false;

  for (const label of labels) {
    label.anchor.set(0.5);
    label.visible = false;
  }

  function begin(next: ArrowFrame): void {
    const at = performance.now();
    running = next.playing && next.bodyId === frame.bodyId && next.tick >= frame.tick;
    elapsed = at - now;
    now = at;

    if (next.bodyId !== frame.bodyId) {
      places.clear();
    }

    if (!running) {
      steadied.clear();
    }

    frame = next;
    tags.clear();
  }

  // The vector an arrow shows, and the engine's own for its number. Undefined when there is no arrow. Call once a frame for each arrow.
  function steady(key: string, exact: Vector2 | undefined, eases: boolean): { readonly shown: Vector2; readonly exact: Vector2 } | undefined {
    let state = steadied.get(key);

    if (!running) {
      if (exact !== undefined) {
        steadied.set(key, { shown: exact, exact, presentMilliseconds: 0, lastAt: now, arrived: true });
      }

      return exact === undefined ? undefined : { shown: exact, exact };
    }

    if (exact === undefined) {
      if (state !== undefined && now - state.lastAt > LEAVE_MILLISECONDS) {
        steadied.delete(key);
        return undefined;
      }
    } else {
      state ??= { shown: NOWHERE, exact, presentMilliseconds: 0, lastAt: now, arrived: false };
      steadied.set(key, state);
      state.exact = exact;
      state.lastAt = now;
      state.presentMilliseconds += elapsed;
      state.arrived ||= state.presentMilliseconds >= ARRIVE_MILLISECONDS;
    }

    if (state?.arrived !== true) {
      return undefined;
    }

    state.shown = eases ? follow(state.shown, state.exact) : state.exact;
    // On its way from one direction to the opposite one it can be nothing for a frame.
    return state.shown.x === 0 && state.shown.y === 0 ? undefined : state;
  }

  function follow(from: Vector2, to: Vector2): Vector2 {
    const share = 1 - Math.exp(-elapsed / FOLLOW_MILLISECONDS);
    return { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share };
  }

  // Asks for a place for the label of the arrow from start to tip.
  function add(label: Text, tag: Tag): void {
    tags.set(label, tag);
  }

  // The middle of a label at a spot, measured from the arrow's start.
  function offsetAt({ start, tip, reach }: Tag, { along, side, further }: Spot, halfWidth: number, halfHeight: number): Vector2 {
    const length = Math.hypot(tip.x - start.x, tip.y - start.y);
    const x = length === 0 ? 0 : (tip.x - start.x) / length;
    const y = length === 0 ? -1 : (tip.y - start.y) / length;

    // Past the tip the label's edge, not its middle, keeps the gap; beside the arrow all of it keeps clear of the line.
    if (side === 0) {
      const edge = reach > length && reach < length + CLEAR_BODY_PIXELS ? reach : length;
      const distance = edge + further + Math.min((halfWidth + GAP_PIXELS) / Math.abs(x), (halfHeight + GAP_PIXELS) / Math.abs(y));
      return { x: x * distance, y: y * distance };
    }

    const off = side * (GAP_PIXELS + 2 + Math.abs(y) * halfWidth + Math.abs(x) * halfHeight);
    return { x: x * length * along - y * off, y: y * length * along + x * off };
  }

  // The label's place, moved on when it has been clearly worse than another for long enough. Undefined before its first one.
  function choosePlace(label: Text, offsetOf: (spot: Spot) => Vector2, costAt: (spot: Spot) => number): Place | undefined {
    const place = places.get(label);
    const cost = place === undefined ? Infinity : place.spot === undefined ? LEFT_OUT : costAt(place.spot);

    if (place !== undefined && cost < CLEARLY_WORSE) {
      place.badSince = undefined;
      return place;
    }

    const costs = SPOTS.map(costAt);
    const least = Math.min(...costs, LEFT_OUT);
    const best = least === LEFT_OUT ? undefined : SPOTS[costs.indexOf(least)];

    if (place === undefined) {
      const first = best === undefined ? undefined : { spot: best, badSince: undefined, glide: NOWHERE };

      if (first !== undefined) {
        places.set(label, first);
      }

      return first;
    }

    if (cost - least < CLEARLY_WORSE) {
      place.badSince = undefined;
      return place;
    }

    place.badSince ??= now;
    const patience = PATIENCE_MILLISECONDS[place.spot === undefined ? "leftOut" : best === undefined ? "none" : cost >= LEFT_OUT ? "taken" : "bad"];

    if (!running || now - place.badSince >= patience) {
      place.badSince = undefined;

      if (running && place.spot !== undefined && best !== undefined) {
        const from = offsetOf(place.spot);
        const to = offsetOf(best);
        place.glide = { x: from.x + place.glide.x - to.x, y: from.y + place.glide.y - to.y };
      }

      place.spot = best;
    }

    return place;
  }

  // The first line, the velocity, and the second, the weight, stand level with the body; what comes and goes is added below.
  function drawList({ x, y, reach }: NonNullable<Obstacles["listBeside"]>, canvasWidth: number): void {
    const shown = labels.filter((label) => {
      label.visible = tags.has(label);
      label.style.fontSize = SMALLEST_TEXT_PIXELS;
      return label.visible;
    });
    const widest = Math.max(0, ...shown.map((label) => label.width));
    const isRight = x + reach + LIST_GAP_PIXELS + widest < canvasWidth;

    for (const [line, label] of shown.entries()) {
      label.position.set(x + (isRight ? 1 : -1) * (reach + LIST_GAP_PIXELS + label.width / 2), y + (line - 0.5) * LIST_LINE_PIXELS);
      patches.roundRect(label.x - label.width / 2 - 3, label.y - LIST_LINE_PIXELS / 2, label.width + 6, LIST_LINE_PIXELS, 3).fill({ color: sceneColors.paper, alpha: 0.75 });
    }
  }

  function draw(obstacles: Obstacles): void {
    clearDrawing(patches);

    if (obstacles.listBeside !== undefined) {
      places.clear();
      drawList(obstacles.listBeside, obstacles.width);
      return;
    }

    const placed: LabelBox[] = obstacles.readings.map(({ x, y, width, height }) => ({ x, y, width, height }));
    const textPixels = Math.max(SMALLEST_TEXT_PIXELS, Math.round(FULL_TEXT_PIXELS * frame.size));

    for (const [index, label] of labels.entries()) {
      const tag = tags.get(label);

      if (tag === undefined) {
        label.visible = false;
        places.delete(label);
        continue;
      }

      const { start } = tag;
      // The labels still to be placed can make room, but one that need not move is better.
      const waiting = running ? labels.slice(index + 1).flatMap((other) => other.visible && tags.has(other) ? [{ x: other.x, y: other.y, width: other.width, height: other.height }] : []) : [];

      if (label.style.fontSize !== textPixels) {
        label.style.fontSize = textPixels;
      }

      const { width, height } = label;
      const offsetOf = (spot: Spot) => offsetAt(tag, spot, width / 2, height / 2);
      const costAt = (spot: Spot): number => {
        const offset = offsetOf(spot);
        const x = start.x + offset.x;
        const y = start.y + offset.y;
        const meets = (box: LabelBox, room: number) => Math.abs(box.x - x) < (box.width + width) / 2 + room && Math.abs(box.y - y) < (box.height + height) / 2 - 2;
        const isHidden = Math.abs(x - obstacles.width / 2) > (obstacles.width - width) / 2 || Math.abs(y - obstacles.height / 2) > (obstacles.height - height) / 2;
        return spot.cost +
          (isHidden || placed.some((box) => meets(box, GAP_PIXELS)) ? HIDES_LABEL : 0) +
          (obstacles.bodies.some((body) => meets(body, 2)) ? HIDES_BODY : 0) +
          (waiting.some((box) => meets(box, GAP_PIXELS)) ? HIDES_ARROW : 0) +
          ([...tags.values()].some((other) => other !== tag && lineMeetsBox(other.start, other.tip, x, y, width / 2, height / 2 - 2)) ? HIDES_ARROW : 0) +
          (obstacles.numbers.some((box) => meets({ ...box, x: box.x + box.width / 2, y: box.y + box.height / 2 }, 0)) ? HIDES_NUMBER : 0);
      };
      const place = choosePlace(label, offsetOf, costAt);
      const spot = place?.spot;
      label.visible = spot !== undefined;

      if (place === undefined || spot === undefined) {
        continue;
      }

      const offset = offsetOf(spot);
      place.glide = running ? follow(place.glide, NOWHERE) : NOWHERE;
      label.position.set(start.x + offset.x + place.glide.x, start.y + offset.y + place.glide.y);
      // Where it is going, so the next ones do not make room for one that is leaving.
      placed.push({ x: start.x + offset.x, y: start.y + offset.y, width, height });
      patches.roundRect(label.x - width / 2 - 3, label.y - height / 2, width + 6, height, 4).fill({ color: sceneColors.paper, alpha: 0.9 });
    }
  }

  return { layer, begin, steady, add, draw };
}
