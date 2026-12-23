import { useState, type ComponentProps } from "react";
import { X } from "../icons.js";
import { useStore } from "zustand";
import { Tooltip } from "./Tooltip.js";
import { fieldText } from "./length-units.js";
import { NumberField } from "./NumberField.js";
import { PropertiesPanel } from "./PropertiesPanel.js";
import { OVERLAY_KEYS } from "@eureka/contracts";
import { labStore, OVERLAY_OPTIONS } from "./store.js";
// Supplies learner-facing wording for rejected settings.
import { describeProblem, LAB_NOT_READY } from "./lab-messages.js";

// Keep selected-object properties and identity in one stable inspector.
export function SceneInspector({ onClose, selectedCount, ...props }: ComponentProps<typeof PropertiesPanel> & { onClose(): void; selectedCount: number }) {
  // The store owns the active panel, so selecting an object elsewhere can switch it to Object.
  const activeTab = useStore(labStore, (state) => state.inspectorTab);
  const setActiveTab = labStore.getState().setInspectorTab;
  const overlayVisibility = useStore(labStore, (state) => state.overlayVisibility);
  const environmentScope = JSON.stringify([props.editableScene.id, props.editableScene.revision, props.editableScene.environment]);
  // Present gravity as strength, while retaining the scene's stored direction.
  const gravity = props.editableScene.environment.gravityMetersPerSecondSquared;
  const gravityStrength = Math.hypot(gravity.x, gravity.y);
  const gravityDirectionDegrees = gravityStrength === 0
    ? -90
    : Math.atan2(gravity.y, gravity.x) * 180 / Math.PI;
  const [environmentError, setEnvironmentError] = useState<{ scope: string; message: string } | null>(null);

  // At tick 0 this changes the start; while paused mid-run it is queued for the next tick.
  function applyEnvironment(formElement: HTMLFormElement): void {
    const form = new FormData(formElement);
    const read = (name: string) => fieldText(formElement, name);
    const strengthText = read("environment-gravity");
    const directionText = read("environment-direction");
    const dragText = read("environment-drag");

    function reject(message: string): void {
      formElement.reset();
      setEnvironmentError({ scope: environmentScope, message });
    }

    if ([strengthText, directionText, dragText].some((text) => text === "")) {
      reject("Every environment field is required.");
      return;
    }

    const strength = Number(strengthText);
    const direction = Number(directionText);
    const drag = Number(dragText);
    const movingBodiesCollide = form.get("environment-collide") === "on";

    if (![strength, direction, drag].every(Number.isFinite) || strength < 0 || drag < 0) {
      reject("Enter a number in every field. Gravity and drag can't be negative.");
      return;
    }

    const controller = props.controllerRef.current;

    if (controller === null) {
      reject(LAB_NOT_READY);
      return;
    }

    // Keep unchanged gravity exact, including when only air resistance changes.
    let nextGravity = gravity;

    if (strength !== gravityStrength || direction !== gravityDirectionDegrees) {
      const normalizedDirection = ((direction % 360) + 360) % 360;
      const radians = normalizedDirection * Math.PI / 180;

      nextGravity = {
        x: normalizedDirection === 90 || normalizedDirection === 270
          ? 0
          : strength * Math.cos(radians),
        y: normalizedDirection === 0 || normalizedDirection === 180
          ? 0
          : strength * Math.sin(radians),
      };
    }

    const result = controller.updateEnvironment({
      ...props.editableScene.environment,
      gravityMetersPerSecondSquared: nextGravity,
      linearDragKilogramsPerSecond: drag,
      movingBodiesCollide,
    });

    if (!result.ok) {
      reject(describeProblem(result.diagnostics, "Those settings couldn't be used."));
      return;
    }

    setEnvironmentError(null);
  }

  return (
    <aside className="scene-inspector" aria-label="Scene inspector">
      {/* One strip, like the scene panel: the tabs, then the close button. */}
      <header className="panel-heading inspector-heading">
        <h2 className="visually-hidden">Inspector</h2>
        <div className="inspector-tabs" role="tablist" aria-label="Inspector panels" onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
            return;
          }

          event.preventDefault();
          const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
          const currentIndex = tabs.findIndex((tab) => tab.id === `inspector-tab-${activeTab}`);
          const nextIndex = event.key === "Home" ? 0
            : event.key === "End" ? tabs.length - 1
              : event.key === "ArrowRight" ? (currentIndex + 1) % tabs.length
                : (currentIndex + tabs.length - 1) % tabs.length;

          tabs[nextIndex]?.click();
          tabs[nextIndex]?.focus();
        }}>
          <button id="inspector-tab-properties" type="button" role="tab" aria-selected={activeTab === "properties"} aria-controls="inspector-properties" tabIndex={activeTab === "properties" ? 0 : -1} onClick={() => setActiveTab("properties")}>Properties</button>
          <button id="inspector-tab-environment" type="button" role="tab" aria-selected={activeTab === "environment"} aria-controls="inspector-environment" tabIndex={activeTab === "environment" ? 0 : -1} onClick={() => setActiveTab("environment")}>Environment</button>
          <button id="inspector-tab-display" type="button" role="tab" aria-selected={activeTab === "display"} aria-controls="inspector-display" tabIndex={activeTab === "display" ? 0 : -1} onClick={() => setActiveTab("display")}>Display</button>
        </div>
        <button className="tool-btn" type="button" aria-label="Close inspector" onClick={onClose}><X size={14} /></button>
      </header>
      <div id="inspector-properties" role="tabpanel" aria-labelledby="inspector-tab-properties" hidden={activeTab !== "properties"}>
        {selectedCount > 1 ? <section className="properties"><p className="property-empty"><strong>{selectedCount} objects</strong></p></section> : <PropertiesPanel {...props} />}
      </div>
      <div id="inspector-environment" role="tabpanel" aria-labelledby="inspector-tab-environment" hidden={activeTab !== "environment"}>
        <section className="properties" aria-label="Scene environment">
          <form
            className="property-editor-inline environment-form"
            key={environmentScope}
            onSubmit={(event) => {
              event.preventDefault();
              applyEnvironment(event.currentTarget);
            }}
            onReset={() => setEnvironmentError(null)}
          >
            <h3 className="property-group-title">Physics</h3>
            <NumberField label="Gravity" unit="m/s²" name="environment-gravity" defaultValue={gravityStrength} rule="nonnegative" />
            <NumberField label="Linear drag b" unit="kg/s" name="environment-drag" defaultValue={props.editableScene.environment.linearDragKilogramsPerSecond} rule="nonnegative" />
            <Tooltip text="Off: moving bodies pass through each other.">
              {(tip) => (
                <label className="property-check" {...tip.anchor}>
                  <input type="checkbox" name="environment-collide" aria-describedby={tip.describedBy} defaultChecked={props.editableScene.environment.movingBodiesCollide !== false} disabled={props.playing === true} onChange={(event) => event.currentTarget.form?.requestSubmit()} />
                  <span><strong>Body collisions</strong></span>
                </label>
              )}
            </Tooltip>
            <details className="gravity-direction">
              <summary>Gravity direction</summary>
              <NumberField label="Direction" unit="°" name="environment-direction" defaultValue={gravityDirectionDegrees} />
            </details>
            {environmentError?.scope === environmentScope && (
              <p role="alert">{environmentError.message}</p>
            )}
            <div className="property-editor-inline__actions">
              <button type="reset">Cancel</button>
              <button type="submit" disabled={props.playing ?? false}>Apply</button>
            </div>
          </form>
        </section>
      </div>
      <div id="inspector-display" className="display-panel" role="tabpanel" aria-labelledby="inspector-tab-display" hidden={activeTab !== "display"}>
        <h3>Viewport overlays</h3>
        <div className="display-options">
          {OVERLAY_KEYS.map((key) => (
            <Tooltip key={key} text={OVERLAY_OPTIONS[key].description}>
              {(tip) => (
                <label {...tip.anchor}>
                  <input type="checkbox" aria-describedby={tip.describedBy} checked={overlayVisibility[key]} onChange={(event) => labStore.getState().setOverlayVisible(key, event.currentTarget.checked)} />
                  <span><strong><i className={`overlay-key overlay-key-${key}`} aria-hidden="true" />{OVERLAY_OPTIONS[key].label}</strong></span>
                </label>
              )}
            </Tooltip>
          ))}
        </div>
      </div>
    </aside>
  );
}
