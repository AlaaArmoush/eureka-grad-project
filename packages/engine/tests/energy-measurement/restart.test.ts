import { expect, it } from "vitest";
import { createEngine } from "../../src/index.js";
import { unwrap } from "../test-support.js";
import { checkpointAtTick60, makeFreeBall, makeScene, restartCommands, restartRunTicks, restartTick, snapshotOf, snapshotsOver, startRestartRun, writtenAsJson, type RestartEngine } from "./scene-fixtures.js";

// The state is exported at tick 60, written to JSON text and restored into a new engine, which runs 240 ticks.
// Every snapshot must equal the uninterrupted run's exactly (not within a tolerance), and Reset must give the same start.
it("restores a mixed scene from JSON text into a new engine and runs on exactly like the uninterrupted run", () => {
  const uninterrupted = startRestartRun();
  const start = writtenAsJson(snapshotOf(uninterrupted));
  const expected = snapshotsOver(uninterrupted, restartTick + restartRunTicks);

  const restored = unwrap(createEngine(makeScene("placeholder", [makeFreeBall("ball", 0, 0)], 0))) as RestartEngine;
  expect(restored.restoreRestartState(checkpointAtTick60()).ok).toBe(true);
  expect(writtenAsJson(snapshotOf(restored))).toEqual(expected[restartTick - 1]);
  snapshotsOver(restored, restartRunTicks).forEach((snapshot, index) => {
    expect(snapshot).toEqual(expected[restartTick + index]);
  });

  // The used command IDs came across, and Reset returns to the original start.
  const repeated = restored.enqueue({ ...restartCommands[0]!, targetTick: restartTick + restartRunTicks + 10 });
  expect(repeated.ok).toBe(false);
  if (!repeated.ok) {
    expect(repeated.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: "DUPLICATE_COMMAND_ID" })]));
  }
  expect(restored.reset().ok).toBe(true);
  expect(writtenAsJson(snapshotOf(restored))).toEqual(start);
});
