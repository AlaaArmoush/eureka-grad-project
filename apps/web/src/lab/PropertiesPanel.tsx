// Owns property-form errors and types the existing controller reference.
import { useRef, useState, type CSSProperties, type FocusEvent, type RefObject } from "react";
// Supplies the scene records.
import type { SceneDefinition } from "@eureka/contracts";
// Supplies the accepted property-edit operations.
import type { LabController } from "./controller.js";
import { DriveProperties } from "./DriveProperties.js";
import { HeldBallProperties, HeldToggle, PlanetProperties, PointProperties, RegionProperties } from "./FieldProperties.js";
import { isFixedBall, isPlanet, isPoint, sceneObjects } from "./field-objects.js";
import { JointFigure } from "./JointFigure.js";
import { JointProperties } from "./JointProperties.js";
import { fieldText, positionText, positionUnit } from "./length-units.js";
import { NumberField } from "./NumberField.js";
import { MirrorToggle, OpticProperties } from "./OpticProperties.js";
import { TextProperties } from "./TextProperties.js";
import { STILL_SPEED_METERS_PER_SECOND } from "./ObservationNotebook.js";
import { wrapAngle } from "./optic-objects.js";
import { Tooltip } from "./Tooltip.js";
import { BALL_SHAPE_OPTIONS, ballShapeOf, isBallShape, isPulley, type BallShape, type FrictionProperties } from "./authoring.js";
import { Select } from "./Select.js";
import { ColorField } from "./ColorField.js";
import { originalColor } from "./materials.js";
import { useStore, type StoreApi } from "zustand";
import { labStore, type LabReadouts } from "./store.js";
import { trackPoints } from "./tracks.js";
// Supplies learner-facing wording for rejected edits.
import { describeProblem, LAB_NOT_READY, objectName, shortened } from "./lab-messages.js";

// Remember launch text alongside the physical values accepted for this projectile.
interface AcceptedLaunchInput {
  readonly sceneId: string;
  readonly velocityX: number;
  readonly velocityY: number;
  readonly speedText: string;
  readonly angleText: string;
}

function usePropertyError(scope: string): readonly [string | null, (message: string | null) => void] {
  const [entry, setEntry] = useState<{ scope: string; message: string } | null>(null);

  return [
    entry?.scope === scope ? entry.message : null,
    (message) => setEntry(message === null ? null : { scope, message }),
  ];
}

// Hide conversion noise when reconstructing an input from physical values.
function formatDerivedInput(value: number): string {
  return String(Number(value.toPrecision(15)));
}

type FrictionReading =
  | { readonly ok: true; readonly friction: FrictionProperties }
  | { readonly ok: false; readonly message: string };

function readFrictionFields(read: (name: string) => string): FrictionReading {
  const staticText = read("edit-friction-static");
  const kineticText = read("edit-friction-kinetic");

  if (staticText === "" || kineticText === "") {
    return { ok: false, message: "Every field is required." };
  }

  const staticCoefficient = Number(staticText);
  const kineticCoefficient = Number(kineticText);

  if (!Number.isFinite(staticCoefficient) || !Number.isFinite(kineticCoefficient)) {
    return { ok: false, message: "Every value must be a number." };
  }

  if (staticCoefficient < 0 || kineticCoefficient < 0) {
    return { ok: false, message: "Friction can't be negative." };
  }

  if (kineticCoefficient > staticCoefficient) {
    return { ok: false, message: "Sliding friction can't be more than static friction." };
  }

  return { ok: true, friction: { staticFrictionCoefficient: staticCoefficient, kineticFrictionCoefficient: kineticCoefficient } };
}

