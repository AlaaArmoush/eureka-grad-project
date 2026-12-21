import { expect, it } from "vitest";
import type { Body, RestartState, TrackPiece } from "@eureka/contracts";
import { validateScene } from "../../src/index.js";
import { unwrap } from "../test-support.js";
import { checkpointAtTick60, makeFreeBall, makeScene, restartRunTicks, restartTick, snapshotOf, snapshotsOver, startRestartRun, writtenAsJson } from "./scene-fixtures.js";

const trackBody = (pieces: TrackPiece[]): Body => ({ id: "track", kind: "static", shape: { kind: "track", pieces }, material: { restitution: 0 }, pose: { positionMeters: { x: 0, y: 0 }, angleRadians: 0 } });

// Pieces join end to end with the same heading by construction, so the one way left to break a join is a piece that has no length or turn.
it.each([
  { name: "no pieces", pieces: [], path: "bodies[1].shape.pieces" },
  { name: "a zero-length piece", pieces: [{ kind: "straight", lengthMeters: 1 }, { kind: "straight", lengthMeters: 0 }], path: "bodies[1].shape.pieces[1].lengthMeters" },
  { name: "a negative-length piece", pieces: [{ kind: "straight", lengthMeters: -1 }], path: "bodies[1].shape.pieces[0].lengthMeters" },
  { name: "a zero arc radius", pieces: [{ kind: "arc", radiusMeters: 0, turnRadians: 1 }], path: "bodies[1].shape.pieces[0].radiusMeters" },
  { name: "a negative arc radius", pieces: [{ kind: "arc", radiusMeters: -2, turnRadians: 1 }], path: "bodies[1].shape.pieces[0].radiusMeters" },
  { name: "an arc that does not turn", pieces: [{ kind: "arc", radiusMeters: 2, turnRadians: 0 }], path: "bodies[1].shape.pieces[0].turnRadians" },
] satisfies { name: string; pieces: TrackPiece[]; path: string }[])("rejects a track with $name", ({ pieces, path }) => {
  const result = validateScene(makeScene("bad-track", [makeFreeBall("ball", 0, 1), trackBody(pieces)], 0));

  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: "OUT_OF_RANGE", path })]));
  }
});

// The first number found inside the engine-owned part of the state.
function firstNumberPath(value: unknown, path: string): string | undefined {
  if (typeof value === "number") {
    return path;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, inner] of Object.entries(value)) {
      const found = firstNumberPath(inner, Array.isArray(value) ? `${path}[${key}]` : `${path}.${key}`);
      if (found !== undefined) {
        return found;
      }
    }
  }
  return undefined;
}

function withNonfiniteWorldNumber(state: RestartState): RestartState {
  const path = firstNumberPath(state.world, "world");
  if (path === undefined) {
    throw new Error("The restart state's world holds no number.");
  }
  const copy = structuredClone(state) as unknown as Record<string, unknown>;
  const keys = path.replace(/\[(\d+)\]/g, ".$1").split(".");
  const last = keys.pop() as string;
  const holder = keys.reduce<Record<string, unknown>>((inner, key) => inner[key] as Record<string, unknown>, copy);
  holder[last] = Number.POSITIVE_INFINITY;
  return copy as unknown as RestartState;
}

const queuedEditIndex = (state: RestartState) => state.pendingCommands.findIndex((entry) => entry.command.id === "queued-edit");

// Every bad state is refused with a typed diagnostic, and the engine, running at tick 60, goes on exactly as an engine never offered the state.
it.each([
  { name: "an unknown engine build", code: "UNSUPPORTED_RESTART_STATE", path: "engineBuild", bad: (state: RestartState) => ({ ...state, engineBuild: "no-such-build" }) },
  { name: "an unknown checkpoint version", code: "UNSUPPORTED_RESTART_STATE", path: "checkpointVersion", bad: (state: RestartState) => ({ ...state, checkpointVersion: 2 }) as unknown as RestartState },
  { name: "a nonfinite tick", code: "NONFINITE_NUMBER", path: "tick", bad: (state: RestartState) => ({ ...state, tick: Number.POSITIVE_INFINITY }) },
  { name: "a nonfinite number in the world", code: "NONFINITE_NUMBER", path: "world", bad: withNonfiniteWorldNumber },
  {
    name: "a queued command naming a missing body",
    code: "UNKNOWN_ENTITY_ID",
    path: "pendingCommands[",
    bad: (state: RestartState) => ({
      ...state,
      pendingCommands: state.pendingCommands.map((entry) => entry.command.id === "queued-edit" && entry.command.payload.kind === "editBody"
        ? { ...entry, command: { ...entry.command, payload: { ...entry.command.payload, bodyId: "missing-body" } } }
        : entry),
    }),
  },
])("refuses $name with $code and leaves a running engine unchanged", ({ code, path, bad }) => {
  const state = checkpointAtTick60();
  expect(queuedEditIndex(state)).toBeGreaterThanOrEqual(0);
  const untouched = startRestartRun();
  const expected = snapshotsOver(untouched, restartTick + restartRunTicks);

  const running = startRestartRun();
  unwrap(running.advance(restartTick));
  const result = running.restoreRestartState(bad(state));

  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code, path: expect.stringContaining(path) })]));
  }
  expect(writtenAsJson(snapshotOf(running))).toEqual(expected[restartTick - 1]);
  snapshotsOver(running, restartRunTicks).forEach((snapshot, index) => {
    expect(snapshot).toEqual(expected[restartTick + index]);
  });
});
