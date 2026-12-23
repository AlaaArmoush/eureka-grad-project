// What the Energy tab shows: the energy channels of the whole scene or of one body, read from a snapshot, and the run's history of
// them. The engine's ledger is for the whole scene, so a single body's K, Ug, Us and Ue are computed here from its mass, pose
// and velocity, the springs attached to it and the charges and planets around it; its losses and work are not booked per body, so they are left out.
import type { Body, Joint, Snapshot, Vector2 } from "@eureka/contracts";
import { electricStrength, gravityStrength } from "@eureka/engine";
import { momentOfInertia } from "./collision-readings.js";
import { measureText } from "./length-units.js";

export type EnergyChannelId = "kinetic" | "gravitational" | "spring" | "electric" | "thermal" | "work" | "total";

export interface EnergyChannels {
  readonly kinetic: number;
  readonly gravitational: number;
  readonly spring: number;
  // Missing when nothing in the scene is charged.
  readonly electric?: number;
  // Every loss channel summed; only the scene has it.
  readonly thermal?: number;
  // Pull, scheduled forces, field regions and edits; only the scene has it.
  readonly work?: number;
}

// Until fromLowest adds it to the rest, a body's energy in the planets' gravity is kept apart: it counts from infinity, not from a height.
export interface BodyEnergyChannels extends EnergyChannels {
  readonly planet?: number;
}

export interface EnergySample {
  readonly timeSeconds: number;
  // Undefined when the snapshot has no ledger.
  readonly scene: EnergyChannels | undefined;
  readonly bodies: ReadonlyMap<string, BodyEnergyChannels>;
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
    { label: "Field regions", joules: snapshot.fieldWorkJoules ?? 0 },
    { label: "Edits", joules: snapshot.energy?.editedEnergyJoules ?? 0 },
  ];
}

const sum = (readings: readonly EnergyReading[]): number => readings.reduce((total, { joules }) => total + joules, 0);

// K + Ug + Us + Ue + Thermal: it stays level unless something is put in from outside.
export function totalJoules({ kinetic, gravitational, spring, electric = 0, thermal = 0 }: EnergyChannels): number {
  return kinetic + gravitational + spring + electric + thermal;
}

type BodyChannels = { kinetic: number; gravitational: number; spring: number; electric?: number; planet?: number };

// Springs join body centres; each end takes the spring's whole energy. A pair of charges is shared equally between two moving ones and
// belongs whole to one moving near a fixed one, so the bodies' Ue add up to the scene's.
export function readEnergy(snapshot: Snapshot, bodies: readonly Body[], joints: readonly Joint[], gravity: Vector2): EnergySample {
  const live = new Map(snapshot.bodies.map((body) => [body.id, body]));
  const perBody = new Map<string, BodyChannels>();
  const charged = bodies.some((body) => (body.chargeCoulombs ?? 0) !== 0);

  for (const body of bodies) {
    const moving = live.get(body.id);

    if (body.kind === "dynamic" && moving !== undefined) {
      const { linearMetersPerSecond: velocity, angularRadiansPerSecond: spin } = moving.velocity;
      const { x, y } = moving.pose.positionMeters;
      perBody.set(body.id, {
        kinetic: 0.5 * body.massKilograms * (velocity.x ** 2 + velocity.y ** 2) + 0.5 * momentOfInertia(body) * spin ** 2,
        gravitational: -body.massKilograms * (gravity.x * x + gravity.y * y),
        spring: 0,
        ...(charged ? { electric: 0 } : {}),
      });
    }
  }

  for (const [id, channels] of perBody) {
    const body = bodies.find((candidate) => candidate.id === id) as Body;

    for (const other of bodies) {
      const electric = other === body ? 0 : electricStrength(body, other);
      const gravitational = other === body ? 0 : gravityStrength(body, other);
      const from = live.get(id)?.pose.positionMeters;
      const to = live.get(other.id)?.pose.positionMeters;

      if ((electric === 0 && gravitational === 0) || from === undefined || to === undefined) {
        continue;
      }

      const distance = Math.hypot(from.x - to.x, from.y - to.y);

      if (electric !== 0) {
        channels.electric = (channels.electric ?? 0) + electric / distance * (other.kind === "dynamic" ? 0.5 : 1);
      }

      if (gravitational !== 0) {
        channels.planet = (channels.planet ?? 0) + gravitational / distance;
      }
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
      ...(charged ? { electric: ledger.electricPotentialJoules ?? 0 } : {}),
      thermal: sum(lossReadings(snapshot)),
      work: sum(workReadings(snapshot)),
    },
    bodies: perBody,
  };
}

