import { useCallback, useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "../icons.js";
import { useStore, type StoreApi } from "zustand";
import type { SceneDefinition } from "@eureka/contracts";
import { EventLog, NotesPage, ObservationNotebook } from "./ObservationNotebook.js";
import { CollisionsPanel } from "./CollisionInspector.js";
import { EnergyPanel } from "./EnergyPanel.js";
import { createEnergyRecorder, readEnergy } from "./energy-readings.js";
import { labStore, type LabReadouts } from "./store.js";
import { swatchColor } from "./materials.js";
import { impactsInvolving, runEntries } from "./collision-readings.js";

// Each measurement tool is one tab, always present and in this order; a topic adds its tool as one more entry.
type InstrumentId = "readouts" | "events" | "collisions" | "energy" | "notes";

// Each tool's drawing, in the object icons' line and tint: a dial, a stopwatch, a ball in front of an impact burst, stacked energy bars, a note.
function InstrumentIcon({ id }: { readonly id: InstrumentId }) {
  const line = { fill: "none", stroke: "currentColor", strokeWidth: 2.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;
  let drawing: ReactNode;

  switch (id) {
    case "readouts": drawing = <><path d="M4 17A8.2 8.2 0 1 1 20 17" {...line} opacity=".5" /><path d="M12 16.5L16 9.5" {...line} /><circle className="icon-ball" cx="12" cy="17" r="2.6" /></>; break;
    case "events": drawing = <><circle cx="12" cy="13.5" r="7.8" opacity=".5" /><path d="M10 2.8H14M12 13V9.5" {...line} /><circle className="icon-ball" cx="12" cy="13.5" r="2.2" /></>; break;
    case "collisions": drawing = <><circle className="icon-ball" cx="7" cy="14" r="5" /><circle cx="18" cy="14" r="4" opacity=".5" /><path d="M12.6 7.5V3.5M8.5 6.5L7 4M16.7 6.5L18.2 4" {...line} strokeWidth="2.2" /></>; break;
    case "energy": drawing = <><rect x="3" y="3.5" width="11" height="4.8" rx="2.2" opacity=".5" /><rect x="3" y="9.7" width="18" height="4.8" rx="2.2" /><rect x="3" y="15.9" width="7.5" height="4.8" rx="2.2" opacity=".5" /></>; break;
    case "notes": drawing = <path fillRule="evenodd" d="M7.4 3H13.5L19 8.5V18.6A2.4 2.4 0 0 1 16.6 21H7.4A2.4 2.4 0 0 1 5 18.6V5.4A2.4 2.4 0 0 1 7.4 3ZM8.5 11V13H15.5V11ZM8.5 15.3V17.3H13V15.3Z" />; break;
  }

  return <svg viewBox="0 0 24 24" width={18} height={18} fill="currentColor" aria-hidden="true" focusable="false">{drawing}</svg>;
}

interface Instrument {
  readonly id: InstrumentId;
  readonly label: string;
  readonly count?: number;
  // Called only for the open tool, so a closed one costs nothing during a run.
  readonly content: () => ReactNode;
}

interface DrawerPreferences {
  readonly open: boolean;
  readonly tab: InstrumentId;
}

const PREFERENCES_KEY = "eureka-measurement-drawer";
const INSTRUMENT_IDS: readonly InstrumentId[] = ["readouts", "events", "collisions", "energy", "notes"];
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

// The full-width measurements area under the lab. One tool shows at a time, so new topics add tabs, not panels.
export function MeasurementDrawer({ readoutStore, scene, editsQueued, running, selectedEntityId: selectedId, onInspectImpact, onRename }: {
  readoutStore: StoreApi<LabReadouts>;
  readonly scene: SceneDefinition;
  readonly editsQueued: boolean;
  // What the shown clock runs, for the Energy tab.
  readonly running: SceneDefinition;
  selectedEntityId: string | null;
  // Choosing an impact or an event pauses the lab (D55).
  onInspectImpact?: (() => void) | undefined;
  readonly onRename: ((entityId: string, text: string) => void) | undefined;
}) {
  const snapshot = useStore(readoutStore, (state) => state.snapshot);
  const swings = useStore(readoutStore, (state) => state.swings);
  const runEvents = useStore(readoutStore, (state) => state.runEvents);
  const collisions = useStore(readoutStore, (state) => state.collisions);
  const { bodies, joints = [], regions = [] } = scene;
  // A region or joint has readouts but no events, impacts or energy of its own; those tabs then show the whole scene.
  const selectedEntityId = [...regions, ...joints].some(({ id }) => id === selectedId) ? null : selectedId;
  const [preferences, setPreferences] = useState(loadPreferences);
  // The impact an Events row opened, chosen when the Collisions tab shows.
  const [openedImpactId, setOpenedImpactId] = useState<string | null>(null);
  const open = preferences.open;

  function chooseTab(tab: InstrumentId): void {
    setPreferences((current) => ({ ...current, tab, open: true }));
  }

  const openImpact = useCallback((contactId: string): void => {
    setOpenedImpactId(contactId);
    setPreferences((current) => ({ ...current, tab: "collisions", open: true }));
  }, []);
  // The run's energy history is kept here, so it fills even while another tab is open.
  const [energyRecorders] = useState(() => ({ atom: createEnergyRecorder(), room: createEnergyRecorder(), planet: createEnergyRecorder() }));
  const energyRecorder = energyRecorders[useStore(labStore, (state) => state.size) ?? "room"];
  const ballColours = useStore(labStore, (state) => state.ballColours);
  const runTicks = useStore(labStore, (state) => state.timeline.lastTick);
  const energyNow = readEnergy(snapshot, running.bodies, running.joints ?? [], running.environment.gravityMetersPerSecondSquared);
  energyRecorder.observe(snapshot.tick, energyNow, runTicks);
  const energyBody = running.bodies.find((body) => body.kind === "dynamic" && body.id === selectedEntityId);

  // Both lists keep their identity between readouts, so a long one is drawn again only when it changes.
  const impacts = useMemo(() => impactsInvolving(collisions, selectedEntityId), [collisions, selectedEntityId]);
  // With nothing selected the hits stay in Collisions, or they would bury the target entries.
  const entries = useMemo(() => runEntries(selectedEntityId === null ? [] : impacts, runEvents.filter((event) => selectedEntityId === null || event.bodyId === selectedEntityId || event.targetId === selectedEntityId)), [impacts, runEvents, selectedEntityId]);
  const readouts: Instrument = { id: "readouts", label: "Readouts", content: () => <ObservationNotebook snapshot={snapshot} selectedEntityId={selectedId} scene={scene} editsQueued={editsQueued} onRename={onRename} swing={[...swings.values()].find(({ oscillator }) => oscillator.bodyId === selectedId || oscillator.jointId === selectedId)} /> };
  const instruments: Instrument[] = [
    readouts,
    { id: "events", label: "Events", count: entries.length, content: () => <EventLog entries={entries} runEntryCount={runEvents.length + collisions.length} selectedEntityId={selectedEntityId} onOpenImpact={openImpact} onChoose={onInspectImpact} /> },
    { id: "collisions", label: "Collisions", count: impacts.length, content: () => <CollisionsPanel initialChosenId={openedImpactId} impacts={impacts} runImpactCount={collisions.length} runEntryCount={runEvents.length + collisions.length} selectedEntityId={selectedEntityId} onChoose={onInspectImpact} /> },
    { id: "energy", label: "Energy", content: () => <EnergyPanel snapshot={snapshot} now={energyNow} history={energyRecorder.read()} lowest={energyRecorder.lowest()} hasSprings={joints.some((joint) => joint.kind === "spring")} bodyId={energyBody?.id} swatch={energyBody === undefined ? undefined : swatchColor(energyBody, bodies, ballColours)} /> },
    { id: "notes", label: "Notes", content: () => <NotesPage /> },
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
          {instruments.map(({ id, label, count }) => (
            <button
              key={id}
              id={`drawer-tab-${id}`}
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
        {(open || closing) && active.content()}
      </div>
    </section>
  );
}
