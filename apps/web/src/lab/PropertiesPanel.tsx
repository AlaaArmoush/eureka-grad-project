// Owns property-form errors and types the existing controller reference.
import { Fragment, useRef, useState, type CSSProperties, type FocusEvent, type RefObject } from "react";
// Supplies the scene records.
import type { DynamicBody, RodJoint, SceneDefinition, SpringJoint } from "@eureka/contracts";
// Supplies the accepted property-edit operations.
import type { LabController } from "./controller.js";
import { DriveProperties } from "./DriveProperties.js";
import { ChargeProperties, HeldBallProperties, PlanetProperties, PointProperties, RegionProperties } from "./FieldProperties.js";
import { isFixedBall, isFixedSource, isPlanet, isPoint, sceneObjects } from "./field-objects.js";
import { JointProperties } from "./JointProperties.js";
import { fieldText, measureText, positionText, positionUnit, powerText } from "./length-units.js";
import { NumberField } from "./NumberField.js";
import { Tooltip } from "./Tooltip.js";
import { BALL_SHAPE_OPTIONS, ballShapeOf, isBallShape, isPulley, type BallShape, type FrictionProperties } from "./authoring.js";
import { Select } from "./Select.js";
import { ColorField } from "./ColorField.js";
import { originalColor } from "./materials.js";
import { momentOfInertia } from "./collision-readings.js";
import { freeBodyFor } from "./free-body.js";
import { ownScene } from "./sizes.js";
import { useStore, type StoreApi } from "zustand";
import { labStore, type LabReadouts } from "./store.js";
import { trackPoints } from "./tracks.js";
// Supplies learner-facing wording for rejected edits.
import { describeProblem, LAB_NOT_READY, objectName } from "./lab-messages.js";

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

// One value per rope side, rod, spring or push.
function newtonsText(values: readonly number[], hasFields: boolean): string {
  return `${values.length === 0 ? measureText(0, 2, hasFields) : values.map((value) => measureText(!hasFields && Math.abs(value) < 0.005 ? 0 : value, 2, hasFields).replace("-", "−")).join(" / ")} N`;
}

// Four digits, as a power of ten where the plain number would be written 1.2e-7.
function inertiaText(value: number): string {
  const text = String(Number(value.toPrecision(4)));
  return text.includes("e") ? powerText(value, 4) : text;
}

