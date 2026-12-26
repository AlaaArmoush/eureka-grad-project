import { expect, it } from "vitest";
import type { CommandPayload } from "@eureka/contracts";
import { createEngine, validateScene } from "../../src/index.js";
import { advanceTo, makeFreeBall, makeScene } from "../energy-measurement/scene-fixtures.js";
import { unwrap } from "../test-support.js";
import { add, sendNow } from "./scene-fixtures.js";

// A pinned pulley with its rope, and beside it a loose disk above "a" and "b", which stay 1 m apart.
const small = { shape: { kind: "circle", radiusMeters: 0.1 } } as const;
const scene = makeScene("joint-changes", [
  makeFreeBall("pulley", 0, 0),
  makeFreeBall("weight-a", -0.25, -2, small),
  makeFreeBall("weight-b", 0.25, -2, small),
  makeFreeBall("loose-disk", 5, 0),
  makeFreeBall("a", 4.5, -2, small),
  makeFreeBall("b", 5.5, -2, small),
], 0, {
  joints: [
    { kind: "pin", id: "axle", bodyId: "pulley", anchorMeters: { x: 0, y: 0 } },
    { kind: "rope", id: "rope", bodyAId: "weight-a", bodyBId: "weight-b", lengthMeters: 4 + Math.PI * 0.25, pulley: { bodyId: "pulley", wrap: "clockwise" } },
  ],
});
const ends = { id: "new", bodyAId: "a", bodyBId: "b" };

const refused: { name: string; payload: CommandPayload; code: string; path: string }[] = [
  { name: "a duplicate ID", payload: add({ ...ends, kind: "rope", id: "rope", lengthMeters: 1 }), code: "DUPLICATE_ENTITY_ID", path: "payload.joint.id" },
  { name: "an unknown body", payload: add({ ...ends, kind: "rope", bodyBId: "missing", lengthMeters: 1 }), code: "UNKNOWN_ENTITY_ID", path: "payload.joint.bodyBId" },
  { name: "a rope shorter than the distance", payload: add({ ...ends, kind: "rope", lengthMeters: 0.8 }), code: "OUT_OF_RANGE", path: "payload.joint.lengthMeters" },
  { name: "a rod of the wrong length", payload: add({ ...ends, kind: "rod", lengthMeters: 1.2 }), code: "OUT_OF_RANGE", path: "payload.joint.lengthMeters" },
  { name: "a rope over an unpinned pulley", payload: add({ ...ends, kind: "rope", lengthMeters: 6, pulley: { bodyId: "loose-disk", wrap: "clockwise" } }), code: "INVALID_BODY_KIND", path: "payload.joint.pulley.bodyId" },
  { name: "a NaN stiffness", payload: add({ ...ends, kind: "spring", restLengthMeters: 1, stiffnessNewtonsPerMeter: Number.NaN, dampingNewtonSecondsPerMeter: 0 }), code: "NONFINITE_NUMBER", path: "payload.joint.stiffnessNewtonsPerMeter" },
  { name: "removing the pin a pulley needs", payload: { kind: "removeEntity", entityId: "axle" }, code: "INVALID_BODY_KIND", path: "payload.entityId" },
];

it.each(refused)("refuses $name and leaves the run unchanged", ({ payload, code, path }) => {
  const engine = unwrap(createEngine(unwrap(validateScene(scene))));
  advanceTo(engine, 10);
  const before = unwrap(engine.exportRestartState());
  const result = sendNow(engine, payload);

  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code, path })]));
  }
  expect(unwrap(engine.exportRestartState())).toEqual(before);
});
