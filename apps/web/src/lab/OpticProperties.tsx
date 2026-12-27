// The Inspector's forms for optical elements, and the mirror switch of balls and boxes. Each saves when a field is left and also
// reaches a playing run. A value out of its range is brought to the nearest one that works.
import { useState, type FocusEvent, type RefObject } from "react";
import type { GlassElement, LightElement, OpticalElement } from "@eureka/contracts";
import { LASER_COLORS } from "./art/light-colors.js";
import type { LabController } from "./controller.js";
import { fieldText, withoutNoise } from "./length-units.js";
import { describeProblem, LAB_NOT_READY, objectName, shortened } from "./lab-messages.js";
import { NumberField } from "./NumberField.js";
import { LIGHT_SIZE_METERS } from "./art/optics.js";
import { alwaysOn, COLOR_SPREADS, opticKind, wrapAngle } from "./optic-objects.js";
import { Select } from "./Select.js";

interface Props {
  readonly controllerRef: RefObject<LabController | null>;
}

const MIRROR_SHAPES = [{ value: "flat", label: "Flat" }, { value: "curved", label: "Curved" }];
const LENS_KINDS = [{ value: "converging", label: "Converging" }, { value: "diverging", label: "Diverging" }];
const NO_SPREAD = { value: "none", label: "None", dispersionMetersSquared: undefined };
const SPREADS = [NO_SPREAD, { value: "ordinary", label: "Ordinary", dispersionMetersSquared: COLOR_SPREADS.ordinary }, { value: "strong", label: "Strong", dispersionMetersSquared: COLOR_SPREADS.strong }];
const MOST_RAYS = 201;
const DEGREES = 180 / Math.PI;

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

// A scene may hold a value that is not in the list; it stays until another is chosen.
const OWN = "own";
const colorOptions = ({ wavelengthMeters }: LightElement) => LASER_COLORS.some((color) => color.wavelengthMeters === wavelengthMeters) || typeof wavelengthMeters !== "number" ? LASER_COLORS : [{ value: OWN, label: `${shortened(wavelengthMeters * 1e9)} nm`, wavelengthMeters }, ...LASER_COLORS];
const spreadOptions = ({ dispersionMetersSquared = 0 }: GlassElement) => dispersionMetersSquared === 0 || SPREADS.some((spread) => spread.dispersionMetersSquared === dispersionMetersSquared) ? SPREADS : [{ value: OWN, label: "Its own", dispersionMetersSquared }, ...SPREADS];
const colorOf = (light: LightElement) => colorOptions(light).find(({ wavelengthMeters }) => wavelengthMeters === light.wavelengthMeters);
const spreadOf = (glass: GlassElement) => spreadOptions(glass).find(({ dispersionMetersSquared }) => (dispersionMetersSquared ?? 0) === (glass.dispersionMetersSquared ?? 0)) ?? NO_SPREAD;

function withField<Element extends object, Name extends keyof Element>(element: Element, name: Name, value: Element[Name] | undefined): Element {
  const next = { ...element };

  if (value === undefined) {
    delete next[name];
  } else {
    next[name] = value;
  }

  return next;
}