// Each body's Ug counted from y = 0, or from the lowest centre it has had in the run if that went below y = 0, so it is never negative and
// a hanging pendulum trades K and Ug. A planet's gravity counts from infinity, so it is below zero and added as it is. The scene's Ug is the sum of the bodies'. The engine's ledger always counts from y = 0.
// Undefined bodyId means the whole scene.
export function fromLowest(sample: EnergySample, lowest: ReadonlyMap<string, number>, bodyId: string | undefined): EnergyChannels | undefined {
  if (bodyId !== undefined) {
    const channels = sample.bodies.get(bodyId);
    return channels && { ...channels, gravitational: channels.gravitational - Math.min(0, lowest.get(bodyId) ?? 0) + (channels.planet ?? 0) };
  }

  if (sample.scene === undefined) {
    return undefined;
  }

  let gravitational = 0;

  for (const [id, channels] of sample.bodies) {
    gravitational += channels.gravitational - Math.min(0, lowest.get(id) ?? 0) + (channels.planet ?? 0);
  }

  return { ...sample.scene, gravitational };
}

// A new sample at least this far after the last, doubled each time the history is halved, so a long run stays small.
const FIRST_INTERVAL_TICKS = 2;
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
  let interval = FIRST_INTERVAL_TICKS;
  let now = 0;
  // Each time a body's lowest Ug fell.
  let lows: { readonly tick: number; readonly id: string; readonly value: number }[] = [];
  // The furthest tick observed, and the lowest values up to `now`: while the run only goes on, neither has to be looked for in the lists.
  let furthest = 0;
  let low = new Map<string, number>();

  function lowestAt(tick: number): Map<string, number> {
    const found = new Map<string, number>();

    for (const kept of lows) {
      if (kept.tick <= tick) {
        found.set(kept.id, Math.min(kept.value, found.get(kept.id) ?? Infinity));
      }
    }

    return found;
  }

  return {
    observe(tick, sample, runTicks) {
      const end = Math.max(tick, runTicks);
      const startsOver = tick === 0 && runTicks === 0;

      if (startsOver) {
        samples = [];
        interval = FIRST_INTERVAL_TICKS;
        lows = [];
      } else if (furthest > end) {
        samples = samples.filter((kept) => kept.tick <= end);
        lows = lows.filter((kept) => kept.tick <= end);
      }

      if (startsOver || tick < furthest || now < furthest) {
        low = lowestAt(tick);
      }

      furthest = startsOver ? 0 : Math.max(tick, Math.min(furthest, end));
      now = tick;

      for (const [id, { gravitational }] of sample.bodies) {
        if (gravitational < (low.get(id) ?? Infinity)) {
          lows.push({ tick, id, value: gravitational });
          low.set(id, gravitational);
        }
      }

      const last = samples.at(-1);

      if (tick === 0 || (last !== undefined && tick - last.tick < interval)) {
        return;
      }

      samples.push({ tick, sample });

      if (samples.length > MOST_SAMPLES) {
        samples = samples.filter((_, index) => index % 2 === 0);
        interval *= 2;
      }
    },
    read: () => samples.filter((kept) => kept.tick <= now).map((kept) => kept.sample),
    lowest: () => low,
  };
}

// A value for a readout: "—" when missing, a true minus sign, no "−0.00", and powers of ten in a scene with fields.
export function formatJoules(joules: number | undefined, hasFields = false, decimals = Math.abs(joules ?? 0) < 100 ? 2 : 1): string {
  if (joules === undefined || !Number.isFinite(joules)) {
    return "—";
  }

  const text = measureText(joules, decimals, hasFields);
  return !hasFields && Number(text) === 0 ? (0).toFixed(decimals) : text.replace("-", "−");
}