export function PropertiesPanel(props: {
  controllerRef: RefObject<LabController | null>;
  readoutStore: StoreApi<LabReadouts>;
  editableScene: SceneDefinition;
  selectedEntityId: string | null;
  // The tick whose boundary will apply queued edits, or null when nothing is queued.
  queuedForTick: number | null;
  playing?: boolean;
}) {
  const {
    controllerRef,
    readoutStore,
    editableScene,
    selectedEntityId,
    queuedForTick,
  } = props;
  const displayedSnapshot = useStore(readoutStore, (state) => state.snapshot);
  const grid = useStore(labStore, (state) => state.grid);

  const selectedBody = displayedSnapshot.bodies.find(
    (body) => body.id === selectedEntityId,
  );
  const selectedDefinition = sceneObjects(editableScene).find((object) => object.id === selectedEntityId);
  // A pin has a position of its own; the other joints lie where their ends are.
  const selectedJoint = editableScene.joints?.find((joint) => joint.id === selectedEntityId);
  // A paused edit shows where the object was put, not where the last tick left it.
  const selectedPosition = selectedDefinition === undefined
    ? selectedJoint?.kind === "pin" ? selectedJoint.anchorMeters : undefined
    : (queuedForTick !== null ? selectedDefinition.pose : selectedBody?.pose ?? selectedDefinition.pose).positionMeters;
  // While it runs, position, angle and launch wait for a pause; everything else can change.
  const playing = props.playing === true;

  const selectedMoving = selectedDefinition?.kind === "dynamic" ? selectedDefinition : undefined;
  const selectedPoint = selectedDefinition !== undefined && isPoint(selectedDefinition) ? selectedDefinition : undefined;

  const selectedMovingSpeed =
    selectedMoving === undefined
      ? 0
      : Math.hypot(
        selectedMoving.velocity.linearMetersPerSecond.x,
        selectedMoving.velocity.linearMetersPerSecond.y,
      );

  const selectedMovingAngleDegrees =
    selectedMoving === undefined || selectedMovingSpeed === 0
      ? 0
      : (Math.atan2(
        selectedMoving.velocity.linearMetersPerSecond.y,
        selectedMoving.velocity.linearMetersPerSecond.x,
      ) *
        180) /
      Math.PI;

  const selectedStaticBody =
    selectedDefinition?.kind === "static" ? selectedDefinition : undefined;

  const selectedStaticAngleDegrees =
    selectedStaticBody === undefined
      ? 0
      : (wrapAngle(selectedStaticBody.pose.angleRadians) * 180) / Math.PI;

  const selectedTrackGeometry = selectedStaticBody?.shape.kind === "track" ? trackPoints(selectedStaticBody.shape) : undefined;
  const selectedTrackPoint = useStore(labStore, (state) => state.selectedTrackPoint);

  const selectedTarget =
    selectedDefinition?.kind === "target" ? selectedDefinition : undefined;

  const errorScope = JSON.stringify([editableScene.id, editableScene.revision, selectedEntityId]);
  const [movingEditError, setMovingEditError] = usePropertyError(errorScope);
  const [staticBodyEditError, setStaticBodyEditError] = usePropertyError(errorScope);
  const [targetEditError, setTargetEditError] = usePropertyError(errorScope);
  const [positionEditError, setPositionEditError] = usePropertyError(errorScope);
  const joinedGroup = displayedSnapshot.weldClusters?.find((cluster) => selectedEntityId !== null && cluster.bodyIds.includes(selectedEntityId));
  const panelRef = useRef<HTMLElement>(null);
  // The field to focus once an accepted edit has replaced the form, when the edit came from leaving a field.
  const refocusNameRef = useRef<string | null>(null);


  // Keep accepted launch text across renders and selection changes.
  const [acceptedLaunchInputs, setAcceptedLaunchInputs] = useState<
    ReadonlyMap<string, AcceptedLaunchInput>
  >(() => new Map());

  // A run's own values have all their digits, so they are rounded as in the Readouts, where a resting body reads zero.
  const inputText = (value: number) => displayedSnapshot.tick === 0 ? formatDerivedInput(value) : String(Number(shortened(value).toFixed(4)) + 0);
  // The scene holds the velocity of the start or the last edit; a body that has come to rest since shows none.
  const present = displayedSnapshot.tick === 0 || queuedForTick !== null ? undefined : selectedBody?.velocity;
  const isAtRest = present !== undefined && Math.hypot(present.linearMetersPerSecond.x, present.linearMetersPerSecond.y) < STILL_SPEED_METERS_PER_SECOND;
  let launchSpeedInput = isAtRest ? "0" : inputText(selectedMovingSpeed);
  let launchAngleInput = launchSpeedInput === "0" ? "0" : inputText(selectedMovingAngleDegrees);
  const shownPose = playing || queuedForTick !== null ? selectedMoving?.pose : selectedBody?.pose ?? selectedMoving?.pose;
  const bodyAngleInput = inputText((wrapAngle(shownPose?.angleRadians ?? 0) * 180) / Math.PI);
  const spinInput = isAtRest ? inputText(present.angularRadiansPerSecond) : inputText(selectedMoving?.velocity.angularRadiansPerSecond ?? 0);

  // Reuse the text only while it still describes this scene's accepted velocity.
  if (selectedMoving !== undefined && !isAtRest) {
    const acceptedInput = acceptedLaunchInputs.get(selectedMoving.id);
    const velocity = selectedMoving.velocity.linearMetersPerSecond;

    if (
      acceptedInput !== undefined &&
      acceptedInput.sceneId === editableScene.id &&
      acceptedInput.velocityX === velocity.x &&
      acceptedInput.velocityY === velocity.y
    ) {
      launchSpeedInput = acceptedInput.speedText;
      launchAngleInput = acceptedInput.angleText;
    }
  }

  // A changed field applies when focus leaves it; focus then stays wherever the learner moved it.
  function commitOnBlur(event: FocusEvent<HTMLFormElement>): void {
    const input = event.target;

    if (!(input instanceof HTMLInputElement) || input.type === "checkbox" || input.value === input.defaultValue) {
      return;
    }

    const next = event.relatedTarget;
    refocusNameRef.current = (next instanceof HTMLInputElement || next instanceof HTMLSelectElement) && event.currentTarget.contains(next) ? next.name : null;
    event.currentTarget.requestSubmit();
  }

  function commitPosition(axis: "x" | "y", form: HTMLFormElement): void {
    const input = form.elements.namedItem(`edit-position-${axis}`);

    if (!(input instanceof HTMLInputElement) || selectedEntityId === null || selectedPosition === undefined) {
      return;
    }

    if (input.value === input.defaultValue) {
      return;
    }

    const value = Number(fieldText(form, input.name));
    const controller = controllerRef.current;

    if (input.value.trim() === "" || !Number.isFinite(value)) {
      form.reset();
      setPositionEditError(`${axis.toUpperCase()} must be a number.`);
      return;
    }

    if (controller === null) {
      form.reset();
      setPositionEditError(LAB_NOT_READY);
      return;
    }

    const result = controller.moveEntitiesWhilePaused([{
      entityId: selectedEntityId,
      positionMeters: { ...selectedPosition, [axis]: value },
    }]);

    if (!result.ok) {
      form.reset();
      setPositionEditError(describeProblem(result.diagnostics, "That position couldn't be used."));
      return;
    }

    setPositionEditError(null);
  }

  return (
    <section
      ref={panelRef}
      className="properties"
      onSubmit={(event) => {
        const form = event.target;

        if (!(form instanceof HTMLFormElement) || form.classList.contains("coordinate-editor")) {
          return;
        }

        const active = document.activeElement;
        const name = refocusNameRef.current ?? (active instanceof HTMLInputElement && form.contains(active) ? active.name : null);
        refocusNameRef.current = null;

        if (name === null || name === "") {
          return;
        }

        // Accepted edits replace the form with the next scene revision.
        queueMicrotask(() => {
          panelRef.current?.querySelector<HTMLElement>(`[name="${CSS.escape(name)}"]`)?.focus();
        });
      }}
    >
      {/* With nothing valid selected, say so; a selected object's name is already in the scene list and on the canvas. */}
      {selectedDefinition === undefined && selectedJoint === undefined && (
        <p className="property-empty">
          <strong>{selectedEntityId === null ? "No object selected" : "Object no longer exists"}</strong>
          {selectedEntityId === null ? "Select an object on the page or open the scene outline." : "This object is absent from the scene. Select another object."}
        </p>
      )}
      {selectedJoint !== undefined && <JointFigure joint={selectedJoint} scene={editableScene} bodies={queuedForTick !== null ? editableScene.bodies : editableScene.bodies.map((body) => ({ ...body, pose: displayedSnapshot.bodies.find(({ id }) => id === body.id)?.pose ?? body.pose }))} />}
      {selectedPosition !== undefined && (
        <div className="property-group">
          {(["x", "y"] as const).map((axis) => playing && selectedDefinition?.kind !== "optic" && selectedDefinition?.kind !== "text" ? (
            // The same box as the editable field, disabled, so a run neither moves the rows nor remounts them each tick.
            <div key={axis} className="property-editor-inline coordinate-editor">
              <label>
                <span>{axis.toUpperCase()}<span className="visually-hidden"> ({positionUnit(selectedPosition[axis], axis, grid).symbol})</span></span>
                <span className="number-field-box has-unit" style={{ "--unit-chars": positionUnit(selectedPosition[axis], axis, grid).symbol.length } as CSSProperties}>
                  <input type="text" disabled value={positionText(selectedPosition[axis], axis, grid)} />
                  <span className="number-field-unit" aria-hidden="true">{positionUnit(selectedPosition[axis], axis, grid).symbol}</span>
                </span>
              </label>
            </div>
          ) : (
            <form
              key={axis}
              className="property-editor-inline coordinate-editor"
              aria-label={`Edit ${axis.toUpperCase()} position`}
              onSubmit={(event) => {
                event.preventDefault();
                commitPosition(axis, event.currentTarget);
              }}
              onBlur={(event) => {
                const input = event.target;

                if (input instanceof HTMLInputElement && input.value !== input.defaultValue) {
                  event.currentTarget.requestSubmit();
                }
              }}
            >
              {/* The input only reads defaultValue when created, so a new tick or a paused move re-creates it. Light and text stand still in a run. */}
              <NumberField key={`${selectedEntityId}:${selectedDefinition?.kind === "optic" || selectedDefinition?.kind === "text" ? "" : displayedSnapshot.tick}:${selectedPosition[axis]}`} label={axis.toUpperCase()} name={`edit-position-${axis}`} defaultValue={selectedPosition[axis]} quantity={axis} />
            </form>
          ))}
        </div>
      )}
      {positionEditError !== null && <p className="coordinate-error" role="alert">{positionEditError}</p>}
      {selectedDefinition !== undefined && selectedDefinition.kind !== "target" && selectedDefinition.kind !== "region" && selectedDefinition.kind !== "optic" && selectedDefinition.kind !== "text" && !isPulley(editableScene, selectedDefinition) && (
        <ColorField
          key={selectedDefinition.id}
          color={selectedDefinition.color}
          original={originalColor(selectedDefinition, editableScene.bodies, labStore.getState().ballColours)}
          onChange={(color) => controllerRef.current?.setBodyColor(selectedDefinition.id, color)}
        />
      )}
      {selectedJoint !== undefined && selectedJoint.kind !== "pin" && (
        <JointProperties
          key={`${selectedJoint.id}-${editableScene.revision}`}
          joint={selectedJoint}
          controllerRef={controllerRef}
          commitOnBlur={commitOnBlur}
        />
      )}
      {selectedPoint !== undefined && (
        <PointProperties key={`${selectedPoint.id}-${editableScene.revision}`} objectId={selectedPoint.id} point={selectedPoint} playing={playing} controllerRef={controllerRef} commitOnBlur={commitOnBlur} />
      )}
      {selectedDefinition?.kind === "optic" && (
        <OpticProperties key={`${selectedDefinition.id}-${editableScene.revision}`} element={selectedDefinition.element} targets={editableScene.triggers} controllerRef={controllerRef} commitOnBlur={commitOnBlur} />
      )}
      {selectedDefinition?.kind === "text" && <TextProperties key={selectedDefinition.id} line={selectedDefinition.line} revision={editableScene.revision} controllerRef={controllerRef} commitOnBlur={commitOnBlur} />}
      {selectedDefinition?.kind === "region" && (
        <RegionProperties key={`${selectedDefinition.id}-${editableScene.revision}`} objectId={selectedDefinition.id} region={selectedDefinition.region} controllerRef={controllerRef} commitOnBlur={commitOnBlur} />
      )}
      {selectedDefinition !== undefined && isPlanet(selectedDefinition) && (
        <PlanetProperties key={`${selectedDefinition.id}-${editableScene.revision}`} objectId={selectedDefinition.id} planet={selectedDefinition} controllerRef={controllerRef} commitOnBlur={commitOnBlur} />
      )}
      {selectedDefinition !== undefined && isFixedBall(selectedDefinition) && (
        <HeldBallProperties key={`${selectedDefinition.id}-${editableScene.revision}`} objectId={selectedDefinition.id} ball={selectedDefinition} playing={playing} controllerRef={controllerRef} commitOnBlur={commitOnBlur} />
      )}
      {selectedMoving !== undefined && selectedPoint === undefined && (
        <form
          className="property-editor-inline"
          key={`${selectedMoving.id}-${editableScene.revision}`}
          onBlur={commitOnBlur}
          onSubmit={(event) => {
            event.preventDefault();

            const formElement = event.currentTarget;
            const form = new FormData(formElement);

            const read = (name: string) => fieldText(formElement, name);

            const rejectEdit = (message: string) => {
              setMovingEditError(message);

              formElement.reset();
            };

            const sizeNames = selectedMoving.shape.kind === "box" ? ["edit-width", "edit-height"] : ["edit-radius"];
            const texts = ["edit-mass", ...sizeNames, "edit-speed", "edit-angle", "edit-body-angle", "edit-spin", "edit-restitution"].map(read);

            if (texts.some((text) => text === "")) {
              rejectEdit("Every field is required.");
              return;
            }

            if (texts.some((text) => !Number.isFinite(Number(text)))) {
              rejectEdit("Every value must be a number.");
              return;
            }

            const chargeText = read("edit-charge");

            // Each field saves when it is left, so a changed charge comes alone.
            if (chargeText !== String(selectedMoving.chargeCoulombs ?? 0)) {
              const result = controllerRef.current?.editField(selectedMoving.id, { kind: "charge", chargeCoulombs: Number(chargeText) });

              if (result === undefined || !result.ok) {
                rejectEdit(result === undefined ? LAB_NOT_READY : describeProblem(result.diagnostics, "That change couldn't be made."));
              }
              return;
            }

            const mass = Number(read("edit-mass"));
            const sizes = sizeNames.map((name) => Number(read(name)));
            const speedText = read("edit-speed");
            const angleText = read("edit-angle");
            const speed = Number(speedText);
            const angle = Number(angleText);
            const restitution = Number(read("edit-restitution"));

            if (mass <= 0 || sizes.some((size) => size <= 0) || speed < 0) {
              rejectEdit(
                selectedMoving.shape.kind === "box"
                  ? "Mass, width and height must be more than 0, and speed can't be negative."
                  : "Mass and radius must be more than 0, and speed can't be negative.",
              );
              return;
            }

            if (restitution < 0 || restitution > 1) {
              rejectEdit("Bounciness must be between 0 and 1.");
              return;
            }

            const frictionReading = readFrictionFields(read);

            if (!frictionReading.ok) {
              rejectEdit(frictionReading.message);
              return;
            }

            const controller = controllerRef.current;

            if (controller === null) {
              rejectEdit(LAB_NOT_READY);
              return;
            }

            const common = {
              massKilograms: mass,
              launchSpeedMetersPerSecond: speed,
              launchAngleDegrees: angle,
              restitution,
              sticky: form.get("edit-sticky") === "on",
              bodyAngleDegrees: Number(read("edit-body-angle")),
              spinRadiansPerSecond: Number(read("edit-spin")),
              ...frictionReading.friction,
            };
            // Mid-run, a body is relaunched from where it is, or turned, only when those values were changed.
            const spinChanged = read("edit-spin") !== spinInput;
            const options = { relaunch: speedText !== launchSpeedInput || angleText !== launchAngleInput || spinChanged, turn: read("edit-body-angle") !== bodyAngleInput };
            const [first = 0, second = 0] = sizes;
            // Only balls have a shape field; its options are always valid shapes.
            const shapeText = read("edit-shape");
            const ballShape: BallShape = isBallShape(shapeText) ? shapeText : "solidDisk";
            const editResult = selectedMoving.shape.kind === "box"
              ? controller.updateMovingBoxProperties(selectedMoving.id, { ...common, widthMeters: first, heightMeters: second }, options)
              : controller.updateProjectileProperties(selectedMoving.id, { ...common, radiusMeters: first, ballShape }, options);

            if (!editResult.ok) {
              rejectEdit(
                describeProblem(editResult.diagnostics, "That change couldn't be made."),
              );
              return;
            }

            // Associate the submitted text with the controller's accepted values.
            const acceptedScene = editResult.value.scene;

            for (const body of acceptedScene.bodies) {
              if (body.id === selectedMoving.id && body.kind === "dynamic") {
                setAcceptedLaunchInputs((previousInputs) => {
                  const nextInputs = new Map(previousInputs);

                  nextInputs.set(body.id, {
                    sceneId: acceptedScene.id,
                    velocityX: body.velocity.linearMetersPerSecond.x,
                    velocityY: body.velocity.linearMetersPerSecond.y,
                    speedText,
                    angleText,
                  });

                  return nextInputs;
                });

                break;
              }
            }

            setMovingEditError(null);
          }}
        >
          <fieldset className="property-group" aria-label="Size and mass">
            <NumberField label="Mass" unit="kg" name="edit-mass" defaultValue={selectedMoving.massKilograms} rule="positive" />
            {selectedMoving.shape.kind === "circle" && (
              <>
                <NumberField label="Radius" quantity="size" name="edit-radius" defaultValue={selectedMoving.shape.radiusMeters} rule="positive" />
                <label>
                  <span>Shape</span>
                  <Select
                    name="edit-shape"
                    defaultValue={ballShapeOf(selectedMoving.momentOfInertiaKilogramMetersSquared, selectedMoving.massKilograms, selectedMoving.shape.radiusMeters)}
                    options={BALL_SHAPE_OPTIONS}
                    onChange={(_shape, form) => form?.requestSubmit()}
                  />
                </label>
              </>
            )}
            <NumberField label="Charge" quantity="charge" name="edit-charge" defaultValue={selectedMoving.chargeCoulombs ?? 0} />
          </fieldset>
          {selectedMoving.shape.kind === "box" && (
            <fieldset className="property-group" aria-label="Size">
              <NumberField label="Width" quantity="size" name="edit-width" defaultValue={selectedMoving.shape.widthMeters} rule="positive" />
              <NumberField label="Height" quantity="size" name="edit-height" defaultValue={selectedMoving.shape.heightMeters} rule="positive" />
            </fieldset>
          )}
          <fieldset className="property-group" aria-label="Launch and rotation" disabled={playing}>
            <NumberField label="Launch speed" unit="m/s" name="edit-speed" defaultValue={launchSpeedInput} rule="nonnegative" />
            <NumberField label="Launch direction" unit="°" name="edit-angle" defaultValue={launchAngleInput} />
            <NumberField label="Angle" unit="°" name="edit-body-angle" defaultValue={bodyAngleInput} />
            <NumberField label="Spin" unit="rad/s" name="edit-spin" defaultValue={spinInput} />
          </fieldset>
          <fieldset className="property-group" aria-label="Surface">
            <NumberField label="Static friction" name="edit-friction-static" defaultValue={selectedMoving.material.staticFrictionCoefficient ?? 0} rule="nonnegative" step={0.1} />
            <NumberField label="Sliding friction" name="edit-friction-kinetic" defaultValue={selectedMoving.material.kineticFrictionCoefficient ?? 0} rule="nonnegative" step={0.1} />
            <NumberField label="Bounciness" name="edit-restitution" defaultValue={selectedMoving.material.restitution} rule="unitInterval" />
            <Tooltip text="Joins whatever it hits.">
              {(tip) => (
                <label className="property-check" {...tip.anchor}>
                  <input type="checkbox" name="edit-sticky" aria-describedby={tip.describedBy} defaultChecked={selectedMoving.material.sticky === true} onChange={(event) => event.currentTarget.form?.requestSubmit()} />
                  <strong>Sticky</strong>
                </label>
              )}
            </Tooltip>
          </fieldset>

          {movingEditError !== null && (
            <p role="alert">{movingEditError}</p>
          )}

        </form>
      )
      }
      {selectedMoving?.shape.kind === "circle" && selectedPoint === undefined && (selectedMoving.chargeCoulombs ?? 0) !== 0 && (
        <HeldToggle objectId={selectedMoving.id} held={false} playing={playing} controllerRef={controllerRef} />
      )}
      {(selectedDefinition?.kind === "dynamic" || selectedDefinition?.kind === "static") && selectedDefinition.shape.kind !== "track" && selectedPoint === undefined && !isPlanet(selectedDefinition) && !isPulley(editableScene, selectedDefinition) && (
        <MirrorToggle key={`mirror-${selectedDefinition.id}`} bodyId={selectedDefinition.id} mirrored={"mirrored" in selectedDefinition && selectedDefinition.mirrored === true} controllerRef={controllerRef} />
      )}
      {selectedMoving !== undefined && selectedPoint === undefined && (
        <DriveProperties
          key={`drive-${selectedMoving.id}-${editableScene.revision}`}
          bodyId={selectedMoving.id}
          drive={editableScene.sinusoidalForces?.find((force) => force.bodyId === selectedMoving.id)}
          controllerRef={controllerRef}
          nowSeconds={displayedSnapshot.simulationTimeSeconds}
          commitOnBlur={commitOnBlur}
        />
      )}
      {joinedGroup !== undefined && (
        <section className="joined-group" aria-label="Joined group">
          <h3>Joined group</h3>
          <ul>
            {joinedGroup.bodyIds.map((bodyId) => (
              <li key={bodyId}>
                <button type="button" aria-pressed={bodyId === selectedEntityId} onClick={() => labStore.getState().selectEntity(bodyId)}>
                  {objectName(bodyId)}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {
        selectedStaticBody?.shape.kind === "box" && (
          <form
            className="property-editor-inline"
            key={`${selectedStaticBody.id}-${editableScene.revision}`}
            onBlur={commitOnBlur}
            onSubmit={(event) => {
              event.preventDefault();

              const formElement = event.currentTarget;

              const read = (name: string) => fieldText(formElement, name);

              const rejectEdit = (message: string) => {
                setStaticBodyEditError(message);
                formElement.reset();
              };

              const widthText = read("edit-static-width");
              const heightText = read("edit-static-height");
              const angleText = read("edit-static-angle");
              const restitutionText = read("edit-static-restitution");

              if (
                widthText === "" ||
                heightText === "" ||
                angleText === "" ||
                restitutionText === ""
              ) {
                rejectEdit("Every field is required.");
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
                rejectEdit("Every value must be a number.");
                return;
              }

              if (width <= 0 || height <= 0) {
                rejectEdit("Width and height must be more than 0.");
                return;
              }

              if (restitution < 0 || restitution > 1) {
                rejectEdit("Bounciness must be between 0 and 1.");
                return;
              }

              const frictionReading = readFrictionFields(read);

              if (!frictionReading.ok) {
                rejectEdit(frictionReading.message);
                return;
              }

              const controller = controllerRef.current;

              if (controller === null) {
                rejectEdit(LAB_NOT_READY);
                return;
              }

              const editResult = controller.updateStaticBodyProperties(
                selectedStaticBody.id,
                {
                  widthMeters: width,
                  heightMeters: height,
                  angleDegrees: angle,
                  restitution,
                  ...frictionReading.friction,
                },
              );

              if (!editResult.ok) {
                rejectEdit(
                  describeProblem(editResult.diagnostics, "That change couldn't be made."),
                );
                return;
              }

              setStaticBodyEditError(null);
            }}
          >
            <fieldset className="property-group" aria-label="Shape">
              <NumberField label="Width" quantity="size" name="edit-static-width" defaultValue={selectedStaticBody.shape.widthMeters} rule="positive" />
              <NumberField label="Height" quantity="size" name="edit-static-height" defaultValue={selectedStaticBody.shape.heightMeters} rule="positive" />
              <NumberField label="Angle" unit="°" name="edit-static-angle" defaultValue={formatDerivedInput(selectedStaticAngleDegrees)} disabled={playing} />
              <NumberField label="Bounciness" name="edit-static-restitution" defaultValue={selectedStaticBody.material.restitution} rule="unitInterval" />
            </fieldset>
            <fieldset className="property-group" aria-label="Surface">
              <NumberField label="Static friction" name="edit-friction-static" defaultValue={selectedStaticBody.material.staticFrictionCoefficient ?? 0} rule="nonnegative" step={0.1} />
              <NumberField label="Sliding friction" name="edit-friction-kinetic" defaultValue={selectedStaticBody.material.kineticFrictionCoefficient ?? 0} rule="nonnegative" step={0.1} />
            </fieldset>

            {staticBodyEditError !== null && (
              <p role="alert">{staticBodyEditError}</p>
            )}

          </form>
        )
      }
      {
        selectedStaticBody !== undefined && selectedTrackGeometry !== undefined && selectedTrackPoint !== null && selectedTrackPoint > 0 && selectedTrackPoint < selectedTrackGeometry.points.length - 1 && (
          <form
            className="property-editor-inline"
            key={`${selectedStaticBody.id}-${selectedTrackPoint}-${editableScene.revision}`}
            onBlur={commitOnBlur}
            onSubmit={(event) => {
              event.preventDefault();

              const formElement = event.currentTarget;
              const radius = Number(fieldText(formElement, "edit-corner-radius"));
              const controller = controllerRef.current;

              if (!Number.isFinite(radius) || controller === null) {
                setStaticBodyEditError("The curve radius must be a number.");
                formElement.reset();
                return;
              }

              const editResult = controller.reshapeTrack(selectedStaticBody.id, { kind: "radius", index: selectedTrackPoint, radiusMeters: radius });

              if (!editResult.ok) {
                setStaticBodyEditError("That curve doesn't fit between its neighbours.");
                formElement.reset();
                return;
              }

              setStaticBodyEditError(null);
            }}
          >
            <fieldset className="property-group" aria-label="Corner">
              <NumberField label="Curve radius" quantity="size" name="edit-corner-radius" defaultValue={Number((selectedTrackGeometry.radii[selectedTrackPoint - 1] ?? 0).toFixed(3))} rule="positive" />
            </fieldset>
          </form>
        )
      }
      {
        selectedStaticBody !== undefined && selectedTrackGeometry !== undefined && (
          <form
            className="property-editor-inline"
            key={`${selectedStaticBody.id}-${editableScene.revision}`}
            onBlur={commitOnBlur}
            onSubmit={(event) => {
              event.preventDefault();

              const formElement = event.currentTarget;
              const read = (name: string) => fieldText(formElement, name);
              const rejectEdit = (message: string) => {
                setStaticBodyEditError(message);
                formElement.reset();
              };
              const restitutionText = read("edit-static-restitution");
              const angleText = read("edit-static-angle");

              if (restitutionText === "" || angleText === "") {
                rejectEdit("Every field is required.");
                return;
              }

              const restitution = Number(restitutionText);
              const angle = Number(angleText);

              if (!Number.isFinite(restitution) || !Number.isFinite(angle)) {
                rejectEdit("Every value must be a number.");
                return;
              }

              if (restitution < 0 || restitution > 1) {
                rejectEdit("Bounciness must be between 0 and 1.");
                return;
              }

              const frictionReading = readFrictionFields(read);

              if (!frictionReading.ok) {
                rejectEdit(frictionReading.message);
                return;
              }

              const controller = controllerRef.current;

              if (controller === null) {
                rejectEdit(LAB_NOT_READY);
                return;
              }

              const editResult = controller.updateTrackProperties(selectedStaticBody.id, { angleDegrees: angle, restitution, ...frictionReading.friction });

              if (!editResult.ok) {
                rejectEdit(describeProblem(editResult.diagnostics, "That change couldn't be made."));
                return;
              }

              setStaticBodyEditError(null);
            }}
          >
            <fieldset className="property-group" aria-label="Shape">
              <NumberField label="Angle" unit="°" name="edit-static-angle" defaultValue={formatDerivedInput(selectedStaticAngleDegrees)} disabled={playing} />
              <NumberField label="Bounciness" name="edit-static-restitution" defaultValue={selectedStaticBody.material.restitution} rule="unitInterval" />
            </fieldset>
            <fieldset className="property-group" aria-label="Surface">
              <NumberField label="Static friction" name="edit-friction-static" defaultValue={selectedStaticBody.material.staticFrictionCoefficient ?? 0} rule="nonnegative" step={0.1} />
              <NumberField label="Sliding friction" name="edit-friction-kinetic" defaultValue={selectedStaticBody.material.kineticFrictionCoefficient ?? 0} rule="nonnegative" step={0.1} />
            </fieldset>

            {staticBodyEditError !== null && (
              <p role="alert">{staticBodyEditError}</p>
            )}
          </form>
        )
      }
      {
        selectedTarget !== undefined && (
          <form
            className="property-editor-inline"
            key={`${selectedTarget.id}-${editableScene.revision}`}
            onBlur={commitOnBlur}
            onSubmit={(event) => {
              event.preventDefault();

              const formElement = event.currentTarget;
              const radiusText = fieldText(formElement, "edit-target-radius");

              const rejectEdit = (message: string) => {
                setTargetEditError(message);

                formElement.reset();
              };

              if (radiusText === "") {
                rejectEdit("Radius is required.");
                return;
              }

              const radius = Number(radiusText);

              if (!Number.isFinite(radius)) {
                rejectEdit("Radius must be a number.");
                return;
              }

              if (radius <= 0) {
                rejectEdit("Radius must be more than 0.");
                return;
              }

              const controller = controllerRef.current;

              if (controller === null) {
                rejectEdit(LAB_NOT_READY);
                return;
              }

              const editResult = controller.updateTargetProperties(
                selectedTarget.id,
                {
                  radiusMeters: radius,
                },
              );

              if (!editResult.ok) {
                rejectEdit(
                  describeProblem(editResult.diagnostics, "That change couldn't be made."),
                );
                return;
              }

              setTargetEditError(null);
            }}
          >
            <fieldset className="property-group" aria-label="Size">
              <NumberField label="Radius" quantity="size" name="edit-target-radius" defaultValue={selectedTarget.shape.radiusMeters} rule="positive" />
            </fieldset>

            {targetEditError !== null && <p role="alert">{targetEditError}</p>}

          </form>
        )
      }
    </section>
  );
}
