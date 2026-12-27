import { Fragment, memo, useEffect, useId, useState, type PointerEvent, type ReactNode } from "react";
import { Search } from "../icons.js";
import { useStore } from "zustand";
import {
  DEFAULT_MOVING_BOX_PROPERTIES,
  DEFAULT_PLATFORM_PROPERTIES,
  DEFAULT_PROJECTILE_PROPERTIES,
  DEFAULT_RAMP_PROPERTIES,
  DEFAULT_TARGET_PROPERTIES,
  DEFAULT_FRICTION,
  BALL_SHAPE_OPTIONS,
  isBallShape,
  type BallShape,
} from "./authoring.js";
import { labStore, type LabTool } from "./store.js";
import { Select } from "./Select.js";
import { FIELD_OBJECT_KINDS } from "./field-objects.js";
import { fieldText } from "./length-units.js";
import { NumberField } from "./NumberField.js";
import { GROUP_NAMES, GROUPS, type Group } from "./lab-messages.js";
import { ObjectIcon, type ObjectIconKind } from "./ObjectIcons.js";
import { Tooltip } from "./Tooltip.js";

// What the forms start from.
const START_BALL = { ...DEFAULT_PROJECTILE_PROPERTIES, ...DEFAULT_FRICTION };
const START_BOX = { ...DEFAULT_MOVING_BOX_PROPERTIES, ...DEFAULT_FRICTION };
const START_RAMP = { ...DEFAULT_RAMP_PROPERTIES, ...DEFAULT_FRICTION };

interface LibraryObject {
  readonly id: string;
  readonly name: string;
  readonly group: Group;
  readonly icon: ObjectIconKind;
  readonly tip: string;
  // The other words a student might type for it.
  readonly words: string;
  // Chosen straight away, as the field objects are; any other object without one opens its placement form.
  readonly tool?: LabTool;
  // What dragging its picture puts in the hand while its form is closed.
  readonly dragTool?: LabTool;
}

