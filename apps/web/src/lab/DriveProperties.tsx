import { useState, type FocusEvent, type RefObject } from "react";
import type { SinusoidalForceDefinition } from "@eureka/contracts";
import { DEFAULT_DRIVE, type DriveProperties as DriveValues } from "./authoring.js";
import type { LabController } from "./controller.js";
import { fieldText } from "./length-units.js";
import { NumberField } from "./NumberField.js";
import { Tooltip } from "./Tooltip.js";
import { describeProblem, LAB_NOT_READY, shortened } from "./lab-messages.js";

// The back-and-forth push on the selected ball or box. It changes only before a run. The caller keys it by body and
// scene revision, so an accepted edit starts it fresh.
export function DriveProperties({ bodyId, drive, controllerRef, started, commitOnBlur }: {
  bodyId: string;
  drive: SinusoidalForceDefinition | undefined;
  controllerRef: RefObject<LabController | null>;
  started: boolean;
  commitOnBlur(event: FocusEvent<HTMLFormElement>): void;
}) {
  const [error, setError] = useState<string | null>(null);
  const amplitude = drive?.amplitudeNewtons ?? DEFAULT_DRIVE.amplitudeNewtons;
  const size = shortened(Math.hypot(amplitude.x, amplitude.y));
  const directionDegrees = shortened(Math.atan2(amplitude.y, amplitude.x) * 180 / Math.PI);

  function apply(values: DriveValues | null): boolean {
    const result = controllerRef.current?.updateDrive(bodyId, values);

    if (result === undefined || !result.ok) {
      setError(result === undefined ? LAB_NOT_READY : describeProblem(result.diagnostics, "That change couldn't be made."));
      return false;
    }

    setError(null);
    return true;
  }

  return (
    <form
      className="property-editor-inline"
      onBlur={commitOnBlur}
      onSubmit={(event) => {
        event.preventDefault();

        if (drive === undefined) {
          return;
        }

        const form = event.currentTarget;
        const read = (name: string) => Number(fieldText(form, name));
        const nextSize = read("edit-drive-force");
        const nextDirection = read("edit-drive-direction");
        const radians = nextDirection * Math.PI / 180;
        const accepted = apply({
          // Untouched fields keep the exact force.
          amplitudeNewtons: nextSize === size && nextDirection === directionDegrees ? amplitude : { x: nextSize * Math.cos(radians), y: nextSize * Math.sin(radians) },
          angularFrequencyRadiansPerSecond: read("edit-drive-frequency"),
          startTimeSeconds: read("edit-drive-start"),
          endTimeSeconds: read("edit-drive-end"),
        });

        if (!accepted) {
          form.reset();
        }
      }}
    >
      <fieldset className="property-group" disabled={started}>
        <legend>Drive</legend>
        <Tooltip text="F = F₀ cos(ω(t − start))">
          {(tip) => (
            <label className="property-check" {...tip.anchor}>
              <input type="checkbox" name="edit-drive-on" aria-describedby={tip.describedBy} checked={drive !== undefined} onChange={(event) => apply(event.currentTarget.checked ? DEFAULT_DRIVE : null)} />
              <span className="property-check-inline"><strong>Push back and forth</strong></span>
            </label>
          )}
        </Tooltip>
        {drive !== undefined && (
          <>
            <NumberField label="Force F₀" unit="N" name="edit-drive-force" defaultValue={size} rule="positive" />
            <NumberField label="Direction" unit="°" name="edit-drive-direction" defaultValue={directionDegrees} />
            <NumberField label="Angular frequency ω" unit="rad/s" name="edit-drive-frequency" defaultValue={drive.angularFrequencyRadiansPerSecond} rule="nonnegative" />
            <NumberField label="Start" unit="s" name="edit-drive-start" defaultValue={drive.startTimeSeconds} rule="nonnegative" />
            <NumberField label="End" unit="s" name="edit-drive-end" defaultValue={drive.endTimeSeconds} rule="positive" />
          </>
        )}
      </fieldset>
      {error !== null && <p role="alert">{error}</p>}
    </form>
  );
}