// The selected body's forces, for a ball or box and for a particle or satellite. What acts on it in this scene has a row from the start, also while it is zero.
function Forces({ scene, body, freeBody, hasFields }: { readonly scene: SceneDefinition; readonly body: DynamicBody; readonly freeBody: ReturnType<typeof freeBodyFor>; readonly hasFields: boolean }) {
  const regions = scene.regions ?? [];
  const charged = (body.chargeCoulombs ?? 0) !== 0;
  const fields = [
    { kind: "electric", label: "Electric force Fe", acts: charged && (regions.some((region) => region.electricFieldNewtonsPerCoulomb !== undefined) || scene.bodies.some((other) => other.id !== body.id && (other.chargeCoulombs ?? 0) !== 0)) },
    { kind: "magnetic", label: "Magnetic force Fb", acts: charged && regions.some((region) => region.magneticFieldTeslas !== undefined) },
    { kind: "planet", label: "Gravity Fg", acts: scene.bodies.some(isPlanet) },
  ].filter(({ acts }) => acts);
  // A point is not tied, rubbed or turned.
  const point = isPoint(body);

  if (point && fields.length === 0) {
    return null;
  }

  return (
    <fieldset className="property-group">
      <legend>Forces</legend>
      {fields.map(({ kind, label }) => {
        const force = freeBody.forces.find((candidate) => candidate.kind === kind)?.forceNewtons;
        return <div key={kind} className="property-readout"><span>{label}</span><output>{force === undefined ? "—" : newtonsText([Math.hypot(force.x, force.y)], hasFields)}</output></div>;
      })}
      {!point && <div className="property-readout">
        <span>Tension T</span>
        <output>{freeBody.tensionsNewtons === undefined ? "—" : newtonsText(freeBody.tensionsNewtons, hasFields)}</output>
      </div>}
      {freeBody.springsNewtons.length > 0 && <div className="property-readout">
        <span>Spring force Fs</span>
        <output>{newtonsText(freeBody.springsNewtons, hasFields)}</output>
      </div>}
      {freeBody.drivesNewtons.length > 0 && <div className="property-readout">
        <span>Drive F</span>
        <output>{newtonsText(freeBody.drivesNewtons, hasFields)}</output>
      </div>}
      {!point && <div className="property-readout">
        <span>Friction f</span>
        <output>{freeBody.frictionNewtons === undefined ? "—" : `${measureText(freeBody.frictionNewtons, 2, hasFields)} N`}</output>
      </div>}
      {!point && <div className="property-readout">
        <span>Angular accel. α</span>
        <output>{freeBody.angularAccelerationRadiansPerSecondSquared === undefined ? "—" : `${measureText(Math.abs(freeBody.angularAccelerationRadiansPerSecondSquared) < 0.005 ? 0 : freeBody.angularAccelerationRadiansPerSecondSquared, 2, hasFields)} rad/s²`}</output>
      </div>}
    </fieldset>
  );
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
  // A paused edit shows where the object was put, not where the last tick left it.
  const selectedPose = selectedDefinition === undefined
    ? undefined
    : queuedForTick !== null ? selectedDefinition.pose : selectedBody?.pose ?? selectedDefinition.pose;

  const selectedJoint = editableScene.joints?.find((joint): joint is SpringJoint | RodJoint => joint.id === selectedEntityId && (joint.kind === "spring" || joint.kind === "rod"));
  const shownBodies = queuedForTick !== null ? editableScene.bodies : displayedSnapshot.bodies;
  const jointEnds = selectedJoint === undefined ? [] : [selectedJoint.bodyAId, selectedJoint.bodyBId].map((id) => shownBodies.find((body) => body.id === id)?.pose.positionMeters);

  const selectedMoving = selectedDefinition?.kind === "dynamic" ? selectedDefinition : undefined;
  const selectedPoint = selectedDefinition !== undefined && isPoint(selectedDefinition) ? selectedDefinition : undefined;
  // Fields change with these, so they can be moved while the run plays.
  const movesLive = selectedDefinition !== undefined && isFixedSource(selectedDefinition);
  // A queued paused edit makes the last tick describe the old scene, so its forces are not shown then.
  const sizeOf = useStore(labStore, (state) => state.sizeOf);
  const forcesScene = selectedMoving === undefined ? editableScene : ownScene(editableScene, sizeOf, selectedMoving.id);
  const freeBody = selectedMoving === undefined ? undefined : freeBodyFor(forcesScene, displayedSnapshot, selectedMoving, queuedForTick === null);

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
      : (selectedStaticBody.pose.angleRadians * 180) / Math.PI;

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

  let launchSpeedInput = formatDerivedInput(selectedMovingSpeed);
  let launchAngleInput = formatDerivedInput(selectedMovingAngleDegrees);

  // Reuse the text only while it still describes this scene's accepted velocity.
  if (selectedMoving !== undefined) {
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

    if (!(input instanceof HTMLInputElement) || selectedDefinition === undefined || selectedPose === undefined) {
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
      entityId: selectedDefinition.id,
      positionMeters: { ...selectedPose.positionMeters, [axis]: value },
    }]);

    if (!result.ok) {
      form.reset();
      setPositionEditError(describeProblem(result.diagnostics, "That position couldn't be used."));
      return;
    }

    setPositionEditError(null);
  }

  const chargeForm = selectedDefinition !== undefined && selectedPoint === undefined && (selectedMoving !== undefined || isFixedBall(selectedDefinition)) && selectedDefinition.kind !== "target" && selectedDefinition.kind !== "region" && (
    <ChargeProperties
      key={`charge-${selectedDefinition.id}-${editableScene.revision}`}
      objectId={selectedDefinition.id}
      chargeCoulombs={selectedDefinition.chargeCoulombs ?? 0}
      held={selectedDefinition.shape.kind === "circle" ? selectedDefinition.kind === "static" : undefined}
      playing={props.playing === true}
      controllerRef={controllerRef}
      commitOnBlur={commitOnBlur}
    />
  );

  return (
    <section
      ref={panelRef}
      className={grid.hasFields ? "properties has-fields" : "properties"}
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
      {selectedJoint !== undefined && (
        <JointProperties
          key={`${selectedJoint.id}-${editableScene.revision}`}
          joint={selectedJoint}
          controllerRef={controllerRef}
          started={displayedSnapshot.tick > 0}
          lengthNowMeters={jointEnds.length === 2 && jointEnds[0] !== undefined && jointEnds[1] !== undefined ? Math.hypot(jointEnds[1].x - jointEnds[0].x, jointEnds[1].y - jointEnds[0].y) : undefined}
          commitOnBlur={commitOnBlur}
        />
      )}
      {selectedDefinition === undefined && selectedJoint === undefined && (
        <p className="property-empty">
          <strong>{selectedEntityId === null ? "No object selected" : "Object no longer exists"}</strong>
          {selectedEntityId === null ? "Select an object on the page or open the scene outline." : "This object is absent from the scene. Select another object."}
        </p>
      )}
      {selectedPose !== undefined && selectedDefinition !== undefined && <h3 className="property-group-title">Position</h3>}
      {selectedPose !== undefined && selectedDefinition !== undefined && (
        <dl className="property-position">
          {(["x", "y"] as const).map((axis) => (
            <Fragment key={`${selectedDefinition.id}-${axis}`}>
              <dt>{axis.toUpperCase()}</dt>
              <dd>
                {props.playing && !movesLive ? (
                  // The same box as the editable field, disabled, so a run neither moves the rows nor remounts them each tick.
                  <div className="coordinate-editor">
                    <label className="number-field-inline">
                      <span className="visually-hidden">{axis.toUpperCase()} position ({positionUnit(selectedPose.positionMeters[axis], axis, grid).symbol})</span>
                      <span className="number-field-box has-unit" style={{ "--unit-chars": positionUnit(selectedPose.positionMeters[axis], axis, grid).symbol.length } as CSSProperties}>
                        <input type="text" disabled value={positionText(selectedPose.positionMeters[axis], axis, grid)} />
                        <span className="number-field-unit" aria-hidden="true">{positionUnit(selectedPose.positionMeters[axis], axis, grid).symbol}</span>
                      </span>
                    </label>
                  </div>
                ) : (
                  <form
                    className="coordinate-editor"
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
                    {/* The input only reads defaultValue when created, so a new tick or a paused move re-creates it. */}
                    <NumberField key={`${movesLive ? "" : displayedSnapshot.tick}:${selectedPose.positionMeters[axis]}`} label={`${axis.toUpperCase()} position`} name={`edit-position-${axis}`} defaultValue={selectedPose.positionMeters[axis]} quantity={axis} compact />
                  </form>
                )}
              </dd>
            </Fragment>
          ))}
        </dl>
      )}
      {positionEditError !== null && <p className="coordinate-error" role="alert">{positionEditError}</p>}
      {selectedDefinition !== undefined && selectedDefinition.kind !== "target" && selectedDefinition.kind !== "region" && !isPulley(editableScene, selectedDefinition) && (
        <ColorField
          key={selectedDefinition.id}
          color={selectedDefinition.color}
          original={originalColor(selectedDefinition, editableScene.bodies, labStore.getState().ballColours)}
          onChange={(color) => controllerRef.current?.setBodyColor(selectedDefinition.id, color)}
        />
      )}
      {/* In a scene with fields the charge comes first. */}
      {grid.hasFields && chargeForm}
      {selectedPoint !== undefined && (
        <PointProperties key={`${selectedPoint.id}-${editableScene.revision}`} objectId={selectedPoint.id} point={selectedPoint} playing={props.playing === true} controllerRef={controllerRef} commitOnBlur={commitOnBlur} />
      )}
      {selectedDefinition?.kind === "region" && (
        <RegionProperties key={`${selectedDefinition.id}-${editableScene.revision}`} objectId={selectedDefinition.id} region={selectedDefinition.region} controllerRef={controllerRef} commitOnBlur={commitOnBlur} />
      )}
      {selectedDefinition !== undefined && isPlanet(selectedDefinition) && (
        <PlanetProperties key={`${selectedDefinition.id}-${editableScene.revision}`} objectId={selectedDefinition.id} planet={selectedDefinition} controllerRef={controllerRef} commitOnBlur={commitOnBlur} />
      )}
      {selectedDefinition !== undefined && isFixedBall(selectedDefinition) && (
        <HeldBallProperties key={`${selectedDefinition.id}-${editableScene.revision}`} objectId={selectedDefinition.id} radiusMeters={selectedDefinition.shape.radiusMeters} controllerRef={controllerRef} commitOnBlur={commitOnBlur} />
      )}
      {selectedPoint !== undefined && freeBody !== undefined && <div className="property-editor-inline"><Forces scene={forcesScene} body={selectedPoint} freeBody={freeBody} hasFields={grid.hasFields} /></div>}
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
            // Mid-run, a body is relaunched from where it is only when its launch values or spin were changed.
            const spinChanged = common.spinRadiansPerSecond !== selectedMoving.velocity.angularRadiansPerSecond;
            const options = { relaunch: speedText !== launchSpeedInput || angleText !== launchAngleInput || spinChanged };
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
          <fieldset className="property-group" disabled={props.playing === true}>
            <legend>Size and mass</legend>
            <NumberField label="Mass" unit="kg" name="edit-mass" defaultValue={selectedMoving.massKilograms} rule="positive" />
            {selectedMoving.shape.kind === "box" ? (
              <>
                <NumberField label="Width" quantity="size" name="edit-width" defaultValue={selectedMoving.shape.widthMeters} rule="positive" />
                <NumberField label="Height" quantity="size" name="edit-height" defaultValue={selectedMoving.shape.heightMeters} rule="positive" />
              </>
            ) : (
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
            <div className="property-readout">
              <span>Inertia I</span>
              <output>{grid.hasFields ? measureText(momentOfInertia(selectedMoving), 4, true) : inertiaText(momentOfInertia(selectedMoving))} kg·m²</output>
            </div>
          </fieldset>
          <fieldset className="property-group" disabled={props.playing === true}>
            <legend>Launch</legend>
            <NumberField label="Speed" unit="m/s" name="edit-speed" defaultValue={launchSpeedInput} rule="nonnegative" />
            <NumberField label="Direction" unit="°" name="edit-angle" defaultValue={launchAngleInput} />
          </fieldset>
          <fieldset className="property-group" disabled={props.playing === true}>
            <legend>Rotation</legend>
            <NumberField label="Angle" unit="°" name="edit-body-angle" defaultValue={formatDerivedInput((selectedMoving.pose.angleRadians * 180) / Math.PI)} />
            <NumberField label="Spin ω" unit="rad/s" name="edit-spin" defaultValue={selectedMoving.velocity.angularRadiansPerSecond} />
          </fieldset>
          {freeBody !== undefined && <Forces scene={forcesScene} body={selectedMoving} freeBody={freeBody} hasFields={grid.hasFields} />}
          <fieldset className="property-group" disabled={props.playing === true}>
            <legend>Surface</legend>
            <NumberField label="Bounciness e (0–1)" name="edit-restitution" defaultValue={selectedMoving.material.restitution} rule="unitInterval" />
            <NumberField label="Static friction μs" name="edit-friction-static" defaultValue={selectedMoving.material.staticFrictionCoefficient ?? 0} rule="nonnegative" step={0.1} />
            <NumberField label="Sliding friction μk" name="edit-friction-kinetic" defaultValue={selectedMoving.material.kineticFrictionCoefficient ?? 0} rule="nonnegative" step={0.1} />
            <Tooltip text="Joins whatever it hits.">
              {(tip) => (
                <label className="property-check" {...tip.anchor}>
                  <input type="checkbox" name="edit-sticky" aria-describedby={tip.describedBy} defaultChecked={selectedMoving.material.sticky === true} onChange={(event) => event.currentTarget.form?.requestSubmit()} />
                  <span className="property-check-inline"><strong>Sticky</strong></span>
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
      {!grid.hasFields && chargeForm}
      {selectedMoving !== undefined && selectedPoint === undefined && (
        <DriveProperties
          key={`drive-${selectedMoving.id}-${editableScene.revision}`}
          bodyId={selectedMoving.id}
          drive={editableScene.sinusoidalForces?.find((force) => force.bodyId === selectedMoving.id)}
          controllerRef={controllerRef}
          started={displayedSnapshot.tick > 0}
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
            <fieldset className="property-group" disabled={props.playing === true}>
              <legend>Shape</legend>
              <NumberField label="Width" quantity="size" name="edit-static-width" defaultValue={selectedStaticBody.shape.widthMeters} rule="positive" />
              <NumberField label="Height" quantity="size" name="edit-static-height" defaultValue={selectedStaticBody.shape.heightMeters} rule="positive" />
              <NumberField label="Angle" unit="°" name="edit-static-angle" defaultValue={formatDerivedInput(selectedStaticAngleDegrees)} />
            </fieldset>
            <fieldset className="property-group" disabled={props.playing === true}>
              <legend>Surface</legend>
              <NumberField label="Bounciness e (0–1)" name="edit-static-restitution" defaultValue={selectedStaticBody.material.restitution} rule="unitInterval" />
              <NumberField label="Static friction μs" name="edit-friction-static" defaultValue={selectedStaticBody.material.staticFrictionCoefficient ?? 0} rule="nonnegative" step={0.1} />
              <NumberField label="Sliding friction μk" name="edit-friction-kinetic" defaultValue={selectedStaticBody.material.kineticFrictionCoefficient ?? 0} rule="nonnegative" step={0.1} />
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
            <fieldset className="property-group" disabled={props.playing === true}>
              <legend>Corner</legend>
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

              if (restitutionText === "") {
                rejectEdit("Every field is required.");
                return;
              }

              const restitution = Number(restitutionText);

              if (!Number.isFinite(restitution)) {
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

              const editResult = controller.updateTrackProperties(selectedStaticBody.id, { restitution, ...frictionReading.friction });

              if (!editResult.ok) {
                rejectEdit(describeProblem(editResult.diagnostics, "That change couldn't be made."));
                return;
              }

              setStaticBodyEditError(null);
            }}
          >
            <fieldset className="property-group" disabled={props.playing === true}>
              <legend>Surface</legend>
              <NumberField label="Bounciness e (0–1)" name="edit-static-restitution" defaultValue={selectedStaticBody.material.restitution} rule="unitInterval" />
              <NumberField label="Static friction μs" name="edit-friction-static" defaultValue={selectedStaticBody.material.staticFrictionCoefficient ?? 0} rule="nonnegative" step={0.1} />
              <NumberField label="Sliding friction μk" name="edit-friction-kinetic" defaultValue={selectedStaticBody.material.kineticFrictionCoefficient ?? 0} rule="nonnegative" step={0.1} />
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
            <fieldset className="property-group" disabled={props.playing === true}>
              <legend>Size</legend>
              <NumberField label="Radius" quantity="size" name="edit-target-radius" defaultValue={selectedTarget.shape.radiusMeters} rule="positive" />
            </fieldset>

            {targetEditError !== null && <p role="alert">{targetEditError}</p>}

          </form>
        )
      }
    </section>
  );
}
