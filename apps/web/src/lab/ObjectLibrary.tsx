import { useState } from "react";
import { Search } from "lucide-react";
import { useStore } from "zustand";
import {
  DEFAULT_MOVING_BOX_PROPERTIES,
  DEFAULT_PLATFORM_PROPERTIES,
  DEFAULT_PROJECTILE_PROPERTIES,
  DEFAULT_RAMP_PROPERTIES,
  DEFAULT_TARGET_PROPERTIES,
  DEFAULT_FRICTION,
  BALL_SHAPE_NAMES,
  isBallShape,
  type BallShape,
} from "./authoring.js";
import { labStore } from "./store.js";
import { NumberField } from "./NumberField.js";
import { ObjectIcon } from "./ObjectIcons.js";
import { Tooltip } from "./Tooltip.js";

export function ObjectLibrary() {
  const activeTool = useStore(labStore, (state) => state.activeTool);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("all");

  // Keep filtering in the catalogue owner; the existing forms still own placement.
  function matchesFilter(name: string, group: string): boolean {
    return (category === "all" || category === group) && name.toLowerCase().includes(search.trim().toLowerCase());
  }

  const [projectileMenuOpen, setProjectileMenuOpen] = useState(false);
  // The Ball row shows the shape picked in its open form.
  const [ballShape, setBallShape] = useState<BallShape>(DEFAULT_PROJECTILE_PROPERTIES.ballShape);
  const [projectileFormError, setProjectileFormError] = useState<string | null>(
    null,
  );
  const [boxMenuOpen, setBoxMenuOpen] = useState(false);
  const [boxFormError, setBoxFormError] = useState<string | null>(null);
  const [platformMenuOpen, setPlatformMenuOpen] = useState(false);
  const [platformFormError, setPlatformFormError] = useState<string | null>(
    null,
  );
  const [rampMenuOpen, setRampMenuOpen] = useState(false);
  const [rampFormError, setRampFormError] = useState<string | null>(null);
  const [targetMenuOpen, setTargetMenuOpen] = useState(false);
  const [targetFormError, setTargetFormError] = useState<string | null>(null);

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

  return (
    <>
      <h2>Object library</h2>
      <label className="catalog-search"><Search size={14} /><span className="visually-hidden">Search object library</span><input type="search" placeholder="Search objects…" value={search} onChange={(event) => setSearch(event.currentTarget.value)} /></label>
      <label className="catalog-category"><span>Category</span><select aria-label="Object category" value={category} onChange={(event) => setCategory(event.currentTarget.value)}><option value="all">All objects</option><option value="bodies">Bodies</option><option value="surfaces">Surfaces</option><option value="sensors">Sensors</option><option value="connectors">Connectors</option></select></label>
      <ul
        className="tools"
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
        <li hidden={!matchesFilter("Ball projectile moving mass velocity collision", "bodies")}>
          <Tooltip text="A ball with mass and initial velocity.">
            {(tip) => (
              <button
                className="object-tool-button"
                type="button"
                aria-expanded={projectileMenuOpen}
                aria-pressed={
                  activeTool.kind === "place" &&
                  activeTool.entityKind === "projectile"
                }
                onClick={() => {
                  setPlatformMenuOpen(false);
                  setRampMenuOpen(false);
                  setTargetMenuOpen(false);
                  setBoxMenuOpen(false);
                  setBallShape(DEFAULT_PROJECTILE_PROPERTIES.ballShape);
                  setProjectileMenuOpen((open) => !open);
                }}
                aria-describedby={tip.describedBy}
                {...tip.anchor}
              >
                <ObjectIcon kind={projectileMenuOpen ? ballShape : DEFAULT_PROJECTILE_PROPERTIES.ballShape} />
                <strong>Ball</strong>
              </button>
            )}
          </Tooltip>

          {projectileMenuOpen && (
            <form
              className="placement-submenu"
              onSubmit={(event) => {
                event.preventDefault();

                const form = new FormData(event.currentTarget);
                const read = (name: string) =>
                  String(form.get(name) ?? "").trim();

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
                    massKilograms: mass,
                    radiusMeters: radius,
                    ballShape,
                    launchSpeedMetersPerSecond: speed,
                    launchAngleDegrees: angle,
                    restitution,
                    sticky: false,
                    bodyAngleDegrees: 0,
                    spinRadiansPerSecond: 0,
                    ...DEFAULT_FRICTION,
                  },
                });

                setProjectileFormError(null);
                setProjectileMenuOpen(false);
              }}
            >
              <NumberField label="Mass (kg)" name="mass" defaultValue={DEFAULT_PROJECTILE_PROPERTIES.massKilograms} rule="positive" autoFocus />
              <NumberField label="Radius (m)" name="radius" defaultValue={DEFAULT_PROJECTILE_PROPERTIES.radiusMeters} rule="positive" />
              <label>
                <span>Shape</span>
                <select name="shape" defaultValue={DEFAULT_PROJECTILE_PROPERTIES.ballShape} onChange={(event) => isBallShape(event.currentTarget.value) && setBallShape(event.currentTarget.value)}>
                  {Object.entries(BALL_SHAPE_NAMES).map(([shape, name]) => <option key={shape} value={shape}>{name}</option>)}
                </select>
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
                    setProjectileMenuOpen(false);
                  }}
                >
                  Cancel
                </button>

                <button type="submit">Place ball</button>
              </div>
            </form>
          )}
        </li>
        <li hidden={!matchesFilter("Moving box block mass velocity collision", "bodies")}>
          <Tooltip text="A moving box with mass and initial velocity.">
            {(tip) => (
              <button
                className="object-tool-button"
                type="button"
                aria-expanded={boxMenuOpen}
                aria-pressed={activeTool.kind === "place" && activeTool.entityKind === "box"}
                onClick={() => {
                  setProjectileMenuOpen(false);
                  setPlatformMenuOpen(false);
                  setRampMenuOpen(false);
                  setTargetMenuOpen(false);
                  setBoxMenuOpen((open) => !open);
                }}
                aria-describedby={tip.describedBy}
                {...tip.anchor}
              >
                <ObjectIcon kind="box" />
                <strong>Box</strong>
              </button>
            )}
          </Tooltip>

          {boxMenuOpen && (
            <form
              className="placement-submenu"
              onSubmit={(event) => {
                event.preventDefault();

                const form = new FormData(event.currentTarget);
                const texts = ["mass", "width", "height", "bodyAngle", "speed", "angle", "restitution"].map((name) => String(form.get(name) ?? "").trim());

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
                    massKilograms: mass,
                    widthMeters: width,
                    heightMeters: height,
                    launchSpeedMetersPerSecond: speed,
                    launchAngleDegrees: angle,
                    restitution,
                    sticky: false,
                    bodyAngleDegrees: bodyAngle,
                    spinRadiansPerSecond: 0,
                    ...DEFAULT_FRICTION,
                  },
                });

                setBoxFormError(null);
                setBoxMenuOpen(false);
              }}
            >
              <NumberField label="Mass (kg)" name="mass" defaultValue={DEFAULT_MOVING_BOX_PROPERTIES.massKilograms} rule="positive" autoFocus />
              <NumberField label="Width (m)" name="width" defaultValue={DEFAULT_MOVING_BOX_PROPERTIES.widthMeters} rule="positive" />
              <NumberField label="Height (m)" name="height" defaultValue={DEFAULT_MOVING_BOX_PROPERTIES.heightMeters} rule="positive" />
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
                    setBoxMenuOpen(false);
                  }}
                >
                  Cancel
                </button>

                <button type="submit">Place box</button>
              </div>
            </form>
          )}
        </li>
        <li hidden={!matchesFilter("Wall / platform fixed rectangle collision surface", "surfaces")}>
          <Tooltip text="A fixed rectangular collision surface.">
            {(tip) => (
              <button
                className="object-tool-button"
                type="button"
                aria-expanded={platformMenuOpen}
                aria-pressed={
                  activeTool.kind === "place" &&
                  activeTool.entityKind === "platform"
                }
                onClick={() => {
                  setProjectileMenuOpen(false);
                  setRampMenuOpen(false);
                  setTargetMenuOpen(false);
                  setBoxMenuOpen(false);
                  setPlatformMenuOpen((open) => !open);
                }}
                aria-describedby={tip.describedBy}
                {...tip.anchor}
              >
                <ObjectIcon kind="platform" />
                <strong>Wall / platform</strong>
              </button>
            )}
          </Tooltip>

          {platformMenuOpen && (
            <form
              className="placement-submenu"
              onSubmit={(event) => {
                event.preventDefault();

                const form = new FormData(event.currentTarget);
                const read = (name: string) =>
                  String(form.get(name) ?? "").trim();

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
                setPlatformMenuOpen(false);
              }}
            >
              <NumberField label="Width (m)" name="width" defaultValue={DEFAULT_PLATFORM_PROPERTIES.widthMeters} rule="positive" autoFocus />
              <NumberField label="Height (m)" name="height" defaultValue={DEFAULT_PLATFORM_PROPERTIES.heightMeters} rule="positive" />
              <NumberField label="Bounciness e (0–1)" name="restitution" defaultValue={DEFAULT_PLATFORM_PROPERTIES.restitution} rule="unitInterval" />

              {platformFormError !== null && (
                <p role="alert">{platformFormError}</p>
              )}

              <div className="placement-submenu__actions">
                <button
                  type="button"
                  onClick={() => {
                    setPlatformFormError(null);
                    setPlatformMenuOpen(false);
                  }}
                >
                  Cancel
                </button>

                <button type="submit">Place platform</button>
              </div>
            </form>
          )}
        </li>
        <li hidden={!matchesFilter("Ramp inclined plane surface", "surfaces")}>
          <Tooltip text="A fixed platform placed at an angle.">
            {(tip) => (
              <button
                className="object-tool-button"
                type="button"
                aria-expanded={rampMenuOpen}
                aria-pressed={
                  activeTool.kind === "place" && activeTool.entityKind === "ramp"
                }
                onClick={() => {
                  setProjectileMenuOpen(false);
                  setPlatformMenuOpen(false);
                  setTargetMenuOpen(false);
                  setBoxMenuOpen(false);
                  setRampMenuOpen((open) => !open);
                }}
                aria-describedby={tip.describedBy}
                {...tip.anchor}
              >
                <ObjectIcon kind="ramp" />
                <strong>Ramp</strong>
              </button>
            )}
          </Tooltip>

          {rampMenuOpen && (
            <form
              className="placement-submenu"
              onSubmit={(event) => {
                event.preventDefault();

                const form = new FormData(event.currentTarget);
                const read = (name: string) =>
                  String(form.get(name) ?? "").trim();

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
                    widthMeters: width,
                    heightMeters: height,
                    angleDegrees: angle,
                    restitution,
                    ...DEFAULT_FRICTION,
                  },
                });

                setRampFormError(null);
                setRampMenuOpen(false);
              }}
            >
              <NumberField label="Width (m)" name="width" defaultValue={DEFAULT_RAMP_PROPERTIES.widthMeters} rule="positive" autoFocus />
              <NumberField label="Height (m)" name="height" defaultValue={DEFAULT_RAMP_PROPERTIES.heightMeters} rule="positive" />
              <NumberField label="Surface angle (°)" name="angle" defaultValue={DEFAULT_RAMP_PROPERTIES.angleDegrees} />
              <NumberField label="Bounciness e (0–1)" name="restitution" defaultValue={DEFAULT_RAMP_PROPERTIES.restitution} rule="unitInterval" />

              {rampFormError !== null && <p role="alert">{rampFormError}</p>}

              <div className="placement-submenu__actions">
                <button
                  type="button"
                  onClick={() => {
                    setRampFormError(null);
                    setRampMenuOpen(false);
                  }}
                >
                  Cancel
                </button>

                <button type="submit">Place ramp</button>
              </div>
            </form>
          )}
        </li>

        <li hidden={!matchesFilter("Target zone sensor", "sensors")}>
          <Tooltip text="A pass-through circular sensor that detects entry.">
            {(tip) => (
              <button
                className="object-tool-button"
                type="button"
                aria-expanded={targetMenuOpen}
                aria-pressed={
                  activeTool.kind === "place" && activeTool.entityKind === "target"
                }
                onClick={() => {
                  setProjectileMenuOpen(false);
                  setPlatformMenuOpen(false);
                  setRampMenuOpen(false);
                  setBoxMenuOpen(false);
                  setTargetMenuOpen((open) => !open);
                }}
                aria-describedby={tip.describedBy}
                {...tip.anchor}
              >
                <ObjectIcon kind="target" />
                <strong>Target zone</strong>
              </button>
            )}
          </Tooltip>

          {targetMenuOpen && (
            <form
              className="placement-submenu"
              onSubmit={(event) => {
                event.preventDefault();

                const form = new FormData(event.currentTarget);
                const radiusText = String(form.get("radius") ?? "").trim();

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
                setTargetMenuOpen(false);
              }}
            >
              <NumberField label="Radius (m)" name="radius" defaultValue={DEFAULT_TARGET_PROPERTIES.radiusMeters} rule="positive" autoFocus />

              {targetFormError !== null && (
                <p role="alert">{targetFormError}</p>
              )}

              <div className="placement-submenu__actions">
                <button
                  type="button"
                  onClick={() => {
                    setTargetFormError(null);
                    setTargetMenuOpen(false);
                  }}
                >
                  Cancel
                </button>

                <button type="submit">Place target</button>
              </div>
            </form>
          )}
        </li>
        <li hidden={!matchesFilter("Pin hinge pivot joint rotate", "connectors")}>
          <Tooltip text="Click a ball or box: that point stays fixed, the body can still turn.">
            {(tip) => (
              <button
                className="object-tool-button"
                type="button"
                aria-pressed={activeTool.kind === "place" && activeTool.entityKind === "pin"}
                onClick={() => {
                  setProjectileMenuOpen(false);
                  setBoxMenuOpen(false);
                  setPlatformMenuOpen(false);
                  setRampMenuOpen(false);
                  setTargetMenuOpen(false);
                  labStore.getState().setActiveTool({ kind: "place", entityKind: "pin" });
                }}
                aria-describedby={tip.describedBy}
                {...tip.anchor}
              >
                <ObjectIcon kind="pin" />
                <strong>Pin</strong>
              </button>
            )}
          </Tooltip>
        </li>
        <li hidden={!matchesFilter("Rope string cord tension joint", "connectors")}>
          <Tooltip text="Click two bodies to tie their centres; click a pulley between them to run it over the pulley.">
            {(tip) => (
              <button
                className="object-tool-button"
                type="button"
                aria-pressed={activeTool.kind === "place" && activeTool.entityKind === "rope"}
                onClick={() => {
                  setProjectileMenuOpen(false);
                  setBoxMenuOpen(false);
                  setPlatformMenuOpen(false);
                  setRampMenuOpen(false);
                  setTargetMenuOpen(false);
                  labStore.getState().setActiveTool({ kind: "place", entityKind: "rope", firstBodyId: null, pulleyId: null });
                }}
                aria-describedby={tip.describedBy}
                {...tip.anchor}
              >
                <ObjectIcon kind="rope" />
                <strong>Rope</strong>
              </button>
            )}
          </Tooltip>
        </li>
        <li hidden={!matchesFilter("Spring elastic oscillation stiffness joint", "connectors")}>
          <Tooltip text="Click two bodies to join their centres. It starts relaxed; drag a body to stretch it.">
            {(tip) => (
              <button
                className="object-tool-button"
                type="button"
                aria-pressed={activeTool.kind === "place" && activeTool.entityKind === "spring"}
                onClick={() => {
                  setProjectileMenuOpen(false);
                  setBoxMenuOpen(false);
                  setPlatformMenuOpen(false);
                  setRampMenuOpen(false);
                  setTargetMenuOpen(false);
                  labStore.getState().setActiveTool({ kind: "place", entityKind: "spring", firstBodyId: null });
                }}
                aria-describedby={tip.describedBy}
                {...tip.anchor}
              >
                <ObjectIcon kind="spring" />
                <strong>Spring</strong>
              </button>
            )}
          </Tooltip>
        </li>
        <li hidden={!matchesFilter("Rod bar stick pendulum joint", "connectors")}>
          <Tooltip text="Click two bodies to hold their centres at a fixed distance. It pulls and pushes.">
            {(tip) => (
              <button
                className="object-tool-button"
                type="button"
                aria-pressed={activeTool.kind === "place" && activeTool.entityKind === "rod"}
                onClick={() => {
                  setProjectileMenuOpen(false);
                  setBoxMenuOpen(false);
                  setPlatformMenuOpen(false);
                  setRampMenuOpen(false);
                  setTargetMenuOpen(false);
                  labStore.getState().setActiveTool({ kind: "place", entityKind: "rod", firstBodyId: null });
                }}
                aria-describedby={tip.describedBy}
                {...tip.anchor}
              >
                <ObjectIcon kind="rod" />
                <strong>Rod</strong>
              </button>
            )}
          </Tooltip>
        </li>
        <li hidden={!matchesFilter("Pulley wheel rope tension inertia", "connectors")}>
          <Tooltip text="A wheel pinned at its centre. It turns with real inertia, so rope tension differs on each side.">
            {(tip) => (
              <button
                className="object-tool-button"
                type="button"
                aria-pressed={activeTool.kind === "place" && activeTool.entityKind === "pulley"}
                onClick={() => {
                  setProjectileMenuOpen(false);
                  setBoxMenuOpen(false);
                  setPlatformMenuOpen(false);
                  setRampMenuOpen(false);
                  setTargetMenuOpen(false);
                  labStore.getState().setActiveTool({ kind: "place", entityKind: "pulley" });
                }}
                aria-describedby={tip.describedBy}
                {...tip.anchor}
              >
                <ObjectIcon kind="pulley" />
                <strong>Pulley</strong>
              </button>
            )}
          </Tooltip>
        </li>
        <li className="catalog-empty" role="status">No matching objects.</li>
      </ul>
    </>
  );
}
