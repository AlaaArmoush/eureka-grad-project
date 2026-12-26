// What a grown surface or box carries up with it: everything on top of it, and what is stacked on that.
import type { Body, DynamicBody, SceneDefinition, Vector2 } from "@eureka/contracts";
import { surfaceContactGeometry, validateScene, type EngineResult } from "@eureka/engine";
import { ropeLengthMeters } from "./authoring.js";
import { isPlanet, isPoint } from "./field-objects.js";
import { nameOf } from "./names.js";
import { trackLine } from "./tracks.js";

// A run leaves resting things this share of their size inside each other.
const RESTING_SHARE = 2e-3;
const MOST_STEPS = 2000;

const sizeOf = ({ shape }: DynamicBody): number => shape.kind === "circle" ? 2 * shape.radiusMeters : Math.min(shape.widthMeters, shape.heightMeters);
const reachOf = ({ shape }: Body): number => shape.kind === "circle" ? shape.radiusMeters : shape.kind === "box" ? Math.hypot(shape.widthMeters, shape.heightMeters) / 2 : Infinity;
const dot = (a: Vector2, b: Vector2): number => a.x * b.x + a.y * b.y;

function shrunk(body: DynamicBody): DynamicBody {
  const share = 1 - 2 * RESTING_SHARE;
  return body.shape.kind === "circle" ? { ...body, shape: { ...body.shape, radiusMeters: body.shape.radiusMeters * share } } as DynamicBody
    : { ...body, shape: { ...body.shape, widthMeters: body.shape.widthMeters * share, heightMeters: body.shape.heightMeters * share } } as DynamicBody;
}

