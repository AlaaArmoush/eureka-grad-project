import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useStore } from "zustand";
import type { Body, Joint, Snapshot, SnapshotEvent, TargetTrigger, Vector2 } from "@eureka/contracts";
import { EventLog, ObservationNotebook, SimulationNotes } from "./ObservationNotebook.js";
import { CollisionsPanel } from "./CollisionInspector.js";
import { EnergyPanel } from "./EnergyPanel.js";
import { createEnergyRecorder, readEnergy } from "./energy-readings.js";
import { labStore } from "./store.js";
import { swatchColor } from "./materials.js";
import { impactsInvolving, type RecordedCollision } from "./collision-readings.js";
import type { SwingRecord } from "./oscillation-readings.js";
import { SwingGraph } from "./SwingGraph.js";
import { objectName } from "./lab-messages.js";

const NO_BODIES: readonly Body[] = [];
const NO_JOINTS: readonly Joint[] = [];
const NO_GRAVITY: Vector2 = { x: 0, y: 0 };
const NO_SWINGS: ReadonlyMap<string, SwingRecord> = new Map();

// Each measurement tool is one tab, always present and in this order; a topic adds its tool as one more entry.
type InstrumentId = "readouts" | "events" | "collisions" | "swing" | "energy" | "notes";

// Each tool's drawing, in the object icons' line and tint: a dial, a stopwatch, a ball in front of an impact burst, a pendulum, stacked energy bars, a note.
function InstrumentIcon({ id }: { readonly id: InstrumentId }) {
  const tint = { fill: "currentColor", fillOpacity: .2 } as const;
  let drawing: ReactNode;

  switch (id) {
    case "readouts": drawing = <><path d="M3.5 17A8.5 8.5 0 1 1 20.5 17" /><path d="M12 17L16 10.5" /><circle cx="12" cy="17" r="1.6" fill="currentColor" stroke="none" /></>; break;
    case "events": drawing = <><circle cx="12" cy="13.5" r="7.5" {...tint} /><path d="M10 2.5H14M12 2.5V6M12 13.5V9.5M18.2 6.6L19.6 5.2" /></>; break;
    case "collisions": drawing = <><path d="M14.0 1.5L15.5 5.8L19.5 3.5L17.9 7.8L22.4 8.5L18.4 10.8L21.4 14.2L16.9 13.4L16.9 18.0L14.0 14.5L11.1 18.0L11.1 13.4L6.6 14.2L9.6 10.8L5.6 8.5L10.1 7.8L8.5 3.5L12.5 5.8Z" {...tint} /><circle cx="7.5" cy="16" r="5" style={{ fill: "var(--bg-2)" }} /><circle cx="7.5" cy="16" r="5" {...tint} /></>; break;
    case "swing": drawing = <><path d="M8 3H16M12 3L16.2 14.5" /><circle cx="17.1" cy="17.1" r="2.8" {...tint} /><path d="M6.9 17.1A15 15 0 0 0 14.1 17.85" strokeDasharray="1.5 2.2" opacity=".6" /></>; break;
    case "energy": drawing = <><rect x="3" y="4" width="11" height="4" rx="1.5" {...tint} /><rect x="3" y="10" width="17" height="4" rx="1.5" {...tint} /><rect x="3" y="16" width="7" height="4" rx="1.5" {...tint} /></>; break;
    case "notes": drawing = <><path d="M6 3H14L18 7V21H6Z" {...tint} /><path d="M14 3V7H18M9 12H15M9 16H13" /></>; break;
  }

  return <svg viewBox="0 0 24 24" width={18} height={18} fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{drawing}</svg>;
}

