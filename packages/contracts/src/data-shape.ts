// The small JSON-shape language every stored record (challenge, demonstration) is checked with, because it arrives as untrusted data.
import type { Diagnostic } from "./index.js";

export type Shape =
  | { readonly kind: "string" }
  | { readonly kind: "number" }
  | { readonly kind: "boolean" }
  | { readonly kind: "exactly"; readonly value: string | number | boolean }
  | { readonly kind: "oneOf"; readonly values: readonly string[] }
  | { readonly kind: "orNull"; readonly shape: Shape }
  | { readonly kind: "listOf"; readonly item: Shape }
  | { readonly kind: "record"; readonly fields: Readonly<Record<string, Shape>> }
  | { readonly kind: "mapOf"; readonly value: Shape }
  | { readonly kind: "variants"; readonly tag: string; readonly cases: Readonly<Record<string, Shape>> }
  | { readonly kind: "anyOf"; readonly description: string; readonly shapes: readonly Shape[] }
  | { readonly kind: "optional"; readonly shape: Shape };

export const TEXT: Shape = { kind: "string" };
export const NUMBER: Shape = { kind: "number" };
export const FLAG: Shape = { kind: "boolean" };
export const exactly = (value: string | number | boolean): Shape => ({ kind: "exactly", value });
export const oneOf = (...values: string[]): Shape => ({ kind: "oneOf", values });
export const orNull = (shape: Shape): Shape => ({ kind: "orNull", shape });
export const listOf = (item: Shape): Shape => ({ kind: "listOf", item });
export const record = (fields: Record<string, Shape>): Shape => ({ kind: "record", fields });
// An object whose keys are free (such as measurement ids) and whose values all have one shape.
export const mapOf = (value: Shape): Shape => ({ kind: "mapOf", value });
export const variants = (tag: string, cases: Record<string, Shape>): Shape => ({ kind: "variants", tag, cases });
// A value that may have any one of several shapes, such as a fixed number or a setting reference.
export const anyOf = (description: string, ...shapes: Shape[]): Shape => ({ kind: "anyOf", description, shapes });
export const optional = (shape: Shape): Shape => ({ kind: "optional", shape });

export const VECTOR = record({ x: NUMBER, y: NUMBER });
export const POSE = record({ positionMeters: VECTOR, angleRadians: NUMBER });
export const MATERIAL = record({ restitution: NUMBER, staticFrictionCoefficient: optional(NUMBER), kineticFrictionCoefficient: optional(NUMBER), sticky: optional(FLAG) });
export const TOPIC = oneOf("projectiles", "collisions", "rotationFriction", "oscillations", "energyMeasurement", "fields", "optics");
export const NUMERICAL_PROFILE = record({
  fixedTimeStepSeconds: NUMBER,
  substeps: NUMBER,
  restitutionSpeedThresholdMetersPerSecond: optional(NUMBER),
  scales: record({ lengthMeters: NUMBER, massKilograms: NUMBER, timeSeconds: NUMBER }),
});
// The lab's display switches, in Inspector order. Adding a key here adds it to the store, the Inspector and saved records.
export const OVERLAY_KEYS = ["trail", "velocity", "components", "momentum", "forces", "protractor", "normals", "virtualRays", "events", "fieldArrows", "equipotentials", "grid", "labels"] as const;
export const OVERLAYS = record(Object.fromEntries(OVERLAY_KEYS.map((key) => [key, optional(FLAG)])));

