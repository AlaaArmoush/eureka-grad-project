import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "../icons.js";
import { useStore, type StoreApi } from "zustand";
import type { Body, FieldRegion, Joint, SnapshotEvent, TargetTrigger, Vector2 } from "@eureka/contracts";
import { EventLog, ObservationNotebook, SimulationNotes } from "./ObservationNotebook.js";
import { CollisionsPanel } from "./CollisionInspector.js";
import { EnergyPanel } from "./EnergyPanel.js";
import { createEnergyRecorder, readEnergy } from "./energy-readings.js";
import { labStore, type LabReadouts } from "./store.js";
import { swatchColor } from "./materials.js";
import { impactsInvolving, type RecordedCollision } from "./collision-readings.js";
import { SwingGraph } from "./SwingGraph.js";
import { objectName } from "./lab-messages.js";

const NO_BODIES: readonly Body[] = [];
const NO_JOINTS: readonly Joint[] = [];
const NO_REGIONS: readonly FieldRegion[] = [];
const NO_GRAVITY: Vector2 = { x: 0, y: 0 };

// Each measurement tool is one tab, always present and in this order; a topic adds its tool as one more entry.
type InstrumentId = "readouts" | "events" | "collisions" | "swing" | "energy" | "notes";

// Each tool's drawing, in the object icons' line and tint: a dial, a stopwatch, a ball in front of an impact burst, a pendulum, stacked energy bars, a note.
function InstrumentIcon({ id }: { readonly id: InstrumentId }) {
  const line = { fill: "none", stroke: "currentColor", strokeWidth: 2.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;
  let drawing: ReactNode;

  switch (id) {
    case "readouts": drawing = <><path d="M4 17A8.2 8.2 0 1 1 20 17" {...line} opacity=".5" /><path d="M12 16.5L16 9.5" {...line} /><circle className="icon-ball" cx="12" cy="17" r="2.6" /></>; break;
    case "events": drawing = <><circle cx="12" cy="13.5" r="7.8" opacity=".5" /><path d="M10 2.8H14M12 13V9.5" {...line} /><circle className="icon-ball" cx="12" cy="13.5" r="2.2" /></>; break;
    case "collisions": drawing = <><circle className="icon-ball" cx="7" cy="14" r="5" /><circle cx="18" cy="14" r="4" opacity=".5" /><path d="M12.6 7.5V3.5M8.5 6.5L7 4M16.7 6.5L18.2 4" {...line} strokeWidth="2.2" /></>; break;
    case "swing": drawing = <><path d="M6 3.5H18" {...line} /><path d="M12 4L16 14" {...line} strokeWidth="1.8" /><circle className="icon-ball" cx="17.2" cy="17" r="3.8" /><circle cx="6.5" cy="17" r="3" opacity=".4" /></>; break;
    case "energy": drawing = <><rect x="3" y="3.5" width="11" height="4.8" rx="2.2" opacity=".5" /><rect x="3" y="9.7" width="18" height="4.8" rx="2.2" /><rect x="3" y="15.9" width="7.5" height="4.8" rx="2.2" opacity=".5" /></>; break;
    case "notes": drawing = <path fillRule="evenodd" d="M7.4 3H13.5L19 8.5V18.6A2.4 2.4 0 0 1 16.6 21H7.4A2.4 2.4 0 0 1 5 18.6V5.4A2.4 2.4 0 0 1 7.4 3ZM8.5 11V13H15.5V11ZM8.5 15.3V17.3H13V15.3Z" />; break;
  }

  return <svg viewBox="0 0 24 24" width={18} height={18} fill="currentColor" aria-hidden="true" focusable="false">{drawing}</svg>;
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
export function MeasurementDrawer({ readoutStore, bodies = NO_BODIES, joints = NO_JOINTS, gravity = NO_GRAVITY, targets, regions = NO_REGIONS, selectedEntityId: selectedId, runEvents, collisions = [], onInspectImpact }: {
  readoutStore: StoreApi<LabReadouts>;
  // The scene's bodies, for the readouts that need a mass.
  readonly bodies?: readonly Body[] | undefined;
  // With gravity, what the Energy tab needs to read one body or spring.
  readonly joints?: readonly Joint[] | undefined;
  readonly gravity?: Vector2 | undefined;
  readonly targets?: readonly TargetTrigger[] | undefined;
  readonly regions?: readonly FieldRegion[] | undefined;
  selectedEntityId: string | null;
  runEvents: readonly SnapshotEvent[];
  // The run's recorded impacts.
  collisions?: readonly RecordedCollision[] | undefined;
  // Choosing an impact or an event pauses the lab (D55).
  onInspectImpact?: (() => void) | undefined;
}) {
  const snapshot = useStore(readoutStore, (state) => state.snapshot);
  const swings = useStore(readoutStore, (state) => state.swings);
  // A region has readouts but no events, impacts or energy of its own; those tabs then show the whole scene.
  const selectedEntityId = regions.some((region) => region.id === selectedId) ? null : selectedId;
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
  const readouts: Instrument = { id: "readouts", label: "Readouts", content: <ObservationNotebook snapshot={snapshot} selectedEntityId={selectedId} bodies={bodies} targets={targets} regions={regions} /> };
  // Selecting the spring or rod shows the body it holds.
  const swing = [...swings.values()].find(({ oscillator }) => oscillator.bodyId === selectedEntityId || oscillator.jointId === selectedEntityId);
  const swingHint = swings.size === 0 ? "Nothing in this scene swings" : selectedEntityId === null ? "Select what swings" : `${objectName(selectedEntityId)} doesn't swing`;
  const impacts = impactsInvolving(collisions, selectedEntityId);
  const instruments: Instrument[] = [
    readouts,
    { id: "events", label: "Events", count: events.length, content: <EventLog events={events} runEventCount={runEvents.length} selectedEntityId={selectedEntityId} collisions={collisions} onOpenImpact={openImpact} onChoose={onInspectImpact} /> },
    { id: "collisions", label: "Collisions", count: impacts.length, content: <CollisionsPanel initialChosenId={openedImpactId} impacts={impacts} runImpactCount={collisions.length} selectedEntityId={selectedEntityId} onChoose={onInspectImpact} /> },
    { id: "swing", label: "Swing", content: <SwingGraph record={swing} hint={swingHint} /> },
    { id: "energy", label: "Energy", content: <EnergyPanel snapshot={snapshot} now={energyNow} history={energyRecorder.read()} lowest={energyRecorder.lowest()} hasSprings={joints.some((joint) => joint.kind === "spring")} bodyId={energyBody?.id} swatch={energyBody === undefined ? undefined : swatchColor(energyBody, bodies, ballColours)} /> },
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
