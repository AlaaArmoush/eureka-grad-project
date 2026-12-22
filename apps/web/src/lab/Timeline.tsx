import { Download, Minus, Plus, SkipBack } from "../icons.js";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { useStore } from "zustand";
import type { SceneDefinition } from "@eureka/contracts";
import { Select } from "./Select.js";
import { labStore, viewWidthMeters } from "./store.js";
import { sceneTime, suggestTimescale, TIME_UNITS, timescaleIndex, timescaleOf, TIMESCALES, timescaleText, timeText } from "./timescale.js";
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

function useTimeline(): TimelineInput {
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

// One mark's width in pixels, the same at every timescale.
const MARK_PIXELS = 64;
const MINOR_PER_MARK = 5;
const RULER_HEIGHT = 32;
// Room for the playhead's handle at zero.
const RULER_INSET = 8;
// While running the ruler scrolls to keep the playhead left of this share of its width.
const FOLLOW_SHARE = 0.75;

// The time ruler: a labelled mark for each step of the timescale, a thin line under the part already run, a playhead to drag, and a
// click anywhere jumps there. It scrolls with the playhead and the wheel. Hovering shows a faint line and the time under the pointer.
// It is a slider for keyboards and screen readers too.
export function TimelineRuler({ playing }: { playing: boolean }) {
  const { shown, target, lastTick, tickSeconds, off, replayTick, slide, trackShift, keys, settle } = useTimeline();
  const playhead = useStore(labStore, (state) => state.playhead);
  const timescale = useStore(labStore, (state) => state.timescaleSeconds);
  const { ref, size } = useElementSize<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const width = size.width;
  const room = Math.max(0, width - RULER_INSET) / MARK_PIXELS;
  const marksPerTick = tickSeconds / timescale;
  const headMarks = (target ?? playhead) * marksPerTick;
  // The left edge, in marks, with what it was last fitted to.
  const [view, setView] = useState({ left: 0, headMarks, timescale, room, playing });
  let left = view.left;

  if (view.headMarks !== headMarks || view.timescale !== timescale || view.room !== room || view.playing !== playing) {
    // A new timescale leaves the playhead where it is on the screen.
    left = view.timescale === timescale ? left : headMarks - (view.headMarks - left);

    if (!dragging && room > 0) {
      const at = headMarks - left;
      left = playing && at > FOLLOW_SHARE * room ? headMarks - FOLLOW_SHARE * room : at > room ? headMarks - FOLLOW_SHARE * room : at < 0 ? headMarks - (1 - FOLLOW_SHARE) * room : left;
    }

    left = Math.max(0, left);
    setView({ left, headMarks, timescale, room, playing });
  }

  const px = (ticks: number): number => (ticks * marksPerTick - left) * MARK_PIXELS + RULER_INSET;
  const { count, unit } = timescaleOf(timescale);
  const firstMark = Math.max(0, Math.floor(left) - 1);
  const marks = width === 0 ? [] : Array.from({ length: Math.ceil(room) + 2 }, (_, index) => firstMark + index);
  const lastMarks = lastTick * marksPerTick;
  // Slow playback has run one tick more than the picture shows.
  const runTicks = playing && lastTick <= playhead + 1 ? playhead : Math.max(lastTick, playhead);

  // React's own wheel listener cannot keep the page from scrolling.
  useEffect(() => {
    const ruler = ref.current;
    const scroll = (event: WheelEvent): void => {
      event.preventDefault();
      const pixels = (event.deltaX || event.deltaY) * (event.deltaMode === 1 ? 16 : 1);
      setView((current) => ({ ...current, left: Math.min(Math.max(current.left, lastMarks), Math.max(0, current.left + pixels / MARK_PIXELS)) }));
    };
    ruler?.addEventListener("wheel", scroll, { passive: false });
    return () => ruler?.removeEventListener("wheel", scroll);
  }, [ref, lastMarks]);

  // The tick under a pointer, from the ruler's own box.
  const tickAt = (event: PointerEvent<HTMLElement>): number => {
    const box = event.currentTarget.getBoundingClientRect();
    return Math.round((Math.min(box.width, Math.max(0, event.clientX - box.left - RULER_INSET)) / MARK_PIXELS + left) / marksPerTick);
  };

  function move(event: PointerEvent<HTMLElement>): void {
    trackShift(event.shiftKey);
    setHover(Math.min(lastTick, tickAt(event)));

    if (dragging) {
      slide(tickAt(event));
    }
  }

  const head = px(target ?? playhead);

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
      <svg width={width} height={RULER_HEIGHT} aria-hidden="true">
        <line className="ruler-baseline" x1={0} x2={width} y1={RULER_HEIGHT - 0.5} y2={RULER_HEIGHT - 0.5} />
        {marks.map((mark) => {
          const x = (mark - left) * MARK_PIXELS + RULER_INSET;
          return (
            <g key={mark}>
              {Array.from({ length: MINOR_PER_MARK }, (_, part) => (
                <line key={part} className="ruler-tick" x1={x + part * MARK_PIXELS / MINOR_PER_MARK + 0.5} x2={x + part * MARK_PIXELS / MINOR_PER_MARK + 0.5} y1={RULER_HEIGHT} y2={RULER_HEIGHT - (part === 0 ? 10 : 5)} />
              ))}
              <text className="ruler-label" x={x + 4} y={RULER_HEIGHT - 14}>{mark * count} {unit.symbol}</text>
            </g>
          );
        })}
        <line className="ruler-run" x1={Math.max(0, px(0))} x2={Math.max(0, Math.min(width, px(replayTick ?? runTicks)))} y1={RULER_HEIGHT - 1} y2={RULER_HEIGHT - 1} />
        {hover !== null && !off && <line className="ruler-hover" x1={px(hover)} x2={px(hover)} y1={0} y2={RULER_HEIGHT} />}
        <line className="ruler-playhead" x1={head} x2={head} y1={6} y2={RULER_HEIGHT} />
        <path className="ruler-handle" d={`M${head - 5.5} 0.5 h11 v6 l-5.5 5 l-5.5 -5 z`} />
      </svg>
      {hover !== null && !off && <span className="ruler-bubble" style={{ left: px(hover) }}>{timeText(hover * tickSeconds, timescale, 2)}</span>}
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
  const unitSeconds = timescaleOf(timescale).unit.seconds;
  const [draft, setDraft] = useState<string | null>(null);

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
      <input
        aria-label="Time"
        data-tip="Go to a time, or a tick as 60t"
        disabled={off}
        value={draft ?? timeText(position * tickSeconds, timescale)}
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
