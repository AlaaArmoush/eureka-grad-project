import type { Vector2 } from "@eureka/contracts";
import type { MutableDynamicBody } from "./body-state.js";
import { momentOfInertia } from "./mechanics.js";
import { cross, kineticEnergy } from "./contacts.js";

export interface WeldResult {
  readonly centerOfMassMeters: Vector2;
  readonly centerVelocityMetersPerSecond: Vector2;
  readonly angularRadiansPerSecond: number;
  readonly inertiaKilogramMetersSquared: number;
  readonly energyLossJoules: number;
}

export function weldBodies(bodies: readonly MutableDynamicBody[]): WeldResult {
  let totalMass = 0;
  let massTimesX = 0;
  let massTimesY = 0;
  let momentumX = 0;
  let momentumY = 0;

  for (const body of bodies) {
    const mass = body.massKilograms;
    totalMass += mass;
    massTimesX += mass * body.pose.positionMeters.x;
    massTimesY += mass * body.pose.positionMeters.y;
    momentumX += mass * body.velocity.linearMetersPerSecond.x;
    momentumY += mass * body.velocity.linearMetersPerSecond.y;
  }

  const center = { x: massTimesX / totalMass, y: massTimesY / totalMass };
  const centerVelocity = { x: momentumX / totalMass, y: momentumY / totalMass };

  let groupInertia = 0;
  let angularMomentum = 0;

  for (const body of bodies) {
    const mass = body.massKilograms;
    const ownInertia = momentOfInertia(
      mass,
      body.shape,
      body.declaredMomentOfInertiaKilogramMetersSquared,
    );

    const arm = {
      x: body.pose.positionMeters.x - center.x,
      y: body.pose.positionMeters.y - center.y,
    };

    const relativeVelocity = {
      x: body.velocity.linearMetersPerSecond.x - centerVelocity.x,
      y: body.velocity.linearMetersPerSecond.y - centerVelocity.y,
    };

    groupInertia += ownInertia + mass * (arm.x * arm.x + arm.y * arm.y);
    angularMomentum +=
      ownInertia * body.velocity.angularRadiansPerSecond +
      mass * cross(arm, relativeVelocity);
  }

  const spin = angularMomentum / groupInertia;
  const energyBefore = kineticEnergy(bodies);
  const energyAfter =
    0.5 * totalMass * (centerVelocity.x ** 2 + centerVelocity.y ** 2) +
    0.5 * groupInertia * spin ** 2;

  return {
    centerOfMassMeters: center,
    centerVelocityMetersPerSecond: centerVelocity,
    angularRadiansPerSecond: spin,
    inertiaKilogramMetersSquared: groupInertia,
    energyLossJoules: energyBefore - energyAfter,
  };
}

// One body inside a weld group
export interface WeldMember {
  readonly bodyId: string;
  // Where the body sits from the group centre
  readonly offsetMeters: Vector2;
  // The body's own angle minus the group angle at weld time.
  readonly angleOffsetRadians: number;
}

// A rigid group of welded bodies
export interface WeldCluster {
  readonly id: string;
  readonly members: readonly WeldMember[];
  readonly massKilograms: number;
  readonly inertiaKilogramMetersSquared: number;

