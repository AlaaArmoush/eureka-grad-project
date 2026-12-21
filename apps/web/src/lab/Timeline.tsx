import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { useStore } from "zustand";
import { labStore } from "./store.js";

const HOLD_DELAY_MILLISECONDS = 350;
const HOLD_REPEAT_MILLISECONDS = 60;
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

// The run as a slider from tick 0 to the furthest tick reached, one-tick step buttons, an editable time, and the CSV of the whole run.
// Seeks go out at most once a frame, whatever the pointer does; the thumb follows the pointer at once and the panels catch up on release.
// The thumb stays where the learner put it while a long rewind replays; the thin bar under it shows how far the replay has got.
export function Timeline({ tickSeconds, disabled, exporting, onSeek, onSettle, onCsv }: {
  tickSeconds: number;
  disabled: boolean;
  exporting: boolean;
  onSeek(tick: number): void;
  onSettle(): void;
  onCsv(): void;
}) {
  const { tick, lastTick, seek } = useStore(labStore, (state) => state.timeline);
  // The tick being scrubbed to; null when the run's own position is shown.
  const [scrub, setScrub] = useState<number | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const scrubbing = useRef<number | null>(null);
  const wanted = useRef<number | null>(null);
  const frame = useRef(0);
  const shift = useRef(false);
  const fine = useRef<{ readonly raw: number; readonly tick: number } | null>(null);
  const hold = useRef(0);
  const idle = useRef(0);
  const shown = scrub ?? seek?.toTick ?? tick;
  const off = disabled || lastTick === 0;
  const replayed = seek === null || seek.toTick === seek.fromTick ? 0 : (tick - seek.fromTick) / (seek.toTick - seek.fromTick);
  const style = { "--played": `${lastTick === 0 ? 0 : (shown / lastTick) * 100}%`, "--replayed": `${replayed * shown / Math.max(1, lastTick) * 100}%` } as CSSProperties;

  useEffect(() => () => {
    cancelAnimationFrame(frame.current);
    window.clearTimeout(hold.current);
    window.clearInterval(hold.current);
    window.clearTimeout(idle.current);
  }, []);

  function sendSeek(): void {
    frame.current = 0;
    const next = wanted.current;
    wanted.current = null;

    if (next !== null) {
      onSeek(next);
    }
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

  // The scrubbing has paused or stopped: send the last seek and bring the panels up to it.
  function flush(): void {
    window.clearTimeout(idle.current);
    fine.current = null;

    if (scrubbing.current === null) {
      return;
    }

    cancelAnimationFrame(frame.current);
    sendSeek();
    onSettle();
    scrubbing.current = null;
    setScrub(null);
  }

  // The pointer or key was let go.
  function settle(): void {
    window.clearTimeout(hold.current);
    window.clearInterval(hold.current);
    flush();
  }

  const here = (): number => scrubbing.current ?? shown;

  function slide(raw: number): void {
    if (!shift.current) {
      fine.current = null;
      go(raw);
      return;
    }

    fine.current ??= { raw, tick: here() };
    go(fine.current.tick + (raw - fine.current.raw) / FINE_FACTOR);
  }

  function trackShift(event: PointerEvent<HTMLInputElement>): void {
    if (event.shiftKey !== shift.current) {
      shift.current = event.shiftKey;
      fine.current = null;
    }
  }

  function keys(event: KeyboardEvent<HTMLInputElement>): void {
    const step = event.shiftKey ? 10 : 1;
    const move = event.key === "ArrowLeft" || event.key === "ArrowDown" ? -step : event.key === "ArrowRight" || event.key === "ArrowUp" ? step : null;

    if (move !== null) {
      event.preventDefault();
      go(here() + move);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      go(event.key === "Home" ? 0 : lastTick);
    }
  }

  // A press steps once and, held, repeats.
  function press(direction: -1 | 1): void {
    go(here() + direction);
    window.clearTimeout(hold.current);
    hold.current = window.setTimeout(() => {
      hold.current = window.setInterval(() => go(here() + direction), HOLD_REPEAT_MILLISECONDS);
    }, HOLD_DELAY_MILLISECONDS);
  }

  function stepButton(direction: -1 | 1, label: string, tip: string) {
    return (
      <button
        type="button"
        aria-label={label}
        data-tip={tip}
        disabled={off || (direction < 0 ? shown <= 0 : shown >= lastTick)}
        onPointerDown={(event) => { if (event.button === 0) { press(direction); } }}
        onPointerUp={settle}
        onPointerLeave={settle}
        onPointerCancel={settle}
        onClick={(event) => { if (event.detail === 0) { go(here() + direction); settle(); } }}
      >
        {direction < 0 ? <ChevronLeft size={14} /> : <ChevronRight size={14} />}
      </button>
    );
  }

  function submitTime(event: KeyboardEvent<HTMLInputElement>): void {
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
    <div className="timeline" style={style}>
      {stepButton(-1, "Back one tick", "Back one tick (←)")}
      <div className="timeline-track" data-tip="Timeline (arrow keys: one tick, Shift: ten; hold Shift to drag finely)">
        <input
          type="range"
          aria-label="Timeline"
          min={0}
          max={Math.max(1, lastTick)}
          step={1}
          value={shown}
          disabled={off}
          onChange={(event) => slide(Number(event.target.value))}
          onKeyDown={keys}
          onKeyUp={settle}
          onPointerDown={trackShift}
          onPointerMove={trackShift}
          onPointerUp={settle}
          onPointerCancel={settle}
          onBlur={settle}
        />
        <i className="timeline-replayed" />
      </div>
      {stepButton(1, "Forward one tick", "Forward one tick (→)")}
      <input
        className="timeline-time"
        aria-label="Time"
        data-tip="Go to a time in s, or a tick as 60t"
        disabled={off}
        value={draft ?? `${(shown * tickSeconds).toFixed(3)} s`}
        onFocus={(event) => { setDraft((shown * tickSeconds).toFixed(3)); event.currentTarget.select(); }}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={submitTime}
        onBlur={() => setDraft(null)}
      />
      <button type="button" aria-label="Download CSV" data-tip="Download the run as CSV" disabled={off || exporting} onClick={onCsv}><Download size={14} /></button>
    </div>
  );
}
