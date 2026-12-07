import { expect, it } from "vitest";
import type { SceneDefinition } from "@eureka/contracts";
import { validateScene } from "../../src/index.js";
import { makeBlock, makeInclineScene } from "./scene-fixtures.js";

const angle = 30 * (Math.PI / 180);
const material = { restitution: 0, staticFrictionCoefficient: 0.5, kineticFrictionCoefficient: 0.2 };

const negativeInertia = makeInclineScene("negative-inertia", angle, { ...makeBlock("block", material), momentOfInertiaKilogramMetersSquared: -0.1 }, 0.25);
const slidingAboveStatic = makeInclineScene("sliding-above-static", angle, makeBlock("block", { ...material, kineticFrictionCoefficient: 0.6 }), 0.25);
const ropeToNothing: SceneDefinition = {
  ...makeInclineScene("rope-to-nothing", angle, makeBlock("block", material), 0.25),
  joints: [{ kind: "rope", id: "rope", bodyAId: "block", bodyBId: "missing-weight", lengthMeters: 1 }],
};

it.each([
  { scene: negativeInertia, code: "OUT_OF_RANGE", path: "bodies[0].momentOfInertiaKilogramMetersSquared" },
  { scene: slidingAboveStatic, code: "OUT_OF_RANGE", path: "bodies[0].material.kineticFrictionCoefficient" },
  { scene: ropeToNothing, code: "UNKNOWN_ENTITY_ID", path: "joints[0].bodyBId", entityId: "missing-weight" },
])("rejects $scene.id with $code", ({ scene, code, path, entityId }) => {
  const result = validateScene(scene);

  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code, path, ...(entityId === undefined ? {} : { entityId }) })]));
  }
});
