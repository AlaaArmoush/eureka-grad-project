// Turns a stored demonstration and one choice of settings into a scene and a view. The one generic builder: no question has code of its own.
import type { ChallengeView, DemonstrationNumber, SavedDemonstration, SceneDefinition } from "./index.js";

type Settings = Readonly<Record<string, string>>;

// A fixed number, or offset + scale × the chosen value of one setting.
function resolveNumber(value: DemonstrationNumber, settings: Settings): number {
  if (typeof value === "number") {
    return value;
  }

  return value.offset + value.scale * Number(settings[value.parameter]);
}

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

// The object (or list) holding the last part of a dot path, and that part; undefined when a step is missing.
export function bindingTarget(scene: SceneDefinition, path: string): { readonly holder: Record<string, unknown>; readonly key: string } | undefined {
  const parts = path.split(".");
  const key = parts.pop() ?? "";
  let holder: unknown = scene;

  for (const part of parts) {
    holder = typeof holder === "object" && holder !== null && Object.hasOwn(holder, part) ? (holder as Record<string, unknown>)[part] : undefined;
  }

  return typeof holder === "object" && holder !== null && Object.hasOwn(holder, key) ? { holder: holder as Record<string, unknown>, key } : undefined;
}

// Build the starting scene of one setup. Settings and bindings must already be checked.
export function buildDemonstrationScene(demonstration: SavedDemonstration, settings: Settings): SceneDefinition {
  const scene = structuredClone(demonstration.scene);

  for (const binding of demonstration.bindings) {
    const target = bindingTarget(scene, binding.path);

    if (target === undefined) {
      throw new Error(`Binding path ${binding.path} is not in the scene.`);
    }

    if ("setting" in binding) {
      target.holder[target.key] = binding.offset + binding.scale * Number(settings[binding.setting]);
    } else {
      const speed = Number(settings[binding.speedSetting]);
      const angle = radians((binding.angleOffset ?? 0) + (binding.angleScale ?? 1) * Number(settings[binding.angleSetting]));
      target.holder[target.key] = { x: speed * Math.cos(angle), y: speed * Math.sin(angle) };
    }
  }

  return { ...scene, id: scene.id.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (token: string, key: string) => settings[key] ?? token) };
}

// A view around the given world box, wide enough to read and never so wide that a flight becomes a thin strip.
export function frameAround(xMin: number, xMax: number, yMin: number, yMax: number, pixelsPerMeter: number): ChallengeView {
  const width = Math.max(xMax - xMin, (yMax - yMin) * 1.6);
  const height = Math.max(yMax - yMin, width / 3.2);

  return {
    centerWorldMeters: { x: (xMin + xMax) / 2, y: (yMin + yMax) / 2 },
    widthMeters: width,
    heightMeters: height,
    pixelsPerMeter,
  };
}

// The view that shows the whole ideal flight of one setup, from the formulas named in DemonstrationFlight.
export function demonstrationFrame(demonstration: SavedDemonstration, settings: Settings): ChallengeView {
  const { flight, marginsMeters, pixelsPerMeter } = demonstration.framing;

  if (flight.kind === "fixed") {
    return frameAround(-marginsMeters.left, flight.widthMeters + marginsMeters.right, -marginsMeters.bottom, flight.heightMeters + marginsMeters.top, pixelsPerMeter);
  }

  const speed = resolveNumber(flight.speedMetersPerSecond, settings);
  const gravity = resolveNumber(flight.gravityMetersPerSecondSquared, settings);
  let range: number;
  let peak: number;

  if (flight.kind === "level") {
    const angle = radians(resolveNumber(flight.angleDegrees, settings));
    range = Math.max(0, speed * speed * Math.sin(2 * angle) / gravity);
    peak = (speed * Math.sin(angle)) ** 2 / (2 * gravity);
  } else {
    const height = resolveNumber(flight.heightMeters, settings);
    range = speed * Math.sqrt(2 * height / gravity);
    peak = height;
  }

  return frameAround(-marginsMeters.left, range + marginsMeters.right, -marginsMeters.bottom, peak + marginsMeters.top, pixelsPerMeter);
}