// The element the form asks for. `read` gives a field in SI, and `text` a choice.
function asked(element: OpticalElement, read: (name: string, present: number) => number, text: (name: string) => string): OpticalElement {
  // The fields show six digits, which is not a change.
  const positive = (name: string, present: number) => {
    const value = read(name, present);
    return value > 0 && value !== shortened(present) ? value : present;
  };
  const degrees = withoutNoise(wrapAngle(element.angleRadians) * DEGREES);
  const typed = read("edit-angle", degrees);
  const turned = { ...element, angleRadians: typed === degrees ? element.angleRadians : wrapAngle(typed / DEGREES) };

  switch (turned.kind) {
    case "light": {
      const kind = opticKind(turned);
      const spread = withoutNoise(turned.spreadRadians * DEGREES);
      const nextSpread = kind === "point-lamp" ? clamp(read("edit-spread", spread), 1, 360) : spread;
      const size = turned.sizeMeters ?? LIGHT_SIZE_METERS;
      const nextSize = positive("edit-size", size);
      const color = kind === "laser" ? colorOptions(turned).find(({ value }) => value === text("edit-color")) : undefined;
      return {
        ...(color === undefined ? turned : withField(turned, "wavelengthMeters", color.wavelengthMeters)),
        ...(nextSize === size ? {} : { sizeMeters: nextSize }),
        ...(kind === "laser" ? {} : { rayCount: clamp(Math.round(read("edit-rays", turned.rayCount)), 2, MOST_RAYS) }),
        ...(kind === "light-beam" ? { beamWidthMeters: positive("edit-beam-width", turned.beamWidthMeters) } : {}),
        ...(nextSpread === spread ? {} : { spreadRadians: nextSpread / DEGREES }),
      };
    }
    case "mirror": {
      const { radiusMeters, ...flat } = turned;
      const length = positive("edit-length", turned.lengthMeters);
      const percent = withoutNoise((turned.reflectivity ?? 1) * 100);
      const reflectivity = clamp(read("edit-reflectivity", percent), 0, 100);
      const common = { ...flat, lengthMeters: length, ...(reflectivity === percent ? {} : { reflectivity: reflectivity / 100 }) };

      if (text("edit-mirror-shape") === "flat") {
        return common;
      }

      // A mirror just made curved starts with a circle twice as wide as it.
      const radius = radiusMeters === undefined ? 2 * length : positive("edit-radius", radiusMeters);
      // No longer than its circle is wide: the value just typed stays, the other gives way.
      return length === turned.lengthMeters ? { ...common, radiusMeters: Math.max(radius, length / 2) } : { ...common, radiusMeters: radius, lengthMeters: Math.min(length, 2 * radius) };
    }
    case "lens": {
      // A negative focal length is a diverging lens of that size.
      const present = Math.abs(turned.focalLengthMeters);
      const typed = read("edit-focal", present);
      const size = Math.abs(typed) > 0 && Math.abs(typed) !== shortened(present) ? Math.abs(typed) : present;
      return {
        ...turned,
        heightMeters: positive("edit-length", turned.heightMeters),
        focalLengthMeters: typed < 0 || text("edit-lens-kind") === "diverging" ? -size : size,
      };
    }
    case "glass": {
      const { shape } = turned;
      const spread = spreadOptions(turned).find(({ value }) => value === text("edit-color-spread")) ?? spreadOf(turned);
      const apex = shape.kind === "prism" ? withoutNoise(shape.apexRadians * DEGREES) : 0;
      const nextApex = shape.kind === "prism" ? clamp(read("edit-apex", apex), 1, 170) : 0;
      return {
        ...(spread === spreadOf(turned) ? turned : withField(turned, "dispersionMetersSquared", spread.dispersionMetersSquared)),
        refractiveIndex: Math.max(1, read("edit-index", turned.refractiveIndex)),
        shape: shape.kind === "block"
          ? { kind: "block", widthMeters: positive("edit-width", shape.widthMeters), heightMeters: positive("edit-height", shape.heightMeters) }
          : { kind: "prism", sideMeters: positive("edit-side", shape.sideMeters), apexRadians: nextApex === apex ? shape.apexRadians : nextApex / DEGREES },
      };
    }
    case "sensor": return { ...turned, lengthMeters: positive("edit-length", turned.lengthMeters) };
  }
}

