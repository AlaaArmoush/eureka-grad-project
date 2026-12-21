import { Download, SkipBack } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { useStore } from "zustand";
import { labStore } from "./store.js";
import { useElementSize } from "./useElementSize.js";
import { useHoldRepeat } from "./use-hold-repeat.js";

// A pause this long in the scrubbing counts as letting go.
const IDLE_MILLISECONDS = 250;
// Holding Shift while dragging moves the tick this many times slower; Shift with an arrow key moves this many ticks.
const FINE_FACTOR = 10;

// "1.5" or "1.5 s" is a time; "60t" or "60 tick" is a tick.
function parseTick(text: string, tickSeconds: number): number | null {
  const match = /^\s*(\d*\.?\d+)\s*(s|t|ticks?)?\s*$/i.exec(text);

  if (match === null) {
    return null;
  }

  const value = Number(match[1]);
  return match[2]?.toLowerCase().startsWith("t") ? value : value / tickSeconds;
}

interface TimelineInput {
  readonly shown: number;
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
  const { tick, lastTick, seek } = useStore(labStore, (state) => state.timeline);
  // The tick being scrubbed to; null when the run's own position is shown.
  const [scrub, setScrub] = useState<number | null>(null);
  const scrubbing = useRef<number | null>(null);
  const wanted = useRef<number | null>(null);
  const frame = useRef(0);
  const idle = useRef(0);
  const shift = useRef(false);
  const fine = useRef<{ readonly raw: number; readonly tick: number } | null>(null);
  const latest = useRef({ onSeek, onSettle });
  const shown = scrub ?? seek?.toTick ?? tick;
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

// The ruler's length in seconds: the recorded run with a quarter more, never under 5 s, so it grows smoothly as the run does.
const MINIMUM_AXIS_SECONDS = 5;
const AXIS_HEADROOM = 1.25;
const MAJOR_STEPS = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600];
// Closest labelled ticks, in pixels, so the numbers never crowd.
const LABEL_SPACING = 58;
const RULER_HEIGHT = 32;

const axisLength = (recordedSeconds: number): number => Math.max(MINIMUM_AXIS_SECONDS, recordedSeconds * AXIS_HEADROOM);

const secondsLabel = (seconds: number): string => `${Number(seconds.toFixed(2))} s`;

// The time ruler: ticks with second labels, the recorded part of the run shaded, a playhead to drag, and a click anywhere jumps there.
// Hovering shows a faint line and the time under the pointer. It is a slider for keyboards and screen readers too.
export function TimelineRuler() {
  const { shown, lastTick, tickSeconds, off, replayTick, slide, trackShift, keys, settle } = useTimeline();
  const { ref, size } = useElementSize<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const width = size.width;
  const axis = axisLength(lastTick * tickSeconds);
  const px = (ticks: number): number => ticks * tickSeconds / axis * width;
  const major = MAJOR_STEPS.find((step) => step / axis * width >= LABEL_SPACING) ?? MAJOR_STEPS[MAJOR_STEPS.length - 1] ?? 1;
  const minor = major / (String(major).startsWith("2") ? 4 : 5);
  const showMinor = minor / axis * width >= 5;
  const marks: { readonly seconds: number; readonly x: number; readonly major: boolean; readonly label: string }[] = [];

  for (let index = 0; index * minor <= axis + 1e-9; index += 1) {
    const seconds = index * minor;
    const isMajor = Math.abs(seconds / major - Math.round(seconds / major)) < 1e-6;

    if (isMajor || showMinor) {
      marks.push({ seconds, x: seconds / axis * width, major: isMajor, label: isMajor ? secondsLabel(seconds) : "" });
    }
  }

  // The tick under a pointer, from the ruler's own box.
  const tickAt = (event: PointerEvent<HTMLElement>): number => {
    const box = event.currentTarget.getBoundingClientRect();
    return Math.round(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * axis / tickSeconds);
  };

  function move(event: PointerEvent<HTMLElement>): void {
    trackShift(event.shiftKey);
    setHover(Math.min(lastTick, tickAt(event)));

    if (dragging) {
      slide(tickAt(event));
    }
  }

  const head = px(shown);

  return (
    <div
      ref={ref}
      className={`timeline-ruler${off ? " is-off" : ""}${dragging ? " is-dragging" : ""}`}
      role="slider"
      aria-label="Timeline"
      aria-valuemin={0}
      aria-valuemax={lastTick}
      aria-valuenow={shown}
      aria-valuetext={`${(shown * tickSeconds).toFixed(3)} s`}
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
        <rect className="ruler-recorded" x={0} y={0} width={px(lastTick)} height={RULER_HEIGHT} />
        {replayTick !== null && <rect className="ruler-replayed" x={0} y={0} width={px(replayTick)} height={RULER_HEIGHT} />}
        <line className="ruler-baseline" x1={0} x2={width} y1={RULER_HEIGHT - 0.5} y2={RULER_HEIGHT - 0.5} />
        {marks.map((mark) => (
          <g key={mark.seconds}>
            <line className="ruler-tick" x1={mark.x + 0.5} x2={mark.x + 0.5} y1={RULER_HEIGHT} y2={RULER_HEIGHT - (mark.major ? 10 : 5)} />
            {mark.major && <text className="ruler-label" x={mark.x + 4} y={RULER_HEIGHT - 14}>{mark.label}</text>}
          </g>
        ))}
        {hover !== null && !off && <line className="ruler-hover" x1={px(hover)} x2={px(hover)} y1={0} y2={RULER_HEIGHT} />}
        <line className="ruler-playhead" x1={head} x2={head} y1={6} y2={RULER_HEIGHT} />
        <path className="ruler-handle" d={`M${head - 5.5} 0.5 h11 v6 l-5.5 5 l-5.5 -5 z`} />
      </svg>
      {hover !== null && !off && <span className="ruler-bubble" style={{ left: px(hover) }}>{(hover * tickSeconds).toFixed(2)} s</span>}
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
  const { shown, tickSeconds, off, go, settle } = useTimeline();
  const [draft, setDraft] = useState<string | null>(null);

  function submit(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "Escape") {
      setDraft(null);
      event.currentTarget.blur();
    } else if (event.key === "Enter") {
      const next = parseTick(event.currentTarget.value, tickSeconds);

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
        data-tip="Go to a time in s, or a tick as 60t"
        disabled={off}
        value={draft ?? `${(shown * tickSeconds).toFixed(3)} s`}
        onFocus={(event) => { setDraft((shown * tickSeconds).toFixed(3)); event.currentTarget.select(); }}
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
