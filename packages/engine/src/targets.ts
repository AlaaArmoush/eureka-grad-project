// Target sensors: a ball passing into a target circle fires one entry event and nothing else, because targets
// never push back. It remembers which balls are already inside which targets so an entry fires only once, finds
// the exact moment of entry along each stretch of motion, and sets up that memory when a run starts or is edited.
import type { TargetTrigger } from "@eureka/contracts";
import type { MutableBodyState, MutableDynamicBody } from "./body-state.js";
import { clearOfTarget, findTargetEntryCandidate, isCircleInsideTarget } from "./geometry.js";
import { EVENT_TIME_TOLERANCE_SECONDS, type TickContext, type SelectedStaticContact, type MotionSegment, movingCircleState } from "./tick-context.js";

// Far more than a contact shifts a ball at the end of a segment.
const NEAR_TARGET_METERS = 0.01;

function setInside(body: MutableDynamicBody, targetId: string, inside: boolean): void {
  if (body.insideTargetIds.includes(targetId) !== inside) {
    body.insideTargetIds = inside ? [...body.insideTargetIds, targetId] : body.insideTargetIds.filter((id) => id !== targetId);
  }
}

// Note which targets each ball is inside, as at creation and reset, without emitting events. With changedIds, only pairs
// involving a changed body or target are looked at again.
export function noteTargetsInside(bodies: readonly MutableBodyState[], targets: readonly TargetTrigger[], changedIds?: ReadonlySet<string>): void {
  for (const body of bodies) {
    if (body.kind !== "dynamic") {
      continue;
    }
    // A target that is gone holds nothing.
    if (body.insideTargetIds.some((id) => changedIds?.has(id) && !targets.some((target) => target.id === id))) {
      body.insideTargetIds = body.insideTargetIds.filter((id) => targets.some((target) => target.id === id));
    }
    if (body.shape.kind !== "circle") {
      continue;
    }
    const circle = movingCircleState(body);
    for (const target of targets) {
      if (changedIds === undefined || changedIds.has(body.id) || changedIds.has(target.id)) {
        setInside(body, target.id, isCircleInsideTarget(circle, target));
      }
    }
  }
}

// Whether a ball is in a target or could come near one in this much travel, so that the two functions below have work to do.
export function isNearTarget({ shape, pose: { positionMeters: { x, y } }, insideTargetIds }: MutableDynamicBody, travelMeters: number, targets: readonly TargetTrigger[]): boolean {
  if (shape.kind !== "circle") {
    return false;
  }
  if (insideTargetIds.length > 0) {
    return true;
  }
  const reach = shape.radiusMeters + travelMeters + NEAR_TARGET_METERS;
  for (const target of targets) {
    const { x: targetX, y: targetY } = target.pose.positionMeters;
    if (Math.abs(x - targetX) <= reach + target.shape.radiusMeters && Math.abs(y - targetY) <= reach + target.shape.radiusMeters) {
      return true;
    }
  }
  return false;
}

// Record sensor crossings along the current segment without changing its motion.
export function recordTargetEntries(
  body: MutableDynamicBody,
  segment: MotionSegment,
  earliestContact: SelectedStaticContact | undefined,
  context: TickContext,
): void {
  const { targets } = context.settings;
  if (body.shape.kind !== "circle" || targets.length === 0) return;
  const circle = movingCircleState(body);
  const { segmentDurationSeconds, segmentStartTimeSeconds, positionAtTime, maximumSpeedMetersPerSecond } = segment;
  const { tick, tickEvents } = context;

  for (const target of targets) {
    if (clearOfTarget(circle, target, maximumSpeedMetersPerSecond * segmentDurationSeconds)) {
      setInside(body, target.id, false);
      continue;
    }
    if (body.insideTargetIds.includes(target.id) && isCircleInsideTarget(circle, target)) {
      continue;
    }
    setInside(body, target.id, false);

    const candidate = findTargetEntryCandidate(circle, target, segmentDurationSeconds, positionAtTime, maximumSpeedMetersPerSecond);

    if (candidate === undefined) {
      continue;
    }

    let timeOffsetSeconds = candidate.timeOffsetSeconds;

    if (earliestContact !== undefined && Math.abs(candidate.timeOffsetSeconds - earliestContact.candidate.timeOffsetSeconds) <= EVENT_TIME_TOLERANCE_SECONDS) {
      timeOffsetSeconds = earliestContact.candidate.timeOffsetSeconds;
    }

    tickEvents.push({
      id: `targetEntered:${tick + 1}:${tickEvents.length}:${candidate.bodyId}:${candidate.targetId}`,
      kind: "targetEntered",
      tick: tick + 1,
      timeSeconds: segmentStartTimeSeconds + timeOffsetSeconds,
      bodyId: candidate.bodyId,
      targetId: candidate.targetId,
    });
    setInside(body, target.id, true);
  }
}

// Carry endpoint membership forward so later segments emit only new entries.
export function updateTargetMembership(body: MutableDynamicBody, targets: readonly TargetTrigger[]): void {
  if (body.shape.kind !== "circle" || targets.length === 0) return;
  const circle = movingCircleState(body);

  for (const target of targets) {
    setInside(body, target.id, !clearOfTarget(circle, target, 0) && isCircleInsideTarget(circle, target));
  }
}
