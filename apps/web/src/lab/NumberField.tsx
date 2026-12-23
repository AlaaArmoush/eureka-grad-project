import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronUp } from "../icons.js";
import { useStore } from "zustand";
import { exactText, fieldValue, parseQuantity, siUnitOf, type FieldQuantity, type FieldValue } from "./length-units.js";
import { steppedText, type NumberRule } from "./number-steps.js";
import { labStore } from "./store.js";

// Half the guide bubble's widest size, used to keep it inside the window.
const GUIDE_HALF_WIDTH_PIXELS = 110;
// A series of arrow steps saves once, this long after the last one.
const STEP_SAVE_DELAY_MILLISECONDS = 500;

// An accepted edit replaces its form, so the new field takes the focus its predecessor had.
let fieldToFocusNext: string | null = null;

export function NumberField(props: {
  label: string;
  name: string;
  defaultValue: number | string;
  rule?: NumberRule;
  // The step when the value has no decimals to size it from, as for a coefficient that starts at 0.
  step?: number;
  autoFocus?: boolean;
  compact?: boolean;
  // Shown inside the box; screen readers hear it as part of the label.
  unit?: string;
  // `defaultValue` is in SI and the field shows it in the unit this names. Read the form with fieldText.
  quantity?: FieldQuantity;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const guideId = useId();
  const [error, setError] = useState<string | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const grid = useStore(labStore, (state) => state.grid);
  // Half-typed text keeps the unit it was typed in when a zoom changes the grid's.
  const [heldValue, setHeldValue] = useState<FieldValue | null>(null);
  const shown = heldValue ?? fieldValue(props.defaultValue, props.quantity, grid);
  const unit = props.quantity === undefined ? props.unit : props.quantity === "meters" ? undefined : shown.unit;
  // An opened Curriculum question can point the learner at this field, once.
  const guide = useStore(labStore, (state) => {
    const fieldGuide = state.fieldGuide;
    return fieldGuide !== null && fieldGuide.fieldName === props.name ? fieldGuide.message : null;
  });
  // Where the bubble sits on screen: centred above the input, kept inside the window.
  const [guidePosition, setGuidePosition] = useState<{ left: number; top: number; arrowOffset: number } | null>(null);

  useEffect(() => {
    const input = inputRef.current;

    if (guide === null || input === null) {
      return;
    }

    input.focus({ preventScroll: true });
    input.scrollIntoView({ block: "nearest" });

    // Measure on the next frame, after the scroll has moved the field.
    const frame = requestAnimationFrame(() => {
      const rect = input.getBoundingClientRect();
      const centre = rect.left + rect.width / 2;
      const left = Math.min(Math.max(centre, GUIDE_HALF_WIDTH_PIXELS + 8), window.innerWidth - GUIDE_HALF_WIDTH_PIXELS - 8);
      setGuidePosition({ left, top: rect.top - 10, arrowOffset: centre - left });
    });

    return () => cancelAnimationFrame(frame);
  }, [guide]);

  useEffect(() => {
    if (fieldToFocusNext === props.name) {
      fieldToFocusNext = null;
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [props.name]);

  function cancelStepSave(): void {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }

  useEffect(() => cancelStepSave, []);

  // Inspector forms have no submit button and save as soon as an edit is done; forms with one (placing an object, the environment) wait for it.
  function hasSubmitButton(input: HTMLInputElement): boolean {
    return input.form?.querySelector('button[type="submit"]') != null;
  }

  function saveForm(input: HTMLInputElement): void {
    cancelStepSave();
    fieldToFocusNext = document.activeElement === input ? props.name : null;
    // A save that is rejected keeps this field; an accepted one replaces it before the next task.
    window.setTimeout(() => { fieldToFocusNext = null; }, 0);
    input.form?.requestSubmit();
  }

  function isDirty(form: HTMLFormElement): boolean {
    return Array.from(form.elements).some((element) => element instanceof HTMLInputElement && element.type === "text" && element.value !== element.defaultValue);
  }

  function showText(input: HTMLInputElement, text: string): void {
    input.value = text;
    input.setCustomValidity(describeError(text) ?? "");
    setError(null);
    setHeldValue(text === input.defaultValue ? null : shown);

    // The learner has found the setting, so the guide is done.
    if (guide !== null) {
      endGuide();
    }
  }

  function step(input: HTMLInputElement, direction: 1 | -1, tenfold: boolean): void {
    const next = steppedText(input.value, direction, tenfold, props.rule, props.step);

    if (next === null || next === input.value) {
      return;
    }

    showText(input, next);
    input.select();
    cancelStepSave();

    if (!hasSubmitButton(input)) {
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;

        if (input.isConnected && input.form !== null && input.value !== input.defaultValue) {
          saveForm(input);
        }
      }, STEP_SAVE_DELAY_MILLISECONDS);
    }
  }

  // The bubble shows once, then removes itself when its fade-out ends.
  function endGuide(): void {
    setGuidePosition(null);
    labStore.getState().setFieldGuide(null);
  }

  const describedBy = [error === null ? null : errorId, guide === null ? null : guideId].filter((id) => id !== null).join(" ");

  function describeError(text: string): string | null {
    if (text.trim() === "") {
      return `${props.label} is required.`;
    }

    const value = parseQuantity(text, shown.unit);

    if (!Number.isFinite(value)) {
      return `${props.label} must be a number.`;
    }

    if (props.rule === "positive" && value <= 0) {
      return `${props.label} must be more than 0.`;
    }

    if (props.rule === "nonnegative" && value < 0) {
      return `${props.label} can't be negative.`;
    }

    if (props.rule === "unitInterval" && (value < 0 || value > 1)) {
      return `${props.label} must be between 0 and 1.`;
    }

    return null;
  }

  useEffect(() => {
    const input = inputRef.current;

    if (input === null || input.form === null) {
      return;
    }

    const form = input.form;
    const clearError = () => {
      input.setCustomValidity("");
      setError(null);
      setHeldValue(null);
    };

    form.addEventListener("reset", clearError);
    return () => form.removeEventListener("reset", clearError);
  }, []);

  const input = (
    <input
      // The input reads its default only when created.
      key={`${shown.unit}:${shown.zeroMeters}:${shown.text}`}
      ref={inputRef}
      type="text"
      inputMode="decimal"
      name={props.name}
      defaultValue={shown.text}
      data-si={props.defaultValue}
      data-unit={shown.unit}
      data-zero={shown.zeroMeters}
      data-tip={shown.text.replace("−", "-") === String(props.defaultValue) || (shown.unit === "m" && !grid.hasFields) ? undefined : `${exactText(props.defaultValue)} ${shown.unit === undefined ? props.unit ?? "" : siUnitOf(shown.unit)}`.trim()}
      autoFocus={props.autoFocus ?? false}
      required
      aria-invalid={error !== null}
      aria-describedby={describedBy === "" ? undefined : describedBy}
      onBlur={cancelStepSave}
      onKeyDown={(event) => {
        const input = event.currentTarget;

        if ((event.key === "ArrowUp" || event.key === "ArrowDown") && !event.altKey && !event.ctrlKey && !event.metaKey) {
          event.preventDefault();
          step(input, event.key === "ArrowUp" ? 1 : -1, event.shiftKey);
          return;
        }

        if (event.key === "Enter" && input.form !== null && !event.nativeEvent.isComposing) {
          if (hasSubmitButton(input)) {
            // The browser submits; the field is still found again afterwards.
            fieldToFocusNext = props.name;
            window.setTimeout(() => { fieldToFocusNext = null; }, 0);
            return;
          }

          event.preventDefault();

          if (isDirty(input.form)) {
            saveForm(input);
          }

          if (input.isConnected) {
            input.select();
          }

          return;
        }

        // Escape undoes an unsaved change; on an unchanged field it is left for the panel or menu around it.
        if (event.key === "Escape" && (props.compact || event.currentTarget.value !== event.currentTarget.defaultValue)) {
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.value = event.currentTarget.defaultValue;
          event.currentTarget.setCustomValidity("");
          setError(null);
          setHeldValue(null);
        }
      }}
      onChange={(event) => showText(event.currentTarget, event.currentTarget.value)}
      onInvalid={(event) => {
        event.preventDefault();

        const input = event.currentTarget;
        const firstInvalid = input.form?.querySelector<HTMLInputElement>("input:invalid") ?? input;
        setError(describeError(input.value) ?? "Enter a valid number.");

        // Let browser validation finish before restoring the rejected field.
        queueMicrotask(() => {
          if (!input.isConnected) {
            return;
          }

          input.value = input.defaultValue;
          input.setCustomValidity("");

          if (firstInvalid.isConnected) {
            firstInvalid.focus();
          }
        });
      }}
    />
  );

  return (
    <label className={props.compact ? "number-field-inline" : undefined}>
      <span className={props.compact ? "visually-hidden" : undefined}>{props.label}{unit !== undefined && <span className="visually-hidden"> ({unit})</span>}</span>
      <span className={unit === undefined ? "number-field-box" : "number-field-box has-unit"} style={unit === undefined ? undefined : { "--unit-chars": unit.length } as CSSProperties}>
        {input}
        {unit !== undefined && <span className="number-field-unit" aria-hidden="true">{unit}</span>}
        {/* The keyboard has the arrow keys; these are for the mouse, so they stay out of the tab order and the accessibility tree. */}
        <span className="number-field-steps" aria-hidden="true">
          {([1, -1] as const).map((direction) => (
            <span
              key={direction}
              onMouseDown={(event) => {
                event.preventDefault();

                if (inputRef.current !== null) {
                  inputRef.current.focus();
                  step(inputRef.current, direction, event.shiftKey);
                }
              }}
            >
              {direction === 1 ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
            </span>
          ))}
        </span>
      </span>
      {error !== null && <span id={errorId} role="alert">{error}</span>}
      {/* Rendered at the page level so no panel edge can cut it off. */}
      {guide !== null && guidePosition !== null && createPortal(
        <span
          id={guideId}
          className="field-guide"
          role="status"
          style={{ left: guidePosition.left, top: guidePosition.top, "--arrow-offset": `${guidePosition.arrowOffset}px` } as CSSProperties}
          onAnimationEnd={endGuide}
        >
          {guide}
        </span>,
        document.body,
      )}
    </label>
  );
}
