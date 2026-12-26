// The Inspector's form for a text on the canvas: its words, size, angle and colour. Each saves when a field is left and also reaches
// a playing run.
import { useState, type FocusEvent, type RefObject } from "react";
import { TEXT_LIMIT, type SceneText } from "@eureka/contracts";
import { ColorField } from "./ColorField.js";
import type { LabController } from "./controller.js";
import { describeProblem, LAB_NOT_READY, shortened } from "./lab-messages.js";
import { fieldText, withoutNoise } from "./length-units.js";
import { NumberField } from "./NumberField.js";
import { wrapAngle } from "./optic-objects.js";
import { TEXT_COLOR, typedText } from "./text-objects.js";

const DEGREES = 180 / Math.PI;

export function TextProperties({ line, revision, controllerRef, commitOnBlur }: { readonly line: SceneText; readonly revision: number; readonly controllerRef: RefObject<LabController | null>; commitOnBlur(event: FocusEvent<HTMLFormElement>): void }) {
  const [error, setError] = useState<string | null>(null);
  const angle = withoutNoise(line.angleRadians * DEGREES);

  function save(next: SceneText): void {
    const result = controllerRef.current?.editText(next);
    setError(result === undefined ? LAB_NOT_READY : result.ok ? null : describeProblem(result.diagnostics, "That change couldn't be made."));
  }

  return (
    <>
      <form
        // An accepted edit starts the fields fresh.
        key={revision}
        className="property-editor-inline"
        onBlur={commitOnBlur}
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const read = (name: string, present: number) => {
            const typed = fieldText(form, name);
            const value = Number(typed);
            return typed === "" || !Number.isFinite(value) ? present : value;
          };
          const size = read("edit-size", line.heightMeters);
          const degrees = read("edit-angle", angle);
          const next = {
            ...line,
            text: typedText(fieldText(form, "edit-text"), line.text),
            // The field shows six digits, which is not a change.
            heightMeters: size > 0 && size !== shortened(line.heightMeters) ? size : line.heightMeters,
            angleRadians: degrees === angle ? line.angleRadians : wrapAngle(degrees / DEGREES),
          };

          if (JSON.stringify(next) === JSON.stringify(line)) {
            form.reset();
            return;
          }

          save(next);
        }}
      >
        <fieldset className="property-group" aria-label="Text">
          <label className="is-line">
            <span>Text</span>
            <input
              type="text"
              name="edit-text"
              defaultValue={line.text}
              maxLength={TEXT_LIMIT}
              autoComplete="off"
              spellCheck={false}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                } else if (event.key === "Escape" && event.currentTarget.value !== line.text) {
                  event.stopPropagation();
                  event.currentTarget.value = line.text;
                }
              }}
            />
          </label>
          <NumberField label="Size" quantity="size" name="edit-size" defaultValue={shortened(line.heightMeters)} rule="positive" />
          <NumberField label="Angle" unit="°" name="edit-angle" defaultValue={angle} />
        </fieldset>
        {error !== null && <p role="alert">{error}</p>}
      </form>
      <ColorField color={line.color === TEXT_COLOR ? undefined : line.color} original={TEXT_COLOR} onChange={(color = TEXT_COLOR) => save({ ...line, color })} />
    </>
  );
}