// To add an object: one entry here, and its form in `forms` below if it has one.
const OBJECTS: readonly LibraryObject[] = [
  { id: "projectile", name: "Ball", group: "bodies", icon: "solidSphere", tip: "A ball with mass and initial velocity.", words: "projectile sphere disk disc circle round puck marble shot throw", dragTool: { kind: "place", entityKind: "projectile", projectileProperties: START_BALL } },
  { id: "box", name: "Box", group: "bodies", icon: "box", tip: "A moving box with mass and initial velocity.", words: "block crate cube brick cart trolley sled square rectangle", dragTool: { kind: "place", entityKind: "box", boxProperties: START_BOX } },
  { id: "platform", name: "Wall / platform", group: "surfaces", icon: "platform", tip: "A fixed rectangular collision surface.", words: "floor ground table shelf ledge barrier surface fixed rectangle", dragTool: { kind: "place", entityKind: "platform", platformProperties: DEFAULT_PLATFORM_PROPERTIES } },
  { id: "ramp", name: "Ramp", group: "surfaces", icon: "ramp", tip: "A fixed platform placed at an angle.", words: "slope incline inclined plane wedge hill slide", dragTool: { kind: "place", entityKind: "ramp", rampProperties: START_RAMP } },
  { id: "trackSlope", name: "Slope track", group: "surfaces", icon: "trackSlope", tip: "A smooth slope that curves into a flat; a ball rides it from either side.", words: "ramp incline curve rail path", tool: { kind: "place", entityKind: "track", preset: "slope" } },
  { id: "trackValley", name: "Valley track", group: "surfaces", icon: "trackValley", tip: "A smooth dip between two slopes.", words: "bowl dip curve rail path swing", tool: { kind: "place", entityKind: "track", preset: "valley" } },
  { id: "trackHill", name: "Hill track", group: "surfaces", icon: "trackHill", tip: "A smooth bump between two slopes.", words: "bump crest curve rail path", tool: { kind: "place", entityKind: "track", preset: "hill" } },
  { id: "target", name: "Target zone", group: "surfaces", icon: "target", tip: "A pass-through circular sensor that detects entry.", words: "goal sensor detector bullseye hole finish", dragTool: { kind: "place", entityKind: "target", targetProperties: DEFAULT_TARGET_PROPERTIES } },
  { id: "pin", name: "Pin", group: "connectors", icon: "pin", tip: "Click a ball or box: that point stays fixed, the body can still turn.", words: "hinge pivot joint axis nail anchor peg hook", tool: { kind: "place", entityKind: "pin" } },
  { id: "rope", name: "Rope", group: "connectors", icon: "rope", tip: "Click two bodies to tie their centres; click a pulley between them to run it over the pulley.", words: "string cord cable thread wire chain line tension joint", tool: { kind: "place", entityKind: "rope", firstBodyId: null, pulleyId: null } },
  { id: "spring", name: "Spring", group: "connectors", icon: "spring", tip: "Click two bodies to join their centres. It starts relaxed; drag a body to stretch it.", words: "coil elastic bungee stretch stiffness oscillation joint", tool: { kind: "place", entityKind: "spring", firstBodyId: null } },
  { id: "rod", name: "Rod", group: "connectors", icon: "rod", tip: "Click two bodies to hold their centres at a fixed distance. It pulls and pushes.", words: "bar stick pole beam link rigid pendulum joint", tool: { kind: "place", entityKind: "rod", firstBodyId: null } },
  { id: "pulley", name: "Pulley", group: "connectors", icon: "pulley", tip: "A wheel pinned at its centre. It turns with real inertia, so rope tension differs on each side.", words: "wheel sheave rope tension inertia", tool: { kind: "place", entityKind: "pulley" } },
  { id: "charged-ball", name: "Charged ball", group: "fields", icon: "charged-ball", tip: "A ball with electric charge. It can be held in place.", words: "coulomb electric electrostatic charge sphere positive negative" },
  { id: "electric-region", name: "Electric region", group: "fields", icon: "electric-region", tip: "A rectangle with the same electric field everywhere in it.", words: "uniform field capacitor plates voltage e" },
  { id: "magnetic-region", name: "Magnetic region", group: "fields", icon: "magnetic-region", tip: "A rectangle with the same magnetic field everywhere in it.", words: "uniform field magnet lorentz tesla b" },
  { id: "electron", name: "Electron", group: "fields", icon: "electron", tip: "The real charge and mass. Near a proton it starts on a circle.", words: "particle negative atom hydrogen charge" },
  { id: "proton", name: "Proton", group: "fields", icon: "proton", tip: "The real charge, mass and size.", words: "particle positive nucleus hydrogen atom charge" },
  { id: "alpha-particle", name: "Alpha particle", group: "fields", icon: "alpha-particle", tip: "A helium nucleus: twice a proton's charge, four times its mass.", words: "helium nucleus positive charge" },
  { id: "ion", name: "Ion", group: "fields", icon: "ion", tip: "A charged atom whose charge and mass you choose.", words: "particle sodium atom charge mass" },
  { id: "planet", name: "Planet", group: "fields", icon: "planet", tip: "Pulls by Newton's law, with Earth's values to start. The uniform gravity is turned off.", words: "earth gravity moon star sun gravitation" },
  { id: "satellite", name: "Satellite", group: "fields", icon: "satellite", tip: "Near a planet it starts on a circular orbit.", words: "orbit moon spacecraft space station gravity" },
  { id: "laser", name: "Laser", group: "light", icon: "laser", tip: "A single beam of light. Turn it to aim.", words: "optics ray light beam aim source", tool: { kind: "place", entityKind: "laser" } },
  { id: "light-beam", name: "Parallel beam", group: "light", icon: "light-beam", tip: "Parallel rays side by side.", words: "optics rays light source collimated wide", tool: { kind: "place", entityKind: "light-beam" } },
  { id: "point-lamp", name: "Point lamp", group: "light", icon: "point-lamp", tip: "Rays spreading from one point.", words: "optics rays light source bulb fan divergent", tool: { kind: "place", entityKind: "point-lamp" } },
  { id: "flat-mirror", name: "Flat mirror", group: "light", icon: "flat-mirror", tip: "Reflects light. Both sides shine.", words: "optics reflect reflection plane", tool: { kind: "place", entityKind: "flat-mirror" } },
  { id: "curved-mirror", name: "Curved mirror", group: "light", icon: "curved-mirror", tip: "A concave mirror; its back is a convex one.", words: "optics concave convex spherical reflect focus", tool: { kind: "place", entityKind: "curved-mirror" } },
  { id: "lens", name: "Thin lens", group: "light", icon: "lens", tip: "Bends rays towards or away from its focal point.", words: "optics converging diverging convex concave focus focal", tool: { kind: "place", entityKind: "lens" } },
  { id: "glass-block", name: "Glass block", group: "light", icon: "glass-block", tip: "Light bends as it goes in and out.", words: "optics refraction slab refractive snell window", tool: { kind: "place", entityKind: "glass-block" } },
  { id: "prism", name: "Prism", group: "light", icon: "prism", tip: "A triangle of glass that turns a ray.", words: "optics refraction deviation triangle dispersion", tool: { kind: "place", entityKind: "prism" } },
  { id: "sensor", name: "Sensor", group: "light", icon: "sensor", tip: "Absorbs light and reads how much arrives.", words: "optics screen detector meter measure", tool: { kind: "place", entityKind: "sensor" } },
  { id: "text", name: "Text", group: "writing", icon: "text", tip: "Words on the canvas. Everything passes through them.", words: "label title caption write letters font note", dragTool: { kind: "place", entityKind: "text" } },
];

