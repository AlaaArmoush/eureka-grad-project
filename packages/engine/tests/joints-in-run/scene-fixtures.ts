import type { CommandPayload, Joint } from "@eureka/contracts";
import type { Engine } from "../../src/index.js";
import { snapshotOf } from "../energy-measurement/scene-fixtures.js";

// Sends one change for the run's current tick; the next advance applies it.
export function sendNow(engine: Engine, payload: CommandPayload) {
  const tick = snapshotOf(engine).tick;
  return engine.enqueue({ commandVersion: 1, id: `change-${tick}-${payload.kind}`, targetTick: tick, payload });
}

export function add(joint: Joint): CommandPayload {
  return { kind: "addJoint", joint };
}
