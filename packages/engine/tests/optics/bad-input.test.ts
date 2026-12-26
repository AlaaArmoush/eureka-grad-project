import { expect, it } from "vitest";
import type { GlassElement, LensElement, LightElement, MirrorElement, OpticalElement } from "@eureka/contracts";
import { validateScene, type Engine } from "../../src/index.js";
import { unwrap } from "../test-support.js";
import { advanceTo, glassIndex, makeBall, makeScene, oneRayLight, withEngine } from "./scene-fixtures.js";

const light: LightElement = oneRayLight("light", { x: 0, y: 0 }, 0);
const mirror: MirrorElement = { id: "mirror", kind: "mirror", centerMeters: { x: 2, y: 0 }, angleRadians: Math.PI, lengthMeters: 1 };
const goodOptics: readonly OpticalElement[] = [light, mirror];

// Moves well above the light and the mirror.
const ball = { ...makeBall("ball", { x: 0, y: 2 }, 0.1), velocity: { linearMetersPerSecond: { x: 0.5, y: 0 }, angularRadiansPerSecond: 0 } };
const goodScene = makeScene({ optics: goodOptics, bodies: [ball] });

const slab: GlassElement = { id: "slab", kind: "glass", centerMeters: { x: 0, y: -2 }, angleRadians: 0, shape: { kind: "block", widthMeters: 1, heightMeters: 1 }, refractiveIndex: glassIndex };
const lens: LensElement = { id: "lens", kind: "lens", centerMeters: { x: 1, y: 0 }, angleRadians: 0, heightMeters: 1, focalLengthMeters: 1 };

interface BadInput {
  readonly name: string;
  readonly code: string;
  readonly path: string;
  readonly optics: readonly OpticalElement[];
}

// The faulty element comes first; overlapping glass is named at the later piece.
it.each<BadInput>([
  { name: "a refractive index below 1", code: "OUT_OF_RANGE", path: "optics[0].refractiveIndex", optics: [{ ...slab, refractiveIndex: 0.9 }, ...goodOptics] },
  { name: "a focal length of zero", code: "OUT_OF_RANGE", path: "optics[0].focalLengthMeters", optics: [{ ...lens, focalLengthMeters: 0 }, ...goodOptics] },
  { name: "a reflectivity above 1", code: "OUT_OF_RANGE", path: "optics[0].reflectivity", optics: [{ ...mirror, reflectivity: 1.1 }, light] },
  // A circle of radius 1 m has no chord longer than 2 m.
  { name: "a mirror longer than its circle allows", code: "OUT_OF_RANGE", path: "optics[0].lengthMeters", optics: [{ ...mirror, radiusMeters: 1, lengthMeters: 2.5 }, light] },
  { name: "a light with no rays", code: "INVALID_INTEGER", path: "optics[0].rayCount", optics: [{ ...light, rayCount: 0 }, mirror] },
  { name: "overlapping glass", code: "INVALID_INITIAL_OVERLAP", path: "optics[1]", optics: [slab, { ...slab, id: "second-slab", centerMeters: { x: 0.5, y: -2 } }, ...goodOptics] },
  { name: "a nonfinite angle", code: "NONFINITE_NUMBER", path: "optics[0].angleRadians", optics: [{ ...mirror, angleRadians: Number.NaN }, light] },
])("refuses $name in a scene and as a command, leaving a running engine unchanged", ({ code, path, optics }) => {
  const refusedAt = (at: string) => ({ ok: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code, path: at })]) as unknown });

  expect(validateScene({ ...goodScene, optics })).toEqual(refusedAt(path));

  withEngine(goodScene, (untouched) => {
    withEngine(goodScene, (running) => {
      const expectUnchanged = (tick: number) => {
        const stateAt = (engine: Engine) => ({ snapshot: advanceTo(engine, tick), scene: unwrap(engine.copyScene()) });
        expect(stateAt(running)).toEqual(stateAt(untouched));
      };

      advanceTo(running, 30);
      expect(running.enqueue({ commandVersion: 1, id: "bad-command", targetTick: 30, payload: { kind: "setOptics", optics } })).toEqual(refusedAt(`payload.${path}`));

      expectUnchanged(30);
      expectUnchanged(60);
    });
  });
});
