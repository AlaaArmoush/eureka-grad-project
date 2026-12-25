import { useState, type FocusEvent, type RefObject } from "react";
import type { Joint } from "@eureka/contracts";
import type { LabController } from "./controller.js";
import { fieldText } from "./length-units.js";
import { NumberField } from "./NumberField.js";
import { describeProblem, LAB_NOT_READY, objectName, shortened } from "./lab-messages.js";

function Fact({ name, children }: { readonly name: string; readonly children: string }) {
  return <div className="property-readout"><span>{name}</span><output>{children}</output></div>;
}

// A selected rope's, spring's, rod's or pin's values; a pin's position is the panel's own. They change only before a run. The caller
// keys it by joint and scene revision, so an accepted edit starts it fresh.
export function JointProperties({ joint, controllerRef, started, commitOnBlur }: {
  joint: Joint;
  controllerRef: RefObject<LabController | null>;
  started: boolean;
  commitOnBlur(event: FocusEvent<HTMLFormElement>): void;
}) {
  const [error, setError] = useState<string | null>(null);

  if (joint.kind === "pin") {
    return <div className="property-editor-inline"><div className="property-group"><Fact name="Holds">{objectName(joint.bodyId)}</Fact></div></div>;
  }

  return (
    <form
      className="property-editor-inline"
      onBlur={commitOnBlur}
      onSubmit={(event) => {
        event.preventDefault();

        const form = event.currentTarget;
        // An untouched field keeps its exact value, not the shortened one it shows.
        const read = (name: string, current: number) => {
          const value = Number(fieldText(form, name));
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
          : controller.updateJointLength(joint.id, read("edit-joint-length", joint.lengthMeters));

        if (!result.ok) {
          setError(describeProblem(result.diagnostics, "That change couldn't be made."));
          form.reset();
          return;
        }

        setError(null);
      }}
    >
      <fieldset className="property-group" disabled={started}>
        {joint.kind === "spring" ? (
          <>
            <NumberField label="Stiffness" unit="N/m" name="edit-spring-stiffness" defaultValue={shortened(joint.stiffnessNewtonsPerMeter)} rule="positive" />
            <NumberField label="Natural length" quantity="size" name="edit-spring-rest-length" defaultValue={shortened(joint.restLengthMeters)} rule="positive" />
            <NumberField label="Damping" unit="N·s/m" name="edit-spring-damping" defaultValue={shortened(joint.dampingNewtonSecondsPerMeter)} rule="nonnegative" />
          </>
        ) : (
          <NumberField label="Length" quantity="size" name="edit-joint-length" defaultValue={shortened(joint.lengthMeters)} rule="positive" />
        )}
      </fieldset>
      {error !== null && <p role="alert">{error}</p>}
      <div className="property-group">
        {/* The names break only after the comma. */}
        <Fact name="Ends">{[joint.bodyAId, joint.bodyBId].map((id) => objectName(id).replaceAll(" ", "\u00a0")).join(", ")}</Fact>
        {joint.kind === "rope" && joint.pulley !== undefined && <Fact name="Over">{objectName(joint.pulley.bodyId)}</Fact>}
      </div>
    </form>
  );
}
