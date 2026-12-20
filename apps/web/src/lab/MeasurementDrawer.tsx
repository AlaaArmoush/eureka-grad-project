import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { Activity, ArrowLeftRight, ChevronDown, ChevronUp, Gauge, ListOrdered, TriangleAlert, type LucideIcon } from "lucide-react";
import type { Body, Snapshot, SnapshotEvent, TargetTrigger } from "@eureka/contracts";
import { EventTimeline } from "./EventTimeline.js";
import { ObservationNotebook, SimulationNotes } from "./ObservationNotebook.js";
import { CollisionsPanel } from "./CollisionInspector.js";
import { impactsInvolving, type RecordedCollision } from "./collision-readings.js";
import type { SwingRecord } from "./oscillation-readings.js";
import { SwingGraph } from "./SwingGraph.js";
import { objectName } from "./lab-messages.js";

const NO_SWINGS: ReadonlyMap<string, SwingRecord> = new Map();

// Each measurement tool is one tab, always present and in this order; a topic adds its tool as one more entry.
type InstrumentId = "readouts" | "events" | "swing" | "collisions" | "notes";

interface Instrument {
  readonly id: InstrumentId;
  readonly label: string;
  readonly Icon: LucideIcon;
  readonly count?: number;
  // Problems use the warning look.
  readonly alert?: boolean;
  readonly content: ReactNode;
}

interface DrawerPreferences {
  readonly open: boolean;
  readonly tab: InstrumentId;
}

const PREFERENCES_KEY = "eureka-measurement-drawer";
const INSTRUMENT_IDS: readonly InstrumentId[] = ["readouts", "events", "swing", "collisions", "notes"];
const DEFAULT_PREFERENCES: DrawerPreferences = { open: true, tab: "readouts" };

// The last open/closed state and tab this browser used.
function loadPreferences(): DrawerPreferences {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? "null");

    if (typeof saved !== "object" || saved === null) {
      return DEFAULT_PREFERENCES;
    }

    const { open, tab } = saved as Record<string, unknown>;

    return {
      open: typeof open === "boolean" ? open : DEFAULT_PREFERENCES.open,
      tab: INSTRUMENT_IDS.find((id) => id === tab) ?? DEFAULT_PREFERENCES.tab,
    };
  } catch {
    // Storage can be blocked or hold unreadable data; the defaults still work.
    return DEFAULT_PREFERENCES;
  }
}

// The run's events that involve the selection; all of them when nothing is selected.
function selectionEvents(events: readonly SnapshotEvent[], selectedEntityId: string | null): readonly SnapshotEvent[] {
  return events.filter((event) => selectedEntityId === null ||
    event.bodyId === selectedEntityId ||
    (event.kind === "targetEntered" ? event.targetId === selectedEntityId : event.surfaceBodyId === selectedEntityId));
}

