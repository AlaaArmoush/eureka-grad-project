// What the oscillation tools measure: a ball or box held by exactly one joint, a spring, rod or plain rope, to a fixed
// body. Pure readings from copied scenes and snapshots; no React, Pixi or engine.
import type { SceneDefinition, Snapshot, Vector2 } from "@eureka/contracts";
import { jointBodyIds, oncePerScene } from "./authoring.js";

interface HeldBody {
  readonly bodyId: string;
  readonly jointId: string;
  readonly massKilograms: number;
  // The fixed body and its centre.
  readonly anchorBodyId: string;
  readonly anchorMeters: Vector2;
}

export interface SpringOscillator extends HeldBody {
  readonly kind: "spring";
  readonly stiffnessNewtonsPerMeter: number;
  // Anchor to body where the forces balance: L0 + m·g along the spring / k.
  readonly equilibriumLengthMeters: number;
  // Up counts as positive for an upright spring, right for a level one.
  readonly upright: boolean;
  // 1 when the positive direction is away from the anchor.
  readonly outwardSign: 1 | -1;
}

export interface PendulumOscillator extends HeldBody {
  readonly kind: "pendulum";
  // Unit direction of gravity, where the pendulum hangs at rest.
  readonly down: Vector2;
  readonly lengthMeters: number;
  readonly gravityMetersPerSecondSquared: number;
}

export type Oscillator = SpringOscillator | PendulumOscillator;

interface SwingSample {
  readonly timeSeconds: number;
  // Metres from equilibrium along a spring; radians from vertical for a pendulum, positive to the right.
  readonly displacement: number;
}

export interface SwingRecord {
  readonly oscillator: Oscillator;
  // The time the last full swing took.
  readonly periodSeconds: number | undefined;
  // Complete swings since the run began, each back to where the body started.
  readonly fullSwings: number;
}

// A pass counts only after the body went at least this far from equilibrium (metres or radians), and at least this
// share of its largest swing: one at rest, or damped until it looks still, is not counted.
const PASS_DEPTH = 1e-6;
const PASS_DEPTH_SHARE = 0.01;

export function findOscillators(scene: SceneDefinition): Oscillator[] {
  const joints = scene.joints ?? [];
  const gravity = scene.environment.gravityMetersPerSecondSquared;
  const strength = Math.hypot(gravity.x, gravity.y);

  return scene.bodies.flatMap((body): Oscillator[] => {
    const holding = joints.filter((joint) => jointBodyIds(joint).includes(body.id));
    const [joint] = holding;

    if (body.kind !== "dynamic" || holding.length !== 1 || joint === undefined || joint.kind === "pin" || (joint.kind === "rope" && joint.pulley !== undefined)) {
      return [];
    }

    const anchor = scene.bodies.find((candidate) => candidate.id === (joint.bodyAId === body.id ? joint.bodyBId : joint.bodyAId));

    if (anchor?.kind !== "static") {
      return [];
    }

    const held = { bodyId: body.id, jointId: joint.id, massKilograms: body.massKilograms, anchorBodyId: anchor.id, anchorMeters: anchor.pose.positionMeters };

    if (joint.kind !== "spring") {
      return strength === 0 ? [] : [{ ...held, kind: "pendulum", down: { x: gravity.x / strength, y: gravity.y / strength }, lengthMeters: joint.lengthMeters, gravityMetersPerSecondSquared: strength }];
    }

    const line = { x: body.pose.positionMeters.x - anchor.pose.positionMeters.x, y: body.pose.positionMeters.y - anchor.pose.positionMeters.y };
    const length = Math.hypot(line.x, line.y);

    if (length === 0) {
      return [];
    }

    const gravityAlong = (gravity.x * line.x + gravity.y * line.y) / length;
    const upright = Math.abs(line.y) > Math.abs(line.x);
    return [{
      ...held,
      kind: "spring",
      stiffnessNewtonsPerMeter: joint.stiffnessNewtonsPerMeter,
      equilibriumLengthMeters: joint.restLengthMeters + body.massKilograms * gravityAlong / joint.stiffnessNewtonsPerMeter,
      upright,
      outwardSign: (upright ? line.y : line.x) > 0 ? 1 : -1,
    }];
  });
}

export function displacementOf(oscillator: Oscillator, positionMeters: Vector2): number {
  const line = { x: positionMeters.x - oscillator.anchorMeters.x, y: positionMeters.y - oscillator.anchorMeters.y };

  if (oscillator.kind === "spring") {
    return oscillator.outwardSign * (Math.hypot(line.x, line.y) - oscillator.equilibriumLengthMeters);
  }

  const { down } = oscillator;
  return Math.atan2(down.x * line.y - down.y * line.x, down.x * line.x + down.y * line.y);
}

export interface SwingRecorder {
  // Take one tick's snapshot and the scene it ran with. Tick 0 starts the record over.
  observe(scene: SceneDefinition, snapshot: Snapshot): void;
  // Each oscillating body's record so far, by body ID.
  read(): ReadonlyMap<string, SwingRecord>;
  // A copy of the record to come back to, and the way back to it (the timeline's seek).
  save(): SwingRecorderState;
  load(saved: SwingRecorderState): void;
}