// The caller keys the form by element and scene revision, so an accepted edit starts it fresh.
export function OpticProperties({ element, targets, controllerRef, commitOnBlur }: Props & { readonly element: OpticalElement; readonly targets: readonly { readonly id: string }[]; commitOnBlur(event: FocusEvent<HTMLFormElement>): void }) {
  const [error, setError] = useState<string | null>(null);

  function save(next: OpticalElement): void {
    const result = controllerRef.current?.editOptic(next);
    setError(result === undefined ? LAB_NOT_READY : result.ok ? null : describeProblem(result.diagnostics, "That change couldn't be made."));
  }

  return (
    <form
      className="property-editor-inline"
      onBlur={commitOnBlur}
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const next = asked(element, (name, present) => {
          const typed = fieldText(form, name);
          const value = Number(typed);
          return typed === "" || !Number.isFinite(value) ? present : value;
        }, (name) => fieldText(form, name));

        if (JSON.stringify(next) === JSON.stringify(element)) {
          form.reset();
          return;
        }

        save(next);
      }}
    >
      <fieldset className="property-group" aria-label="Optics">
        <NumberField label="Angle" unit="°" name="edit-angle" defaultValue={withoutNoise(wrapAngle(element.angleRadians) * DEGREES)} />
        {element.kind === "light" && <NumberField label="Size" quantity="size" name="edit-size" defaultValue={shortened(element.sizeMeters ?? LIGHT_SIZE_METERS)} rule="positive" />}
        {element.kind === "light" && opticKind(element) === "laser" && (
          <label>
            <span>Colour</span>
            <Select name="edit-color" defaultValue={colorOf(element)?.value ?? "yellow"} options={colorOptions(element)} onChange={(_color, form) => form?.requestSubmit()} />
          </label>
        )}
        {element.kind === "light" && opticKind(element) !== "laser" && <NumberField label="Rays" name="edit-rays" defaultValue={element.rayCount} rule="positive" />}
        {element.kind === "light" && opticKind(element) === "light-beam" && <NumberField label="Beam width" quantity="size" name="edit-beam-width" defaultValue={shortened(element.beamWidthMeters)} rule="positive" />}
        {element.kind === "light" && opticKind(element) === "point-lamp" && <NumberField label="Spread" unit="°" name="edit-spread" defaultValue={withoutNoise(element.spreadRadians * DEGREES)} rule="positive" />}
        {(element.kind === "mirror" || element.kind === "sensor") && <NumberField label="Length" quantity="size" name="edit-length" defaultValue={shortened(element.lengthMeters)} rule="positive" />}
        {element.kind === "mirror" && (
          <>
            <label>
              <span>Shape</span>
              <Select name="edit-mirror-shape" defaultValue={element.radiusMeters === undefined ? "flat" : "curved"} options={MIRROR_SHAPES} onChange={(_shape, form) => form?.requestSubmit()} />
            </label>
            {element.radiusMeters !== undefined && <NumberField label="Radius" quantity="size" name="edit-radius" defaultValue={shortened(element.radiusMeters)} rule="positive" />}
            <NumberField label="Reflectivity" unit="%" name="edit-reflectivity" defaultValue={withoutNoise((element.reflectivity ?? 1) * 100)} rule="nonnegative" />
          </>
        )}
        {element.kind === "lens" && (
          <>
            <NumberField label="Height" quantity="size" name="edit-length" defaultValue={shortened(element.heightMeters)} rule="positive" />
            <label>
              <span>Lens</span>
              <Select name="edit-lens-kind" defaultValue={element.focalLengthMeters < 0 ? "diverging" : "converging"} options={LENS_KINDS} onChange={(_kind, form) => form?.requestSubmit()} />
            </label>
            <NumberField label="Focal length" quantity="size" name="edit-focal" defaultValue={shortened(Math.abs(element.focalLengthMeters))} />
          </>
        )}
        {element.kind === "glass" && (
          <>
            {element.shape.kind === "block" ? (
              <>
                <NumberField label="Width" quantity="size" name="edit-width" defaultValue={shortened(element.shape.widthMeters)} rule="positive" />
                <NumberField label="Height" quantity="size" name="edit-height" defaultValue={shortened(element.shape.heightMeters)} rule="positive" />
              </>
            ) : (
              <>
                <NumberField label="Side" quantity="size" name="edit-side" defaultValue={shortened(element.shape.sideMeters)} rule="positive" />
                <NumberField label="Apex" unit="°" name="edit-apex" defaultValue={withoutNoise(element.shape.apexRadians * DEGREES)} rule="positive" />
              </>
            )}
            <NumberField label="Refractive index" name="edit-index" defaultValue={element.refractiveIndex} rule="positive" step={0.1} />
            <label>
              <span>Colour spread</span>
              <Select name="edit-color-spread" defaultValue={spreadOf(element).value} options={spreadOptions(element)} onChange={(_spread, form) => form?.requestSubmit()} />
            </label>
          </>
        )}
        {element.kind === "light" && (
          <label className="property-check">
            <input type="checkbox" checked={element.off !== true} onChange={(event) => {
              const next: typeof element & { off?: true } = { ...element, off: true };

              if (event.currentTarget.checked) {
                delete next.off;
              }

              save(next);
            }} />
            <strong>On</strong>
          </label>
        )}
        {element.kind === "light" && (targets.length > 0 || element.turnsOnAt !== undefined) && (
          <label>
            <span>Turns on</span>
            <Select value={element.turnsOnAt ?? ""} options={[{ value: "", label: "Always" }, ...targets.map(({ id }) => ({ value: id, label: `${objectName(id)} is hit` }))]} onChange={(turnsOnAt) => {
              save(turnsOnAt === "" ? alwaysOn(element) : { ...element, turnsOnAt });
            }} />
          </label>
        )}
      </fieldset>
      {error !== null && <p role="alert">{error}</p>}
    </form>
  );
}

export function MirrorToggle({ bodyId, mirrored, controllerRef }: Props & { readonly bodyId: string; readonly mirrored: boolean }) {
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="property-editor-inline">
      <div className="property-group">
        <label className="property-check is-wide">
          <input type="checkbox" checked={mirrored} onChange={(event) => {
            const result = controllerRef.current?.setMirrored(bodyId, event.currentTarget.checked);
            setError(result === undefined ? LAB_NOT_READY : result.ok ? null : describeProblem(result.diagnostics, "That change couldn't be made."));
          }} />
          <strong>Mirror surface</strong>
        </label>
      </div>
      {error !== null && <p role="alert">{error}</p>}
    </div>
  );
}
