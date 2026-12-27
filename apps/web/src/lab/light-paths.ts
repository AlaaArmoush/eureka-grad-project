// Compares the ways that two rays of one light take, for drawing what lies between them.
import type { TracedRay } from "@eureka/contracts";

export const lengthOf = ({ startMeters, endMeters }: TracedRay["segments"][number]): number => endMeters === undefined ? Infinity : Math.hypot(endMeters.x - startMeters.x, endMeters.y - startMeters.y);

export const isSamePath = (a: TracedRay, b: TracedRay): boolean => a.ended === b.ended && a.hits.length === b.hits.length && a.hits.every(({ objectId, kind }, index) => b.hits[index]?.objectId === objectId && b.hits[index]?.kind === kind);

// How far apart two rays get while they take the same path; `reach` is as far as escaping light is seen.
export function apart(a: TracedRay, b: TracedRay, reach: number): number {
  let most = 0;

  for (const [index, one] of a.segments.entries()) {
    const other = b.segments[index];

    if (other === undefined) {
      break;
    }

    most = Math.max(most, Math.hypot(one.startMeters.x - other.startMeters.x, one.startMeters.y - other.startMeters.y));
    const [endA, endB] = [one.endMeters, other.endMeters];
    const isShared = endA !== undefined && endB !== undefined && a.hits[index]?.objectId === b.hits[index]?.objectId;
    most = Math.max(most, isShared ? Math.hypot(endA.x - endB.x, endA.y - endB.y) : reach * Math.hypot(one.direction.x - other.direction.x, one.direction.y - other.direction.y));

    if (!isShared) {
      break;
    }
  }

  return most;
}

// Whether the ray between two others goes as they do, so that nothing bends or ends in between.
export function isBetween(a: TracedRay, middle: TracedRay, b: TracedRay, reach: number, slack: number): boolean {
  return isSamePath(a, middle) && isSamePath(middle, b) && middle.segments.every(({ direction, endMeters }, index) => {
    const [before, after] = [a.segments[index], b.segments[index]];

    if (before === undefined || after === undefined) {
      return false;
    }

    // Light that leaves a corner of glass by two faces jumps in direction.
    const sum = { x: before.direction.x + after.direction.x, y: before.direction.y + after.direction.y };
    const turn = Math.abs(direction.x * sum.y - direction.y * sum.x) / (Math.hypot(sum.x, sum.y) || 1);

    if (turn * reach > 10 * slack) {
      return false;
    }

    if (endMeters === undefined || before.endMeters === undefined || after.endMeters === undefined) {
      return true;
    }

    const [chordX, chordY] = [after.endMeters.x - before.endMeters.x, after.endMeters.y - before.endMeters.y];
    const off = Math.abs((endMeters.x - before.endMeters.x) * chordY - (endMeters.y - before.endMeters.y) * chordX) / (Math.hypot(chordX, chordY) || 1);
    return off <= slack;
  });
}