const wordsOf = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word !== "");

// Lower is better; null is no match. Every word typed must match: first a word of the name, then one of the other words,
// then any part of either. A trailing "s" is ignored, so "ropes" finds the rope.
function matchScore(object: LibraryObject, query: readonly string[]): number | null {
  const nameWords = wordsOf(object.name);
  const otherWords = wordsOf(`${object.words} ${GROUP_NAMES[object.group]}`);
  let total = 0;

  for (const typed of query) {
    const forms = typed.length > 3 ? [typed, typed.replace(/e?s$/, "")] : [typed];
    const scores = forms.flatMap((form) => {
      if (nameWords.some((word) => word.startsWith(form))) {
        return [0];
      }

      if (otherWords.some((word) => word.startsWith(form))) {
        return [1];
      }

      return form.length >= 3 && [...nameWords, ...otherWords].some((word) => word.includes(form)) ? [2] : [];
    });

    if (scores.length === 0) {
      return null;
    }

    total += Math.min(...scores);
  }

  return total;
}

// Dragging a picture puts the object in the hand, with its starting values if it has a form; while its form is open, dragging the picture
// or the Place button submits the form. What is in the hand is let go on the canvas; anywhere else, or with Escape, it is dropped.
function dragOut(press: PointerEvent<HTMLElement>): void {
  const pressed = press.target instanceof Element ? press.target.closest<HTMLButtonElement>(".object-tool-button, button[type=submit]") : null;

  if (pressed === null || press.button !== 0) {
    return;
  }

  // A finger keeps its events on the button unless it lets go of them.
  pressed.releasePointerCapture(press.pointerId);
  const { setActiveTool } = labStore.getState();
  const listeners = new AbortController();
  const { signal } = listeners;
  let isOut = false;
  const end = (isDropped: boolean) => {
    listeners.abort();

    if (labStore.getState().carriesFromLibrary) {
      labStore.setState({ carriesFromLibrary: false });

      if (isDropped) {
        setActiveTool({ kind: "select" });
      }
    }
  };

  window.addEventListener("pointermove", (event) => {
    if (isOut || (event.target instanceof Node && pressed.contains(event.target))) {
      return;
    }

    isOut = true;

    if (labStore.getState().activeTool.kind === "place") {
      setActiveTool({ kind: "select" });
    }

    const submit = pressed.closest("li")?.querySelector<HTMLButtonElement>("button[type=submit]");
    const dragTool = OBJECTS.find(({ id }) => id === pressed.dataset.object)?.dragTool;

    if (submit || dragTool === undefined) {
      (submit ?? pressed).click();
    } else {
      setActiveTool(dragTool);
    }

    labStore.setState({ carriesFromLibrary: labStore.getState().activeTool.kind === "place" });
  }, { signal });
  window.addEventListener("pointerup", (event) => {
    end(!(event.target instanceof HTMLCanvasElement));

    // Back on the button, the browser would add a click of its own.
    if (isOut) {
      const skip = (click: MouseEvent) => click.stopPropagation();
      window.addEventListener("click", skip, true);
      window.setTimeout(() => window.removeEventListener("click", skip, true));
    }
  }, { signal });
  window.addEventListener("pointercancel", () => end(true), { signal });
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && isOut) {
      event.stopPropagation();
      end(true);
    }
  }, { signal, capture: true });
}