// The scene after an edit with what stands on anything that grew lifted clear of it, or why that can't be.
export function liftRiders(before: SceneDefinition, after: SceneDefinition): EngineResult<SceneDefinition> {
  const old = new Map(before.bodies.map((body) => [body.id, body]));
  const grown = after.bodies.filter((body) => !isPlanet(body) && JSON.stringify(old.get(body.id)?.shape ?? body.shape) !== JSON.stringify(body.shape));

  if (grown.length === 0) {
    return { ok: true, value: after };
  }

  const { x: gravityX, y: gravityY } = after.environment.gravityMetersPerSecondSquared;
  const gravity = Math.hypot(gravityX, gravityY);
  const up = gravity === 0 ? { x: 0, y: 1 } : { x: -gravityX / gravity, y: -gravityY / gravity };
  const across = { x: up.y, y: -up.x };
  const movers = after.bodies.filter((body): body is DynamicBody => body.kind === "dynamic" && !isPoint(body));
  const raised = <T extends Body>(body: T, meters: number): T => ({ ...body, pose: { ...body.pose, positionMeters: { x: body.pose.positionMeters.x + up.x * meters, y: body.pose.positionMeters.y + up.y * meters } } });
  const refuse = (message: string): EngineResult<never> => ({ ok: false, diagnostics: [{ code: "OUT_OF_RANGE", path: "bodies", message }] });

  // The engine's own check, with the other body held still.
  function overlaps(body: DynamicBody, other: Body): boolean {
    const { id, material, pose, shape } = other;
    return !validateScene({ ...after, bodies: [body, { id, material, pose, shape, kind: "static" } as Body], triggers: [], joints: [], regions: [], sinusoidalForces: [] }).ok;
  }

  const inLine = (a: Body, b: Body): boolean => Math.abs(dot(a.pose.positionMeters, across) - dot(b.pose.positionMeters, across)) <= reachOf(a) + reachOf(b);

  function isAbove(body: DynamicBody, other: Body): boolean {
    return dot(surfaceContactGeometry({ id: body.id, radiusMeters: 0, positionMeters: body.pose.positionMeters }, other).normal, up) > 0.1;
  }

  // The first height between two at which a test turns, given that it does.
  function turning(from: number, to: number, isPast: (meters: number) => boolean): number {
    let [low, high] = [from, to];

    for (let step = 0; step < 60; step += 1) {
      const middle = (low + high) / 2;
      [low, high] = isPast(middle) ? [low, middle] : [middle, high];
    }

    return high;
  }

  // Heights at which the upright line through a point crosses a track.
  function crossings(track: Body, point: Vector2): number[] {
    if (track.shape.kind !== "track") {
      return [];
    }

    const { positionMeters: start, angleRadians } = track.pose;
    const [cosine, sine] = [Math.cos(angleRadians), Math.sin(angleRadians)];
    const line = trackLine(track.shape).map(({ x, y }) => ({ x: start.x + x * cosine - y * sine, y: start.y + x * sine + y * cosine }));
    const place = dot(point, across);
    return line.slice(1).flatMap((end, index) => {
      const from = line[index] ?? end;
      const [a, b] = [dot(from, across) - place, dot(end, across) - place];
      return a * b > 0 || a === b ? [] : [dot(from, up) + (dot(end, up) - dot(from, up)) * a / (a - b)];
    });
  }

  // How far a body must rise to stand clear of the new shape of what was under it.
  function clearance(body: DynamicBody, support: Body): number | undefined {
    const isIn = (meters: number): boolean => overlaps(raised(body, meters), support);

    if (support.shape.kind !== "track") {
      const high = 2 * (reachOf(body) + reachOf(support));
      return isIn(0) ? turning(0, high, (meters) => !isIn(meters)) : 0;
    }

    // A track is a line, so one that passed the body is found by where it now is.
    const height = dot(body.pose.positionMeters, up);
    const previous = old.get(body.id) ?? body;
    const was = Math.max(...crossings(old.get(support.id) ?? support, previous.pose.positionMeters).filter((crossing) => crossing <= dot(previous.pose.positionMeters, up)));
    const now = Number.isFinite(was) ? crossings(support, body.pose.positionMeters).sort((a, b) => Math.abs(a - was) - Math.abs(b - was))[0] : undefined;
    const from = Math.max(0, (now ?? height) - height);
    const step = sizeOf(body) / 16;

    if (from === 0 && !isIn(0)) {
      return 0;
    }

    for (let count = 1; count <= MOST_STEPS; count += 1) {
      if (!isIn(from + count * step)) {
        return turning(from + (count - 1) * step, from + count * step, (meters) => !isIn(meters));
      }
    }

    return undefined;
  }

  // How far a body can rise before it meets another; `meters` when it meets nothing.
  function room(body: DynamicBody, other: Body, meters: number): number {
    if (!inLine(body, other)) {
      return meters;
    }

    const slim = shrunk(body);
    const meets = (height: number): boolean => overlaps(raised(slim, height), other);
    const steps = Math.min(MOST_STEPS, Math.max(1, Math.ceil(meters / (sizeOf(body) / 4))));

    for (let step = 0; step <= steps; step += 1) {
      if (meets(meters * step / steps)) {
        return step === 0 ? 0 : turning(meters * (step - 1) / steps, meters * step / steps, meets);
      }
    }

    return meters;
  }

  const lifts = new Map<string, number>();
  const moved: DynamicBody[] = [];

  function lift(body: DynamicBody, meters: number): void {
    if (meters > (lifts.get(body.id) ?? 0) + 1e-9 * sizeOf(body)) {
      lifts.set(body.id, meters);
      moved.push(body);
    }
  }

  for (const support of grown) {
    const was = old.get(support.id) ?? support;

    if (support.kind === "dynamic" && after.environment.movingBodiesCollide === false) {
      continue;
    }

    for (const body of movers) {
      if (body.id !== support.id && inLine(body, support) && isAbove(old.get(body.id) as DynamicBody | undefined ?? body, was)) {
        const meters = clearance(body, support);

        if (meters === undefined) {
          return refuse(`There is no room to lift ${nameOf(body)}.`);
        }

        lift(body, meters);
      }
    }
  }

  // Each lifted body takes along what it meets on its way up.
  for (let body = moved.shift(); body !== undefined; body = moved.shift()) {
    const meters = lifts.get(body.id) ?? 0;

    for (const other of after.environment.movingBodiesCollide === false ? [] : movers) {
      if (other.id !== body.id && isAbove(other, body)) {
        const free = room(body, other, meters);
        lift(other, free < 4 * RESTING_SHARE * sizeOf(body) ? meters : meters - free);
      }
    }
  }

  const bodies = after.bodies.map((body) => raised(body, lifts.get(body.id) ?? 0));
  const names = new Map(after.bodies.map((body) => [body.id, nameOf(body)]));

  for (const joint of after.joints ?? []) {
    const held = joint.kind === "pin" ? [joint.bodyId] : [joint.bodyAId, joint.bodyBId, ...(joint.kind === "rope" && joint.pulley !== undefined ? [joint.pulley.bodyId] : [])];
    const id = held.find((bodyId) => lifts.has(bodyId));

    if (id === undefined || joint.kind === "spring") {
      continue;
    }

    const length = joint.kind === "pin" ? undefined : ropeLengthMeters(bodies, joint);
    const past = joint.kind === "pin" || length === undefined ? Infinity : joint.kind === "rod" ? Math.abs(length - joint.lengthMeters) : length - joint.lengthMeters;
    const slack = joint.kind === "pin" ? 0 : Math.max(1e-3 * joint.lengthMeters, 0);

    if (past > slack) {
      return refuse(`${names.get(id) ?? ""} can't be lifted: a ${joint.kind} holds it.`);
    }
  }

  for (const body of movers) {
    const meters = lifts.get(body.id);
    const blocker = meters === undefined ? undefined : after.bodies.find((other) => other.kind === "static" && !grown.includes(other) && !overlaps(shrunk(body), other) && room(body, other, meters) < meters);

    if (blocker !== undefined) {
      return refuse(`${names.get(body.id) ?? ""} can't be lifted: ${names.get(blocker.id) ?? ""} is in the way.`);
    }
  }

  return { ok: true, value: lifts.size === 0 ? after : { ...after, bodies } };
}
