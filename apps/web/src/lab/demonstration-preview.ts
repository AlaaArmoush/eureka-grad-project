import type { DynamicBody, SceneDefinition, Snapshot, Vector2 } from "@eureka/contracts";
import { createEngine } from "@eureka/engine";

// The whole scene's energy when the run ends: where it is, what friction, bounces and the like took, and what forces put in.
export interface PreviewEnergy {
  readonly kineticJoules: number;
  readonly gravityJoules: number;
  readonly springJoules: number;
  readonly lostJoules: number;
  readonly workInJoules: number;
}

function sceneEnergy(snapshot: Snapshot): PreviewEnergy | undefined {
  const ledger = snapshot.energy;

  if (ledger === undefined) {
    return undefined;
  }

  const hits = snapshot.collisionEnergyLosses;

  return {
    kineticJoules: ledger.kineticJoules,
    gravityJoules: ledger.gravitationalPotentialJoules,
    springJoules: ledger.springPotentialJoules,
    lostJoules: ledger.dragLossJoules + ledger.springDampingLossJoules + ledger.ropeLossJoules + (hits === undefined ? 0 : hits.restitutionLossJoules + hits.frictionLossJoules + hits.weldLossJoules),
    workInJoules: (snapshot.userInteractionWorkJoules ?? 0) + (snapshot.sinusoidalForceWorkJoules ?? 0),
  };
}

// What the Curriculum page shows for one ball after "Run both".
export interface PreviewBall {
  readonly id: string;
  readonly massKilograms: number;
  readonly speedMetersPerSecond: number;
  readonly angleDegrees: number;
  readonly trail: readonly Vector2[];
  // The body's angle at each trail point, in radians.
  readonly angles: readonly number[];
  readonly landed: boolean;
  readonly flightTimeSeconds: number;
  readonly rangeMeters: number;
  readonly peakHeightMeters: number;
  readonly velocityBefore: Vector2;
  readonly velocityAfter: Vector2;
  readonly spinAfterRadiansPerSecond: number;
  // The joined group the ball ended in, if any.
  readonly groupId: string | undefined;
  // The scene's energy at the end of the run, the same on every ball.
  readonly energy: PreviewEnergy | undefined;
}

// 12 s of an everyday scene.
const MAXIMUM_PREVIEW_TICKS = 720;

// Run a scene headlessly until every ball touches a surface, or for runSeconds when given, collecting each ball's path.
// This uses the same engine as the lab and never draws or advances any visible controller.
export function runPreview(scene: SceneDefinition, runSeconds?: number): readonly PreviewBall[] | undefined {
  const engineResult = createEngine(structuredClone(scene));

  if (!engineResult.ok) {
    return undefined;
  }

  const engine = engineResult.value;

  try {
    const balls = scene.bodies.filter((body): body is DynamicBody => body.kind === "dynamic");
    const start = new Map(balls.map((ball) => [ball.id, ball.pose.positionMeters]));
    const trails = new Map<string, Vector2[]>(balls.map((ball) => [ball.id, [{ ...ball.pose.positionMeters }]]));
    const landedAt = new Map<string, number>();
    // The ball's centre at the moment it touched down, from the engine's contact event rather than the end of that tick.
    const landingPoint = new Map<string, Vector2>();
    const radii = new Map(balls.map((ball) => [ball.id, ball.shape.kind === "circle" ? ball.shape.radiusMeters : ball.shape.heightMeters / 2]));
    const velocities = new Map(balls.map((ball) => [ball.id, ball.velocity.linearMetersPerSecond]));
    const angles = new Map(balls.map((ball) => [ball.id, [ball.pose.angleRadians]]));
    const spins = new Map(balls.map((ball) => [ball.id, ball.velocity.angularRadiansPerSecond]));
    const groups = new Map<string, string>();
    // A ball launched from a ledge touches it for a tick; only contact after leaving it is a landing.
    const airborne = new Set<string>();
    const peaks = new Map(balls.map((ball) => [ball.id, 0]));
    const stepSeconds = scene.numericalProfile.fixedTimeStepSeconds;
    const stepLimit = runSeconds === undefined ? MAXIMUM_PREVIEW_TICKS : Math.ceil(runSeconds / stepSeconds);
    let elapsedSeconds = 0;
    let energy: PreviewEnergy | undefined;

    for (let step = 0; step < stepLimit && landedAt.size < balls.length; step += 1) {
      if (!engine.advance(1).ok) {
        break;
      }

      const snapshot = engine.getSnapshot();

      if (!snapshot.ok) {
        break;
      }

      elapsedSeconds = snapshot.value.simulationTimeSeconds;
      energy = sceneEnergy(snapshot.value);

      for (const cluster of snapshot.value.weldClusters ?? []) {
        for (const bodyId of cluster.bodyIds) {
          groups.set(bodyId, cluster.id);
        }
      }

      for (const body of snapshot.value.bodies) {
        const trail = trails.get(body.id);
        const origin = start.get(body.id);

        if (trail === undefined || origin === undefined || landedAt.has(body.id)) {
          continue;
        }

        trail.push({ ...body.pose.positionMeters });
        angles.get(body.id)?.push(body.pose.angleRadians);
        velocities.set(body.id, { ...body.velocity.linearMetersPerSecond });
        spins.set(body.id, body.velocity.angularRadiansPerSecond);
        peaks.set(body.id, Math.max(peaks.get(body.id) ?? 0, body.pose.positionMeters.y - origin.y));
      }

      const contacts = new Map(
        snapshot.value.events.flatMap((event) => event.kind === "groundContact" && event.tick === snapshot.value.tick ? [[event.bodyId, event] as const] : []),
      );

      for (const ball of balls) {
        if (landedAt.has(ball.id)) {
          continue;
        }

        const contact = contacts.get(ball.id);

        if (contact === undefined) {
          airborne.add(ball.id);
        } else if (airborne.has(ball.id)) {
          const radius = radii.get(ball.id) ?? 0;
          const point = { x: contact.pointMeters.x + contact.normal.x * radius, y: contact.pointMeters.y + contact.normal.y * radius };
          landedAt.set(ball.id, contact.timeSeconds);
          landingPoint.set(ball.id, point);
          // End the drawn path where the ball touched, not where the rest of the tick carried it.
          const trail = trails.get(ball.id);
          trail?.splice(trail.length - 1, 1, point);
        }
      }
    }

    return balls.map((ball) => {
      const trail = trails.get(ball.id) ?? [];
      const last = trail[trail.length - 1] ?? ball.pose.positionMeters;
      const launch = ball.velocity.linearMetersPerSecond;

      return {
        id: ball.id,
        massKilograms: ball.massKilograms,
        speedMetersPerSecond: Math.hypot(launch.x, launch.y),
        angleDegrees: Math.atan2(launch.y, launch.x) * 180 / Math.PI,
        trail,
        angles: angles.get(ball.id) ?? [],
        landed: landedAt.has(ball.id),
        flightTimeSeconds: landedAt.get(ball.id) ?? elapsedSeconds,
        rangeMeters: (landingPoint.get(ball.id) ?? last).x - ball.pose.positionMeters.x,
        peakHeightMeters: peaks.get(ball.id) ?? 0,
        velocityBefore: launch,
        velocityAfter: velocities.get(ball.id) ?? launch,
        spinAfterRadiansPerSecond: spins.get(ball.id) ?? 0,
        groupId: groups.get(ball.id),
        energy,
      };
    });
  } finally {
    engine.dispose();
  }
}
