// What the oscillation tools measure: a ball or box held by exactly one joint, a spring, rod or plain rope, to a fixed
// body. Pure readings from copied scenes and snapshots; no React, Pixi or engine.
import type { SceneDefinition, Snapshot, SnapshotBody, Vector2 } from "@eureka/contracts";
import { jointBodyIds } from "./authoring.js";
import { momentOfInertia } from "./collision-readings.js";

interface HeldBody {
  readonly bodyId: string;
  readonly jointId: string;
  readonly massKilograms: number;
  readonly inertiaKilogramMetersSquared: number;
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

export interface SwingSample {
  readonly timeSeconds: number;
  // Metres from equilibrium along a spring; radians from vertical for a pendulum, positive to the right.
  readonly displacement: number;
  // ½mv² + ½Iω².
  readonly kineticJoules: number;
  // Zero at equilibrium: ½k·displacement² for a spring (gravity included), mgL(1 − cos θ) for a pendulum.
  readonly potentialJoules: number;
}

export interface SwingRecord {
  readonly oscillator: Oscillator;
  readonly tickSeconds: number;
  readonly samples: readonly SwingSample[];
  // The most KE + PE the body has had in this run.
  readonly peakJoules: number;
  // When the body last passed equilibrium in the positive direction, oldest first: enough passes to time TIMED_SWINGS.
  readonly passTimesSeconds: readonly number[];
  // Complete swings since the first of this run's passes.
  readonly fullSwings: number;
}

// The graph shows this much of a run, 30 s of an everyday scene; older samples are dropped.
export const SWING_HISTORY_TICKS = 1800;
// Timing this many swings and dividing is how a period is measured by hand.
export const TIMED_SWINGS = 10;
// A pass counts only after the body went at least this far below equilibrium (metres or radians), and at least this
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

    const held = { bodyId: body.id, jointId: joint.id, massKilograms: body.massKilograms, inertiaKilogramMetersSquared: momentOfInertia(body), anchorBodyId: anchor.id, anchorMeters: anchor.pose.positionMeters };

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

function readSwing(oscillator: Oscillator, body: SnapshotBody, timeSeconds: number): SwingSample {
  const displacement = displacementOf(oscillator, body.pose.positionMeters);
  const { linearMetersPerSecond: velocity, angularRadiansPerSecond: spin } = body.velocity;
  const line = { x: body.pose.positionMeters.x - oscillator.anchorMeters.x, y: body.pose.positionMeters.y - oscillator.anchorMeters.y };
  // A pendulum's height above its lowest point equals L(1 − cos θ), and stays right for a slack rope.
  const potentialJoules = oscillator.kind === "spring"
    ? 0.5 * oscillator.stiffnessNewtonsPerMeter * displacement ** 2
    : oscillator.massKilograms * oscillator.gravityMetersPerSecondSquared * (oscillator.lengthMeters - (line.x * oscillator.down.x + line.y * oscillator.down.y));

  return {
    timeSeconds,
    displacement,
    kineticJoules: 0.5 * oscillator.massKilograms * (velocity.x ** 2 + velocity.y ** 2) + 0.5 * oscillator.inertiaKilogramMetersSquared * spin ** 2,
    potentialJoules,
  };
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

export interface LiveRecord extends SwingRecord {
  readonly samples: SwingSample[];
  passTimesSeconds: number[];
  fullSwings: number;
  peakJoules: number;
  // Far enough below equilibrium since the last pass, so the next pass counts.
  below: boolean;
  largestDisplacement: number;
}

// The values that set a body's swing; when an edit during a run changes them, its timing starts over.
function swingSettings(oscillator: Oscillator): string {
  const own = oscillator.kind === "spring" ? [oscillator.stiffnessNewtonsPerMeter, oscillator.equilibriumLengthMeters] : [oscillator.lengthMeters, oscillator.gravityMetersPerSecondSquared, oscillator.down.x, oscillator.down.y];
  return [...own, oscillator.massKilograms, oscillator.anchorMeters.x, oscillator.anchorMeters.y].map((value) => value.toFixed(9)).join();
}

// Count a pass from negative to positive displacement, timed by a straight line within the tick.
function recordPass(record: LiveRecord, sample: SwingSample): void {
  const before = record.samples.at(-1);

  if (record.below && before !== undefined && sample.displacement >= 0) {
    record.below = false;

    // A pendulum going over the top jumps from −180° to 180° without passing its lowest point.
    if (record.oscillator.kind === "spring" || sample.displacement - before.displacement < Math.PI) {
      const share = -before.displacement / (sample.displacement - before.displacement);
      record.fullSwings += record.passTimesSeconds.length === 0 ? 0 : 1;
      record.passTimesSeconds = [...record.passTimesSeconds, before.timeSeconds + share * (sample.timeSeconds - before.timeSeconds)].slice(-TIMED_SWINGS - 1);
    }
  }

  record.largestDisplacement = Math.max(record.largestDisplacement, Math.abs(sample.displacement));
  record.below ||= sample.displacement < -Math.max(PASS_DEPTH, PASS_DEPTH_SHARE * record.largestDisplacement);
}

const copyRecords = (records: SwingRecorderState): Map<string, LiveRecord> => new Map([...records].map(([bodyId, record]) => [bodyId, { ...record, samples: record.samples.slice(), passTimesSeconds: record.passTimesSeconds.slice() }]));

export function createSwingRecorder(): SwingRecorder {
  let records = new Map<string, LiveRecord>();

  return {
    observe(scene, snapshot) {
      const previous: typeof records = snapshot.tick === 0 ? new Map() : records;
      records = new Map(findOscillators(scene).map((oscillator) => {
        const kept = previous.get(oscillator.bodyId);
        const timing = { passTimesSeconds: [], fullSwings: 0, below: false, largestDisplacement: 0 };
        const retimed = kept !== undefined && swingSettings(kept.oscillator) !== swingSettings(oscillator);
        return [oscillator.bodyId, { samples: [], peakJoules: 0, ...timing, ...kept, ...(retimed ? timing : {}), oscillator, tickSeconds: scene.numericalProfile.fixedTimeStepSeconds }];
      }));

      for (const record of records.values()) {
        const { oscillator, samples } = record;
        const body = snapshot.bodies.find((candidate) => candidate.id === oscillator.bodyId);

        if (body === undefined) {
          continue;
        }

        const sample = readSwing(oscillator, body, snapshot.simulationTimeSeconds);
        recordPass(record, sample);
        samples.push(sample);
        record.peakJoules = Math.max(record.peakJoules, sample.kineticJoules + sample.potentialJoules);

        while (samples[0] !== undefined && samples[0].timeSeconds < snapshot.simulationTimeSeconds - SWING_HISTORY_TICKS * record.tickSeconds) {
          samples.shift();
        }
      }
    },
    read: () => new Map([...records].map(([bodyId, record]) => [bodyId, { ...record, samples: record.samples.slice() }])),
    // Samples are never changed once taken, so the lists are copied and the samples shared.
    save: () => copyRecords(records),
    load: (saved) => {
      records = copyRecords(saved);
    },
  };
}