export const ObjectLibrary = memo(function ObjectLibrary({ onAddText }: { onAddText(): void }) {
  const activeTool = useStore(labStore, (state) => state.activeTool);
  const listId = useId();
  const [search, setSearch] = useState("");
  // The row Enter chooses; -1 when none is highlighted.
  const [highlight, setHighlight] = useState(-1);
  // Only one placement form is open at a time, and it takes the library's place.
  const [openForm, setOpenForm] = useState<string | null>(null);
  // The Ball row shows the shape picked in its open form.
  const [ballShape, setBallShape] = useState<BallShape>(DEFAULT_PROJECTILE_PROPERTIES.ballShape);
  const [projectileFormError, setProjectileFormError] = useState<string | null>(
    null,
  );
  const [boxFormError, setBoxFormError] = useState<string | null>(null);
  const [platformFormError, setPlatformFormError] = useState<string | null>(
    null,
  );
  const [rampFormError, setRampFormError] = useState<string | null>(null);
  const [targetFormError, setTargetFormError] = useState<string | null>(null);

  // Groups in their usual order, or best match first while searching; the best match first inside each.
  const typed = wordsOf(search);
  const shown = GROUPS.map((group) => ({ group, rows: OBJECTS.filter((object) => object.group === group).flatMap((object) => { const score = matchScore(object, typed); return score === null ? [] : [{ object, score }]; }).sort((a, b) => a.score - b.score) }))
    .filter(({ rows }) => rows.length > 0);

  if (typed.length > 0) {
    shown.sort((a, b) => (a.rows[0]?.score ?? 0) - (b.rows[0]?.score ?? 0));
  }

  const results = shown.flatMap(({ rows }) => rows.map(({ object }) => object));
  const active = results[highlight];
  const optionId = (object: LibraryObject) => `${listId}-${object.id}`;

  useEffect(() => {
    if (active !== undefined) {
      document.getElementById(`${listId}-${active.id}`)?.scrollIntoView({ block: "nearest" });
    }
  }, [active, listId]);

  // Whether the Place tool is armed with this row's object; the three tracks share one kind and differ by shape.
  function armed(object: LibraryObject): boolean {
    if (activeTool.kind !== "place") {
      return false;
    }

    const own = object.tool;
    return own?.kind === "place" && own.entityKind === "track" ? activeTool.entityKind === "track" && activeTool.preset === own.preset : activeTool.entityKind === object.id;
  }

  function choose(object: LibraryObject): void {
    // Added at once, to be typed where it stands.
    if (object.id === "text") {
      setOpenForm(null);
      onAddText();
      return;
    }

    const fieldKind = FIELD_OBJECT_KINDS.find((kind) => kind === object.id);
    const tool = object.tool ?? (fieldKind === undefined ? undefined : { kind: "place", entityKind: fieldKind } as const);

    if (tool !== undefined) {
      setOpenForm(null);
      labStore.getState().setActiveTool(tool);
      return;
    }

    if (object.id === "projectile") {
      setBallShape(DEFAULT_PROJECTILE_PROPERTIES.ballShape);
    }

    setOpenForm((open) => open === object.id ? null : object.id);
  }

  function restoreLibraryFocus(form: HTMLFormElement | null): void {
    if (form === null) {
      return;
    }

    const button = form.closest("li")?.querySelector<HTMLButtonElement>(".object-tool-button");

    queueMicrotask(() => {
      if (!form.isConnected && button?.isConnected) {
        button.focus();
      }
    });
  }

  const forms: Record<string, ReactNode> = {
    projectile: openForm === "projectile" && (
      <form
        className="placement-submenu"
        onSubmit={(event) => {
          event.preventDefault();

          const form = event.currentTarget;
          const read = (name: string) => fieldText(form, name);

          const massText = read("mass");
          const radiusText = read("radius");
          const speedText = read("speed");
          const angleText = read("angle");
          const restitutionText = read("restitution");

          if (
            massText === "" ||
            radiusText === "" ||
            speedText === "" ||
            angleText === "" ||
            restitutionText === ""
          ) {
            setProjectileFormError("Every field is required.");
            return;
          }

          const mass = Number(massText);
          const radius = Number(radiusText);
          const speed = Number(speedText);
          const angle = Number(angleText);
          const restitution = Number(restitutionText);

          if (
            !Number.isFinite(mass) ||
            !Number.isFinite(radius) ||
            !Number.isFinite(speed) ||
            !Number.isFinite(angle) ||
            !Number.isFinite(restitution)
          ) {
            setProjectileFormError("Every value must be a number.");
            return;
          }

          if (mass <= 0 || radius <= 0 || speed < 0) {
            setProjectileFormError(
              "Mass and radius must be more than 0, and speed can't be negative.",
            );
            return;
          }

          if (restitution < 0 || restitution > 1) {
            setProjectileFormError(
              "Bounciness must be between 0 and 1.",
            );
            return;
          }

          const ballShape = read("shape");

          if (!isBallShape(ballShape)) {
            setProjectileFormError("Choose a ball shape.");
            return;
          }

          labStore.getState().setActiveTool({
            kind: "place",
            entityKind: "projectile",
            projectileProperties: {
              ...START_BALL,
              massKilograms: mass,
              radiusMeters: radius,
              ballShape,
              launchSpeedMetersPerSecond: speed,
              launchAngleDegrees: angle,
              restitution,
            },
          });

          setProjectileFormError(null);
          setOpenForm(null);
        }}
      >
        <NumberField label="Mass (kg)" name="mass" defaultValue={DEFAULT_PROJECTILE_PROPERTIES.massKilograms} rule="positive" autoFocus />
        <NumberField label="Radius (m)" quantity="meters" name="radius" defaultValue={DEFAULT_PROJECTILE_PROPERTIES.radiusMeters} rule="positive" />
        <label>
          <span>Shape</span>
          <Select name="shape" defaultValue={DEFAULT_PROJECTILE_PROPERTIES.ballShape} options={BALL_SHAPE_OPTIONS} onChange={(shape) => isBallShape(shape) && setBallShape(shape)} />
        </label>
        <NumberField label="Speed (m/s)" name="speed" defaultValue={DEFAULT_PROJECTILE_PROPERTIES.launchSpeedMetersPerSecond} rule="nonnegative" />
        <NumberField label="Direction (°)" name="angle" defaultValue={DEFAULT_PROJECTILE_PROPERTIES.launchAngleDegrees} />
        <NumberField label="Bounciness e (0–1)" name="restitution" defaultValue={DEFAULT_PROJECTILE_PROPERTIES.restitution} rule="unitInterval" />

        {projectileFormError !== null && (
          <p role="alert">{projectileFormError}</p>
        )}

        <div className="placement-submenu__actions">
          <button
            type="button"
            onClick={() => {
              setProjectileFormError(null);
              setOpenForm(null);
            }}
          >
            Cancel
          </button>

          <button type="submit">Place</button>
        </div>
      </form>
    ),
    box: openForm === "box" && (
      <form
        className="placement-submenu"
        onSubmit={(event) => {
          event.preventDefault();

          const form = event.currentTarget;
          const texts = ["mass", "width", "height", "bodyAngle", "speed", "angle", "restitution"].map((name) => fieldText(form, name));

          if (texts.some((text) => text === "")) {
            setBoxFormError("Every field is required.");
            return;
          }

          if (texts.some((text) => !Number.isFinite(Number(text)))) {
            setBoxFormError("Every value must be a number.");
            return;
          }

          const [mass = 0, width = 0, height = 0, bodyAngle = 0, speed = 0, angle = 0, restitution = 0] = texts.map(Number);

          if (mass <= 0 || width <= 0 || height <= 0 || speed < 0) {
            setBoxFormError("Mass, width and height must be more than 0, and speed can't be negative.");
            return;
          }

          if (restitution < 0 || restitution > 1) {
            setBoxFormError("Bounciness must be between 0 and 1.");
            return;
          }

          labStore.getState().setActiveTool({
            kind: "place",
            entityKind: "box",
            boxProperties: {
              ...START_BOX,
              massKilograms: mass,
              widthMeters: width,
              heightMeters: height,
              launchSpeedMetersPerSecond: speed,
              launchAngleDegrees: angle,
              restitution,
              bodyAngleDegrees: bodyAngle,
            },
          });

          setBoxFormError(null);
          setOpenForm(null);
        }}
      >
        <NumberField label="Mass (kg)" name="mass" defaultValue={DEFAULT_MOVING_BOX_PROPERTIES.massKilograms} rule="positive" autoFocus />
        <NumberField label="Width (m)" quantity="meters" name="width" defaultValue={DEFAULT_MOVING_BOX_PROPERTIES.widthMeters} rule="positive" />
        <NumberField label="Height (m)" quantity="meters" name="height" defaultValue={DEFAULT_MOVING_BOX_PROPERTIES.heightMeters} rule="positive" />
        <NumberField label="Angle (°)" name="bodyAngle" defaultValue={DEFAULT_MOVING_BOX_PROPERTIES.bodyAngleDegrees} />
        <NumberField label="Speed (m/s)" name="speed" defaultValue={DEFAULT_MOVING_BOX_PROPERTIES.launchSpeedMetersPerSecond} rule="nonnegative" />
        <NumberField label="Direction (°)" name="angle" defaultValue={DEFAULT_MOVING_BOX_PROPERTIES.launchAngleDegrees} />
        <NumberField label="Bounciness e (0–1)" name="restitution" defaultValue={DEFAULT_MOVING_BOX_PROPERTIES.restitution} rule="unitInterval" />

        {boxFormError !== null && <p role="alert">{boxFormError}</p>}

        <div className="placement-submenu__actions">
          <button
            type="button"
            onClick={() => {
              setBoxFormError(null);
              setOpenForm(null);
            }}
          >
            Cancel
          </button>

          <button type="submit">Place</button>
        </div>
      </form>
    ),
    platform: openForm === "platform" && (
      <form
        className="placement-submenu"
        onSubmit={(event) => {
          event.preventDefault();

          const form = event.currentTarget;
          const read = (name: string) => fieldText(form, name);

          const widthText = read("width");
          const heightText = read("height");
          const restitutionText = read("restitution");

          if (
            widthText === "" ||
            heightText === "" ||
            restitutionText === ""
          ) {
            setPlatformFormError("Every field is required.");
            return;
          }

          const width = Number(widthText);
          const height = Number(heightText);
          const restitution = Number(restitutionText);

          if (
            !Number.isFinite(width) ||
            !Number.isFinite(height) ||
            !Number.isFinite(restitution)
          ) {
            setPlatformFormError("Every value must be a number.");
            return;
          }

          if (width <= 0 || height <= 0) {
            setPlatformFormError(
              "Width and height must be more than 0.",
            );
            return;
          }

          if (restitution < 0 || restitution > 1) {
            setPlatformFormError("Bounciness must be between 0 and 1.");
            return;
          }

          labStore.getState().setActiveTool({
            kind: "place",
            entityKind: "platform",
            platformProperties: {
              widthMeters: width,
              heightMeters: height,
              restitution,
            },
          });

          setPlatformFormError(null);
          setOpenForm(null);
        }}
      >
        <NumberField label="Width (m)" quantity="meters" name="width" defaultValue={DEFAULT_PLATFORM_PROPERTIES.widthMeters} rule="positive" autoFocus />
        <NumberField label="Height (m)" quantity="meters" name="height" defaultValue={DEFAULT_PLATFORM_PROPERTIES.heightMeters} rule="positive" />
        <NumberField label="Bounciness e (0–1)" name="restitution" defaultValue={DEFAULT_PLATFORM_PROPERTIES.restitution} rule="unitInterval" />

        {platformFormError !== null && (
          <p role="alert">{platformFormError}</p>
        )}

        <div className="placement-submenu__actions">
          <button
            type="button"
            onClick={() => {
              setPlatformFormError(null);
              setOpenForm(null);
            }}
          >
            Cancel
          </button>

          <button type="submit">Place</button>
        </div>
      </form>
    ),
    ramp: openForm === "ramp" && (
      <form
        className="placement-submenu"
        onSubmit={(event) => {
          event.preventDefault();

          const form = event.currentTarget;
          const read = (name: string) => fieldText(form, name);

          const widthText = read("width");
          const heightText = read("height");
          const angleText = read("angle");
          const restitutionText = read("restitution");

          if (
            widthText === "" ||
            heightText === "" ||
            angleText === "" ||
            restitutionText === ""
          ) {
            setRampFormError("Every field is required.");
            return;
          }

          const width = Number(widthText);
          const height = Number(heightText);
          const angle = Number(angleText);
          const restitution = Number(restitutionText);

          if (
            !Number.isFinite(width) ||
            !Number.isFinite(height) ||
            !Number.isFinite(angle) ||
            !Number.isFinite(restitution)
          ) {
            setRampFormError("Every value must be a number.");
            return;
          }

          if (width <= 0 || height <= 0) {
            setRampFormError(
              "Width and height must be more than 0.",
            );
            return;
          }

          if (restitution < 0 || restitution > 1) {
            setRampFormError("Bounciness must be between 0 and 1.");
            return;
          }

          labStore.getState().setActiveTool({
            kind: "place",
            entityKind: "ramp",
            rampProperties: {
              ...START_RAMP,
              widthMeters: width,
              heightMeters: height,
              angleDegrees: angle,
              restitution,
            },
          });

          setRampFormError(null);
          setOpenForm(null);
        }}
      >
        <NumberField label="Width (m)" quantity="meters" name="width" defaultValue={DEFAULT_RAMP_PROPERTIES.widthMeters} rule="positive" autoFocus />
        <NumberField label="Height (m)" quantity="meters" name="height" defaultValue={DEFAULT_RAMP_PROPERTIES.heightMeters} rule="positive" />
        <NumberField label="Surface angle (°)" name="angle" defaultValue={DEFAULT_RAMP_PROPERTIES.angleDegrees} />
        <NumberField label="Bounciness e (0–1)" name="restitution" defaultValue={DEFAULT_RAMP_PROPERTIES.restitution} rule="unitInterval" />

        {rampFormError !== null && <p role="alert">{rampFormError}</p>}

        <div className="placement-submenu__actions">
          <button
            type="button"
            onClick={() => {
              setRampFormError(null);
              setOpenForm(null);
            }}
          >
            Cancel
          </button>

          <button type="submit">Place</button>
        </div>
      </form>
    ),
    target: openForm === "target" && (
      <form
        className="placement-submenu"
        onSubmit={(event) => {
          event.preventDefault();

          const form = event.currentTarget;
          const radiusText = fieldText(form, "radius");

          if (radiusText === "") {
            setTargetFormError("Radius is required.");
            return;
          }

          const radius = Number(radiusText);

          if (!Number.isFinite(radius)) {
            setTargetFormError("Radius must be a number.");
            return;
          }

          if (radius <= 0) {
            setTargetFormError("Radius must be more than 0.");
            return;
          }

          labStore.getState().setActiveTool({
            kind: "place",
            entityKind: "target",
            targetProperties: {
              radiusMeters: radius,
            },
          });

          setTargetFormError(null);
          setOpenForm(null);
        }}
      >
        <NumberField label="Radius (m)" quantity="meters" name="radius" defaultValue={DEFAULT_TARGET_PROPERTIES.radiusMeters} rule="positive" autoFocus />

        {targetFormError !== null && (
          <p role="alert">{targetFormError}</p>
        )}

        <div className="placement-submenu__actions">
          <button
            type="button"
            onClick={() => {
              setTargetFormError(null);
              setOpenForm(null);
            }}
          >
            Cancel
          </button>

          <button type="submit">Place</button>
        </div>
      </form>
    ),
  };

  return (
    <>
      <h2>Object library</h2>
      <label className="catalog-search">
        <Search size={14} />
        <span className="visually-hidden">Search object library</span>
        <input
          type="search"
          role="combobox"
          aria-expanded={results.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active === undefined ? undefined : optionId(active)}
          placeholder="Search objects…"
          value={search}
          onChange={(event) => {
            setSearch(event.currentTarget.value);
            setHighlight(wordsOf(event.currentTarget.value).length > 0 ? 0 : -1);
          }}
          onKeyDown={(event) => {
            if ((event.key === "ArrowDown" || event.key === "ArrowUp") && results.length > 0) {
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setHighlight((current) => current < 0 ? (step === 1 ? 0 : results.length - 1) : (current + step + results.length) % results.length);
            } else if (event.key === "Enter" && active !== undefined) {
              event.preventDefault();
              choose(active);
            } else if (event.key === "Escape" && search !== "") {
              event.preventDefault();
              event.stopPropagation();
              setSearch("");
              setHighlight(-1);
            }
          }}
        />
      </label>
      <p className="catalog-empty" role="status">{shown.length === 0 ? <>Nothing called <q>{search.trim()}</q></> : null}</p>
      <ul
        className="tools"
        id={listId}
        role={openForm === null ? "listbox" : undefined}
        aria-label="Objects"
        onPointerDown={dragOut}
        onClick={(event) => {
          if (event.target instanceof Element) {
            restoreLibraryFocus(event.target.closest("form"));
          }
        }}
        onSubmit={(event) => {
          if (event.target instanceof HTMLFormElement) {
            restoreLibraryFocus(event.target);
          }
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !(event.target instanceof Element)) {
            return;
          }

          const form = event.target.closest("form");

          if (form !== null) {
            event.preventDefault();
            event.stopPropagation();
            form.querySelector<HTMLButtonElement>('button[type="button"]')?.click();
          }
        }}
      >
        {shown.map(({ group, rows }) => (
          <Fragment key={group}>
            <li className="catalog-group" role="presentation">{GROUP_NAMES[group]}</li>
            {rows.map(({ object }) => (
              <li key={object.id} role="presentation">
                <Tooltip text={object.tip}>
                  {(tip) => (
                    <button
                      className="object-tool-button"
                      id={optionId(object)}
                      data-object={object.id}
                      type="button"
                      {...(openForm === null
                        ? { role: "option", "aria-selected": active === object, "aria-checked": armed(object) }
                        : { "aria-expanded": openForm === object.id, "aria-pressed": armed(object) })}
                      onClick={() => choose(object)}
                      aria-describedby={tip.describedBy}
                      {...tip.anchor}
                    >
                      <ObjectIcon kind={object.id === "projectile" && openForm === "projectile" ? ballShape : object.icon} />
                      <strong>{object.name}</strong>
                    </button>
                  )}
                </Tooltip>

                {forms[object.id]}
              </li>
            ))}
          </Fragment>
        ))}
      </ul>
    </>
  );
});