  // These change every substep.
  centerOfMassMeters: Vector2;
  angleRadians: number;
  centerVelocityMetersPerSecond: Vector2;
  angularRadiansPerSecond: number;
  poseTimeSeconds: number;
}
export interface NewWeld {
  readonly cluster: WeldCluster;
  readonly energyLossJoules: number;
}
// Join two bodies that just hit: give them one shared rigid motion and build the group record
export function createWeldCluster(
  bodyA: MutableDynamicBody,
  bodyB: MutableDynamicBody,
  timeSeconds: number,
): NewWeld {
  const bodies = [bodyA, bodyB];

  //measure first the "before" values.
  const result = weldBodies(bodies);
  const center = result.centerOfMassMeters;
  const centerVelocity = result.centerVelocityMetersPerSecond;
  const spin = result.angularRadiansPerSecond;

  //  remember where each body sits in the group
  const members: WeldMember[] = bodies.map((body) => {
    return {
      bodyId: body.id,
      offsetMeters: {
        x: body.pose.positionMeters.x - center.x,
        y: body.pose.positionMeters.y - center.y,
      },
      angleOffsetRadians: body.pose.angleRadians,
    };
  });

  //  every body now moves with the group: v = V + ω × r, and spins with ω.
  for (const body of bodies) {
    const armX = body.pose.positionMeters.x - center.x;
    const armY = body.pose.positionMeters.y - center.y;
    body.velocity.linearMetersPerSecond = {
      x: centerVelocity.x - spin * armY,
      y: centerVelocity.y + spin * armX,
    };
    body.velocity.angularRadiansPerSecond = spin;
  }

  // a stable ID built from the sorted body IDs, the same on every run
  const id = "weld:" + [bodyA.id, bodyB.id].sort().join("+");
  return {
    cluster: {
      id,
      members,
      massKilograms: bodyA.massKilograms + bodyB.massKilograms,
      inertiaKilogramMetersSquared: result.inertiaKilogramMetersSquared,
      centerOfMassMeters: center,
      angleRadians: 0,
      centerVelocityMetersPerSecond: centerVelocity,
      angularRadiansPerSecond: spin,
      poseTimeSeconds: timeSeconds,
    },
    energyLossJoules: result.energyLossJoules,
  };
}
// An edited launched or removed body breaks its group and every member moves on its own
export function breakWeldsWith(
  clusters: readonly WeldCluster[],
  bodyId: string,
): WeldCluster[] {
  return clusters.filter(
    (cluster) => !cluster.members.some((member) => member.bodyId === bodyId),
  );
}

// Turn a vector counter-clockwise by an angle.
function rotate(vector: Vector2, angleRadians: number): Vector2 {
  const cosine = Math.cos(angleRadians);
  const sine = Math.sin(angleRadians);
  return {
    x: vector.x * cosine - vector.y * sine,
    y: vector.x * sine + vector.y * cosine,
  };
}

// Move a group as one rigid body to a later time
export function moveWeldCluster(
  cluster: WeldCluster,
  timeSeconds: number,
  gravity: Vector2,
): void {
  const duration = timeSeconds - cluster.poseTimeSeconds;
  if (duration <= 0) {
    return;
  }

  const center = cluster.centerOfMassMeters;
  const velocity = cluster.centerVelocityMetersPerSecond;
  cluster.centerOfMassMeters = {
    x: center.x + velocity.x * duration + 0.5 * gravity.x * duration ** 2,
    y: center.y + velocity.y * duration + 0.5 * gravity.y * duration ** 2,
  };
  cluster.centerVelocityMetersPerSecond = {
    x: velocity.x + gravity.x * duration,
    y: velocity.y + gravity.y * duration,
  };
  cluster.angleRadians += cluster.angularRadiansPerSecond * duration;
  cluster.poseTimeSeconds = timeSeconds;
}

export function placeWeldMembers(
  cluster: WeldCluster,
  bodies: readonly MutableDynamicBody[],
): void {
  const center = cluster.centerOfMassMeters;
  const velocity = cluster.centerVelocityMetersPerSecond;
  const spin = cluster.angularRadiansPerSecond;

  for (const member of cluster.members) {
    const body = bodies.find((candidate) => candidate.id === member.bodyId);
    if (body === undefined) {
      continue;
    }

    const arm = rotate(member.offsetMeters, cluster.angleRadians);
    body.pose.positionMeters = { x: center.x + arm.x, y: center.y + arm.y };
    body.pose.angleRadians = cluster.angleRadians + member.angleOffsetRadians;
    body.velocity.linearMetersPerSecond = {
      x: velocity.x - spin * arm.y,
      y: velocity.y + spin * arm.x,
    };
    body.velocity.angularRadiansPerSecond = spin;
  }
}