// The full-width measurements area under the lab. One tool shows at a time, so new topics add tabs, not panels.
export function MeasurementDrawer({ snapshot, bodies, targets, selectedEntityId, runEvents, collisions = [], swings = NO_SWINGS, onInspectImpact }: {
  snapshot: Snapshot;
  // The scene's bodies, for the readouts that need a mass.
  readonly bodies?: readonly Body[] | undefined;
  readonly targets?: readonly TargetTrigger[] | undefined;
  selectedEntityId: string | null;
  runEvents: readonly SnapshotEvent[];
  // The run's recorded impacts.
  collisions?: readonly RecordedCollision[] | undefined;
  // Each oscillating body's swing.
  swings?: ReadonlyMap<string, SwingRecord> | undefined;
  // Choosing an impact pauses the lab (D55).
  onInspectImpact?: (() => void) | undefined;
}) {
  const [preferences, setPreferences] = useState(loadPreferences);
  const open = preferences.open;

  const events = selectionEvents(runEvents, selectedEntityId);
  const readouts: Instrument = { id: "readouts", label: "Readouts", Icon: Gauge, content: <ObservationNotebook snapshot={snapshot} selectedEntityId={selectedEntityId} bodies={bodies} targets={targets} /> };
  // Selecting the spring or rod shows the body it holds.
  const swing = [...swings.values()].find(({ oscillator }) => oscillator.bodyId === selectedEntityId || oscillator.jointId === selectedEntityId);
  const swingHint = swings.size === 0 ? "Nothing in this scene swings" : selectedEntityId === null ? "Select what swings" : `${objectName(selectedEntityId)} doesn't swing`;
  const impacts = impactsInvolving(collisions, selectedEntityId);
  const instruments: Instrument[] = [
    readouts,
    { id: "events", label: "Events", Icon: ListOrdered, count: events.length, content: <EventTimeline events={events} runEventCount={runEvents.length} selectedEntityId={selectedEntityId} nowSeconds={snapshot.simulationTimeSeconds} /> },
    { id: "swing", label: "Swing", Icon: Activity, content: <SwingGraph record={swing} hint={swingHint} /> },
    { id: "collisions", label: "Collisions", Icon: ArrowLeftRight, count: impacts.length, content: <CollisionsPanel impacts={impacts} runImpactCount={collisions.length} selectedEntityId={selectedEntityId} onChoose={onInspectImpact} /> },
    { id: "notes", label: "Notes", Icon: TriangleAlert, count: snapshot.diagnostics.length, alert: snapshot.diagnostics.length > 0, content: <SimulationNotes diagnostics={snapshot.diagnostics} /> },
  ];

  const active = instruments.find((instrument) => instrument.id === preferences.tab) ?? readouts;

  // The tool stays drawn while the drawer slides shut (the CSS transition's length), then unmounts.
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    if (!closing) {
      return;
    }

    const timer = window.setTimeout(() => setClosing(false), 280);
    return () => window.clearTimeout(timer);
  }, [closing]);

  useEffect(() => {
    try {
      localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences));
    } catch {
      // The choices still apply for this visit.
    }
  }, [preferences]);

  function chooseTab(tab: InstrumentId): void {
    setPreferences((current) => ({ ...current, tab, open: true }));
  }

  function handleTabKeys(event: KeyboardEvent<HTMLDivElement>): void {
    const index = instruments.findIndex((instrument) => instrument.id === active.id);
    const nextIndex = event.key === "ArrowRight" ? (index + 1) % instruments.length
      : event.key === "ArrowLeft" ? (index + instruments.length - 1) % instruments.length
        : event.key === "Home" ? 0
          : event.key === "End" ? instruments.length - 1
            : null;
    const next = nextIndex === null ? undefined : instruments[nextIndex];

    if (next === undefined) {
      return;
    }

    event.preventDefault();
    chooseTab(next.id);
    event.currentTarget.querySelector<HTMLButtonElement>(`#drawer-tab-${next.id}`)?.focus();
  }

  return (
    <section className={`measurement-drawer${open ? " is-open" : ""}`} aria-label="Measurements">
      <div className="drawer-strip">
        <div className="drawer-tabs" role="tablist" aria-label="Measurement tools" onKeyDown={handleTabKeys}>
          {instruments.map(({ id, label, Icon, count, alert }) => (
            <button
              key={id}
              id={`drawer-tab-${id}`}
              className={alert === true ? "is-alert" : undefined}
              type="button"
              role="tab"
              aria-selected={active.id === id}
              aria-controls="measurement-panel"
              tabIndex={active.id === id ? 0 : -1}
              onClick={() => chooseTab(id)}
            >
              <Icon size={14} aria-hidden="true" /><span>{label}</span>{count !== undefined && <span className="count-badge" data-empty={count === 0 ? "" : undefined}>{count > 99 ? "99+" : count}</span>}
            </button>
          ))}
        </div>
        <button
          className="tool-btn drawer-toggle"
          type="button"
          aria-expanded={open}
          aria-controls="measurement-panel"
          aria-label={open ? "Hide measurements" : "Show measurements"}
          data-tip={open ? "Hide measurements" : "Show measurements"}
          onClick={() => {
            setClosing(open);
            setPreferences((current) => ({ ...current, open: !current.open }));
          }}
        >
          {open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>
      </div>
      {/* Only the open tool renders, and while closing, the one sliding shut. */}
      <div id="measurement-panel" className={`drawer-body${open ? "" : " is-closing"}`} role="tabpanel" aria-labelledby={`drawer-tab-${active.id}`} hidden={!open && !closing}>
        {(open || closing) && active.content}
      </div>
    </section>
  );
}
