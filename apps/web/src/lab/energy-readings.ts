// What the Energy tab shows: the energy channels of the whole scene or of one body, read from a snapshot, and the run's history of
// them. The engine's ledger is for the whole scene, so a single body's K, Ug, Us and Ue are computed here from its mass, pose
// and velocity, the springs attached to it and the charges and planets around it; its losses and work are not booked per body, so they are left out.
import type { Body, DynamicBody, Joint, SceneDefinition, Snapshot, Vector2 } from "@eureka/contracts";
import { electricStrength, gravityStrength } from "@eureka/engine";
import { oncePerScene } from "./authoring.js";
import { momentOfInertia } from "./collision-readings.js";
import { measureText } from "./length-units.js";
import { findOscillators } from "./oscillation-readings.js";
import { trackLinePixels } from "./tracks.js";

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

// Until fromZero adds it to the rest, a body's energy in the planets' gravity is kept apart: it counts from infinity, not from a height.
export interface BodyEnergyChannels extends EnergyChannels {
  readonly planet?: number;
  // How much its Ug grows with each metre of height.
  readonly weightNewtons: number;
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

type BodyChannels = { kinetic: number; gravitational: number; spring: number; electric?: number; planet?: number; weightNewtons: number };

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
        weightNewtons: -body.massKilograms * gravity.y,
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

// What heights are counted from: for one body its rest level, for the whole scene the lowest Ug each body has had in the run.
export interface EnergyZeros {
  readonly restLevels: ReadonlyMap<string, number>;
  readonly lowest: ReadonlyMap<string, number>;
}

// A box lies on its longer side. Resting things sink into a surface, and ropes give, by less than this share of the reach.
const reachOf = (shape: DynamicBody["shape"]): number => shape.kind === "circle" ? shape.radiusMeters : Math.min(shape.widthMeters, shape.heightMeters) / 2;
const SINK_SHARE = 0.1;

const oscillatorsOf = oncePerScene(findOscillators);

// The lowest a body's centre can get from where it is: hanging straight down from a fixed point, else lying at the lowest end of the
// fixed surface below it, else y = 0. It depends on the scene and not on the fall, so a falling body's total energy stays level.
function restLevel({ id, shape }: DynamicBody, { x, y }: Vector2, scene: SceneDefinition): number {
  const { x: sideways, y: upward } = scene.environment.gravityMetersPerSecondSquared;

  // Nothing rests on a surface below it where gravity is tilted or points up.
  if (sideways !== 0 || upward >= 0) {
    return 0;
  }

  const swing = oscillatorsOf(scene).find(({ bodyId }) => bodyId === id);
  const reach = reachOf(shape);
  const levels = swing?.kind === "pendulum" ? [swing.anchorMeters.y - swing.lengthMeters] : scene.bodies.flatMap((body): number[] => {
    if (body.kind !== "static" || body.shape.kind === "circle") {
      return [];
    }

    const { positionMeters: place, angleRadians } = body.pose;

    if (body.shape.kind === "box") {
      const [cosine, sine] = [Math.abs(Math.cos(angleRadians)), Math.abs(Math.sin(angleRadians))];
      const [halfWidth, halfHeight] = [body.shape.widthMeters / 2, body.shape.heightMeters / 2];
      // The lower end of the side that faces up.
      const top = cosine >= sine ? cosine * halfHeight - sine * halfWidth : sine * halfWidth - cosine * halfHeight;
      return Math.abs(x - place.x) <= cosine * halfWidth + sine * halfHeight ? [place.y + top + reach] : [];
    }

    // These points have y down.
    const line = trackLinePixels(body.shape, angleRadians, 1);
    const across = line.map((point) => place.x + point.x);
    return x >= Math.min(...across) && x <= Math.max(...across) ? [place.y - Math.max(...line.map((point) => point.y)) + reach] : [];
  });
  const below = levels.filter((level) => level <= y + SINK_SHARE * reach);
  return below.length === 0 ? 0 : Math.max(...below);
}

// Undefined bodyId means the whole scene, whose Ug is the sum of the bodies', each counted from y = 0 or its lowest place below that. A
// planet's gravity counts from infinity, so it is below zero and added as it is. The engine's ledger always counts from y = 0.
export function fromZero(sample: EnergySample, { restLevels, lowest }: EnergyZeros, bodyId: string | undefined): EnergyChannels | undefined {
  if (bodyId !== undefined) {
    const channels = sample.bodies.get(bodyId);
    return channels && { ...channels, gravitational: channels.gravitational - channels.weightNewtons * (restLevels.get(bodyId) ?? 0) + (channels.planet ?? 0) };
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
  observe(snapshot: Snapshot, sample: EnergySample, scene: SceneDefinition, runTicks: number): void;
  // The whole run so far, also what comes after the tick shown.
  read(): readonly EnergySample[];
  // From every observation and not only the kept samples.
  zeros(): EnergyZeros;
}

interface Low {
  readonly tick: number;
  readonly id: string;
  readonly value: number;
}

export function createEnergyRecorder(): EnergyRecorder {
  let samples: { readonly tick: number; readonly sample: EnergySample }[] = [];
  let interval = FIRST_INTERVAL_TICKS;
  // The furthest tick observed.
  let furthest = 0;
  // Each time a body's lowest Ug fell, and each rest level it has had: a body that gets below one goes on to the next, in one step.
  let lows: Low[] = [];
  let levels: Low[] = [];
  let lowest = new Map<string, number>();
  let restLevels = new Map<string, number>();

  // Later ones are lower.
  const latest = (kept: readonly Low[]) => new Map(kept.map(({ id, value }) => [id, value]));

  return {
    observe({ tick, bodies }, sample, scene, runTicks) {
      const end = Math.max(tick, runTicks);
      const startsOver = tick === 0 && runTicks === 0;

      if (startsOver || furthest > end) {
        samples = startsOver ? [] : samples.filter((kept) => kept.tick <= end);
        lows = startsOver ? [] : lows.filter((kept) => kept.tick <= end);
        levels = startsOver ? [] : levels.filter((kept) => kept.tick <= end);
        lowest = latest(lows);
        restLevels = latest(levels);
        furthest = end;
      }

      if (startsOver) {
        interval = FIRST_INTERVAL_TICKS;
      }

      furthest = Math.max(furthest, tick);

      for (const [id, { gravitational }] of sample.bodies) {
        if (gravitational < (lowest.get(id) ?? Infinity)) {
          lows.push({ tick, id, value: gravitational });
          lowest.set(id, gravitational);
        }
      }

      const placeOf = new Map(bodies.map(({ id, pose }) => [id, pose.positionMeters]));

      for (const body of scene.bodies) {
        const place = placeOf.get(body.id);
        const level = restLevels.get(body.id);

        if (body.kind === "dynamic" && place !== undefined && (level === undefined || place.y < level - SINK_SHARE * reachOf(body.shape))) {
          const next = restLevel(body, place, scene);

          if (level === undefined || next < level) {
            levels.push({ tick, id: body.id, value: next });
            restLevels.set(body.id, next);
          }
        }
      }

      const last = samples.at(-1);

      if (last !== undefined && tick - last.tick < interval) {
        return;
      }

      samples.push({ tick, sample });

      if (samples.length > MOST_SAMPLES) {
        samples = samples.filter((_, index) => index % 2 === 0);
        interval *= 2;
      }
    },
    read: () => samples.map((kept) => kept.sample),
    zeros: () => ({ restLevels, lowest }),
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
