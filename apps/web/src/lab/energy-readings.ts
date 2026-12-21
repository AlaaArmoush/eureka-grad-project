// What the Energy tab shows: the energy channels of the whole scene or of one body, read from a snapshot, and the run's history of
// them. The engine's ledger is for the whole scene, so a single body's K, Ug and Us are computed here from its mass, pose and
// velocity and the springs attached to it; its losses and work are not booked per body, so they are left out.
import type { Body, Joint, Snapshot, Vector2 } from "@eureka/contracts";
import { momentOfInertia } from "./collision-readings.js";

export interface EnergyChannels {
  readonly kinetic: number;
  readonly gravitational: number;
  readonly spring: number;
  // Every loss channel summed; only the scene has it.
  readonly thermal?: number;
  // Pull, scheduled forces and edits; only the scene has it.
  readonly work?: number;
}

export interface EnergySample {
  readonly timeSeconds: number;
  // Undefined when the snapshot has no ledger.
  readonly scene: EnergyChannels | undefined;
  readonly bodies: ReadonlyMap<string, EnergyChannels>;
}

export interface EnergyReading {
  readonly label: string;
  readonly joules: number;
}

// The loss channels, each as the engine reported it.
export function lossReadings(snapshot: Snapshot): EnergyReading[] {
  const collisions = snapshot.collisionEnergyLosses;
  const ledger = snapshot.energy;
  return [
    { label: "Friction", joules: collisions?.frictionLossJoules ?? 0 },
    { label: "Bounce", joules: collisions?.restitutionLossJoules ?? 0 },
    { label: "Weld", joules: collisions?.weldLossJoules ?? 0 },
    { label: "Drag", joules: ledger?.dragLossJoules ?? 0 },
    { label: "Spring damping", joules: ledger?.springDampingLossJoules ?? 0 },
    { label: "Rope", joules: ledger?.ropeLossJoules ?? 0 },
  ];
}

// The energy put in from outside, each as the engine reported it.
export function workReadings(snapshot: Snapshot): EnergyReading[] {
  return [
    { label: "Your pull", joules: snapshot.userInteractionWorkJoules ?? 0 },
    { label: "Scheduled forces", joules: snapshot.sinusoidalForceWorkJoules ?? 0 },
    { label: "Edits", joules: snapshot.energy?.editedEnergyJoules ?? 0 },
  ];
}

const sum = (readings: readonly EnergyReading[]): number => readings.reduce((total, { joules }) => total + joules, 0);

// K + Ug + Us + Thermal: it stays level unless something is put in from outside.
export function totalJoules({ kinetic, gravitational, spring, thermal = 0 }: EnergyChannels): number {
  return kinetic + gravitational + spring + thermal;
}

type BodyChannels = { kinetic: number; gravitational: number; spring: number };

// Springs join body centres; each end takes the spring's whole energy.
export function readEnergy(snapshot: Snapshot, bodies: readonly Body[], joints: readonly Joint[], gravity: Vector2): EnergySample {
  const live = new Map(snapshot.bodies.map((body) => [body.id, body]));
  const perBody = new Map<string, BodyChannels>();

  for (const body of bodies) {
    const moving = live.get(body.id);

    if (body.kind === "dynamic" && moving !== undefined) {
      const { linearMetersPerSecond: velocity, angularRadiansPerSecond: spin } = moving.velocity;
      const { x, y } = moving.pose.positionMeters;
      perBody.set(body.id, {
        kinetic: 0.5 * body.massKilograms * (velocity.x ** 2 + velocity.y ** 2) + 0.5 * momentOfInertia(body) * spin ** 2,
        gravitational: -body.massKilograms * (gravity.x * x + gravity.y * y),
        spring: 0,
      });
    }
  }

  for (const joint of joints) {
    const a = joint.kind === "spring" ? live.get(joint.bodyAId) : undefined;
    const b = joint.kind === "spring" ? live.get(joint.bodyBId) : undefined;

    if (joint.kind === "spring" && a !== undefined && b !== undefined) {
      const stretch = Math.hypot(a.pose.positionMeters.x - b.pose.positionMeters.x, a.pose.positionMeters.y - b.pose.positionMeters.y) - joint.restLengthMeters;

      for (const id of [joint.bodyAId, joint.bodyBId]) {
        const channels = perBody.get(id);

        if (channels !== undefined) {
          channels.spring += 0.5 * joint.stiffnessNewtonsPerMeter * stretch ** 2;
        }
      }
    }
  }

  const ledger = snapshot.energy;
  return {
    timeSeconds: snapshot.simulationTimeSeconds,
    scene: ledger === undefined ? undefined : {
      kinetic: ledger.kineticJoules,
      gravitational: ledger.gravitationalPotentialJoules,
      spring: ledger.springPotentialJoules,
      thermal: sum(lossReadings(snapshot)),
      work: sum(workReadings(snapshot)),
    },
    bodies: perBody,
  };
}