// Keep this in step with SceneDefinition in index.ts.
export const SCENE = record({
  schemaVersion: exactly(1),
  id: TEXT,
  revision: NUMBER,
  seed: NUMBER,
  numericalProfile: NUMERICAL_PROFILE,
  environment: record({ gravityMetersPerSecondSquared: VECTOR, linearDragKilogramsPerSecond: NUMBER, movingBodiesCollide: optional(FLAG) }),
  bodies: listOf(variants("kind", {
    dynamic: record({
      id: TEXT,
      kind: exactly("dynamic"),
      shape: variants("kind", {
        circle: record({ kind: exactly("circle"), radiusMeters: NUMBER }),
        box: record({ kind: exactly("box"), widthMeters: NUMBER, heightMeters: NUMBER }),
      }),
      massKilograms: NUMBER,
      material: MATERIAL,
      color: optional(TEXT),
      name: optional(TEXT),
      pose: POSE,
      velocity: record({ linearMetersPerSecond: VECTOR, angularRadiansPerSecond: NUMBER }),
      momentOfInertiaKilogramMetersSquared: optional(NUMBER),
      chargeCoulombs: optional(NUMBER),
      point: optional(exactly(true)),
      mirrored: optional(exactly(true)),
    }),
    static: record({
      id: TEXT,
      kind: exactly("static"),
      shape: variants("kind", {
        box: record({ kind: exactly("box"), widthMeters: NUMBER, heightMeters: NUMBER }),
        circle: record({ kind: exactly("circle"), radiusMeters: NUMBER }),
        track: record({
          kind: exactly("track"),
          pieces: listOf(variants("kind", {
            straight: record({ kind: exactly("straight"), lengthMeters: NUMBER }),
            arc: record({ kind: exactly("arc"), radiusMeters: NUMBER, turnRadians: NUMBER }),
          })),
        }),
      }),
      material: MATERIAL,
      color: optional(TEXT),
      name: optional(TEXT),
      pose: POSE,
      chargeCoulombs: optional(NUMBER),
      attractingMassKilograms: optional(NUMBER),
      mirrored: optional(exactly(true)),
    }),
  })),
  triggers: listOf(record({ id: TEXT, kind: exactly("target"), shape: record({ kind: exactly("circle"), radiusMeters: NUMBER }), pose: POSE, name: optional(TEXT) })),
  sinusoidalForces: optional(listOf(record({
    forceVersion: exactly(1),
    id: TEXT,
    bodyId: TEXT,
    amplitudeNewtons: VECTOR,
    applicationOffsetMeters: optional(VECTOR),
    angularFrequencyRadiansPerSecond: NUMBER,
    startTimeSeconds: NUMBER,
    endTimeSeconds: NUMBER,
  }))),
  joints: optional(listOf(variants("kind", {
    pin: record({ kind: exactly("pin"), id: TEXT, name: optional(TEXT), bodyId: TEXT, anchorMeters: VECTOR }),
    rope: record({
      kind: exactly("rope"),
      id: TEXT,
      name: optional(TEXT),
      bodyAId: TEXT,
      bodyBId: TEXT,
      lengthMeters: NUMBER,
      pulley: optional(record({ bodyId: TEXT, wrap: oneOf("clockwise", "counterclockwise") })),
    }),
    spring: record({ kind: exactly("spring"), id: TEXT, name: optional(TEXT), bodyAId: TEXT, bodyBId: TEXT, restLengthMeters: NUMBER, stiffnessNewtonsPerMeter: NUMBER, dampingNewtonSecondsPerMeter: NUMBER }),
    rod: record({ kind: exactly("rod"), id: TEXT, name: optional(TEXT), bodyAId: TEXT, bodyBId: TEXT, lengthMeters: NUMBER }),
  }))),
  regions: optional(listOf(record({
    id: TEXT,
    name: optional(TEXT),
    centerMeters: VECTOR,
    widthMeters: NUMBER,
    heightMeters: NUMBER,
    electricFieldNewtonsPerCoulomb: optional(VECTOR),
    magneticFieldTeslas: optional(NUMBER),
  }))),
  optics: optional(listOf(variants("kind", {
    light: record({ kind: exactly("light"), id: TEXT, name: optional(TEXT), centerMeters: VECTOR, angleRadians: NUMBER, rayCount: NUMBER, beamWidthMeters: NUMBER, spreadRadians: NUMBER, wavelengthMeters: optional(anyOf("a wavelength or \"white\"", NUMBER, exactly("white"))), sizeMeters: optional(NUMBER), off: optional(exactly(true)), turnsOnAt: optional(TEXT) }),
    mirror: record({ kind: exactly("mirror"), id: TEXT, name: optional(TEXT), centerMeters: VECTOR, angleRadians: NUMBER, lengthMeters: NUMBER, radiusMeters: optional(NUMBER), reflectivity: optional(NUMBER) }),
    lens: record({ kind: exactly("lens"), id: TEXT, name: optional(TEXT), centerMeters: VECTOR, angleRadians: NUMBER, heightMeters: NUMBER, focalLengthMeters: NUMBER }),
    glass: record({
      kind: exactly("glass"),
      id: TEXT,
      name: optional(TEXT),
      centerMeters: VECTOR,
      angleRadians: NUMBER,
      shape: variants("kind", {
        block: record({ kind: exactly("block"), widthMeters: NUMBER, heightMeters: NUMBER }),
        prism: record({ kind: exactly("prism"), sideMeters: NUMBER, apexRadians: NUMBER }),
      }),
      refractiveIndex: NUMBER,
      dispersionMetersSquared: optional(NUMBER),
    }),
    sensor: record({ kind: exactly("sensor"), id: TEXT, name: optional(TEXT), centerMeters: VECTOR, angleRadians: NUMBER, lengthMeters: NUMBER }),
  }))),
  texts: optional(listOf(record({ id: TEXT, text: TEXT, positionMeters: VECTOR, heightMeters: NUMBER, angleRadians: NUMBER, color: TEXT }))),
});

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function checkRecord(value: unknown, fields: Readonly<Record<string, Shape>>, path: string, problems: Diagnostic[]): void {
  if (!isRecord(value)) {
    problems.push({ code: "INVALID_SHAPE", path, message: "Expected an object." });
    return;
  }

  for (const [name, fieldShape] of Object.entries(fields)) {
    const fieldPath = path === "" ? name : `${path}.${name}`;

    if (!Object.hasOwn(value, name)) {
      if (fieldShape.kind === "optional") {
        continue;
      }

      problems.push({ code: "MISSING_FIELD", path: fieldPath, message: `"${name}" is required.` });
    } else {
      checkShape(value[name], fieldShape, fieldPath, problems);
    }
  }

  for (const name of Object.keys(value)) {
    if (!Object.hasOwn(fields, name)) {
      problems.push({ code: "UNKNOWN_FIELD", path: path === "" ? name : `${path}.${name}`, message: `"${name}" is not a field of this record.` });
    }
  }
}

