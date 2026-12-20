import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { SnapshotEvent } from "@eureka/contracts";
import { RUN_EVENT_LIMIT } from "./controller.js";
import { describeEvent, eventLimitNote, objectName } from "./lab-messages.js";

// Room for the end marks and the axis names, in pixels, as in the Swing plot.
const MARGIN = { left: 28, right: 28, top: 14, bottom: 44 };
const SHORTEST_SPAN_SECONDS = 10;
// Marks closer than this on the line are one spot; a lane is free again once the last mark in it is this far behind.
const SAME_SPOT_PIXELS = 4;
const GLYPH_PIXELS = 20;
const LANE_PIXELS = 18;

interface Mark {
  readonly x: number;
  readonly lane: number;
  // Positions in the event list, in time order.
  readonly indexes: number[];
}

// The line's tick step, 1, 2 or 5 times a power of ten, and its ten or twelve steps: twelve only past the tenth, so the scale
// changes a few times in a run, not with every second.
function scaleFor(seconds: number): { readonly step: number; readonly steps: number } {
  const longest = Math.max(seconds, SHORTEST_SPAN_SECONDS);
  const power = 10 ** Math.floor(Math.log10(longest / 12));
  const step = [1, 2, 5, 10].map((factor) => factor * power).find((candidate) => candidate * 12 >= longest * (1 - 1e-9)) ?? 10 * power;
  return { step, steps: longest <= step * 10 * (1 + 1e-9) ? 10 : 12 };
}

// Each event's mark. Events at one spot share a mark with a count; near ones go to the lowest free lane above the line. When every
// lane is busy the event takes the lane that frees first, joining that lane's last mark if it is that close, so every event
// stays reachable and no mark stands for a stretch of time.
function placeMarks(xs: readonly number[], lanes: number): Mark[] {
  const marks: Mark[] = [];
  const laneEnds = Array.from({ length: lanes }, () => -Infinity);
  const laneMarks: (Mark | undefined)[] = Array.from({ length: lanes }, () => undefined);

  xs.forEach((x, index) => {
    const previous = marks.at(-1);
    const free = laneEnds.findIndex((end) => x - end >= GLYPH_PIXELS);
    const soonest = laneEnds.indexOf(Math.min(...laneEnds));
    const lane = free === -1 ? soonest : free;
    const joined = previous !== undefined && x - previous.x <= SAME_SPOT_PIXELS ? previous : free === -1 && x - (laneEnds[lane] ?? 0) < GLYPH_PIXELS / 2 ? laneMarks[lane] : undefined;

    if (joined !== undefined) {
      joined.indexes.push(index);
    } else {
      const mark = { x, lane, indexes: [index] };
      marks.push(mark);
      laneEnds[lane] = x;
      laneMarks[lane] = mark;
    }
  });

  return marks;
}

const chipWidth = (count: number): number => 10 + 6 * String(count).length;

// A surface hit is a filled circle and a target entry a diamond, so the two differ without colour.
function KindShape({ kind }: { kind: SnapshotEvent["kind"] }) {
  return kind === "targetEntered"
    ? <path className="event-glyph is-enter" d="M0,-7L7,0L0,7L-7,0Z" />
    : <circle className="event-glyph is-hit" r={5.5} />;
}

function plainSentence(event: SnapshotEvent): string {
  const { title, detail } = describeEvent(event);
  return `${event.timeSeconds.toFixed(3)} seconds, ${title}: ${detail}`;
}

