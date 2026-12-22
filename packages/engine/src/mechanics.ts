// How a single body moves when nothing touches it: under gravity, linear drag, the user's pull and scheduled
// pushes. Stepping asks it where a body will be at any moment of a substep, which the hit searches rely on,
// and it supplies each body's moment of inertia.
import type {
  SetForceInteractionCommand,
  SinusoidalForceDefinition,
  Vector2,
  BoxShape,
  CircleShape,
} from "@eureka/contracts";

// The engine resolves the optional public limit before a force reaches the solver.
export interface ForceInteraction extends SetForceInteractionCommand {
  readonly maximumForceNewtons: number;
}

interface SmoothMotionStepInput {
  readonly positionMeters: Vector2;
  readonly velocityMetersPerSecond: Vector2;
  readonly massKilograms: number;
  readonly gravityMetersPerSecondSquared: Vector2;
  readonly linearDragKilogramsPerSecond: number;
  readonly timeStepSeconds: number;
  readonly angleRadians: number;
  readonly angularRadiansPerSecond: number;
  readonly momentOfInertiaKilogramMetersSquared: number;
  readonly interactions: readonly ForceInteraction[];
}

export interface SmoothMotionStepResult {
  readonly positionMeters: Vector2;
  readonly velocityMetersPerSecond: Vector2;
  readonly angleRadians: number;
  readonly angularRadiansPerSecond: number;
  readonly interactionForceNewtons: Vector2;
  readonly interactionTorqueNewtonMeters: number;
  // Kinetic energy the two exact drag half-steps removed.
  readonly dragLossJoules: number;
}
// Resistance to spinning about the centre=
export function momentOfInertia(
  massKilograms: number,
  shape: CircleShape | BoxShape,
  declaredKilogramMetersSquared: number | undefined,
): number {
  if (declaredKilogramMetersSquared !== undefined) {
    return declaredKilogramMetersSquared;
  }
  if (shape.kind === "circle") {
    // Uniform disk: I = ½ m R².

    declaredKilogramMetersSquared =
      0.5 * massKilograms * shape.radiusMeters ** 2;
  } else {
    // Uniform rectangle about its centre: I = m (w² + h²) / 12.
    declaredKilogramMetersSquared =
      (massKilograms * (shape.widthMeters ** 2 + shape.heightMeters ** 2)) / 12;
  }
  return declaredKilogramMetersSquared;
}
// Push a scheduled cosine force gives between two times
export function sinusoidalImpulse(
  force: SinusoidalForceDefinition,
  fromSeconds: number,
  toSeconds: number,
): Vector2 {
  // only the part of the window where the force is switched on
  const from = Math.max(fromSeconds, force.startTimeSeconds);
  const to = Math.min(toSeconds, force.endTimeSeconds);
  if (to <= from) {
    return { x: 0, y: 0 };
  }

  // area under cos(w(t - start)) from "from" to "to"
  const angularFrequency = force.angularFrequencyRadiansPerSecond;
  let area = to - from;
  if (angularFrequency !== 0) {
    const phaseTo = angularFrequency * (to - force.startTimeSeconds);
    const phaseFrom = angularFrequency * (from - force.startTimeSeconds);
    area = (Math.sin(phaseTo) - Math.sin(phaseFrom)) / angularFrequency;
  }

  return {
    x: force.amplitudeNewtons.x * area,
    y: force.amplitudeNewtons.y * area,
  };
}

// Spring-damper at each grab point: F = k(target − p) − c·v_p, τ = r × F.
export function interactionForce(
  input: Pick<SmoothMotionStepInput, "interactions">,
  position: Vector2,
  angle: number,
  velocity: Vector2,
  spin: number,
): { x: number; y: number; torque: number } {
  if (input.interactions.length === 0) {
    return { x: 0, y: 0, torque: 0 };
  }
  let totalX = 0;
  let totalY = 0;
  let totalTorque = 0;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);

  for (const interaction of input.interactions) {
    const anchor = interaction.localAnchorMeters;
    const offsetX = cosine * anchor.x - sine * anchor.y;
    const offsetY = sine * anchor.x + cosine * anchor.y;
    let forceX =
      interaction.stiffnessNewtonsPerMeter *
        (interaction.targetPositionMeters.x - position.x - offsetX) -
      interaction.dampingKilogramsPerSecond * (velocity.x - spin * offsetY);
    let forceY =
      interaction.stiffnessNewtonsPerMeter *
        (interaction.targetPositionMeters.y - position.y - offsetY) -
      interaction.dampingKilogramsPerSecond * (velocity.y + spin * offsetX);

    // Overflow is a failed physical step, never a reason to hide a bad raw force.
    if (!Number.isFinite(forceX) || !Number.isFinite(forceY)) {
      return { x: Number.NaN, y: Number.NaN, torque: Number.NaN };
    }

    // Normalize before measuring length so large finite components cannot overflow.
    const largestComponent = Math.max(Math.abs(forceX), Math.abs(forceY));

    if (largestComponent > 0) {
      const scaledX = forceX / largestComponent;
      const scaledY = forceY / largestComponent;
      const scaledLength = Math.hypot(scaledX, scaledY);

      if (largestComponent > interaction.maximumForceNewtons / scaledLength) {
        forceX = (scaledX / scaledLength) * interaction.maximumForceNewtons;
        forceY = (scaledY / scaledLength) * interaction.maximumForceNewtons;
      }
    }

    totalX += forceX;
    totalY += forceY;
    totalTorque += offsetX * forceY - offsetY * forceX;
  }

  return { x: totalX, y: totalY, torque: totalTorque };
}