// Each body's Ug counted from y = 0, or from the lowest centre it has had in the run if that went below y = 0, so it is never negative and
// a hanging pendulum trades K and Ug. The scene's Ug is the sum of the bodies'. The engine's ledger always counts from y = 0.
export function fromLowest(sample: EnergySample, lowest: ReadonlyMap<string, number>): EnergySample {
  const bodies = new Map([...sample.bodies].map(([id, channels]) => [id, { ...channels, gravitational: channels.gravitational - Math.min(0, lowest.get(id) ?? 0) }]));
  const gravitational = [...bodies.values()].reduce((total, channels) => total + channels.gravitational, 0);
  return { ...sample, bodies, scene: sample.scene === undefined ? undefined : { ...sample.scene, gravitational } };
}

// A new sample at least this far after the last, doubled each time the history is halved, so a long run stays small.
const FIRST_INTERVAL_SECONDS = 1 / 30;
const MOST_SAMPLES = 1500;

export interface EnergyRecorder {
  // Take one snapshot's reading; runTicks is the furthest tick on the timeline. Tick 0 of a new run starts the history over, and
  // what lies past the timeline's end, a future an edit gave up, is dropped.
  observe(tick: number, sample: EnergySample, runTicks: number): void;
  // Up to the tick last observed; a rewind hides what came after it without forgetting it.
  read(): readonly EnergySample[];
  // The lowest Ug (−m g·r) each body has had up to that tick, from every observation and not only the kept samples.
  lowest(): ReadonlyMap<string, number>;
}

export function createEnergyRecorder(): EnergyRecorder {
  let samples: { readonly tick: number; readonly sample: EnergySample }[] = [];
  let interval = FIRST_INTERVAL_SECONDS;
  let now = 0;
  // Each time a body's lowest Ug fell.
  let lows: { readonly tick: number; readonly id: string; readonly value: number }[] = [];

  function lowest(): Map<string, number> {
    const found = new Map<string, number>();

    for (const { tick, id, value } of lows) {
      if (tick <= now) {
        found.set(id, Math.min(value, found.get(id) ?? Infinity));
      }
    }

    return found;
  }

  return {
    observe(tick, sample, runTicks) {
      if (tick === 0 && runTicks === 0) {
        samples = [];
        interval = FIRST_INTERVAL_SECONDS;
        lows = [];
      }

      const end = Math.max(tick, runTicks);
      samples = samples.filter((kept) => kept.tick <= end);
      lows = lows.filter((kept) => kept.tick <= end);
      now = tick;
      const low = lowest();

      for (const [id, { gravitational }] of sample.bodies) {
        if (gravitational < (low.get(id) ?? Infinity)) {
          lows.push({ tick, id, value: gravitational });
        }
      }

      const last = samples.at(-1);

      if (tick === 0 || (last !== undefined && sample.timeSeconds - last.sample.timeSeconds < interval)) {
        return;
      }

      samples.push({ tick, sample });

      if (samples.length > MOST_SAMPLES) {
        samples = samples.filter((_, index) => index % 2 === 0);
        interval *= 2;
      }
    },
    read: () => samples.filter((kept) => kept.tick <= now).map((kept) => kept.sample),
    lowest,
  };
}

// A value for a readout: "—" when missing, a true minus sign, and no "−0.00".
export function formatJoules(joules: number | undefined, decimals = Math.abs(joules ?? 0) < 100 ? 2 : 1): string {
  if (joules === undefined || !Number.isFinite(joules)) {
    return "—";
  }

  const text = joules.toFixed(decimals);
  return Number(text) === 0 ? (0).toFixed(decimals) : text.replace("-", "−");
}
