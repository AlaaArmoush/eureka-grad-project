// Boxes are only checked for contacts at the end of a substep, so a box that could move far enough to skip through
// something thin must not be left a whole substep. This finds how long the substep may run before such a box could
// first touch anything (conservative advancement: it can cover at most the gap to the nearest thing, at its top
// speed, spin included), so the world is stepped to that moment and the touch is answered there like any other.
import type { MutableBodyState, MutableDynamicBody, MutableStaticBody } from "./body-state.js";
import { boxGapMeters, surfaceContactGeometry } from "./geometry.js";

export interface FlyingBox {
  readonly body: MutableDynamicBody;
  readonly maximumSpeedMetersPerSecond: number; // the most its centre can reach during the substep
}

// How much of `remainingSeconds` the world can be stepped in one go. All of it unless a box moves too far.
export function boxFlightSeconds(
  boxes: readonly FlyingBox[],
  bodies: readonly MutableBodyState[],
  remainingSeconds: number,
  movingBodiesCollide: boolean,
  gravityMetersPerSecond: number,
): number {
  // The thinnest thing in the scene is the short side of a box or the width of a ball. A box may move at most half
  // of that between two checks, so any overlap is still seen.
  let thinnestMeters = Infinity;
  for (const body of bodies) {
    if (body.shape.kind === "circle") {
      thinnestMeters = Math.min(thinnestMeters, 2 * body.shape.radiusMeters);
    } else if (body.shape.kind === "box") {
      thinnestMeters = Math.min(thinnestMeters, body.shape.widthMeters, body.shape.heightMeters);
    }
  }
  const limitMeters = thinnestMeters / 2;

  let stepSeconds = remainingSeconds;
  for (const { body, maximumSpeedMetersPerSecond } of boxes) {
    if (body.shape.kind !== "box") {
      continue;
    }
    // The corner moves fastest: the box's own speed plus spin times the distance to the corner.
    const cornerDistance = Math.hypot(body.shape.widthMeters, body.shape.heightMeters) / 2;
    const fastestMetersPerSecond = maximumSpeedMetersPerSecond + Math.abs(body.velocity.angularRadiansPerSecond) * cornerDistance;
    if (fastestMetersPerSecond * remainingSeconds <= limitMeters) {
      continue;
    }

    // Everything else must stay clear until then: its gap to the box over how fast the two can close on each other,
    // spin included (a point turning with the box moves at most spin times its reach).
    const box = { pose: body.pose, shape: body.shape };
    let clearSeconds = Infinity;
    for (const other of bodies) {
      if (other === body || (other.kind === "dynamic" && !movingBodiesCollide)) {
        continue;
      }
      let gapMeters: number;
      let closingMetersPerSecond = fastestMetersPerSecond;
      if (other.shape.kind === "track") {
        gapMeters = surfaceContactGeometry({ id: body.id, radiusMeters: 0, positionMeters: body.pose.positionMeters }, other as MutableStaticBody).clearanceMeters - cornerDistance;
      } else {
        if (other.shape.kind === "circle") {
          gapMeters = surfaceContactGeometry({ id: other.id, radiusMeters: other.shape.radiusMeters, positionMeters: other.pose.positionMeters }, { pose: body.pose, shape: body.shape }).clearanceMeters;
        } else {
          gapMeters = boxGapMeters(box, { pose: other.pose, shape: other.shape });
        }
        if (other.kind === "dynamic") {
          const otherReach = other.shape.kind === "circle" ? other.shape.radiusMeters : Math.hypot(other.shape.widthMeters, other.shape.heightMeters) / 2;
          closingMetersPerSecond += Math.hypot(other.velocity.linearMetersPerSecond.x, other.velocity.linearMetersPerSecond.y) + gravityMetersPerSecond + Math.abs(other.velocity.angularRadiansPerSecond) * otherReach;
        }
      }
      clearSeconds = Math.min(clearSeconds, gapMeters <= 0 ? 0 : gapMeters / closingMetersPerSecond);
    }

    // Never less than the time in which the box moves a half-thickness, so it cannot stall beside what it touches.
    stepSeconds = Math.min(stepSeconds, Math.max(clearSeconds, limitMeters / fastestMetersPerSecond));
  }
  return stepSeconds;
}
