// The Inspector's forms for charges, particles, satellites, planets, held balls and field regions. Each saves when a field is left,
// like the other property forms. What makes a field can be changed while the run plays; a point's launch waits for a pause.
import { useState, type FocusEvent, type ReactNode, type RefObject } from "react";
import type { DynamicCircleBody, FieldRegion, StaticCircleBody, Vector2 } from "@eureka/contracts";
import { useStore } from "zustand";
import type { LabController } from "./controller.js";
import { particleOf, SIZELESS_RADIUS_METERS, surfaceGravity, type FieldEdit } from "./field-objects.js";
import { chargeMeasure, fieldText, measureText, powerText, sizeText, withoutNoise } from "./length-units.js";
import { describeProblem, LAB_NOT_READY } from "./lab-messages.js";
import { NumberField } from "./NumberField.js";
import { Select } from "./Select.js";
import { labStore } from "./store.js";

interface FormProps {
  readonly objectId: string;
  readonly controllerRef: RefObject<LabController | null>;
  commitOnBlur(event: FocusEvent<HTMLFormElement>): void;
}

function toPolar({ x, y }: Vector2): { readonly size: number; readonly degrees: number } {
  const size = withoutNoise(Math.hypot(x, y));
  return { size, degrees: size === 0 ? 0 : withoutNoise(Math.atan2(y, x) * 180 / Math.PI) };
}

// Straight up is exactly up, without a trace sideways.
function fromPolar(size: number, degrees: number): Vector2 {
  const radians = degrees * Math.PI / 180;
  const along = (share: number) => Math.abs(share) < 1e-15 ? 0 : size * share;
  return { x: along(Math.cos(radians)), y: along(Math.sin(radians)) };
}

// The caller keys each form by object and scene revision, so an accepted edit starts it fresh.
function FieldForm({ objectId, controllerRef, commitOnBlur, readEdit, children }: FormProps & {
  // The edit the form asks for, from its fields in SI, or why it can't be made.
  readEdit(read: (name: string) => number, form: HTMLFormElement): { readonly edit: FieldEdit; readonly relaunch?: boolean } | string;
  readonly children: ReactNode;
}) {
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      className="property-editor-inline"
      onBlur={commitOnBlur}
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const asked = readEdit((name) => Number(fieldText(form, name)), form);

        if (typeof asked === "string") {
          form.reset();
          setError(asked);
          return;
        }

        const result = controllerRef.current?.editField(objectId, asked.edit, { relaunch: asked.relaunch === true });

        if (result === undefined || !result.ok) {
          form.reset();
          setError(result === undefined ? LAB_NOT_READY : describeProblem(result.diagnostics, "That change couldn't be made."));
          return;
        }

        setError(null);
      }}
    >
      {children}
      {error !== null && <p role="alert">{error}</p>}
    </form>
  );
}

// Charge on a ball or box, and for a charged ball whether it is held in place.
export function ChargeProperties({ chargeCoulombs, held, playing, ...props }: FormProps & {
  readonly chargeCoulombs: number;
  // Undefined for a box, which is never held.
  readonly held: boolean | undefined;
  readonly playing: boolean;
}) {
  const [error, setError] = useState<string | null>(null);

  function setHeld(next: boolean): void {
    const result = props.controllerRef.current?.editField(props.objectId, { kind: "held", held: next });
    setError(result === undefined ? LAB_NOT_READY : result.ok ? null : describeProblem(result.diagnostics, "That change couldn't be made."));
  }

  return (
    <FieldForm {...props} readEdit={(read) => ({ edit: { kind: "charge", chargeCoulombs: read("edit-charge") } })}>
      <fieldset className="property-group">
        <legend>Charge</legend>
        <NumberField label="Charge q" quantity="charge" name="edit-charge" defaultValue={chargeCoulombs} />
        {held !== undefined && (held || chargeCoulombs !== 0) && (
          <label className="property-check">
            <input type="checkbox" checked={held} disabled={playing} onChange={(event) => setHeld(event.currentTarget.checked)} />
            <span className="property-check-inline"><strong>Held in place</strong></span>
          </label>
        )}
      </fieldset>
      {error !== null && <p role="alert">{error}</p>}
    </FieldForm>
  );
}

export function HeldBallProperties({ radiusMeters, ...props }: FormProps & { readonly radiusMeters: number }) {
  return (
    <FieldForm {...props} readEdit={(read) => ({ edit: { kind: "fixedBall", radiusMeters: read("edit-radius") } })}>
      <fieldset className="property-group">
        <legend>Size</legend>
        <NumberField label="Radius" quantity="size" name="edit-radius" defaultValue={radiusMeters} rule="positive" />
      </fieldset>
    </FieldForm>
  );
}

export function PlanetProperties({ planet, ...props }: FormProps & { readonly planet: StaticCircleBody }) {
  return (
    <FieldForm {...props} readEdit={(read, form) => ({ edit: { kind: "planet", massKilograms: read("edit-mass"), radiusMeters: read("edit-radius"), sticky: new FormData(form).get("edit-sticky") === "on" } })}>
      <fieldset className="property-group">
        <legend>Size and mass</legend>
        <NumberField label="Mass M" unit="kg" name="edit-mass" defaultValue={planet.attractingMassKilograms ?? 0} rule="nonnegative" />
        <NumberField label="Radius" quantity="size" name="edit-radius" defaultValue={planet.shape.radiusMeters} rule="positive" />
        <div className="property-readout"><span>Surface gravity g</span><output>{measureText(Number(surfaceGravity(planet).toPrecision(3)), 2, true)} m/s²</output></div>
      </fieldset>
      <fieldset className="property-group">
        <legend>Surface</legend>
        <label className="property-check">
          <input type="checkbox" name="edit-sticky" defaultChecked={planet.material.sticky === true} onChange={(event) => event.currentTarget.form?.requestSubmit()} />
          <span className="property-check-inline"><strong>Sticky</strong></span>
        </label>
      </fieldset>
    </FieldForm>
  );
}