export function checkShape(value: unknown, shape: Shape, path: string, problems: Diagnostic[]): void {
  const report = (message: string): void => {
    problems.push({ code: "INVALID_SHAPE", path, message });
  };

  switch (shape.kind) {
    case "string":
      if (typeof value !== "string") {
        report("Expected text.");
      }
      return;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) {
        report("Expected a finite number.");
      }
      return;
    case "boolean":
      if (typeof value !== "boolean") {
        report("Expected true or false.");
      }
      return;
    case "exactly":
      if (value !== shape.value) {
        report(`Expected ${JSON.stringify(shape.value)}.`);
      }
      return;
    case "oneOf":
      if (typeof value !== "string" || !shape.values.includes(value)) {
        report(`Expected one of: ${shape.values.join(", ")}.`);
      }
      return;
    case "orNull":
      if (value !== null) {
        checkShape(value, shape.shape, path, problems);
      }
      return;
    case "listOf":
      if (!Array.isArray(value)) {
        report("Expected a list.");
        return;
      }

      value.forEach((item: unknown, index: number) => {
        checkShape(item, shape.item, `${path}[${index}]`, problems);
      });
      return;
    case "record":
      checkRecord(value, shape.fields, path, problems);
      return;
    case "mapOf":
      if (!isRecord(value)) {
        report("Expected an object.");
        return;
      }

      for (const [name, item] of Object.entries(value)) {
        checkShape(item, shape.value, `${path}.${name}`, problems);
      }
      return;
    case "variants": {
      const tag = isRecord(value) ? value[shape.tag] : undefined;
      const chosen = typeof tag === "string" && Object.hasOwn(shape.cases, tag) ? shape.cases[tag] : undefined;

      if (chosen === undefined) {
        report(`"${shape.tag}" must be one of: ${Object.keys(shape.cases).join(", ")}.`);
        return;
      }

      checkShape(value, chosen, path, problems);
      return;
    }
    case "optional":
      checkShape(value, shape.shape, path, problems);
      return;
    case "anyOf":
      if (!shape.shapes.some((candidate) => {
        const trial: Diagnostic[] = [];
        checkShape(value, candidate, path, trial);
        return trial.length === 0;
      })) {
        report(`Expected ${shape.description}.`);
      }
      return;
  }
}