// Update position and velocity for one physics step
export function integrateSmoothMotion(
  input: SmoothMotionStepInput,
): SmoothMotionStepResult {
  const halfTimeStepSeconds = 0.5 * input.timeStepSeconds;
  const hasLinearDrag = input.linearDragKilogramsPerSecond > 0;

  // Start with unchanged velocity for the clean zero-drag path.
  let dragMultiplierForHalfStep = 1;
  let velocityAfterFirstDragX = input.velocityMetersPerSecond.x;
  let velocityAfterFirstDragY = input.velocityMetersPerSecond.y;

  if (hasLinearDrag) {
    const dragRatePerSecond =
      input.linearDragKilogramsPerSecond / input.massKilograms;

    dragMultiplierForHalfStep = Math.exp(
      -dragRatePerSecond * halfTimeStepSeconds,
    );

    // Apply the first exact drag flow over half the substep.
    velocityAfterFirstDragX *= dragMultiplierForHalfStep;
    velocityAfterFirstDragY *= dragMultiplierForHalfStep;
  }

  const firstForce = interactionForce(input, input.positionMeters, input.angleRadians, {
    x: velocityAfterFirstDragX,
    y: velocityAfterFirstDragY,
  }, input.angularRadiansPerSecond);
  const angularAcceleration = firstForce.torque / input.momentOfInertiaKilogramMetersSquared;
  const midpointSpin = input.angularRadiansPerSecond + angularAcceleration * halfTimeStepSeconds;
  const nextAngle = input.angleRadians + midpointSpin * input.timeStepSeconds;
  const accelerationX =
    input.gravityMetersPerSecondSquared.x + firstForce.x / input.massKilograms;
  const accelerationY =
    input.gravityMetersPerSecondSquared.y + firstForce.y / input.massKilograms;

  // Advance velocity through the first gravity/interaction half-kick.
  const midpointVelocityX =
    velocityAfterFirstDragX + accelerationX * halfTimeStepSeconds;
  const midpointVelocityY =
    velocityAfterFirstDragY + accelerationY * halfTimeStepSeconds;

  // Drift position through the complete substep.
  const nextPositionX =
    input.positionMeters.x + midpointVelocityX * input.timeStepSeconds;
  const nextPositionY =
    input.positionMeters.y + midpointVelocityY * input.timeStepSeconds;

  // Predict endpoint velocity for the interaction's damping term. Together with
  // the two half-kicks this is second order, including velocity-dependent forces.
  const lastForce = interactionForce(
    input,
    { x: nextPositionX, y: nextPositionY },
    nextAngle,
    {
      x: velocityAfterFirstDragX + accelerationX * input.timeStepSeconds,
      y: velocityAfterFirstDragY + accelerationY * input.timeStepSeconds,
    },
    input.angularRadiansPerSecond + angularAcceleration * input.timeStepSeconds,
  );
  const finalAccelerationX =
    input.gravityMetersPerSecondSquared.x + lastForce.x / input.massKilograms;
  const finalAccelerationY =
    input.gravityMetersPerSecondSquared.y + lastForce.y / input.massKilograms;
  const velocityAfterGravityX =
    midpointVelocityX + finalAccelerationX * halfTimeStepSeconds;
  const velocityAfterGravityY =
    midpointVelocityY + finalAccelerationY * halfTimeStepSeconds;

  // Start with the gravity result for the clean zero-drag path.
  let nextVelocityX = velocityAfterGravityX;
  let nextVelocityY = velocityAfterGravityY;
  let dragLossJoules = 0;

  if (hasLinearDrag) {
    // Each half-step keeps d² of the kinetic energy it starts with.
    const keptEnergyShare = dragMultiplierForHalfStep ** 2;
    dragLossJoules =
      0.5 * input.massKilograms * (1 - keptEnergyShare) *
      (input.velocityMetersPerSecond.x ** 2 + input.velocityMetersPerSecond.y ** 2 + velocityAfterGravityX ** 2 + velocityAfterGravityY ** 2);

    // Finish with the matching exact drag flow over the second half step.
    nextVelocityX *= dragMultiplierForHalfStep;
    nextVelocityY *= dragMultiplierForHalfStep;
  }

  return {
    positionMeters: {
      x: nextPositionX,
      y: nextPositionY,
    },
    velocityMetersPerSecond: {
      x: nextVelocityX,
      y: nextVelocityY,
    },
    angleRadians: nextAngle,
    angularRadiansPerSecond: midpointSpin + (lastForce.torque / input.momentOfInertiaKilogramMetersSquared) * halfTimeStepSeconds,
    interactionForceNewtons: {
      x: 0.5 * firstForce.x + 0.5 * lastForce.x,
      y: 0.5 * firstForce.y + 0.5 * lastForce.y,
    },
    interactionTorqueNewtonMeters: 0.5 * firstForce.torque + 0.5 * lastForce.torque,
    dragLossJoules,
  };
}