// A particle or satellite. An electron, proton or alpha particle keeps its real values; an ion's charge and mass can change.
export function PointProperties({ point, playing, ...props }: FormProps & { readonly point: DynamicCircleBody; readonly playing: boolean }) {
  const grid = useStore(labStore, (state) => state.grid);
  const particle = particleOf(point);
  const real = particle !== undefined && particle !== "ion";
  const velocity = point.velocity.linearMetersPerSecond;
  const { size: speed, degrees: direction } = toPolar(velocity);

  return (
    <>
      {particle === "ion" && (
        <FieldForm {...props} readEdit={(read) => ({ edit: { kind: "charge", chargeCoulombs: read("edit-charge") } })}>
          <fieldset className="property-group">
            <legend>Charge</legend>
            <NumberField label="Charge q" quantity="particleCharge" name="edit-charge" defaultValue={point.chargeCoulombs ?? 0} />
          </fieldset>
        </FieldForm>
      )}
      <FieldForm
        {...props}
        readEdit={(read) => {
          const nextSpeed = read("edit-speed");
          const nextDirection = read("edit-angle");
          const relaunch = nextSpeed !== speed || nextDirection !== direction;

          if (nextSpeed < 0) {
            return "Speed can't be negative.";
          }

          return {
            edit: { kind: "point", massKilograms: real ? point.massKilograms : read("edit-mass"), velocityMetersPerSecond: relaunch ? fromPolar(nextSpeed, nextDirection) : velocity, restitution: read("edit-restitution") },
            relaunch,
          };
        }}
      >
        <fieldset className="property-group" disabled={playing}>
          <legend>{real ? "Particle" : "Size and mass"}</legend>
          {real && <div className="property-readout"><span>Charge q</span><output>{chargeMeasure(point.chargeCoulombs ?? 0, true).text} e</output></div>}
          {real ? <div className="property-readout"><span>Mass</span><output>{powerText(point.massKilograms)} kg</output></div>
            : <NumberField label="Mass" unit="kg" name="edit-mass" defaultValue={point.massKilograms} rule="positive" />}
          <div className="property-readout"><span>Radius</span><output>{point.shape.radiusMeters <= SIZELESS_RADIUS_METERS ? "Point" : sizeText(point.shape.radiusMeters, { ...grid, hasFields: true })}</output></div>
        </fieldset>
        <fieldset className="property-group" disabled={playing}>
          <legend>Launch</legend>
          {particle === undefined ? <NumberField label="Speed" quantity="orbitSpeed" name="edit-speed" defaultValue={speed} rule="nonnegative" /> : <NumberField label="Speed" unit="m/s" name="edit-speed" defaultValue={speed} rule="nonnegative" />}
          <NumberField label="Direction" unit="°" name="edit-angle" defaultValue={direction} />
        </fieldset>
        <fieldset className="property-group" disabled={playing}>
          <legend>Surface</legend>
          <NumberField label="Bounciness e (0–1)" name="edit-restitution" defaultValue={point.material.restitution} rule="unitInterval" />
        </fieldset>
      </FieldForm>
    </>
  );
}

const PAGE_DIRECTIONS = [{ value: "out", label: "Out of page" }, { value: "into", label: "Into page" }];

export function RegionProperties({ region, ...props }: FormProps & { readonly region: FieldRegion }) {
  const electric = region.electricFieldNewtonsPerCoulomb ?? { x: 0, y: 0 };
  const { size: strength, degrees: direction } = toPolar(electric);
  const magnetic = region.magneticFieldTeslas ?? 0;

  return (
    <FieldForm
      {...props}
      readEdit={(read, form) => {
        const nextStrength = read("edit-electric");
        const nextDirection = read("edit-electric-angle");

        if (nextStrength < 0 || read("edit-magnetic") < 0) {
          return "A strength can't be negative. Change its direction instead.";
        }

        return {
          edit: {
            kind: "region",
            widthMeters: read("edit-width"),
            heightMeters: read("edit-height"),
            electricFieldNewtonsPerCoulomb: nextStrength === strength && nextDirection === direction ? electric : fromPolar(nextStrength, nextDirection),
            magneticFieldTeslas: read("edit-magnetic") * (fieldText(form, "edit-magnetic-side") === "into" ? -1 : 1),
          },
        };
      }}
    >
      <fieldset className="property-group">
        <legend>Size</legend>
        <NumberField label="Width" quantity="size" name="edit-width" defaultValue={region.widthMeters} rule="positive" />
        <NumberField label="Height" quantity="size" name="edit-height" defaultValue={region.heightMeters} rule="positive" />
      </fieldset>
      <fieldset className="property-group">
        <legend>Magnetic field</legend>
        <NumberField label="Strength B" unit="T" name="edit-magnetic" defaultValue={Math.abs(magnetic)} rule="nonnegative" />
        <label>
          <span>Direction</span>
          <Select name="edit-magnetic-side" defaultValue={magnetic < 0 ? "into" : "out"} options={PAGE_DIRECTIONS} onChange={(_side, form) => form?.requestSubmit()} />
        </label>
      </fieldset>
      <fieldset className="property-group">
        <legend>Electric field</legend>
        <NumberField label="Strength E" unit="N/C" name="edit-electric" defaultValue={strength} rule="nonnegative" />
        <NumberField label="Direction" unit="°" name="edit-electric-angle" defaultValue={direction} />
      </fieldset>
    </FieldForm>
  );
}