interface Instrument {
  readonly id: InstrumentId;
  readonly label: string;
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
const INSTRUMENT_IDS: readonly InstrumentId[] = ["readouts", "events", "collisions", "swing", "energy", "notes"];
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
export function MeasurementDrawer({ snapshot, bodies = NO_BODIES, joints = NO_JOINTS, gravity = NO_GRAVITY, targets, selectedEntityId, runEvents, collisions = [], swings = NO_SWINGS, onInspectImpact }: {
  snapshot: Snapshot;
  // The scene's bodies, for the readouts that need a mass.
  readonly bodies?: readonly Body[] | undefined;
  // With gravity, what the Energy tab needs to read one body or spring.
  readonly joints?: readonly Joint[] | undefined;
  readonly gravity?: Vector2 | undefined;
  readonly targets?: readonly TargetTrigger[] | undefined;
  selectedEntityId: string | null;
  runEvents: readonly SnapshotEvent[];
  // The run's recorded impacts.
  collisions?: readonly RecordedCollision[] | undefined;
  // Each oscillating body's swing.
  swings?: ReadonlyMap<string, SwingRecord> | undefined;
  // Choosing an impact or an event pauses the lab (D55).
  onInspectImpact?: (() => void) | undefined;
}) {
  const [preferences, setPreferences] = useState(loadPreferences);
  // The impact an Events row opened, chosen when the Collisions tab shows.
  const [openedImpactId, setOpenedImpactId] = useState<string | null>(null);
  const open = preferences.open;
  // The run's energy history is kept here, so it fills even while another tab is open.
  const [energyRecorder] = useState(createEnergyRecorder);
  const ballColours = useStore(labStore, (state) => state.ballColours);
  const runTicks = useStore(labStore, (state) => state.timeline.lastTick);
  const energyNow = readEnergy(snapshot, bodies, joints, gravity);
  energyRecorder.observe(snapshot.tick, energyNow, runTicks);
  const energyBody = bodies.find((body) => body.kind === "dynamic" && body.id === selectedEntityId);

  const events = selectionEvents(runEvents, selectedEntityId);
  const readouts: Instrument = { id: "readouts", label: "Readouts", content: <ObservationNotebook snapshot={snapshot} selectedEntityId={selectedEntityId} bodies={bodies} targets={targets} /> };
  // Selecting the spring or rod shows the body it holds.
  const swing = [...swings.values()].find(({ oscillator }) => oscillator.bodyId === selectedEntityId || oscillator.jointId === selectedEntityId);
  const swingHint = swings.size === 0 ? "Nothing in this scene swings" : selectedEntityId === null ? "Select what swings" : `${objectName(selectedEntityId)} doesn't swing`;
  const impacts = impactsInvolving(collisions, selectedEntityId);
  const instruments: Instrument[] = [
    readouts,
    { id: "events", label: "Events", count: events.length, content: <EventLog events={events} runEventCount={runEvents.length} selectedEntityId={selectedEntityId} collisions={collisions} onOpenImpact={openImpact} onChoose={onInspectImpact} /> },
    { id: "collisions", label: "Collisions", count: impacts.length, content: <CollisionsPanel initialChosenId={openedImpactId} impacts={impacts} runImpactCount={collisions.length} selectedEntityId={selectedEntityId} onChoose={onInspectImpact} /> },
    { id: "swing", label: "Swing", content: <SwingGraph record={swing} hint={swingHint} /> },
    { id: "energy", label: "Energy", content: <EnergyPanel snapshot={snapshot} now={energyNow} history={energyRecorder.read()} lowest={energyRecorder.lowest()} bodyId={energyBody?.id} swatch={energyBody === undefined ? undefined : swatchColor(energyBody, bodies, ballColours)} /> },
    { id: "notes", label: "Notes", count: snapshot.diagnostics.length, alert: snapshot.diagnostics.length > 0, content: <SimulationNotes diagnostics={snapshot.diagnostics} /> },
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

  function openImpact(contactId: string): void {
    setOpenedImpactId(contactId);
    chooseTab("collisions");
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
          {instruments.map(({ id, label, count, alert }) => (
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
              <InstrumentIcon id={id} /><span>{label}</span>{count !== undefined && <span className="count-badge" data-empty={count === 0 ? "" : undefined}>{count > 99 ? "99+" : count}</span>}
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
