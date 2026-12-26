// The whole run as a CSV, made by replaying its record in an engine of its own, so the lab's engine and clock are not touched.
// Dynamic bodies only; a body that comes or goes during the run has empty cells where it is missing.
import type { Replay, Snapshot } from "@eureka/contracts";
import { createEngine, type EngineResult } from "@eureka/engine";
import { sceneHasFields } from "./length-units.js";

// Ticks replayed before the page gets a turn.
const TICKS_PER_SLICE = 2000;

const text = (value: string): string => (/[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
const cell = (value: number | undefined): string => (value === undefined ? "" : String(value));
const nextTurn = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

const LEDGER_COLUMNS: readonly [string, (snapshot: Snapshot) => number | undefined][] = [
  ["K (J)", (snapshot) => snapshot.energy?.kineticJoules],
  ["Ug (J)", (snapshot) => snapshot.energy?.gravitationalPotentialJoules],
  ["Us (J)", (snapshot) => snapshot.energy?.springPotentialJoules],
  ["work: pull (J)", (snapshot) => snapshot.userInteractionWorkJoules],
  ["work: scheduled forces (J)", (snapshot) => snapshot.sinusoidalForceWorkJoules],
  ["work: edits (J)", (snapshot) => snapshot.energy?.editedEnergyJoules],
  ["loss: friction (J)", (snapshot) => snapshot.collisionEnergyLosses?.frictionLossJoules],
  ["loss: bounce (J)", (snapshot) => snapshot.collisionEnergyLosses?.restitutionLossJoules],
  ["loss: weld (J)", (snapshot) => snapshot.collisionEnergyLosses?.weldLossJoules],
  ["loss: drag (J)", (snapshot) => snapshot.energy?.dragLossJoules],
  ["loss: spring damping (J)", (snapshot) => snapshot.energy?.springDampingLossJoules],
  ["loss: rope (J)", (snapshot) => snapshot.energy?.ropeLossJoules],
  ["residual (J)", (snapshot) => snapshot.energy?.residualJoules],
];

// Written only when the scene has fields, or an edit during the run gave it some.
const FIELD_COLUMNS: typeof LEDGER_COLUMNS = [
  ["Ue (J)", (snapshot) => snapshot.energy?.electricPotentialJoules],
  ["work: field regions (J)", (snapshot) => snapshot.fieldWorkJoules],
];

export async function runCsv(replay: Replay, names: ReadonlyMap<string, string>): Promise<EngineResult<string>> {
  const engineResult = createEngine(replay.startScene);

  if (!engineResult.ok) {
    return engineResult;
  }

  const engine = engineResult.value;
  const { fixedTimeStepSeconds, substeps } = replay.startScene.numericalProfile;
  const bodyIds = new Set(replay.startScene.bodies.flatMap((body) => (body.kind === "dynamic" ? [body.id] : [])));

  for (const { command } of replay.commands) {
    if (command.payload.kind === "addEntity" && command.payload.entity.kind === "dynamic") {
      bodyIds.add(command.payload.entity.id);
    }
  }

  const rows: string[][] = [];
  const fieldCells: string[][] = [];
  let hasFields = sceneHasFields(replay.startScene);

  function addRow(snapshot: Snapshot): void {
    const row = [String(snapshot.tick), String(snapshot.simulationTimeSeconds)];

    for (const id of bodyIds) {
      const body = snapshot.bodies.find((candidate) => candidate.id === id);
      const pushed = snapshot.contacts?.reduce((total, contact) => total + (contact.bodyAId === id || contact.bodyBId === id ? contact.normalImpulseNewtonSeconds : 0), 0);
      row.push(
        cell(body?.pose.positionMeters.x), cell(body?.pose.positionMeters.y), cell(body?.pose.angleRadians),
        cell(body?.velocity.linearMetersPerSecond.x), cell(body?.velocity.linearMetersPerSecond.y), cell(body?.velocity.angularRadiansPerSecond),
        cell(body === undefined || pushed === undefined ? undefined : pushed / fixedTimeStepSeconds),
      );
    }

    rows.push([...row, ...LEDGER_COLUMNS.map(([, read]) => cell(read(snapshot)))]);
    const fieldValues = FIELD_COLUMNS.map(([, read]) => read(snapshot));
    fieldCells.push(fieldValues.map(cell));
    hasFields ||= fieldValues.some((value) => (value ?? 0) !== 0);
  }

  let snapshot = engine.getSnapshot();

  if (!snapshot.ok) {
    engine.dispose();
    return snapshot;
  }

  const engineBuild = snapshot.value.engineBuild;
  addRow(snapshot.value);
  let next = 0;

  for (let tick = 0; tick < replay.lastTick; tick += 1) {
    for (; next < replay.commands.length && (replay.commands[next]?.acceptedAtTick ?? Infinity) <= tick; next += 1) {
      const queued = engine.enqueue(structuredClone((replay.commands[next] as Replay["commands"][number]).command));

      if (!queued.ok) {
        engine.dispose();
        return queued;
      }
    }

    const advanced = engine.advance(1);
    snapshot = advanced.ok ? engine.getSnapshot() : advanced;

    if (!snapshot.ok) {
      engine.dispose();
      return snapshot;
    }

    addRow(snapshot.value);

    if (tick % TICKS_PER_SLICE === TICKS_PER_SLICE - 1) {
      await nextTurn();
    }
  }

  engine.dispose();
  // Bodies that share a name are told apart by their IDs.
  const shown = (id: string): string => names.get(id) ?? id;
  const heading = (id: string): string => [...bodyIds].some((other) => other !== id && shown(other) === shown(id)) && shown(id) !== id ? `${shown(id)} (${id})` : shown(id);
  const columns = [
    "tick", "time (s)",
    ...[...bodyIds].flatMap((id) => ["x (m)", "y (m)", "angle (rad)", "vx (m/s)", "vy (m/s)", "omega (rad/s)", "contact force (N, impulse / tick)"].map((name) => text(`${heading(id)} ${name}`))),
    ...LEDGER_COLUMNS.map(([name]) => name),
    ...(hasFields ? FIELD_COLUMNS.map(([name]) => name) : []),
  ];
  const header = [["scene", text(replay.startScene.id)], ["engine build", text(engineBuild)], ["tick length (s)", String(fixedTimeStepSeconds)], ["substeps", String(substeps)]];
  return { ok: true, value: [...header.map((line) => line.join(",")), columns.join(","), ...rows.map((row, index) => [...row, ...(hasFields ? fieldCells[index] ?? [] : [])].join(","))].join("\n") + "\n" };
}
