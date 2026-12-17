// What the oscillation tools measure: a ball or box held by exactly one joint, a spring, rod or plain rope, to a fixed
// body. Pure readings from copied scenes and snapshots; no React, Pixi or engine.
import type { SceneDefinition, Snapshot, Vector2 } from "@eureka/contracts";
import { jointBodyIds } from "./authoring.js";

interface HeldBody {
  readonly bodyId: string;
  readonly jointId: string;
  // The fixed body's centre.
  readonly anchorMeters: Vector2;
}

export interface SpringOscillator extends HeldBody {
  readonly kind: "spring";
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
}

export type Oscillator = SpringOscillator | PendulumOscillator;

export interface SwingSample {
  readonly timeSeconds: number;
  // Metres from equilibrium along a spring; radians from vertical for a pendulum, positive to the right.
  readonly displacement: number;
}

export interface SwingRecord {
  readonly oscillator: Oscillator;
  readonly samples: readonly SwingSample[];
}

// The graph shows this much of a run; older samples are dropped.
export const SWING_HISTORY_SECONDS = 30;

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

    const held = { bodyId: body.id, jointId: joint.id, anchorMeters: anchor.pose.positionMeters };

    if (joint.kind !== "spring") {
      return strength === 0 ? [] : [{ ...held, kind: "pendulum", down: { x: gravity.x / strength, y: gravity.y / strength } }];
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
}

export function createSwingRecorder(): SwingRecorder {
  let records = new Map<string, { oscillator: Oscillator; samples: SwingSample[] }>();

  return {
    observe(scene, snapshot) {
      const previous = snapshot.tick === 0 ? new Map<string, never>() : records;
      records = new Map(findOscillators(scene).map((oscillator) => [oscillator.bodyId, { oscillator, samples: previous.get(oscillator.bodyId)?.samples ?? [] }]));

      for (const { oscillator, samples } of records.values()) {
        const body = snapshot.bodies.find((candidate) => candidate.id === oscillator.bodyId);

        if (body === undefined) {
          continue;
        }

        samples.push({ timeSeconds: snapshot.simulationTimeSeconds, displacement: displacementOf(oscillator, body.pose.positionMeters) });

        while (samples[0] !== undefined && samples[0].timeSeconds < snapshot.simulationTimeSeconds - SWING_HISTORY_SECONDS) {
          samples.shift();
        }
      }
    },
    read: () => new Map([...records].map(([bodyId, record]) => [bodyId, { oscillator: record.oscillator, samples: record.samples.slice() }])),
  };
}
