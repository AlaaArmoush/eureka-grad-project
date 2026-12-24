// Target sensors: a ball passing into a target circle fires one entry event and nothing else, because targets
// never push back. It remembers which balls are already inside which targets so an entry fires only once, finds
// the exact moment of entry along each stretch of motion, and sets up that memory when a run starts or is edited.
import type { TargetTrigger } from "@eureka/contracts";
import type { MutableBodyState, MutableDynamicBody } from "./body-state.js";
import { findTargetEntryCandidate, isCircleInsideTarget } from "./geometry.js";
import { EVENT_TIME_TOLERANCE_SECONDS, type TickContext, type SelectedStaticContact, type MotionSegment, movingCircleState } from "./tick-context.js";

// Preserve an unambiguous identity for each projectile-target pair.
function targetPairKey(bodyId: string, targetId: string): string {
  return JSON.stringify([bodyId, targetId]);
}

// Initialize sensor membership at creation and reset without emitting events.
export function collectInsideTargetPairs(
  bodies: readonly MutableBodyState[],
  targets: readonly TargetTrigger[],
): Set<string> {
  const pairs = new Set<string>();

  for (const body of bodies) {
    if (body.kind === "dynamic") {
      updateTargetMembership(body, targets, pairs);
    }
  }

  return pairs;
}

// Recompute membership for pairs involving changed bodies or targets without emitting entry events, as at creation.
export function refreshTargetMembership(
  pairs: Set<string>,
  bodies: readonly MutableBodyState[],
  targets: readonly TargetTrigger[],
  changedIds: ReadonlySet<string>,
): void {
  for (const pairKey of Array.from(pairs)) {
    const [bodyId, targetId] = JSON.parse(pairKey) as [string, string];

    if (changedIds.has(bodyId) || changedIds.has(targetId)) {
      pairs.delete(pairKey);
    }
  }

  for (const body of bodies) {
    if (body.kind !== "dynamic" || body.shape.kind !== "circle") {
      continue;
    }

    const circle = movingCircleState(body);

    for (const target of targets) {
      if (
        (changedIds.has(body.id) || changedIds.has(target.id)) &&
        isCircleInsideTarget(circle, target)
      ) {
        pairs.add(targetPairKey(body.id, target.id));
      }
    }
  }
}

// Record sensor crossings along the current segment without changing its motion.
export function recordTargetEntries(
  body: MutableDynamicBody,
  segment: MotionSegment,
  earliestContact: SelectedStaticContact | undefined,
  context: TickContext,
): void {
  if (body.shape.kind !== "circle") return;
  const circle = movingCircleState(body);
  const {
    segmentDurationSeconds,
    segmentStartTimeSeconds,
    positionAtTime,
    maximumSpeedMetersPerSecond,
  } = segment;
  const { tick, nextInsideTargetPairs, tickEvents } = context;
  const targets = context.settings.targets;

  for (const target of targets) {
    // Almost always no ball is in a target, and then there is no pair to look up.
    if (nextInsideTargetPairs.size > 0) {
      const pairKey = targetPairKey(body.id, target.id);

      if (nextInsideTargetPairs.has(pairKey) && isCircleInsideTarget(circle, target)) {
        continue;
      }

      nextInsideTargetPairs.delete(pairKey);
    }

    const candidate = findTargetEntryCandidate(
      circle,
      target,
      segmentDurationSeconds,
      positionAtTime,
      maximumSpeedMetersPerSecond,
    );

    if (candidate === undefined) {
      continue;
    }

    let timeOffsetSeconds = candidate.timeOffsetSeconds;

    if (
      earliestContact !== undefined &&
      Math.abs(
        candidate.timeOffsetSeconds -
          earliestContact.candidate.timeOffsetSeconds,
      ) <= EVENT_TIME_TOLERANCE_SECONDS
    ) {
      timeOffsetSeconds = earliestContact.candidate.timeOffsetSeconds;
    }

    tickEvents.push({
      id:
        `targetEntered:${tick + 1}:${tickEvents.length}:` +
        `${candidate.bodyId}:${candidate.targetId}`,
      kind: "targetEntered",
      tick: tick + 1,
      timeSeconds: segmentStartTimeSeconds + timeOffsetSeconds,
      bodyId: candidate.bodyId,
      targetId: candidate.targetId,
    });
    nextInsideTargetPairs.add(targetPairKey(body.id, target.id));
  }
}

// Carry endpoint membership forward so later segments emit only new entries.
export function updateTargetMembership(
  body: MutableDynamicBody,
  targets: readonly TargetTrigger[],
  nextInsideTargetPairs: Set<string>,
): void {
  if (body.shape.kind !== "circle") return;
  const updatedCircle = movingCircleState(body);

  for (const target of targets) {
    if (isCircleInsideTarget(updatedCircle, target)) {
      nextInsideTargetPairs.add(targetPairKey(body.id, target.id));
    } else if (nextInsideTargetPairs.size > 0) {
      nextInsideTargetPairs.delete(targetPairKey(body.id, target.id));
    }
  }
}
