import { Download, Minus, Plus, SkipBack, Timer } from "../icons.js";
import { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { useStore } from "zustand";
import type { SceneDefinition } from "@eureka/contracts";
import { Select } from "./Select.js";
import { labStore, playheadStore, viewWidthMeters } from "./store.js";
import { SIZE_NAMES } from "./sizes.js";
import { sceneTime, suggestTimescale, TIME_UNITS, timescaleIndex, timescaleOf, TIMESCALES, timescaleText, timeText, timeUnitFor } from "./timescale.js";
import { useElementSize } from "./useElementSize.js";
import { useHoldRepeat } from "./use-hold-repeat.js";

// A pause this long in the scrubbing counts as letting go.
const IDLE_MILLISECONDS = 250;
// Holding Shift while dragging moves the tick this many times slower; Shift with an arrow key moves this many ticks.
const FINE_FACTOR = 10;

// "1.5" is a time in the chosen unit, "1.5 ms" one in its own; "60t" or "60 tick" is a tick.
function parseTick(text: string, tickSeconds: number, unitSeconds: number): number | null {
  const match = /^\s*(\d*\.?\d+(?:e[+-]?\d+)?)\s*(\D*?)\s*$/i.exec(text);

  if (match === null) {
    return null;
  }

  const value = Number(match[1]);
  const suffix = (match[2] ?? "").toLowerCase().replace(/^us$|^μs$/, "µs");

  if (/^(t|ticks?)$/.test(suffix)) {
    return value;
  }

  const seconds = suffix === "" ? unitSeconds : TIME_UNITS.find((unit) => unit.symbol === suffix)?.seconds;
  return seconds === undefined ? null : value * seconds / tickSeconds;
}

interface TimelineInput {
  readonly shown: number;
  // The tick being scrubbed or sought to, or null while the picture's own position shows.
  readonly target: number | null;
  // The picture's position when the panels were last updated, between two ticks in slow playback.
  readonly position: number;
  readonly lastTick: number;
  readonly tickSeconds: number;
  readonly off: boolean;
  // The tick a long seek has replayed to so far; null when none is under way.
  readonly replayTick: number | null;
  go(tick: number): void;
  here(): number;
  slide(raw: number): void;
  trackShift(shiftKey: boolean): void;
  keys(event: KeyboardEvent<HTMLElement>): void;
  settle(): void;
}

const TimelineContext = createContext<TimelineInput | null>(null);

// eslint-disable-next-line react-refresh/only-export-components -- the Energy graph is a second way to move along the run.
export function useTimeline(): TimelineInput {
  const input = useContext(TimelineContext);

  if (input === null) {
    throw new Error("The timeline controls need a TimelineProvider.");
  }

  return input;
}

// Holds what the scrubber, the step button and the time box share: the tick being scrubbed to, and how seeks go out. Seeks go out at
// most once a frame, whatever the pointer does; the scrubber follows the pointer at once and the panels catch up on release.
// Its children are not redrawn by its own updates, so scrubbing costs only the controls that read it.
export function TimelineProvider({ tickSeconds, disabled, onSeek, onSettle, children }: {
  tickSeconds: number;
  disabled: boolean;
  onSeek(tick: number): void;
  onSettle(): void;
  children: ReactNode;
}) {
  const { tick, lastTick, position, seek } = useStore(labStore, (state) => state.timeline);
  // The tick being scrubbed to; null when the run's own position is shown.
  const [scrub, setScrub] = useState<number | null>(null);
  const scrubbing = useRef<number | null>(null);
  const wanted = useRef<number | null>(null);
  const frame = useRef(0);
  const idle = useRef(0);
  const shift = useRef(false);
  const fine = useRef<{ readonly raw: number; readonly tick: number } | null>(null);
  const latest = useRef({ onSeek, onSettle });
  const target = scrub ?? seek?.toTick ?? null;
  const shown = target ?? tick;
  const replayTick = seek === null ? null : tick;

  useEffect(() => {
    latest.current = { onSeek, onSettle };
  });
  useEffect(() => () => {
    cancelAnimationFrame(frame.current);
    window.clearTimeout(idle.current);
  }, []);

  function sendSeek(): void {
    frame.current = 0;
    const next = wanted.current;
    wanted.current = null;

    if (next !== null) {
      latest.current.onSeek(next);
    }
  }

  // The scrubbing has paused or stopped: send the last seek and bring the panels up to it.
  function flush(): void {
    window.clearTimeout(idle.current);
    fine.current = null;

    if (scrubbing.current === null) {
      return;
    }

    cancelAnimationFrame(frame.current);
    sendSeek();
    latest.current.onSettle();
    scrubbing.current = null;
    setScrub(null);
  }

  // Show the tick now and seek to the latest one at the next frame.
  function go(next: number): void {
    const target = Math.min(lastTick, Math.max(0, Math.round(next)));
    scrubbing.current = target;
    setScrub(target);
    wanted.current = target;

    if (frame.current === 0) {
      frame.current = requestAnimationFrame(sendSeek);
    }

    window.clearTimeout(idle.current);
    idle.current = window.setTimeout(flush, IDLE_MILLISECONDS);
  }

  const here = (): number => scrubbing.current ?? shown;

  const input: TimelineInput = {
    shown,
    target,
    position: target ?? position,
    lastTick,
    tickSeconds,
    off: disabled || lastTick === 0,
    replayTick,
    go,
    here,
    // A pointer position, as a tick; with Shift held the tick follows the pointer ten times slower.
    slide(raw) {
      if (!shift.current) {
        fine.current = null;
        go(raw);
        return;
      }

      fine.current ??= { raw, tick: here() };
      go(fine.current.tick + (raw - fine.current.raw) / FINE_FACTOR);
    },
    trackShift(shiftKey) {
      if (shiftKey !== shift.current) {
        shift.current = shiftKey;
        fine.current = null;
      }
    },
    keys(event) {
      const step = event.shiftKey ? 10 : 1;
      const move = event.key === "ArrowLeft" || event.key === "ArrowDown" ? -step : event.key === "ArrowRight" || event.key === "ArrowUp" ? step : null;

      if (move !== null) {
        event.preventDefault();
        go(here() + move);
      } else if (event.key === "Home" || event.key === "End") {
        event.preventDefault();
        go(event.key === "Home" ? 0 : lastTick);
      }
    },
    settle: flush,
  };

  return <TimelineContext.Provider value={input}>{children}</TimelineContext.Provider>;
}

// What one mark of the timeline stands for: − and + step through the scales, the middle lists the units, and a scale that suits the
// scene is offered beside them when the chosen one is far off. It is never changed for the student.
export function TimescaleControl({ scene }: { scene: SceneDefinition }) {
  const seconds = useStore(labStore, (state) => state.timescaleSeconds);
  const setTimescale = useStore(labStore, (state) => state.setTimescale);
  const viewWidth = useStore(labStore, viewWidthMeters);
  const sceneSeconds = useMemo(() => sceneTime(scene, viewWidth), [scene, viewWidth]);
  const index = timescaleIndex(seconds);
  const suggestion = suggestTimescale(sceneSeconds, seconds);
  const shorter = TIMESCALES[index - 1];
  const longer = TIMESCALES[index + 1];

  return (
    <div className="timescale" role="group" aria-label="Timescale">
      <span className="playback-action" data-tip="Shorter marks">
        <button type="button" aria-label="Shorter marks" disabled={shorter === undefined} onClick={() => setTimescale(shorter?.seconds ?? seconds)}><Minus size={13} /></button>
      </span>
      <span className="playback-action" data-tip="One mark, one second of watching">
        <Select label="Unit of the timeline marks" text={timescaleText(timescaleOf(seconds))} value={timescaleOf(seconds).unit.symbol} options={TIME_UNITS.map(({ symbol, name }) => ({ value: symbol, label: name }))} onChange={(symbol) => setTimescale(TIME_UNITS.find((unit) => unit.symbol === symbol)?.seconds ?? seconds)} />
      </span>
      <span className="playback-action" data-tip="Longer marks">
        <button type="button" aria-label="Longer marks" disabled={longer === undefined} onClick={() => setTimescale(longer?.seconds ?? seconds)}><Plus size={13} /></button>
      </span>
      {suggestion !== undefined && <button className="timescale-suggestion" type="button" onClick={() => setTimescale(suggestion.seconds)}>Try {timescaleText(suggestion)}</button>}
    </div>
  );
}

// Shown while the run cannot keep up. At a scale far too long for the scene that is not the computer's fault, so it says so; the
// timeline offers the scale that suits.
export function SlowNotice({ scene, shown }: { scene: SceneDefinition; shown: boolean }) {
  const seconds = useStore(labStore, (state) => state.timescaleSeconds);
  const viewWidth = useStore(labStore, viewWidthMeters);
  const suggestion = useMemo(() => suggestTimescale(sceneTime(scene, viewWidth), seconds), [scene, viewWidth, seconds]);
  const tooLong = suggestion !== undefined && suggestion.seconds < seconds;

  return (
    <div className={`slow-notice${shown ? " is-shown" : ""}`} role="status">
      <span>
        <Timer size={14} />
        {tooLong ? `Too fast to watch at ${timescaleText(timescaleOf(seconds))} per mark` : "Unable to maintain real-time speed."}
      </span>
    </div>
  );
}

// One mark's width in pixels, the same at every timescale.
const MARK_PIXELS = 64;
const MINOR_PER_MARK = 5;
const RULER_HEIGHT = 32;
// Room for the playhead's handle at zero.
const RULER_INSET = 8;
// While running the ruler scrolls to keep the playhead left of this share of its width.
const FOLLOW_SHARE = 0.75;
// Marks drawn past the right edge, so the ruler can scroll this far before they are drawn again.
const SPARE_MARKS = 10;
// Numbers from here on do not fit between two marks, so the marks go without; the clock beside the ruler has the time.
const LONGEST_LABEL = 1e7;
// A scale can be so short that the run is more marks long than a number can count one by one. The ruler stands still here instead.
const LAST_MARK = 1e12;

// Moves one part of the ruler along it. While the run plays, the browser slides the part by itself: moving it from here on every frame
// would make the browser paint the page again each time.
interface Slider {
  // To this place now, going on from it at this many pixels a second.
  to(x: number, speed: number): void;
}

// A part this far from where it should be is put right, as when the run falls behind.
const SLIDE_ERROR_PIXELS = 1;
const SLIDE_SECONDS = 3600;

function createSlider(element: HTMLElement | SVGElement): Slider {
  let sliding: { readonly animation: Animation; readonly from: number; readonly speed: number } | null = null;

  return {
    to(x, speed) {
      if (sliding !== null && sliding.speed === speed && Math.abs(sliding.from + speed * Number(sliding.animation.currentTime) / 1000 - x) < SLIDE_ERROR_PIXELS) {
        return;
      }

      sliding?.animation.cancel();
      sliding = null;
      element.style.transform = `translateX(${x}px)`;

      if (speed !== 0) {
        const animation = element.animate({ transform: [`translateX(${x}px)`, `translateX(${x + speed * SLIDE_SECONDS}px)`] }, SLIDE_SECONDS * 1000);
        animation.startTime = document.timeline.currentTime;
        sliding = { animation, from: x, speed };
      }
    },
  };
}

// The marks from one on, laid out from the first. Only the zero names the unit; the clock beside the ruler always does.
const RulerMarks = memo(function RulerMarks({ first, length, count, symbol }: { first: number; length: number; count: number; symbol: string }) {
  return Array.from({ length }, (_, index) => (
    <g key={first + index}>
      {Array.from({ length: MINOR_PER_MARK }, (_, part) => {
        const x = (index + part / MINOR_PER_MARK) * MARK_PIXELS + 0.5;
        return <line key={part} className="ruler-tick" x1={x} x2={x} y1={RULER_HEIGHT} y2={RULER_HEIGHT - (part === 0 ? 10 : 5)} />;
      })}
      <text className="ruler-label" x={index * MARK_PIXELS + 4} y={RULER_HEIGHT - 14}>{(first + index) * count < LONGEST_LABEL && (first + index) * count}{first + index === 0 && ` ${symbol}`}</text>
    </g>
  ));
});

// The time ruler: a labelled mark for each step of the timescale, a thin line under the part already run, a playhead to drag, and a
// click anywhere jumps there. It scrolls with the playhead and the wheel. Hovering shows a faint line and the time under the pointer.
// It is a slider for keyboards and screen readers too. React draws the marks; the scrolling and the playhead move outside it.
export function TimelineRuler({ playing }: { playing: boolean }) {
  const { shown, target, lastTick, tickSeconds, off, replayTick, slide, trackShift, keys, settle } = useTimeline();
  const timescale = useStore(labStore, (state) => state.timescaleSeconds);
  const { ref, size } = useElementSize<HTMLDivElement>();
  const [hover, setHover] = useState<{ readonly tick: number; readonly x: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [first, setFirst] = useState(0);
  const scrolled = useRef<SVGSVGElement>(null);
  const head = useRef<SVGSVGElement>(null);
  const run = useRef<HTMLDivElement>(null);
  const runTrack = useRef<HTMLDivElement>(null);
  const sliders = useRef<{ readonly marks: Slider; readonly head: Slider; readonly run: Slider } | null>(null);
  // The left edge in marks, with what it was last fitted to.
  const view = useRef({ left: 0, headTick: 0, headMarks: 0, timescale, room: 0, playing });
  const width = size.width;
  const room = Math.max(0, width - RULER_INSET) / MARK_PIXELS;
  const length = Math.ceil(room) + SPARE_MARKS;
  const marksPerTick = tickSeconds / timescale;
  const { count, unit } = timescaleOf(timescale);

  useLayoutEffect(() => {
    if (scrolled.current === null || head.current === null || run.current === null) {
      return;
    }

    const parts = sliders.current ??= { marks: createSlider(scrolled.current), head: createSlider(head.current), run: createSlider(run.current) };

    function place(): void {
      const { position } = playheadStore.getState();
      const last = view.current;
      const headTick = target ?? position;
      const marksTo = (tick: number): number => Math.min(LAST_MARK, tick * marksPerTick);
      const headMarks = marksTo(headTick);
      // A new timescale leaves the playhead where it is on the screen.
      let left = last.timescale === timescale ? last.left : headMarks - (last.headMarks - last.left);

      if (!dragging && room > 0 && (last.headMarks !== headMarks || last.timescale !== timescale || last.room !== room || last.playing !== playing)) {
        const at = headMarks - left;
        left = at > (playing ? FOLLOW_SHARE * room : room) ? headMarks - FOLLOW_SHARE * room : at < 0 ? headMarks - (1 - FOLLOW_SHARE) * room : left;
      }

      left = Math.max(0, left);
      view.current = { left, headTick, headMarks, timescale, room, playing };

      const firstNeeded = Math.max(0, Math.floor(left) - 1);

      if (firstNeeded < first || left + room > first + length) {
        setFirst(firstNeeded);
      }

      const px = (marks: number): number => (marks - left) * MARK_PIXELS + RULER_INSET;
      // Slow playback has run one tick more than the picture shows.
      const runTicks = playing && lastTick <= position + 1 ? position : Math.max(lastTick, position);
      const runEnd = Math.max(0, Math.min(width, px(marksTo(replayTick ?? runTicks))));
      // One mark is one second of watching. The playhead moves until it reaches its share of the width; from there the marks do.
      const moves = playing && target === null && !dragging && headMarks < LAST_MARK;
      const follows = moves && left > 0 && headMarks - left >= FOLLOW_SHARE * room - 1e-6;
      const speed = moves && !follows ? MARK_PIXELS : 0;
      parts.marks.to(follows ? px(first) : Math.round(px(first)), follows ? -MARK_PIXELS : 0);
      parts.head.to(px(headMarks), speed);
      // A bar as long as the ruler, pushed out of it on the left; while running it ends at the playhead. It starts at the zero, which
      // stands a little in from the edge until the ruler scrolls.
      if (runTrack.current !== null) {
        runTrack.current.style.clipPath = `inset(0 0 0 ${Math.max(0, px(0))}px)`;
      }

      parts.run.to(runEnd - width, runTicks === position ? speed : 0);
    }

    function scroll(event: WheelEvent): void {
      event.preventDefault();
      const pixels = (event.deltaX || event.deltaY) * (event.deltaMode === 1 ? 16 : 1);
      const { left } = view.current;
      view.current.left = Math.min(Math.max(left, Math.min(LAST_MARK, lastTick * marksPerTick)), Math.max(0, left + pixels / MARK_PIXELS));
      setHover(null);
      place();
    }

    const ruler = ref.current;
    place();
    // React's own wheel listener cannot keep the page from scrolling.
    ruler?.addEventListener("wheel", scroll, { passive: false });
    const unsubscribe = playheadStore.subscribe(place);
    return () => {
      ruler?.removeEventListener("wheel", scroll);
      unsubscribe();
    };
  }, [ref, target, marksPerTick, timescale, dragging, room, playing, first, length, lastTick, replayTick, width]);

  // The tick under a pointer, from the ruler's own box and counted from the playhead.
  const tickAt = (event: PointerEvent<HTMLElement>): number => {
    const box = event.currentTarget.getBoundingClientRect();
    const { left, headTick, headMarks } = view.current;
    return Math.round(headTick + (Math.min(box.width, Math.max(0, event.clientX - box.left - RULER_INSET)) / MARK_PIXELS + left - headMarks) / marksPerTick);
  };

  function move(event: PointerEvent<HTMLElement>): void {
    trackShift(event.shiftKey);
    const tick = Math.min(lastTick, tickAt(event));
    const { left, headTick, headMarks } = view.current;
    setHover({ tick, x: (headMarks + (tick - headTick) * marksPerTick - left) * MARK_PIXELS + RULER_INSET });

    if (dragging) {
      slide(tickAt(event));
    }
  }

  return (
    <div
      ref={ref}
      className={`timeline-ruler${off ? " is-off" : ""}${dragging ? " is-dragging" : ""}`}
      role="slider"
      aria-label="Timeline"
      aria-valuemin={0}
      aria-valuemax={lastTick}
      aria-valuenow={shown}
      aria-valuetext={timeText(shown * tickSeconds, timescale)}
      aria-disabled={off}
      tabIndex={off ? -1 : 0}
      onKeyDown={off ? undefined : keys}
      onKeyUp={off ? undefined : settle}
      onBlur={settle}
      onPointerDown={(event) => {
        if (off || event.button !== 0) {
          return;
        }

        event.currentTarget.setPointerCapture(event.pointerId);
        trackShift(event.shiftKey);
        setDragging(true);
        slide(tickAt(event));
      }}
      onPointerMove={off ? undefined : move}
      onPointerUp={() => {
        setDragging(false);
        settle();
      }}
      onPointerCancel={() => {
        setDragging(false);
        settle();
      }}
      onPointerLeave={() => setHover(null)}
    >
      <div className="ruler-window" aria-hidden="true">
        <svg width={width} height={RULER_HEIGHT}><line className="ruler-baseline" x1={0} x2={width} y1={RULER_HEIGHT - 0.5} y2={RULER_HEIGHT - 0.5} /></svg>
        <svg ref={scrolled} width={length * MARK_PIXELS} height={RULER_HEIGHT}>{width > 0 && <RulerMarks first={first} length={length} count={count} symbol={unit.symbol} />}</svg>
        <div className="ruler-run" ref={runTrack}><div ref={run} style={{ width }} /></div>
        {hover !== null && !off && <svg width={width} height={RULER_HEIGHT}><line className="ruler-hover" x1={hover.x} x2={hover.x} y1={0} y2={RULER_HEIGHT} /></svg>}
        <svg ref={head} className="ruler-head" width={16} height={RULER_HEIGHT} viewBox={`-8 0 16 ${RULER_HEIGHT}`}>
          <line className="ruler-playhead" x1={0} x2={0} y1={6} y2={RULER_HEIGHT} />
          <path className="ruler-handle" d="M-5.5 0.5 h11 v6 l-5.5 5 l-5.5 -5 z" />
        </svg>
      </div>
      {hover !== null && !off && <span className="ruler-bubble" style={{ left: hover.x }}>{timeText(hover.tick * tickSeconds, timescale, 2)}</span>}
    </div>
  );
}

// One tick back, left of the ruler and beside the forward step.
export function TimelineStepBack() {
  const { off, here, go, shown, settle } = useTimeline();
  const hold = useHoldRepeat(() => go(here() - 1), settle);

  return (
    <span className="playback-action" data-tip="Back one tick">
      <button type="button" aria-label="Back one tick" disabled={off || shown <= 0} {...hold} onClick={(event) => { if (event.detail === 0) { go(here() - 1); settle(); } }}>
        <SkipBack size={14} />
      </button>
    </span>
  );
}

// The time of the tick shown, which can be typed over, and the CSV of the run.
export function TimelineReadout({ exporting, onCsv }: { exporting: boolean; onCsv(): void }) {
  const { position, tickSeconds, off, go, settle } = useTimeline();
  const timescale = useStore(labStore, (state) => state.timescaleSeconds);
  const unitSeconds = timeUnitFor(position * tickSeconds, timescale).seconds;
  // Each size has a time of its own, so with more than one the time says whose it is.
  const sizeName = useStore(labStore, ({ size, sizes }) => size === null || sizes.length < 2 ? null : SIZE_NAMES[size]);
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? timeText(position * tickSeconds, timescale);

  function submit(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Escape") {
      setDraft(null);
      event.currentTarget.blur();
    } else if (event.key === "Enter") {
      const next = parseTick(event.currentTarget.value, tickSeconds, unitSeconds);

      if (next !== null) {
        go(next);
        settle();
      }

      setDraft(null);
      event.currentTarget.blur();
    }
  }

  return (
    <div className="timeline-readout">
      {sizeName !== null && <span className="timeline-size">{sizeName}</span>}
      <input
        aria-label="Time"
        data-tip="Go to a time, or a tick as 60t"
        disabled={off}
        value={text}
        // As wide as its text, so the ruler gets the rest.
        style={{ width: `calc(${Math.max(7, text.length)}ch + 8px)` }}
        onFocus={(event) => { setDraft((position * tickSeconds / unitSeconds).toFixed(3)); event.currentTarget.select(); }}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={submit}
        onBlur={() => setDraft(null)}
      />
      <span className="playback-action" data-tip="Download the run as CSV">
        <button type="button" aria-label="Download CSV" disabled={off || exporting} onClick={onCsv}><Download size={14} /></button>
      </span>
    </div>
  );
}
