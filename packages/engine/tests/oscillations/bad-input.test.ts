import { expect, it } from "vitest";
import type { RodJoint, SpringJoint } from "@eureka/contracts";
import { validateScene } from "../../src/index.js";
import { makeSpringScene } from "./scene-fixtures.js";

const spring: SpringJoint = {
  kind: "spring",
  id: "spring",
  bodyAId: "support",
  bodyBId: "ball",
  restLengthMeters: 1,
  stiffnessNewtonsPerMeter: 10,
  dampingNewtonSecondsPerMeter: 0,
};
const rod: RodJoint = { kind: "rod", id: "rod", bodyAId: "support", bodyBId: "ball", lengthMeters: 1 };

it.each([
  { name: "zero spring rest length", joint: { ...spring, restLengthMeters: 0 }, code: "OUT_OF_RANGE", field: "restLengthMeters" },
  { name: "negative spring rest length", joint: { ...spring, restLengthMeters: -1 }, code: "OUT_OF_RANGE", field: "restLengthMeters" },
  { name: "zero stiffness", joint: { ...spring, stiffnessNewtonsPerMeter: 0 }, code: "OUT_OF_RANGE", field: "stiffnessNewtonsPerMeter" },
  { name: "negative stiffness", joint: { ...spring, stiffnessNewtonsPerMeter: -10 }, code: "OUT_OF_RANGE", field: "stiffnessNewtonsPerMeter" },
  { name: "negative damping", joint: { ...spring, dampingNewtonSecondsPerMeter: -0.2 }, code: "OUT_OF_RANGE", field: "dampingNewtonSecondsPerMeter" },
  { name: "zero rod length", joint: { ...rod, lengthMeters: 0 }, code: "OUT_OF_RANGE", field: "lengthMeters" },
  { name: "negative rod length", joint: { ...rod, lengthMeters: -1 }, code: "OUT_OF_RANGE", field: "lengthMeters" },
  { name: "a spring with a missing body", joint: { ...spring, bodyBId: "missing-ball" }, code: "UNKNOWN_ENTITY_ID", field: "bodyBId" },
  { name: "a rod with a missing body", joint: { ...rod, bodyBId: "missing-ball" }, code: "UNKNOWN_ENTITY_ID", field: "bodyBId" },
])("rejects $name with $code", ({ joint, code, field }) => {
  const result = validateScene({ ...makeSpringScene("bad-input", 10, 0, 0), joints: [joint] });

  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code, path: `joints[0].${field}` })]));
  }
});
