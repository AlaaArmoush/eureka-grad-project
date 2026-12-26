import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Check, FlaskConical, Play, RefreshCw, RotateCcw } from "../icons.js";
import type { SceneDefinition } from "@eureka/contracts";
import { setupParameters, unionFrames, type DemonstrationControl, type DemonstrationDefinition } from "../lab/demonstrations.js";
import type { DemonstrationCatalogue } from "../lab/demonstration-client.js";
import type { DemonstrationSelection } from "../lab/demo-loading.js";
import { Select } from "../lab/Select.js";
import { TOPIC_TITLES, type TopicPage } from "../navigation.js";
import { runPreview, type PreviewEnergy } from "../lab/demonstration-preview.js";
import { DemonstrationPreview } from "./DemonstrationPreview.js";
import { initialState, type InvestigationState } from "./investigation-state.js";
import { isLightPicture, traceScene } from "../lab/light-readings.js";

function OptionSelect({ control, value, label, onChange }: {
  readonly control: DemonstrationControl;
  readonly value: string;
  readonly label: string;
  onChange(value: string): void;
}) {
  return (
    <Select label={label} value={value} options={control.options} onChange={onChange} />
  );
}

const joules = (value: number): string => `${(Math.round(value * 10) / 10 + 0).toFixed(1)} J`;

// One setup's energy at the end of its run, listing only the kinds its scene can have.
function energyText(energy: PreviewEnergy | undefined, scene: SceneDefinition): string {
  if (energy === undefined) {
    return "not available";
  }

  const { x, y } = scene.environment.gravityMetersPerSecondSquared;
  const parts = [`kinetic ${joules(energy.kineticJoules)}`];

  if (x !== 0 || y !== 0) parts.push(`gravity ${joules(energy.gravityJoules)}`);
  if (scene.joints?.some((joint) => joint.kind === "spring")) parts.push(`spring ${joules(energy.springJoules)}`);
  if (scene.sinusoidalForces !== undefined) parts.push(`work done ${joules(energy.workInJoules)}`);
  parts.push(`lost as heat ${joules(energy.lostJoules)}`);

  return parts.join(", ");
}