// The Events tab: one time line across the tab, each event a mark at its simulation time, and the details of one event under
// it: the one pointed at, the one chosen with the arrow keys, or else the latest. Empty, it is the same line with its seconds.
export function EventTimeline({ events, runEventCount, selectedEntityId, nowSeconds }: {
  events: readonly SnapshotEvent[];
  runEventCount: number;
  selectedEntityId: string | null;
  nowSeconds: number;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [pinnedId, setPinnedId] = useState<string | null>(null);

  useEffect(() => {
    const frame = frameRef.current;

    if (frame === null) {
      return;
    }

    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined) {
        setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
      }
    });
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  const latest = events.at(-1);
  const pinnedIndex = events.findIndex((event) => event.id === pinnedId);
  const hovered = events.find((event) => event.id === hoverId);
  const shown = hovered ?? events[pinnedIndex] ?? latest;
  const shownIndex = shown === undefined ? -1 : events.indexOf(shown);

  const { step, steps } = scaleFor(Math.max(nowSeconds, latest?.timeSeconds ?? 0));
  const span = step * steps;
  const plotWidth = Math.max(0, size.width - MARGIN.left - MARGIN.right);
  const axisY = size.height - MARGIN.bottom;
  const laneCount = Math.max(1, Math.floor((axisY - MARGIN.top - 12) / LANE_PIXELS));
  const toX = (seconds: number): number => MARGIN.left + seconds / span * plotWidth;
  const laneY = (lane: number): number => axisY - 14 - lane * LANE_PIXELS;
  const marks = placeMarks(events.map((event) => toX(event.timeSeconds)), laneCount);
  const shownMark = marks.find((mark) => mark.indexes.includes(shownIndex));
  const ticks = Array.from({ length: steps + 1 }, (_, index) => index * step);

  function choose(index: number): void {
    const event = events[Math.min(events.length - 1, Math.max(0, index))];

    if (event !== undefined) {
      setPinnedId(event.id);
    }
  }

  function handleKeys(event: KeyboardEvent<HTMLDivElement>): void {
    const target = event.key === "ArrowRight" ? shownIndex + 1 : event.key === "ArrowLeft" ? shownIndex - 1 : event.key === "Home" ? 0 : event.key === "End" ? events.length - 1 : null;

    if (event.key === "Escape") {
      setPinnedId(null);
    } else if (target !== null && events.length > 0) {
      event.preventDefault();
      choose(target);
    }
  }

  // A click chooses the mark's first event, and each further click on the chosen mark steps through the events it holds.
  function clickMark(mark: Mark): void {
    const at = mark.indexes.indexOf(pinnedIndex);
    setHoverId(null);
    choose(mark.indexes[at === -1 ? 0 : (at + 1) % mark.indexes.length] ?? 0);
  }

  const hint = selectedEntityId === null || runEventCount === 0 ? "No events yet" : `No events for ${objectName(selectedEntityId)}`;
  const description = shown === undefined ? undefined : describeEvent(shown);
  const groupPosition = shownMark === undefined ? 0 : shownMark.indexes.indexOf(shownIndex);

  return (
    <div className="event-timeline">
      <div
        ref={frameRef}
        className="event-plot"
        tabIndex={events.length === 0 ? undefined : 0}
        role="group"
        aria-label="Event time line. Left and right arrow keys move between events."
        onKeyDown={handleKeys}
        onBlur={() => setHoverId(null)}
      >
        <svg width={size.width} height={size.height} aria-hidden="true">
          {ticks.map((seconds) => (
            <g key={seconds}>
              <line className="swing-grid" x1={toX(seconds)} x2={toX(seconds)} y1={MARGIN.top} y2={axisY} />
              <text className="swing-tick" x={toX(seconds)} y={size.height - 28} textAnchor="middle">{Number(seconds.toFixed(3))}</text>
            </g>
          ))}
          <line className="swing-equilibrium" x1={MARGIN.left} x2={MARGIN.left + plotWidth} y1={axisY} y2={axisY} />
          <text className="swing-axis" x={MARGIN.left + plotWidth / 2} y={size.height - 8} textAnchor="middle">Time t (s)</text>
          {events.length === 0 && <text className="swing-hint" x={MARGIN.left + plotWidth / 2} y={(MARGIN.top + axisY) / 2} textAnchor="middle">{hint}</text>}
          {runEventCount >= RUN_EVENT_LIMIT && <text className="swing-tick event-limit" x={size.width - MARGIN.right} y={MARGIN.top - 2} textAnchor="end">{eventLimitNote(RUN_EVENT_LIMIT)}</text>}
          {marks.map((mark) => {
            const first = events[mark.indexes[0] ?? 0];
            const chosen = mark === shownMark;
            const kinds = new Set(mark.indexes.map((index) => events[index]?.kind));

            return (
              <g
                key={first?.id}
                className={`event-mark${chosen ? " is-chosen" : ""}`}
                transform={`translate(${mark.x.toFixed(1)} 0)`}
                onPointerEnter={() => setHoverId(first?.id ?? null)}
                onPointerLeave={() => setHoverId(null)}
                onClick={() => clickMark(mark)}
              >
                <line className="event-stem" x1={0} x2={0} y1={axisY} y2={laneY(mark.lane)} />
                <circle className="event-hit-area" cx={0} cy={laneY(mark.lane)} r={13} />
                <g transform={`translate(0 ${laneY(mark.lane)})`}>
                  {chosen && <circle className="event-ring" r={12} />}
                  {mark.indexes.length === 1 && first !== undefined ? <KindShape kind={first.kind} /> : (
                    <>
                      <rect className={`event-chip${kinds.size === 1 && first?.kind === "targetEntered" ? " is-enter" : kinds.size === 1 ? " is-hit" : ""}`} x={-chipWidth(mark.indexes.length) / 2} y={-8} width={chipWidth(mark.indexes.length)} height={16} rx={8} />
                      <text className="event-count" textAnchor="middle" dominantBaseline="central">{mark.indexes.length}</text>
                    </>
                  )}
                </g>
              </g>
            );
          })}
          <circle className="event-now" cx={toX(nowSeconds)} cy={axisY} r={4} />
        </svg>
      </div>
      <div className="event-detail" aria-live="polite">
        {shown !== undefined && description !== undefined && (
          <>
            <svg className="event-kind" width={16} height={16} viewBox="-8 -8 16 16" aria-hidden="true"><KindShape kind={shown.kind} /></svg>
            <div>
              <strong>{description.title}<time data-tip={`${shown.timeSeconds} s, tick ${shown.tick}`}>{shown.timeSeconds.toFixed(3)} s</time></strong>
              <span>{description.detail}</span>
            </div>
            {shownMark !== undefined && shownMark.indexes.length > 1 && (
              <div className="event-group">
                <button type="button" aria-label="Previous event at this spot" onClick={() => choose(shownMark.indexes[(groupPosition + shownMark.indexes.length - 1) % shownMark.indexes.length] ?? 0)}><ChevronLeft size={14} aria-hidden="true" /></button>
                <span>{groupPosition + 1} of {shownMark.indexes.length}</span>
                <button type="button" aria-label="Next event at this spot" onClick={() => choose(shownMark.indexes[(groupPosition + 1) % shownMark.indexes.length] ?? 0)}><ChevronRight size={14} aria-hidden="true" /></button>
              </div>
            )}
          </>
        )}
      </div>
      <ol className="visually-hidden" aria-label="Events">
        {events.map((event) => <li key={event.id}>{plainSentence(event)}</li>)}
      </ol>
    </div>
  );
}