export type SwingRecorderState = ReadonlyMap<string, LiveRecord>;

interface LiveRecord extends SwingRecord {
  periodSeconds: number | undefined;
  fullSwings: number;
  last: SwingSample | undefined;
  // When it last passed equilibrium in the positive direction.
  lastPassSeconds: number | undefined;
  // The side it went far enough to since the last pass, so the next pass counts.
  side: -1 | 0 | 1;
  // Half swings: how many passes either way, the wait before the first, the last one's time and the time between the last two.
  passes: number;
  startSeconds: number | undefined;
  firstWaitSeconds: number;
  lastEitherSeconds: number;
  halfSeconds: number | undefined;
  largestDisplacement: number;
}

// The values that set a body's swing; when an edit during a run changes them, its timing starts over.
function swingSettings(oscillator: Oscillator): string {
  const own = oscillator.kind === "spring" ? [oscillator.stiffnessNewtonsPerMeter, oscillator.equilibriumLengthMeters] : [oscillator.lengthMeters, oscillator.gravityMetersPerSecondSquared, oscillator.down.x, oscillator.down.y];
  return [...own, oscillator.massKilograms, oscillator.anchorMeters.x, oscillator.anchorMeters.y].map((value) => value.toFixed(9)).join();
}

// Count each pass through equilibrium, timed by a straight line within the tick; the period is timed on the positive ones.
function recordPass(record: LiveRecord, sample: SwingSample): void {
  const before = record.last;
  record.startSeconds ??= sample.timeSeconds;
  record.largestDisplacement = Math.max(record.largestDisplacement, Math.abs(sample.displacement));
  const depth = Math.max(PASS_DEPTH, PASS_DEPTH_SHARE * record.largestDisplacement);

  if (before === undefined && Math.abs(sample.displacement) <= depth) {
    // It starts at equilibrium, which is a pass.
    record.passes = 1;
    record.lastEitherSeconds = sample.timeSeconds;
  } else if (before !== undefined && record.side !== 0 && sample.displacement * record.side <= 0) {
    // A pendulum going over the top jumps between 180° and −180° without passing its lowest point: half a turn, but not a pass to time.
    const overTop = record.oscillator.kind === "pendulum" && Math.abs(sample.displacement - before.displacement) >= Math.PI;
    const share = overTop ? 1 : -before.displacement / (sample.displacement - before.displacement);
    const passSeconds = before.timeSeconds + share * (sample.timeSeconds - before.timeSeconds);

    if (record.side < 0 && !overTop) {
      record.periodSeconds = record.lastPassSeconds === undefined ? undefined : passSeconds - record.lastPassSeconds;
      record.lastPassSeconds = passSeconds;
    }

    if (record.passes === 0) {
      record.firstWaitSeconds = passSeconds - record.startSeconds;
    } else {
      record.halfSeconds = passSeconds - record.lastEitherSeconds;
    }

    record.passes += 1;
    record.lastEitherSeconds = passSeconds;
    record.side = 0;
  }

  if (Math.abs(sample.displacement) > depth) {
    record.side = sample.displacement < 0 ? -1 : 1;
  }

  if (record.halfSeconds !== undefined) {
    const sincePass = Math.min(sample.timeSeconds - record.lastEitherSeconds, record.halfSeconds);
    record.fullSwings = Math.max(record.fullSwings, Math.floor((record.passes - 1 + (record.firstWaitSeconds + sincePass) / record.halfSeconds) / 2));
  }
}

const copyRecords = (records: SwingRecorderState): Map<string, LiveRecord> => new Map([...records].map(([bodyId, record]) => [bodyId, { ...record }]));

export function createSwingRecorder(): SwingRecorder {
  let records = new Map<string, LiveRecord>();
  const oscillatorsOf = oncePerScene(findOscillators);

  return {
    observe(scene, snapshot) {
      const previous: typeof records = snapshot.tick === 0 ? new Map() : records;
      records = new Map(oscillatorsOf(scene).map((oscillator) => {
        const kept = previous.get(oscillator.bodyId);
        const timing = { periodSeconds: undefined, lastPassSeconds: undefined, fullSwings: 0, side: 0 as const, passes: 0, startSeconds: undefined, firstWaitSeconds: 0, lastEitherSeconds: 0, halfSeconds: undefined, largestDisplacement: 0 };
        const retimed = kept !== undefined && kept.oscillator !== oscillator && swingSettings(kept.oscillator) !== swingSettings(oscillator);
        return [oscillator.bodyId, { last: undefined, ...timing, ...kept, ...(retimed ? timing : {}), oscillator }];
      }));

      for (const record of records.values()) {
        const body = snapshot.bodies.find((candidate) => candidate.id === record.oscillator.bodyId);

        if (body === undefined) {
          continue;
        }

        const sample = { timeSeconds: snapshot.simulationTimeSeconds, displacement: displacementOf(record.oscillator, body.pose.positionMeters) };
        recordPass(record, sample);
        record.last = sample;
      }
    },
    read: () => copyRecords(records),
    save: () => copyRecords(records),
    load: (saved) => {
      records = copyRecords(saved);
    },
  };
}