export function InvestigationPanel({ definition, state, index, total, onChange, onOpen, onPrevious, onNext }: {
  readonly definition: DemonstrationDefinition;
  readonly state: InvestigationState;
  readonly index: number;
  readonly total: number;
  onChange(patch: Partial<InvestigationState>): void;
  onOpen(selection: DemonstrationSelection): void;
  onPrevious: (() => void) | null;
  onNext: (() => void) | null;
}) {
  const parametersA = setupParameters(definition, state.reference, state.shared);
  const parametersB = setupParameters(definition, state.comparison, state.shared);
  const sceneA = useMemo(() => definition.buildScene(setupParameters(definition, state.reference, state.shared)), [definition, state.reference, state.shared]);
  const sceneB = useMemo(() => definition.buildScene(setupParameters(definition, state.comparison, state.shared)), [definition, state.comparison, state.shared]);
  const hasRun = state.runCount > 0;
  const view = useMemo(
    () => unionFrames([
      definition.frame(setupParameters(definition, state.reference, state.shared)),
      definition.frame(setupParameters(definition, state.comparison, state.shared)),
    ]),
    [definition, state.reference, state.comparison, state.shared],
  );
  // A light question has no run: predicting shows the light, and the picture then follows the settings.
  const isLight = isLightPicture(sceneA);
  // Re-simulate whenever a setting changes after the first run, so exploring never needs a second page.
  const balls = useMemo(
    () => hasRun && !isLight ? { A: runPreview(sceneA, definition.framing.runSeconds), B: runPreview(sceneB, definition.framing.runSeconds) } : null,
    [hasRun, isLight, sceneA, sceneB, definition],
  );
  const traces = useMemo(() => hasRun && isLight ? { A: traceScene(sceneA), B: traceScene(sceneB) } : null, [hasRun, isLight, sceneA, sceneB]);
  const identical = state.reference === state.comparison;
  const answered = state.choice !== null;
  const correct = state.choice === definition.prediction.answerIndex;

  return (
    <article className="investigation" aria-labelledby={`${definition.id}-question`}>
      <header className="investigation-head">
        <div className="investigation-topline">
          <p className="investigation-step">Question {index + 1} of {total}</p>
          <div className="question-nav">
            <button
              className="open-lab"
              type="button"
              data-tip={identical ? "Opens the one setup in the lab" : isLight ? "Opens setup B in the lab" : "Opens setups A and B together in the lab"}
              onClick={() => onOpen(isLight ? { groupId: definition.id, parameters: parametersB } : identical ? { groupId: definition.id, parameters: parametersA } : { groupId: definition.id, parameters: parametersA, comparison: parametersB })}
            >
              <FlaskConical size={14} />Open in lab
            </button>
            <button className="tool-btn" type="button" aria-label="Previous question" disabled={onPrevious === null} onClick={() => onPrevious?.()}><ArrowLeft size={14} />Previous</button>
            <button className="tool-btn" type="button" aria-label="Next question" disabled={onNext === null} onClick={() => onNext?.()}>Next<ArrowRight size={14} /></button>
          </div>
        </div>
        <h2 id={`${definition.id}-question`}>{definition.question}</h2>
        <p>{definition.summary}</p>
      </header>

      <figure className="investigation-figure">
        <DemonstrationPreview
          setups={[
            { key: "A", scene: sceneA, balls: balls?.A, trace: traces?.A },
            { key: "B", scene: sceneB, balls: balls?.B, trace: traces?.B },
          ]}
          view={view}
          // Two sets of mirrors or lenses over each other could not be told apart.
          layout={isLight ? "sideBySide" : definition.framing.layout}
          timescaleSeconds={definition.framing.timescaleSeconds}
          label={`${definition.title}: setup A and setup B, drawn to scale${hasRun ? isLight ? ", with their rays" : ", with their flight paths" : ""}`}
          runId={`${state.runCount}-${sceneA.id}-${sceneB.id}`}
          requested
        />
        <figcaption className="setup-legend">
          {([["A", state.reference, "reference"], ["B", state.comparison, "comparison"]] as const).map(([key, value, role]) => (
            <label key={key} className={`setup-chip series-${key.toLowerCase()}`}>
              <span className={`setup-key${key === "B" ? " is-ring" : ""}`}>{key}</span>
              <span className="setup-label">{definition.primary.label}</span>
              <OptionSelect
                control={definition.primary}
                value={value}
                label={`Setup ${key} ${definition.primary.label}`}
                onChange={(next) => onChange(role === "reference" ? { reference: next } : { comparison: next })}
              />
            </label>
          ))}
          {definition.shared.length > 0 && (
            <div className="shared-settings">
              <span className="shared-title">Same for both setups</span>
              {definition.shared.map((control) => (
                <label key={control.key}>
                  {control.label}
                  <OptionSelect
                    control={control}
                    value={state.shared[control.key] ?? control.options[0]?.value ?? ""}
                    label={`${control.label} (both setups)`}
                    onChange={(next) => onChange({ shared: { ...state.shared, [control.key]: next } })}
                  />
                </label>
              ))}
            </div>
          )}
        </figcaption>
      </figure>

      <fieldset className="prediction">
        <legend><span className="prediction-step">1</span>Predict. {definition.prediction.prompt}</legend>
        <div className="prediction-row">
          <div className="prediction-choices">
            {definition.prediction.choices.map((choice, choiceIndex) => (
              <label key={choice} className={`prediction-choice${state.choice === choiceIndex ? " is-chosen" : ""}${hasRun && choiceIndex === definition.prediction.answerIndex ? " is-answer" : ""}`}>
                <input
                  type="radio"
                  name={`${definition.id}-prediction`}
                  checked={state.choice === choiceIndex}
                  onChange={() => onChange(isLight ? { choice: choiceIndex, runCount: 1 } : { choice: choiceIndex })}
                />
                {choice}
              </label>
            ))}
          </div>
          {!isLight && (
            <button className="run-both" type="button" onClick={() => onChange({ runCount: state.runCount + 1 })}>
              {hasRun ? <RotateCcw size={15} /> : <Play size={15} />}
              <span>{hasRun ? "Run again" : "Run"}</span>
            </button>
          )}
        </div>
      </fieldset>

      {hasRun && (
        <section className="results" aria-label="Results" aria-live="polite">
          {/* The answer first, then why. */}
          <div className={`feedback${answered ? (correct ? " is-correct" : " is-incorrect") : ""}`}>
            {answered && <p className="feedback-verdict"><strong>{correct ? <><Check size={14} /> Your prediction was right.</> : "Not quite."}</strong></p>}
            <dl className="feedback-parts">
              <div><dt>Answer.</dt><dd>{definition.prediction.choices[definition.prediction.answerIndex]}</dd></div>
              {definition.topic === "energyMeasurement" && (
                <div><dt>Energy.</dt><dd>A: {energyText(balls?.A?.[0]?.energy, sceneA)}<br />B: {energyText(balls?.B?.[0]?.energy, sceneB)}</dd></div>
              )}
              <div><dt>Why.</dt><dd>{definition.prediction.reason}</dd></div>
            </dl>
          </div>
        </section>
      )}
    </article>
  );
}

