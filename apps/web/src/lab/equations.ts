// The numbers of a moving body's equations as they are written, in Readouts and on the canvas alike. A result is worked out from the
// numbers as written, so it can be checked by hand.
import type { DynamicBody, SnapshotBody, Vector2 } from "@eureka/contracts";
import { momentOfInertia } from "./collision-readings.js";
import { isPoint } from "./field-objects.js";
import { componentOf, equationText, measureText, parseQuantity } from "./length-units.js";

// Slower than this reads as standing still.
const STILL_SPEED_METERS_PER_SECOND = 5e-5;

export type EquationTexts = Readonly<Record<"m" | "v" | "vx" | "vy" | "I" | "ω" | "g" | "p" | "K" | "Kv" | "Kω" | "W" | "θ", string>> & {
  // Whether its spin has a part in its kinetic energy.
  readonly turns: boolean;
};

// A changing number keeps its zeros, and so its width: 2.500. Smaller than `least` it is the solver's rounding.
function steadyText(value: number, least = 0): string {
  if (Math.abs(value) <= least) {
    return "0";
  }

  // A nearly still everyday body: 0.000282 reads easier than a power of ten.
  const text = Math.abs(value) >= 1e-5 && Math.abs(value) < 1e-3 ? value.toFixed(6).replace("-", "−") : equationText(value, 4);
  const digits = text.replace("−", "");
  return text.includes("×") || digits.length > 4 || /^\d{4}$/.test(digits) ? text : `${text}${text.includes(".") ? "" : "."}${"0".repeat(Math.max(0, 5 - digits.length - (text.includes(".") ? 0 : 1)))}`;
}

// A part of a motion has the decimals of the whole, at most four.
function partText(value: number, whole: string, least: number): string {
  const text = value.toFixed(Math.min(4, whole.split(".")[1]?.length ?? 0));
  return whole.includes("×") || least === 0 ? steadyText(value, least) : Number(text) === 0 ? "0" : text.replace("-", "−");
}

export function equationTexts(body: DynamicBody, { linearMetersPerSecond: { x, y }, angularRadiansPerSecond: spin }: SnapshotBody["velocity"], gravity: Vector2): EquationTexts {
  const speed = Math.hypot(x, y);
  const least = isPoint(body) || body.massKilograms < 0.05 ? 0 : 5e-4;
  const still = speed < STILL_SPEED_METERS_PER_SECOND && !isPoint(body);
  const v = steadyText(still ? 0 : speed, least);
  const texts = {
    m: equationText(body.massKilograms, 4), v, vx: partText(still ? 0 : x, v, least), vy: partText(still ? 0 : y, v, least),
    I: equationText(momentOfInertia(body), 4), ω: steadyText(spin, least), g: equationText(Math.hypot(gravity.x, gravity.y), 4),
  };
  const written = (text: string) => parseQuantity(text) ?? 0;
  const turns = !isPoint(body) && written(texts.ω) !== 0;
  const [mass, pace] = [written(texts.m), written(v)];
  const [moving, turning] = [0.5 * mass * pace ** 2, turns ? 0.5 * written(texts.I) * written(texts.ω) ** 2 : 0];
  return {
    ...texts, turns,
    p: steadyText(mass * pace),
    K: steadyText(moving + turning), Kv: steadyText(moving), Kω: steadyText(turning),
    // Which way it moves, from the x axis; empty at rest.
    θ: v === "0" ? "" : (Number((Math.atan2(y, x) * 180 / Math.PI).toFixed(1)) + 0).toFixed(1).replace("-", "−"),
    W: steadyText(mass * written(texts.g)),
  };
}

// A force as Readouts writes it, beside the largest one on the same body.
export function forceText(newtons: number, largest: number, hasFields: boolean): string {
  const size = Math.abs(newtons);

  if (hasFields) {
    return measureText(componentOf(newtons, largest, true), 2, true).replace("-", "−");
  }

  // Under a thousandth of the largest it is the solver's rounding, and beside whole newtons already under 0.005 N.
  return size <= largest * 1e-3 || (largest >= 1 && size < 0.005) ? "0" : size < 0.1 ? equationText(newtons, 3) : newtons.toFixed(2).replace("-", "−");
}
