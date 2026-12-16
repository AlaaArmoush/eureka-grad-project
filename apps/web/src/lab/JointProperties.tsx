import { useState, type FocusEvent, type RefObject } from "react";
import type { RodJoint, SpringJoint } from "@eureka/contracts";
import type { LabController } from "./controller.js";
import { NumberField } from "./NumberField.js";
import { describeProblem, LAB_NOT_READY, objectName } from "./lab-messages.js";

// A length measured from two clicks has many digits; six are enough to read.
function shortened(value: number): number {
  return Number(value.toPrecision(6));
}

// A selected spring's or rod's values. They change only before a run. The caller keys it by joint and scene revision,
// so an accepted edit starts it fresh.
export function JointProperties({ joint, controllerRef, started, lengthNowMeters, commitOnBlur }: {
  joint: SpringJoint | RodJoint;
  controllerRef: RefObject<LabController | null>;
  started: boolean;
  // The distance between the two centres on the canvas.
  lengthNowMeters: number | undefined;
  commitOnBlur(event: FocusEvent<HTMLFormElement>): void;
}) {
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      className="property-editor-inline"
      onBlur={commitOnBlur}
      onSubmit={(event) => {
        event.preventDefault();

        const form = event.currentTarget;
        const data = new FormData(form);
        // An untouched field keeps its exact value, not the shortened one it shows.
        const read = (name: string, current: number) => {
          const value = Number(data.get(name));
          return value === shortened(current) ? current : value;
        };
        const controller = controllerRef.current;

        if (controller === null) {
          setError(LAB_NOT_READY);
          return;
        }

        const result = joint.kind === "spring"
          ? controller.updateSpringProperties(joint.id, {
            stiffnessNewtonsPerMeter: read("edit-spring-stiffness", joint.stiffnessNewtonsPerMeter),
            restLengthMeters: read("edit-spring-rest-length", joint.restLengthMeters),
            dampingNewtonSecondsPerMeter: read("edit-spring-damping", joint.dampingNewtonSecondsPerMeter),
          })
          : controller.updateRodLength(joint.id, read("edit-rod-length", joint.lengthMeters));

        if (!result.ok) {
          setError(describeProblem(result.diagnostics, "That change couldn't be made."));
          form.reset();
          return;
        }

        setError(null);
      }}
    >
      {started && <p className="property-note">Press Reset to change these values.</p>}
      <fieldset className="property-group" disabled={started}>
        <legend>{joint.kind === "spring" ? "Spring" : "Rod"}</legend>
        {joint.kind === "spring" ? (
          <>
            <NumberField label="Stiffness k" unit="N/m" name="edit-spring-stiffness" defaultValue={shortened(joint.stiffnessNewtonsPerMeter)} rule="positive" />
            <NumberField label="Natural length" unit="m" name="edit-spring-rest-length" defaultValue={shortened(joint.restLengthMeters)} rule="positive" />
            <NumberField label="Damping c" unit="N·s/m" name="edit-spring-damping" defaultValue={shortened(joint.dampingNewtonSecondsPerMeter)} rule="nonnegative" />
            <div className="property-readout">
              <span>Length now</span>
              <output>{lengthNowMeters === undefined ? "—" : `${lengthNowMeters.toFixed(3)} m`}</output>
            </div>
          </>
        ) : (
          <NumberField label="Length" unit="m" name="edit-rod-length" defaultValue={shortened(joint.lengthMeters)} rule="positive" />
        )}
        <p className="property-note">Joins {objectName(joint.bodyAId)} and {objectName(joint.bodyBId)}.</p>
      </fieldset>
      {error !== null && <p role="alert">{error}</p>}
    </form>
  );
}