// One topic's question list and its open question.
export function ProjectilesBrowser({ demonstrations, heading, label = "Projectile questions", onOpen }: {
  readonly demonstrations: readonly DemonstrationDefinition[];
  readonly label?: string;
  // The topic's title and page actions, shown above the question list.
  readonly heading?: ReactNode;
  onOpen(selection: DemonstrationSelection): void;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [states, setStates] = useState<Readonly<Record<string, InvestigationState>>>({});
  const definition = demonstrations[activeIndex];

  if (definition === undefined) {
    return null;
  }

  const state = states[definition.id] ?? initialState(definition);
  const total = demonstrations.length;

  return (
    <div className="investigation-layout">
      <div className="question-column">
      {heading}
      <nav className="question-rail" aria-label={label}>
        <ol>
          {demonstrations.map((item, itemIndex) => {
            const explored = (states[item.id]?.runCount ?? 0) > 0;

            return (
              <li key={item.id}>
                <button
                  type="button"
                  className={`rail-question${itemIndex === activeIndex ? " is-active" : ""}`}
                  aria-current={itemIndex === activeIndex ? "step" : undefined}
                  onClick={() => setActiveIndex(itemIndex)}
                >
                  <span className="rail-number">{explored ? <Check size={13} aria-label="explored" /> : itemIndex + 1}</span>
                  <span className="rail-text"><strong>{item.title}</strong><small>{item.question}</small></span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>
      </div>
      <InvestigationPanel
        key={definition.id}
        definition={definition}
        state={state}
        index={activeIndex}
        total={total}
        onChange={(patch) => setStates((previous) => ({ ...previous, [definition.id]: { ...(previous[definition.id] ?? initialState(definition)), ...patch } }))}
        onOpen={onOpen}
        onPrevious={activeIndex > 0 ? () => setActiveIndex(activeIndex - 1) : null}
        onNext={activeIndex < total - 1 ? () => setActiveIndex(activeIndex + 1) : null}
      />
    </div>
  );
}

const TOPIC_CARDS: Readonly<Record<TopicPage, { readonly kicker: string; readonly blurb: string; readonly previewId: string }>> = {
  projectiles: { kicker: "Topic 1 · Mechanics", blurb: "How things fly: launch angle and speed, gravity, mass and air resistance.", previewId: "angle-sweep" },
  collisions: { kicker: "Topic 2 · Mechanics", blurb: "What happens when things hit: momentum, elastic and inelastic collisions, and sticking together.", previewId: "glancing-blow" },
  rotationFriction: { kicker: "Topic 3 · Mechanics", blurb: "Why things slide, grip, roll and turn: friction on slopes, pushes off-centre, rolling and pulleys.", previewId: "heavy-or-light-slope" },
  oscillations: { kicker: "Topic 4 · Mechanics", blurb: "What sets the beat of a swing: springs, pendulums, damping and pushing in time.", previewId: "pull-it-further" },
  energyMeasurement: { kicker: "Topic 5 · Mechanics", blurb: "Where energy is and where it goes: falling and rolling, friction heat, springs, the work of a force and long runs.", previewId: "spring-squash" },
  fields: { kicker: "Topic 6 · Fields", blurb: "Pushes and pulls across empty space: charged balls, satellites, atoms, and particles in electric and magnetic fields.", previewId: "circle-without-work" },
  optics: { kicker: "Topic 7 · Light", blurb: "Where light goes: mirrors, glass, prisms, lenses, and the images they make.", previewId: "a-stronger-lens" },
};

// The topic card shows a real run, so the topic is recognisable before it is opened: its preview question when it is published, else the first.
function TopicCard({ topic, demonstrations, onOpen }: { readonly topic: TopicPage; readonly demonstrations: readonly DemonstrationDefinition[]; onOpen(): void }) {
  const card = TOPIC_CARDS[topic];
  // The card shows the finished run; hovering or focusing it plays the run from the start.
  const [plays, setPlays] = useState(0);
  const [playing, setPlaying] = useState(false);
  const definition = demonstrations.find((item) => item.id === card.previewId) ?? demonstrations[0];
  const preview = useMemo(() => {
    if (definition === undefined) return undefined;
    const parametersA = setupParameters(definition, definition.reference, definition.sharedDefaults);
    const parametersB = setupParameters(definition, definition.comparison, definition.sharedDefaults);
    const sceneA = definition.buildScene(parametersA);
    const sceneB = definition.buildScene(parametersB);
    const view = unionFrames([definition.frame(parametersA), definition.frame(parametersB)]);
    const runSeconds = definition.framing.runSeconds;
    const isLight = isLightPicture(sceneA);
    const setup = (key: "A" | "B", scene: SceneDefinition) => isLight ? { key, scene, trace: traceScene(scene) } : { key, scene, balls: runPreview(scene, runSeconds) };

    return {
      setups: [setup("A", sceneA), setup("B", sceneB)],
      view,
      layout: isLight ? "sideBySide" as const : definition.framing.layout,
      timescaleSeconds: definition.framing.timescaleSeconds,
    };
  }, [definition]);

  return (
    <button
      className="topic-card"
      type="button"
      onClick={onOpen}
      onPointerEnter={() => { setPlaying(true); setPlays((count) => count + 1); }}
      onPointerLeave={() => setPlaying(false)}
      // A mouse press also focuses the card; replaying then would swap the picture under the pointer and lose the click.
      onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) { setPlaying(true); setPlays((count) => count + 1); } }}
      onBlur={() => setPlaying(false)}
    >
      <span className="topic-preview" aria-hidden="true">
        {preview !== undefined && (
          <DemonstrationPreview
            setups={preview.setups}
            view={preview.view}
            layout={preview.layout}
            timescaleSeconds={preview.timescaleSeconds}
            label=""
            runId={`topic-${plays}`}
            still={!playing}
          />
        )}
      </span>
      <span className="topic-body">
        <span className="topic-kicker">{card.kicker}</span>
        <strong>{TOPIC_TITLES[topic]}</strong>
        <span>{card.blurb}</span>
        <span className="topic-meta">{demonstrations.length} questions to predict, {topic === "optics" ? "see" : "run"} and compare</span>
        <span className="topic-start">Start exploring <ArrowRight size={14} /></span>
      </span>
    </button>
  );
}

// While another page is showing it is left alone, so a running lab does not redraw it; becoming visible redraws it with fresh props.
export const CurriculumPage = memo(function CurriculumPage({ visible, topicOpen, topic = "projectiles", catalogue, onRetry, error, onOpen, onRestoreDemonstration, onReturnToLab, onOpenProjectiles, onOpenCollisions, onOpenRotationFriction, onOpenOscillations, onOpenEnergyMeasurement, onOpenFields, onOpenOptics, onShowTopics }: {
  readonly visible: boolean;
  readonly topicOpen: boolean;
  // The open topic page; Projectiles when not given.
  readonly topic?: TopicPage | undefined;
  // The questions as loaded from the server.
  readonly catalogue: DemonstrationCatalogue;
  onRetry(): void;
  readonly error: string | null;
  onOpen(selection: DemonstrationSelection): void;
  readonly onRestoreDemonstration: (() => void) | null;
  onReturnToLab(): void;
  onOpenProjectiles(): void;
  onOpenCollisions?: (() => void) | undefined;
  onOpenRotationFriction?: (() => void) | undefined;
  onOpenOscillations?: (() => void) | undefined;
  onOpenEnergyMeasurement?: (() => void) | undefined;
  onOpenFields?: (() => void) | undefined;
  onOpenOptics?: (() => void) | undefined;
  onShowTopics(): void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const projectiles = useMemo(() => catalogue.status === "ready" ? catalogue.demonstrations.filter((item) => item.topic === "projectiles") : [], [catalogue]);
  const collisions = useMemo(() => catalogue.status === "ready" ? catalogue.demonstrations.filter((item) => item.topic === "collisions") : [], [catalogue]);
  const rotationFriction = useMemo(() => catalogue.status === "ready" ? catalogue.demonstrations.filter((item) => item.topic === "rotationFriction") : [], [catalogue]);
  const oscillations = useMemo(() => catalogue.status === "ready" ? catalogue.demonstrations.filter((item) => item.topic === "oscillations") : [], [catalogue]);
  const energyMeasurement = useMemo(() => catalogue.status === "ready" ? catalogue.demonstrations.filter((item) => item.topic === "energyMeasurement") : [], [catalogue]);
  const fields = useMemo(() => catalogue.status === "ready" ? catalogue.demonstrations.filter((item) => item.topic === "fields") : [], [catalogue]);
  const optics = useMemo(() => catalogue.status === "ready" ? catalogue.demonstrations.filter((item) => item.topic === "optics") : [], [catalogue]);
  const topics = [
    { topic: "projectiles", demonstrations: projectiles, onOpenTopic: onOpenProjectiles },
    { topic: "collisions", demonstrations: collisions, onOpenTopic: onOpenCollisions },
    { topic: "rotationFriction", demonstrations: rotationFriction, onOpenTopic: onOpenRotationFriction },
    { topic: "oscillations", demonstrations: oscillations, onOpenTopic: onOpenOscillations },
    { topic: "energyMeasurement", demonstrations: energyMeasurement, onOpenTopic: onOpenEnergyMeasurement },
    { topic: "fields", demonstrations: fields, onOpenTopic: onOpenFields },
    { topic: "optics", demonstrations: optics, onOpenTopic: onOpenOptics },
  ] as const;

  useEffect(() => {
    if (visible) {
      headingRef.current?.focus();
    }
  }, [visible, topicOpen, topic]);

  const heading = (
    <header className="curriculum-heading">
      <div>
        {topicOpen && <button className="crumb-back" type="button" onClick={onShowTopics}><ArrowLeft size={13} />All topics</button>}
        <h1 id="curriculum-title" ref={headingRef} tabIndex={-1}>
          {topicOpen ? TOPIC_TITLES[topic] : "Curriculum"}
        </h1>
      </div>
      <div className="curriculum-actions">
        {onRestoreDemonstration !== null && (
          <button className="tool-btn" type="button" onClick={onRestoreDemonstration}>
            Restore last opened scene
          </button>
        )}
        <button className="tool-btn" type="button" onClick={onReturnToLab}>Return to lab</button>
      </div>
    </header>
  );
  // An open topic puts its heading above the question list, so the question itself starts at the top of the page.
  const headingInColumn = topicOpen && (topics.find((item) => item.topic === topic)?.demonstrations.length ?? 0) > 0;

  return (
    <main className={`curriculum-shell${headingInColumn ? " is-topic" : ""}`} hidden={!visible} aria-labelledby="curriculum-title">
      {!headingInColumn && heading}
      {error !== null && <p className="curriculum-error" role="alert">{error}</p>}
      {catalogue.status === "loading" && <p role="status">Loading questions…</p>}
      {catalogue.status === "error" && (
        <div className="curriculum-error" role="alert">
          <p>{catalogue.message}</p>
          <button className="tool-btn" type="button" onClick={onRetry}><RefreshCw size={13} />Try again</button>
        </div>
      )}
      {catalogue.status === "ready" && topics.every((item) => item.demonstrations.length === 0) && <p role="status">No questions are published yet.</p>}
      {/* Each topic's browser stays mounted while hidden, so its answers survive leaving the page. */}
      {topics.map((item) => item.demonstrations.length > 0 && (
        <div key={item.topic} hidden={!topicOpen || topic !== item.topic}>
          <ProjectilesBrowser demonstrations={item.demonstrations} label={`${TOPIC_TITLES[item.topic]} questions`} heading={headingInColumn && topic === item.topic ? heading : undefined} onOpen={onOpen} />
        </div>
      ))}
      {!topicOpen && (
        <div className="topic-cards">
          {topics.map((item) => item.demonstrations.length > 0 && <TopicCard key={item.topic} topic={item.topic} demonstrations={item.demonstrations} onOpen={() => item.onOpenTopic?.()} />)}
        </div>
      )}
    </main>
  );
}, (before, after) => !before.visible && !after.visible);
