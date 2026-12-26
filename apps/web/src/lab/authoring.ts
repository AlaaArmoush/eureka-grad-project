// Supplies the physical types used to construct editable scene objects.
import type {
  Body,
  DynamicBody,
  DynamicBoxBody,
  DynamicCircleBody,
  Joint,
  RopeJoint,
  SceneDefinition,
  SinusoidalForceDefinition,
  SpringJoint,
  StaticBody,
  StaticBoxBody,
  TargetTrigger,
  TrackShape,
  Vector2,
} from "@eureka/contracts";

import { placeFieldObject, sceneObjects, type EditorObject, type FieldObjectKind, type ViewSize } from "./field-objects.js";
import { buildTrack, DEFAULT_CORNER_RADIUS_METERS, fitRadii, MIN_TRACK_RADIUS_METERS, maxCornerRadius, nearestSegment, trackBlueprint, trackLine, trackWorldPoints, type TrackPreset } from "./tracks.js";

// Supplies the engine's own surface geometry, so editing uses the same contact definition as validation.
import { surfaceContactGeometry } from "@eureka/engine";

// A gap this small (1 micrometre) still counts as resting on a surface when resizing.
const SUPPORT_CONTACT_TOLERANCE_METERS = 1e-6;

// Works something out of a scene once and keeps it until another scene is asked about. Scenes are replaced, never changed in place.
export function oncePerScene<T>(workOut: (scene: SceneDefinition) => T): (scene: SceneDefinition) => T {
  let kept: { readonly scene: SceneDefinition; readonly result: T } | undefined;

  return (scene) => {
    if (kept?.scene !== scene) {
      kept = { scene, result: workOut(scene) };
    }

    return kept.result;
  };
}

// Build starting conditions without changing any scene object's identity.
export function updateEnvironmentInScene(
  scene: SceneDefinition,
  environment: SceneDefinition["environment"],
): SceneDefinition {
  return {
    ...scene,
    revision: scene.revision + 1,
    environment: structuredClone(environment),
  };
}

// Each kind carries only its own properties.
export type PlacementDefinition =
  | {
      readonly entityKind: "projectile";
      readonly projectileProperties: ProjectilePlacementProperties;
    }
  | {
      readonly entityKind: "box";
      readonly boxProperties: MovingBoxPlacementProperties;
    }
  | {
      readonly entityKind: "platform";
      readonly platformProperties: PlatformPlacementProperties;
    }
  | {
      readonly entityKind: "ramp";
      readonly rampProperties: RampPlacementProperties;
    }
  | { readonly entityKind: "track"; readonly preset: TrackPreset }
  | {
      readonly entityKind: "target";
      readonly targetProperties: TargetPlacementProperties;
    }
  | { readonly entityKind: "pin" }
  // A rope takes two clicks, body A then body B; clicking a pulley in between makes the rope go over it.
  | { readonly entityKind: "rope"; readonly firstBodyId: string | null; readonly pulleyId: string | null }
  // Two clicks like a rope, but never over a pulley.
  | { readonly entityKind: "spring" | "rod"; readonly firstBodyId: string | null }
  | { readonly entityKind: "pulley" }
  | { readonly entityKind: FieldObjectKind };

export type PlaceableEntityKind = PlacementDefinition["entityKind"];

export type PlacementRequest = PlacementDefinition & {
  readonly positionMeters: Vector2;
  // How a box lies on the surface it was placed on.
  readonly angleRadians?: number;
  // What the canvas shows, which sizes a new region and says whether a particle joins an atom.
  readonly view: ViewSize;
};

export interface MoveEntityRequest {
  readonly entityId: string;
  readonly positionMeters: Vector2;
  // Only for one that turned to lie on a surface; it has no joints.
  readonly angleRadians?: number;
}

// A change to several objects at once: the new scene and the objects it touched.
export interface SceneGroupChange {
  readonly scene: SceneDefinition;
  readonly entityIds: readonly string[];
}
// reservedIds holds IDs used earlier in this run, so a removed object's ID is never given to a new one.
export function createUniqueEntityId(
  prefix: string,
  scene: SceneDefinition,
  reservedIds: ReadonlySet<string> = new Set(),
): string {
  const existingIds = new Set<string>(reservedIds);

  for (const object of sceneObjects(scene)) {
    existingIds.add(object.id);
  }

  for (const joint of scene.joints ?? []) {
    existingIds.add(joint.id);
  }

  let suffix = 1;
  let candidate = `${prefix}-${suffix}`;

  while (existingIds.has(candidate)) {
    suffix += 1;
    candidate = `${prefix}-${suffix}`;
  }

  return candidate;
}
export interface SceneDraftChange {
  readonly scene: SceneDefinition;
  readonly entityId: string;
}

export interface FrictionProperties {
  readonly staticFrictionCoefficient: number;
  readonly kineticFrictionCoefficient: number;
}

// A missing coefficient means 0 in the contract.
export const FRICTIONLESS: FrictionProperties = {
  staticFrictionCoefficient: 0,
  kineticFrictionCoefficient: 0,
};

// Ordinary dry surfaces. Friction is √(μA·μB), so it acts only when both bodies have some.
export const DEFAULT_FRICTION: FrictionProperties = {
  staticFrictionCoefficient: 0.5,
  kineticFrictionCoefficient: 0.4,
};

// What every moving body's form edits besides its size.
export interface MovingBodyProperties extends FrictionProperties {
  readonly massKilograms: number;
  readonly launchSpeedMetersPerSecond: number;
  readonly launchAngleDegrees: number;
  readonly restitution: number;
  readonly sticky: boolean;
  // How the body is turned (degrees, anticlockwise) and its starting spin ω (rad/s, anticlockwise positive).
  readonly bodyAngleDegrees: number;
  readonly spinRadiansPerSecond: number;
}

function movingBodyMaterial(
  properties: MovingBodyProperties,
): DynamicBody["material"] {
  return {
    restitution: properties.restitution,
    staticFrictionCoefficient: properties.staticFrictionCoefficient,
    kineticFrictionCoefficient: properties.kineticFrictionCoefficient,
    sticky: properties.sticky,
  };
}

// Launch speed and direction (degrees from +x) plus the starting spin, as a velocity.
function launchVelocity(
  speedMetersPerSecond: number,
  angleDegrees: number,
  spinRadiansPerSecond: number,
): DynamicBody["velocity"] {
  const angleRadians = (angleDegrees * Math.PI) / 180;

  return {
    linearMetersPerSecond: {
      x: speedMetersPerSecond * Math.cos(angleRadians),
      y: speedMetersPerSecond * Math.sin(angleRadians),
    },
    angularRadiansPerSecond: spinRadiansPerSecond,
  };
}

function degreesToRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

//RAMPS
export interface RampPlacementProperties extends FrictionProperties {
  readonly widthMeters: number;
  readonly heightMeters: number;
  readonly angleDegrees: number;
  readonly restitution: number;
}

export const DEFAULT_RAMP_PROPERTIES: RampPlacementProperties = {
  widthMeters: 6,
  heightMeters: 0.5,
  angleDegrees: 30,
  restitution: 0,
  ...FRICTIONLESS,
};

function createRamp(
  id: string,
  positionMeters: Vector2,
  properties: RampPlacementProperties,
): StaticBody {
  const angleRadians = (properties.angleDegrees * Math.PI) / 180;

  return {
    id,
    kind: "static",
    shape: {
      kind: "box",
      widthMeters: properties.widthMeters,
      heightMeters: properties.heightMeters,
    },
    material: {
      restitution: properties.restitution,
      staticFrictionCoefficient: properties.staticFrictionCoefficient,
      kineticFrictionCoefficient: properties.kineticFrictionCoefficient,
    },
    pose: {
      positionMeters: { ...positionMeters },
      angleRadians,
    },
  };
}
// The body with its display colour set, or back to the lab's own colour when color is undefined.
export function setBodyColorInScene(scene: SceneDefinition, bodyId: string, color: string | undefined): SceneDraftChange {
  const painted = (body: Body): Body => {
    const copy: Body & { color?: string } = { ...body };

    if (color === undefined) {
      delete copy.color;
    } else {
      copy.color = color;
    }

    return copy;
  };

  return { scene: { ...scene, revision: scene.revision + 1, bodies: scene.bodies.map((body) => (body.id === bodyId ? painted(body) : body)) }, entityId: bodyId };
}

export function updateStaticBodyInScene(
  scene: SceneDefinition,
  bodyId: string,
  properties: RampPlacementProperties,
): SceneDraftChange {
  const angleRadians = (properties.angleDegrees * Math.PI) / 180;

  const updatedBodies = scene.bodies.map<Body>((body) => {
    if (body.id !== bodyId || body.kind !== "static" || body.shape.kind !== "box") {
      return body;
    }

    return {
      ...body,
      shape: {
        ...body.shape,
        widthMeters: properties.widthMeters,
        heightMeters: properties.heightMeters,
      },
      material: {
        ...body.material,
        restitution: properties.restitution,
        staticFrictionCoefficient: properties.staticFrictionCoefficient,
        kineticFrictionCoefficient: properties.kineticFrictionCoefficient,
      },
      pose: {
        ...body.pose,
        angleRadians,
      },
    };
  });

  return {
    scene: {
      ...scene,
      revision: scene.revision + 1,
      bodies: updatedBodies,
    },
    entityId: bodyId,
  };
}
// Tracks
// What a track's inspector edits besides its shape: its surface.
export interface TrackProperties extends FrictionProperties {
  readonly restitution: number;
}

function createTrack(id: string, positionMeters: Vector2, preset: TrackPreset): StaticBody {
  const { angleRadians, shape } = trackBlueprint(preset);

  return {
    id,
    kind: "static",
    shape,
    material: { restitution: 0, ...DEFAULT_FRICTION },
    pose: { positionMeters: { ...positionMeters }, angleRadians },
  };
}

export function updateTrackInScene(scene: SceneDefinition, trackId: string, properties: TrackProperties): SceneDraftChange {
  const bodies = scene.bodies.map<Body>((body) => body.id === trackId && body.kind === "static" && body.shape.kind === "track"
    ? { ...body, material: { ...body.material, restitution: properties.restitution, staticFrictionCoefficient: properties.staticFrictionCoefficient, kineticFrictionCoefficient: properties.kineticFrictionCoefficient } }
    : body);

  return { scene: { ...scene, revision: scene.revision + 1, bodies }, entityId: trackId };
}

// One change to a track's shape: move a point, add a corner on a straight, remove a point, or set a corner's arc radius.
export type TrackReshape =
  | { readonly kind: "move"; readonly index: number; readonly pointMeters: Vector2 }
  | { readonly kind: "add"; readonly pointMeters: Vector2 }
  | { readonly kind: "remove"; readonly index: number }
  | { readonly kind: "radius"; readonly index: number; readonly radiusMeters: number };

// A new corner sits this far off the line, so the bend shows and can be dragged.
const NEW_CORNER_OFFSET_METERS = 0.5;

// The track with one change applied, its pieces rebuilt to stay straight and arc and smooth; undefined when the change would not fit.
export function reshapeTrackBody(body: Body, change: TrackReshape): Body | undefined {
  const geometry = body.kind === "static" && body.shape.kind === "track" ? trackWorldPoints(body.shape, body.pose) : undefined;

  if (body.kind !== "static" || geometry === undefined) {
    return undefined;
  }

  const points = [...geometry.points];
  let radii = [...geometry.radii];
  const last = points.length - 1;

  if (change.kind === "move" && change.index >= 0 && change.index <= last) {
    points[change.index] = { ...change.pointMeters };
    radii = fitRadii(points, radii);
  } else if (change.kind === "add") {
    const { segment, along } = nearestSegment(points, change.pointMeters);
    const from = points[segment];
    const to = points[segment + 1];

    if (from === undefined || to === undefined) {
      return undefined;
    }

    const length = Math.hypot(to.x - from.x, to.y - from.y);
    // Toward the side of the line the click fell on.
    const side = (to.x - from.x) * (change.pointMeters.y - from.y) - (to.y - from.y) * (change.pointMeters.x - from.x) < 0 ? -1 : 1;
    const offset = Math.min(NEW_CORNER_OFFSET_METERS, length / 4) * side;
    points.splice(segment + 1, 0, { x: from.x + (to.x - from.x) * along - (to.y - from.y) / length * offset, y: from.y + (to.y - from.y) * along + (to.x - from.x) / length * offset });
    radii.splice(segment, 0, DEFAULT_CORNER_RADIUS_METERS);
    radii = fitRadii(points, radii);
  } else if (change.kind === "remove" && points.length > 2 && change.index >= 0 && change.index <= last) {
    points.splice(change.index, 1);
    radii.splice(change.index === 0 ? 0 : Math.min(change.index - 1, radii.length - 1), 1);
  } else if (change.kind === "radius" && change.index >= 1 && change.index < last) {
    radii[change.index - 1] = Math.max(MIN_TRACK_RADIUS_METERS, Math.min(change.radiusMeters, maxCornerRadius(points, radii, change.index)));
  } else {
    return undefined;
  }

  const built = buildTrack(points, radii);
  const start = points[0];
  return built === undefined || start === undefined ? undefined : { ...body, shape: built.shape, pose: { positionMeters: { ...start }, angleRadians: built.angleRadians } };
}

export function reshapeTrackInScene(scene: SceneDefinition, trackId: string, change: TrackReshape): SceneDraftChange | undefined {
  const track = scene.bodies.find((body) => body.id === trackId);
  const reshaped = track === undefined ? undefined : reshapeTrackBody(track, change);
  return reshaped === undefined ? undefined : { scene: { ...scene, revision: scene.revision + 1, bodies: scene.bodies.map((body) => body.id === trackId ? reshaped : body) }, entityId: trackId };
}

// Dynamic Ball
// How the ball's mass is spread, which sets I = β·m·R².
export type BallShape = "solidDisk" | "solidSphere" | "hollow";

export const BALL_SHAPE_FACTORS: Record<BallShape, number> = {
  solidDisk: 0.5,
  solidSphere: 0.4,
  hollow: 1,
};

// Dropdown text for each shape, in menu order.
export const BALL_SHAPE_NAMES: Record<BallShape, string> = {
  solidSphere: "Solid sphere",
  solidDisk: "Solid disk",
  hollow: "Hollow",
};
export const BALL_SHAPE_OPTIONS = Object.entries(BALL_SHAPE_NAMES).map(([value, label]) => ({ value, label }));

// True when a form's text is one of the shapes.
export function isBallShape(text: string): text is BallShape {
  return text in BALL_SHAPE_FACTORS;
}

export function ballInertia(
  shape: BallShape,
  massKilograms: number,
  radiusMeters: number,
): number {
  return (
    BALL_SHAPE_FACTORS[shape] * massKilograms * radiusMeters * radiusMeters
  );
}

// Reads the shape back from a ball's inertia; a missing value is the engine's solid-disk default.
export function ballShapeOf(
  inertia: number | undefined,
  massKilograms: number,
  radiusMeters: number,
): BallShape {
  if (inertia === undefined) {
    return "solidDisk";
  }

  const factor = inertia / (massKilograms * radiusMeters * radiusMeters);

  for (const shape of ["solidSphere", "hollow"] as const) {
    if (Math.abs(factor - BALL_SHAPE_FACTORS[shape]) < 1e-9) {
      return shape;
    }
  }

  return "solidDisk";
}

export interface ProjectilePlacementProperties extends MovingBodyProperties {
  readonly radiusMeters: number;
  readonly ballShape: BallShape;
}

export const DEFAULT_PROJECTILE_PROPERTIES: ProjectilePlacementProperties = {
  massKilograms: 1,
  radiusMeters: 0.5,
  ballShape: "solidSphere",
  launchSpeedMetersPerSecond: 20,
  launchAngleDegrees: 30,
  restitution: 0,
  sticky: false,
  bodyAngleDegrees: 0,
  spinRadiansPerSecond: 0,
  ...FRICTIONLESS,
};

// A new pulley's wheel; the Inspector edits its mass, radius and shape like any ball.
export const DEFAULT_PULLEY_PROPERTIES = { massKilograms: 1, radiusMeters: 0.3, ballShape: "solidDisk" } as const;

const DEFAULT_SPRING_PROPERTIES = { stiffnessNewtonsPerMeter: 10, dampingNewtonSecondsPerMeter: 0 } as const;

function createProjectile(
  id: string,
  positionMeters: Vector2,
  properties: ProjectilePlacementProperties,
): DynamicCircleBody {
  return {
    id,
    kind: "dynamic",
    shape: {
      kind: "circle",
      radiusMeters: properties.radiusMeters,
    },
    massKilograms: properties.massKilograms,
    momentOfInertiaKilogramMetersSquared: ballInertia(
      properties.ballShape,
      properties.massKilograms,
      properties.radiusMeters,
    ),
    material: movingBodyMaterial(properties),
    pose: {
      positionMeters: { ...positionMeters },
      angleRadians: degreesToRadians(properties.bodyAngleDegrees),
    },
    velocity: launchVelocity(
      properties.launchSpeedMetersPerSecond,
      properties.launchAngleDegrees,
      properties.spinRadiansPerSecond,
    ),
  };
}

export function updateProjectileInScene(
  scene: SceneDefinition,
  projectileId: string,
  properties: ProjectilePlacementProperties,
): SceneDraftChange {
  const velocity = launchVelocity(
    properties.launchSpeedMetersPerSecond,
    properties.launchAngleDegrees,
    properties.spinRadiansPerSecond,
  );
  const staticSurfaces = scene.bodies.filter(
    (body): body is StaticBoxBody => body.kind === "static" && body.shape.kind === "box",
  );

  const updatedBodies = scene.bodies.map<Body>((body) => {
    if (
      body.id !== projectileId ||
      body.kind !== "dynamic" ||
      body.shape.kind !== "circle"
    ) {
      return body;
    }

    // A ball resting on a surface grows or shrinks away from that surface, so it stays supported.
    const radiusChange = properties.radiusMeters - body.shape.radiusMeters;
    let positionMeters = body.pose.positionMeters;

    for (const surface of staticSurfaces) {
      const contact = surfaceContactGeometry(
        {
          id: body.id,
          radiusMeters: body.shape.radiusMeters,
          positionMeters: body.pose.positionMeters,
        },
        surface,
      );

      if (
        Math.abs(contact.clearanceMeters) <= SUPPORT_CONTACT_TOLERANCE_METERS
      ) {
        positionMeters = {
          x: positionMeters.x + contact.normal.x * radiusChange,
          y: positionMeters.y + contact.normal.y * radiusChange,
        };
      }
    }

    return {
      ...body,
      pose: { positionMeters, angleRadians: degreesToRadians(properties.bodyAngleDegrees) },
      shape: {
        kind: "circle",
        radiusMeters: properties.radiusMeters,
      },
      massKilograms: properties.massKilograms,
      momentOfInertiaKilogramMetersSquared: ballInertia(
        properties.ballShape,
        properties.massKilograms,
        properties.radiusMeters,
      ),
      material: movingBodyMaterial(properties),
      velocity,
    };
  });

  return {
    scene: {
      ...scene,
      revision: scene.revision + 1,
      bodies: updatedBodies,
    },
    entityId: projectileId,
  };
}
// Moving box
export interface MovingBoxPlacementProperties extends MovingBodyProperties {
  readonly widthMeters: number;
  readonly heightMeters: number;
}

export const DEFAULT_MOVING_BOX_PROPERTIES: MovingBoxPlacementProperties = {
  massKilograms: 1,
  widthMeters: 1,
  heightMeters: 1,
  launchSpeedMetersPerSecond: 0,
  launchAngleDegrees: 0,
  restitution: 0,
  sticky: false,
  bodyAngleDegrees: 0,
  spinRadiansPerSecond: 0,
  ...FRICTIONLESS,
};
function createMovingBox(
  id: string,
  positionMeters: Vector2,
  properties: MovingBoxPlacementProperties,
): DynamicBoxBody {
  return {
    id,
    kind: "dynamic",
    shape: {
      kind: "box",
      widthMeters: properties.widthMeters,
      heightMeters: properties.heightMeters,
    },
    massKilograms: properties.massKilograms,
    material: movingBodyMaterial(properties),
    pose: {
      positionMeters: { ...positionMeters },
      angleRadians: degreesToRadians(properties.bodyAngleDegrees),
    },
    velocity: launchVelocity(
      properties.launchSpeedMetersPerSecond,
      properties.launchAngleDegrees,
      properties.spinRadiansPerSecond,
    ),
  };
}

export function updateMovingBoxInScene(
  scene: SceneDefinition,
  boxId: string,
  properties: MovingBoxPlacementProperties,
): SceneDraftChange {
  const velocity = launchVelocity(
    properties.launchSpeedMetersPerSecond,
    properties.launchAngleDegrees,
    properties.spinRadiansPerSecond,
  );

  const updatedBodies = scene.bodies.map<Body>((body) => {
    if (
      body.id !== boxId ||
      body.kind !== "dynamic" ||
      body.shape.kind !== "box"
    ) {
      return body;
    }

    // Keep the bottom face where it is, so a box on a surface grows upward instead of into it.
    const heightChange = properties.heightMeters - body.shape.heightMeters;
    const angle = body.pose.angleRadians;
    const positionMeters = {
      x: body.pose.positionMeters.x - (Math.sin(angle) * heightChange) / 2,
      y: body.pose.positionMeters.y + (Math.cos(angle) * heightChange) / 2,
    };

    return {
      ...body,
      pose: { positionMeters, angleRadians: degreesToRadians(properties.bodyAngleDegrees) },
      shape: {
        kind: "box",
        widthMeters: properties.widthMeters,
        heightMeters: properties.heightMeters,
      },
      massKilograms: properties.massKilograms,
      material: movingBodyMaterial(properties),
      velocity,
    };
  });

  return {
    scene: { ...scene, revision: scene.revision + 1, bodies: updatedBodies },
    entityId: boxId,
  };
}
// Platform
export interface PlatformPlacementProperties {
  readonly widthMeters: number;
  readonly heightMeters: number;
  readonly restitution: number;
}

export const DEFAULT_PLATFORM_PROPERTIES: PlatformPlacementProperties = {
  widthMeters: 4,
  heightMeters: 1,
  restitution: 0,
};
function createPlatform(
  id: string,
  positionMeters: Vector2,
  properties: PlatformPlacementProperties,
): StaticBody {
  return {
    id,
    kind: "static",
    shape: {
      kind: "box",
      widthMeters: properties.widthMeters,
      heightMeters: properties.heightMeters,
    },
    material: {
      restitution: properties.restitution,
    },
    pose: {
      positionMeters: { ...positionMeters },
      angleRadians: 0,
    },
  };
}

// Target
export interface TargetPlacementProperties {
  readonly radiusMeters: number;
}

export const DEFAULT_TARGET_PROPERTIES: TargetPlacementProperties = {
  radiusMeters: 0.75,
};
function createTarget(
  id: string,
  positionMeters: Vector2,
  properties: TargetPlacementProperties,
): TargetTrigger {
  return {
    id,
    kind: "target",
    shape: {
      kind: "circle",
      radiusMeters: properties.radiusMeters,
    },
    pose: {
      positionMeters: { ...positionMeters },
      angleRadians: 0,
    },
  };
}
export function placeEntityInScene(
  scene: SceneDefinition,
  request: PlacementRequest,
  reservedIds?: ReadonlySet<string>,
): SceneDraftChange {
  const id = createUniqueEntityId(request.entityKind, scene, reservedIds);
  let bodies = scene.bodies;
  let triggers = scene.triggers;
  let joints = scene.joints;
  let entityId = id;

  switch (request.entityKind) {
    case "projectile":
      bodies = [
        ...scene.bodies,
        createProjectile(
          id,
          request.positionMeters,
          request.projectileProperties,
        ),
      ];
      break;
    case "box":
      bodies = [
        ...scene.bodies,
        { ...createMovingBox(id, request.positionMeters, request.boxProperties), pose: { positionMeters: { ...request.positionMeters }, angleRadians: request.angleRadians ?? 0 } },
      ];
      break;
    case "platform":
      bodies = [
        ...scene.bodies,
        createPlatform(id, request.positionMeters, request.platformProperties),
      ];
      break;
    case "ramp":
      bodies = [
        ...scene.bodies,
        createRamp(id, request.positionMeters, request.rampProperties),
      ];
      break;
    case "track":
      bodies = [...scene.bodies, createTrack(id, request.positionMeters, request.preset)];
      break;
    case "target":
      triggers = [
        ...scene.triggers,
        createTarget(id, request.positionMeters, request.targetProperties),
      ];
      break;
    case "pin": {
      // Fixes the clicked point of the body under it; that body stays selected.
      const body = findBodyAt(scene, request.positionMeters);

      if (body !== undefined && placementProblem(scene, request) === null) {
        joints = [...(scene.joints ?? []), { kind: "pin", id, bodyId: body.id, anchorMeters: { ...request.positionMeters } }];
        entityId = body.id;
      }
      break;
    }
    case "rope": {
      // Joins both centres with a rope as long as the path between them now, so it starts just taut.
      const bodyA = scene.bodies.find((body) => body.id === request.firstBodyId);
      const bodyB = findBodyAt(scene, request.positionMeters);
      const pulley = scene.bodies.find((body) => body.id === request.pulleyId);

      if (bodyA === undefined || bodyB === undefined || placementProblem(scene, request) !== null) {
        break;
      }

      // Over a pulley the rope goes over the top: clockwise when A is left of the pulley.
      const ends = pulley === undefined
        ? { bodyAId: bodyA.id, bodyBId: bodyB.id }
        : { bodyAId: bodyA.id, bodyBId: bodyB.id, pulley: { bodyId: pulley.id, wrap: bodyA.pose.positionMeters.x < pulley.pose.positionMeters.x ? "clockwise" as const : "counterclockwise" as const } };
      joints = [...(scene.joints ?? []), { kind: "rope", id, ...ends, lengthMeters: ropeLengthMeters(scene.bodies, ends) ?? 0 }];
      entityId = bodyB.id;
      break;
    }
    case "spring":
    case "rod": {
      // Joins both centres at their distance now: a spring starts relaxed, a rod keeps that length.
      const bodyA = scene.bodies.find((body) => body.id === request.firstBodyId);
      const bodyB = findBodyAt(scene, request.positionMeters);

      if (bodyA === undefined || bodyB === undefined || placementProblem(scene, request) !== null) {
        break;
      }

      const ends = { bodyAId: bodyA.id, bodyBId: bodyB.id };
      const lengthMeters = ropeLengthMeters(scene.bodies, ends) ?? 0;
      joints = [...(scene.joints ?? []), request.entityKind === "spring"
        ? { kind: "spring", id, ...ends, restLengthMeters: lengthMeters, ...DEFAULT_SPRING_PROPERTIES }
        : { kind: "rod", id, ...ends, lengthMeters }];
      entityId = bodyB.id;
      break;
    }
    case "pulley": {
      // A light wheel pinned at its centre: a solid disk that turns but does not fall.
      const pulley = createProjectile(id, request.positionMeters, { ...DEFAULT_PROJECTILE_PROPERTIES, ...DEFAULT_PULLEY_PROPERTIES, launchSpeedMetersPerSecond: 0 });
      bodies = [...scene.bodies, pulley];
      const pinId = createUniqueEntityId("pin", { ...scene, bodies }, new Set([...(reservedIds ?? []), id]));
      joints = [...(scene.joints ?? []), { kind: "pin", id: pinId, bodyId: id, anchorMeters: { ...request.positionMeters } }];
      break;
    }
    default:
      return { scene: { ...placeFieldObject(scene, request.entityKind, id, request.positionMeters, request.view), revision: scene.revision + 1 }, entityId: id };
  }

  return {
    scene: { ...scene, revision: scene.revision + 1, bodies, triggers, ...(joints === undefined ? {} : { joints }) },
    entityId,
  };
}

// What Copy keeps: the object, and whether it is a pulley, so a pasted pulley gets its own centre pin.
export interface CopiedEntity {
  readonly entity: EditorObject;
  readonly pulley: boolean;
}

export function copyEntity(scene: SceneDefinition, entityId: string): CopiedEntity | undefined {
  const entity = sceneObjects(scene).find((candidate) => candidate.id === entityId);
  return entity === undefined ? undefined : { entity: structuredClone(entity), pulley: entity.kind !== "target" && entity.kind !== "region" && isPulley(scene, entity) };
}

// A copy with a new ID at positionMeters, keeping its size, material, angle and velocity. Ropes and pins stay with the original, except a pulley's own centre pin.
export function pasteEntityInScene(scene: SceneDefinition, copied: CopiedEntity, positionMeters: Vector2, reservedIds?: ReadonlySet<string>): SceneDraftChange {
  // "ramp" or "ramp-2" gives the next free "ramp-N": the name is kept, because the drawing reads "ramp" and "ground" from it.
  const id = createUniqueEntityId(copied.entity.id.replace(/-\d+$/, ""), scene, reservedIds);
  const pose = { ...copied.entity.pose, positionMeters: { ...positionMeters } };
  const revision = scene.revision + 1;

  if (copied.entity.kind === "region") {
    return { scene: { ...scene, revision, regions: [...(scene.regions ?? []), { ...structuredClone(copied.entity.region), id, centerMeters: { ...positionMeters } }] }, entityId: id };
  }

  if (copied.entity.kind === "target") {
    return { scene: { ...scene, revision, triggers: [...scene.triggers, { ...structuredClone(copied.entity), id, pose }] }, entityId: id };
  }

  const bodies = [...scene.bodies, { ...structuredClone(copied.entity), id, pose }];

  if (!copied.pulley) {
    return { scene: { ...scene, revision, bodies }, entityId: id };
  }

  const pinId = createUniqueEntityId("pin", { ...scene, bodies }, new Set([...(reservedIds ?? []), id]));
  const joints: Joint[] = [...(scene.joints ?? []), { kind: "pin", id: pinId, bodyId: id, anchorMeters: { ...positionMeters } }];
  return { scene: { ...scene, revision, bodies, joints }, entityId: id };
}

export function copyEntities(scene: SceneDefinition, entityIds: readonly string[]): CopiedEntity[] {
  return entityIds.flatMap((entityId) => copyEntity(scene, entityId) ?? []);
}

// A group of copies with their centre at positionMeters and their spacing kept, each with a new ID.
export function pasteEntitiesInScene(scene: SceneDefinition, copies: readonly CopiedEntity[], positionMeters: Vector2, reservedIds?: ReadonlySet<string>): SceneGroupChange {
  const centre = groupCentre(copies);
  const entityIds: string[] = [];
  let pasted = scene;

  for (const copied of copies) {
    const at = { x: copied.entity.pose.positionMeters.x - centre.x + positionMeters.x, y: copied.entity.pose.positionMeters.y - centre.y + positionMeters.y };
    const change = pasteEntityInScene(pasted, copied, at, reservedIds);
    pasted = change.scene;
    entityIds.push(change.entityId);
  }

  return { scene: { ...pasted, revision: scene.revision + 1 }, entityIds };
}

// The middle of the copies' centres.
export function groupCentre(copies: readonly CopiedEntity[]): Vector2 {
  const total = copies.reduce((sum, { entity }) => ({ x: sum.x + entity.pose.positionMeters.x, y: sum.y + entity.pose.positionMeters.y }), { x: 0, y: 0 });
  return { x: total.x / copies.length, y: total.y / copies.length };
}

export type EntityTransform = "rotateClockwise" | "rotateCounterclockwise" | "resetAngle" | "flipHorizontal";

// Turn or mirror a body about its centre. Its pins turn with it, as a move carries them; a flip also mirrors its velocity and spin.
export function transformEntityInScene(scene: SceneDefinition, entityId: string, transform: EntityTransform): SceneDraftChange {
  const body = scene.bodies.find((candidate) => candidate.id === entityId);

  if (body === undefined) {
    return { scene, entityId };
  }

  const angle = body.pose.angleRadians;
  // Worked in degrees, rounded, and stored as the Inspector stores a typed angle, so it reads back as -40, not -40.0000000000154.
  const degrees = Math.round((angle * 180) / Math.PI * 1e9) / 1e9;
  // A rectangle mirrored left-right lies at 180° − θ: a 30° ramp becomes 150°. Clockwise is negative, as the y axis points up.
  const targetDegrees = transform === "rotateClockwise" ? degrees - 90 : transform === "rotateCounterclockwise" ? degrees + 90 : transform === "resetAngle" ? 0 : 180 - degrees;
  // Kept in (−180°, 180°].
  const wrappedDegrees = targetDegrees - 360 * Math.ceil((targetDegrees - 180) / 360);
  const nextAngle = (wrappedDegrees * Math.PI) / 180;
  const turn = nextAngle - angle;
  const centre = body.pose.positionMeters;

  function carry(point: Vector2): Vector2 {
    const dx = point.x - centre.x;
    const dy = point.y - centre.y;

    if (transform === "flipHorizontal") {
      return { x: centre.x - dx, y: point.y };
    }

    return { x: centre.x + dx * Math.cos(turn) - dy * Math.sin(turn), y: centre.y + dx * Math.sin(turn) + dy * Math.cos(turn) };
  }

  const pose = { ...body.pose, angleRadians: nextAngle };
  const flipped = transform === "flipHorizontal";
  const nextBody: Body = body.kind === "dynamic" && flipped
    ? { ...body, pose, velocity: { linearMetersPerSecond: { x: -body.velocity.linearMetersPerSecond.x, y: body.velocity.linearMetersPerSecond.y }, angularRadiansPerSecond: -body.velocity.angularRadiansPerSecond } }
    : { ...body, pose };
  const joints = scene.joints?.map((joint) => joint.kind === "pin" && joint.bodyId === entityId ? { ...joint, anchorMeters: carry(joint.anchorMeters) } : joint);

  return {
    scene: { ...scene, revision: scene.revision + 1, bodies: scene.bodies.map((candidate) => candidate.id === entityId ? nextBody : candidate), ...(joints === undefined ? {} : { joints }) },
    entityId,
  };
}

// Why a pin, rope, spring or rod can't go at the clicked point, or null when it can. Other kinds are never refused here.
export function placementProblem(scene: SceneDefinition, request: PlacementRequest): string | null {
  const body = findBodyAt(scene, request.positionMeters);

  if (request.entityKind === "pin") {
    return body?.kind === "dynamic" ? null : "Click on a ball or box to pin it.";
  }

  if (request.entityKind !== "rope" && request.entityKind !== "spring" && request.entityKind !== "rod") {
    return null;
  }

  const first = scene.bodies.find((candidate) => candidate.id === request.firstBodyId);
  const pulleyId = request.entityKind === "rope" ? request.pulleyId : null;

  if (first === undefined) {
    return `Click the first body for the ${request.entityKind} again.`;
  }

  if (body === undefined) {
    return `Click on a second body for the ${request.entityKind}.`;
  }

  if (body.id === first.id || body.id === pulleyId) {
    return `A ${request.entityKind} needs two different bodies.`;
  }

  if (body.kind === "static" && first.kind === "static") {
    return `At least one end of a ${request.entityKind} must be a ball or box.`;
  }

  if (pulleyId !== null) {
    const pulley = scene.bodies.find((candidate) => candidate.id === pulleyId);

    if (pulley === undefined || pulley.shape.kind !== "circle") {
      return "That pulley is gone. Start the rope again.";
    }

    const wrap = first.pose.positionMeters.x < pulley.pose.positionMeters.x ? "clockwise" : "counterclockwise";

    if (ropeOverPulley(pulley.pose.positionMeters, pulley.shape.radiusMeters, wrap, first.pose.positionMeters, body.pose.positionMeters) === undefined) {
      return "Both rope ends must be outside the pulley.";
    }
  }

  return null;
}

// The length of rope that runs between its ends now, straight or over its pulley; undefined if a body is missing.
export function ropeLengthMeters(bodies: readonly Body[], rope: Pick<RopeJoint, "bodyAId" | "bodyBId" | "pulley">): number | undefined {
  const a = bodies.find((body) => body.id === rope.bodyAId)?.pose.positionMeters;
  const b = bodies.find((body) => body.id === rope.bodyBId)?.pose.positionMeters;

  if (a === undefined || b === undefined) {
    return undefined;
  }

  if (rope.pulley === undefined) {
    return Math.hypot(b.x - a.x, b.y - a.y);
  }

  const pulleyId = rope.pulley.bodyId;
  const pulley = bodies.find((body) => body.id === pulleyId);

  if (pulley === undefined || pulley.shape.kind !== "circle") {
    return undefined;
  }

  const path = ropeOverPulley(pulley.pose.positionMeters, pulley.shape.radiusMeters, rope.pulley.wrap, a, b);
  return path === undefined ? undefined : path.straightAMeters + path.wrapMeters + path.straightBMeters;
}

// A circle pinned at its own centre: it can turn but not move, so a rope can run over it.
export function isPulley(scene: SceneDefinition, body: Body): boolean {
  const centre = body.pose.positionMeters;

  return body.kind === "dynamic" && body.shape.kind === "circle" && (scene.joints ?? []).some(
    (joint) => joint.kind === "pin" && joint.bodyId === body.id && Math.hypot(joint.anchorMeters.x - centre.x, joint.anchorMeters.y - centre.y) < 1e-6,
  );
}

// A spring drawn from a to b in pixels: straight for the first and last tenth, 12 turns between. The turns never change
// in number, so the zigzag opens and closes as the spring stretches and shortens.
export function springZigzag(a: Vector2, b: Vector2, halfWidth: number): Vector2[] {
  const turns = 12;
  const along = { x: b.x - a.x, y: b.y - a.y };
  const length = Math.hypot(along.x, along.y);
  const side = length === 0 ? { x: 0, y: 0 } : { x: -along.y / length * halfWidth, y: along.x / length * halfWidth };
  const bends = Array.from({ length: turns + 1 }, (_, index) => {
    const share = 0.1 + 0.8 * index / turns;
    const offset = index === 0 || index === turns ? 0 : index % 2 === 0 ? 1 : -1;
    return { x: a.x + along.x * share + side.x * offset, y: a.y + along.y * share + side.y * offset };
  });
  return [a, ...bends, b];
}

export interface RopeOverPulley {
  readonly tangentA: Vector2; // where the rope leaves the pulley toward A
  readonly tangentB: Vector2; // ... and toward B
  readonly angleA: number; // world angles of those points about the centre
  readonly angleB: number;
  readonly straightAMeters: number;
  readonly straightBMeters: number;
  readonly wrapMeters: number; // arc in contact with the pulley
}

// The same path the engine uses: straight from A to a tangent point, around the rim in the wrap direction, then straight to B.
// Undefined when an end is inside the pulley.
export function ropeOverPulley(centre: Vector2, radius: number, wrap: "clockwise" | "counterclockwise", pointA: Vector2, pointB: Vector2): RopeOverPulley | undefined {
  const turn = wrap === "clockwise" ? -1 : 1;

  // The tangent from an outside point touches the rim at acos(r/d) either side of the line to the centre.
  function tangentAngle(point: Vector2, side: number): number | undefined {
    const distance = Math.hypot(point.x - centre.x, point.y - centre.y);
    return distance <= radius ? undefined : Math.atan2(point.y - centre.y, point.x - centre.x) + side * turn * Math.acos(radius / distance);
  }

  const angleA = tangentAngle(pointA, 1);
  const angleB = tangentAngle(pointB, -1);

  if (angleA === undefined || angleB === undefined) {
    return undefined;
  }

  const tangentA = { x: centre.x + radius * Math.cos(angleA), y: centre.y + radius * Math.sin(angleA) };
  const tangentB = { x: centre.x + radius * Math.cos(angleB), y: centre.y + radius * Math.sin(angleB) };
  // The angle turned from A's tangent to B's in the wrap direction, kept between 0 and 2π.
  const arc = (((turn * (angleB - angleA)) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);

  return {
    tangentA,
    tangentB,
    angleA,
    angleB,
    straightAMeters: Math.hypot(pointA.x - tangentA.x, pointA.y - tangentA.y),
    straightBMeters: Math.hypot(pointB.x - tangentB.x, pointB.y - tangentB.y),
    wrapMeters: radius * arc,
  };
}

const TRACK_HIT_METERS = 0.15;

// Whether a point, in the track's own frame (start at the origin, heading along +x), lies within the hit distance of its line.
function nearTrackLine(shape: TrackShape, point: Vector2): boolean {
  const line = trackLine(shape);

  return line.some((from, index) => {
    const to = line[index + 1];
    if (to === undefined) {
      return false;
    }
    const along = ((point.x - from.x) * (to.x - from.x) + (point.y - from.y) * (to.y - from.y)) / ((to.x - from.x) ** 2 + (to.y - from.y) ** 2);
    const reach = Math.max(0, Math.min(1, along));
    return Math.hypot(point.x - from.x - (to.x - from.x) * reach, point.y - from.y - (to.y - from.y) * reach) <= TRACK_HIT_METERS;
  });
}

// A rectangle in world metres.
export interface WorldRect {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

// Whether the segment from a to b crosses or lies in the rectangle (Liang-Barsky clipping).
function segmentTouchesRect(a: Vector2, b: Vector2, rect: WorldRect): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let enter = 0;
  let leave = 1;

  for (const [p, q] of [[-dx, a.x - rect.minX], [dx, rect.maxX - a.x], [-dy, a.y - rect.minY], [dy, rect.maxY - a.y]] as const) {
    if (p === 0) {
      if (q < 0) {
        return false;
      }
    } else if (p < 0) {
      enter = Math.max(enter, q / p);
    } else {
      leave = Math.min(leave, q / p);
    }
  }

  return enter <= leave;
}

// The IDs of the objects wholly inside the rectangle, or (inside false) touching it; a track counts as its line.
export function entitiesInRect(entities: readonly EditorObject[], rect: WorldRect, inside: boolean): string[] {
  const within = (point: Vector2) => point.x >= rect.minX && point.x <= rect.maxX && point.y >= rect.minY && point.y <= rect.maxY;

  return entities.filter(({ shape, pose }) => {
    const { positionMeters: centre, angleRadians } = pose;

    if (shape.kind === "circle") {
      const radius = shape.radiusMeters;
      const nearX = Math.max(rect.minX, Math.min(rect.maxX, centre.x));
      const nearY = Math.max(rect.minY, Math.min(rect.maxY, centre.y));
      return inside
        ? centre.x - radius >= rect.minX && centre.x + radius <= rect.maxX && centre.y - radius >= rect.minY && centre.y + radius <= rect.maxY
        : (centre.x - nearX) ** 2 + (centre.y - nearY) ** 2 <= radius * radius;
    }

    const cosine = Math.cos(angleRadians);
    const sine = Math.sin(angleRadians);
    const halfWidth = shape.kind === "box" ? shape.widthMeters / 2 : 0;
    const halfHeight = shape.kind === "box" ? shape.heightMeters / 2 : 0;
    const local = shape.kind === "box"
      ? [{ x: -halfWidth, y: -halfHeight }, { x: halfWidth, y: -halfHeight }, { x: halfWidth, y: halfHeight }, { x: -halfWidth, y: halfHeight }, { x: -halfWidth, y: -halfHeight }]
      : trackLine(shape);
    const points = local.map((point) => ({ x: centre.x + point.x * cosine - point.y * sine, y: centre.y + point.x * sine + point.y * cosine }));

    if (inside) {
      return points.every(within);
    }

    // A rectangle lying wholly inside a box crosses none of its edges, so test its middle too.
    const middleX = (rect.minX + rect.maxX) / 2 - centre.x;
    const middleY = (rect.minY + rect.maxY) / 2 - centre.y;
    const inBox = shape.kind === "box" && Math.abs(middleX * cosine + middleY * sine) <= halfWidth && Math.abs(-middleX * sine + middleY * cosine) <= halfHeight;
    return inBox || points.some((point, index) => {
      const next = points[index + 1];
      return next !== undefined && segmentTouchesRect(point, next, rect);
    });
  }).map((entity) => entity.id);
}

// The top body (moving or fixed) whose shape contains the point, if any.
export function findBodyAt(scene: SceneDefinition, pointMeters: Vector2): Body | undefined {
  for (let index = scene.bodies.length - 1; index >= 0; index -= 1) {
    const body = scene.bodies[index];

    if (body === undefined) {
      continue;
    }

    // The point in the body's own frame: shift to its centre, then turn back by its angle.
    const dx = pointMeters.x - body.pose.positionMeters.x;
    const dy = pointMeters.y - body.pose.positionMeters.y;
    const cos = Math.cos(body.pose.angleRadians);
    const sin = Math.sin(body.pose.angleRadians);
    const localX = dx * cos + dy * sin;
    const localY = -dx * sin + dy * cos;

    // A track is a line, so a point is on it when it is within 0.15 m of one of its pieces' sampled segments.
    const inside = body.shape.kind === "circle"
      ? localX * localX + localY * localY <= body.shape.radiusMeters * body.shape.radiusMeters
      : body.shape.kind === "box"
        ? Math.abs(localX) <= body.shape.widthMeters / 2 && Math.abs(localY) <= body.shape.heightMeters / 2
        : nearTrackLine(body.shape, { x: localX, y: localY });

    if (inside) {
      return body;
    }
  }

  return undefined;
}
export function updateTargetInScene(
  scene: SceneDefinition,
  targetId: string,
  properties: TargetPlacementProperties,
): SceneDraftChange {
  const updatedTriggers = scene.triggers.map((trigger) => {
    if (trigger.id !== targetId) {
      return trigger;
    }

    return {
      ...trigger,
      shape: {
        ...trigger.shape,
        radiusMeters: properties.radiusMeters,
      },
    };
  });

  return {
    scene: {
      ...scene,
      revision: scene.revision + 1,
      triggers: updatedTriggers,
    },
    entityId: targetId,
  };
}
export function moveEntityInScene(
  scene: SceneDefinition,
  entityId: string,
  positionMeters: Vector2,
  angleRadians?: number,
): SceneDraftChange {
  const movedBodies = scene.bodies.map((body) => {
    if (body.id !== entityId) {
      return body;
    }

    return {
      ...body,
      pose: {
        positionMeters: { ...positionMeters },
        angleRadians: angleRadians ?? body.pose.angleRadians,
      },
    };
  });

  const movedTriggers = scene.triggers.map((trigger) => {
    if (trigger.id !== entityId) {
      return trigger;
    }

    return {
      ...trigger,
      pose: {
        ...trigger.pose,
        positionMeters: { ...positionMeters },
      },
    };
  });

  // A moved body carries its pins with it, and its ropes and rods re-fit. Its springs stretch, so dragging can load one.
  const movedBody = scene.bodies.find((body) => body.id === entityId);
  const shift = movedBody === undefined ? { x: 0, y: 0 } : { x: positionMeters.x - movedBody.pose.positionMeters.x, y: positionMeters.y - movedBody.pose.positionMeters.y };
  const movedJoints = scene.joints?.map((joint) => {
    if (!jointBodyIds(joint).includes(entityId)) {
      return joint;
    }

    if (joint.kind === "pin") {
      return { ...joint, anchorMeters: { x: joint.anchorMeters.x + shift.x, y: joint.anchorMeters.y + shift.y } };
    }

    if (joint.kind === "spring") {
      return joint;
    }

    return { ...joint, lengthMeters: ropeLengthMeters(movedBodies, joint) ?? joint.lengthMeters };
  });

  return {
    scene: {
      ...scene,
      revision: scene.revision + 1,
      bodies: movedBodies,
      triggers: movedTriggers,
      ...(scene.regions === undefined ? {} : { regions: scene.regions.map((region) => region.id === entityId ? { ...region, centerMeters: { ...positionMeters } } : region) }),
      ...(movedJoints === undefined ? {} : { joints: movedJoints }),
    },
    entityId,
  };
}
// Several objects moved in one change, each joined object following as it does when moved alone.
export function moveEntitiesInScene(scene: SceneDefinition, moves: readonly MoveEntityRequest[]): SceneGroupChange {
  const moved = moves.reduce((current, move) => moveEntityInScene(current, move.entityId, move.positionMeters, move.angleRadians).scene, scene);
  return { scene: { ...moved, revision: scene.revision + 1 }, entityIds: moves.map((move) => move.entityId) };
}

export type SpringProperties = Pick<SpringJoint, "restLengthMeters" | "stiffnessNewtonsPerMeter" | "dampingNewtonSecondsPerMeter">;

export function updateSpringInScene(scene: SceneDefinition, springId: string, properties: SpringProperties): SceneDraftChange {
  const joints = (scene.joints ?? []).map((joint) => joint.id === springId && joint.kind === "spring" ? { ...joint, ...properties } : joint);
  return { scene: { ...scene, revision: scene.revision + 1, joints }, entityId: springId };
}

// A rod can't stretch, so a new length slides its second body (its first when the second is fixed) along the rod.
export function updateRodLengthInScene(scene: SceneDefinition, rodId: string, lengthMeters: number): SceneDraftChange {
  const rod = scene.joints?.find((joint) => joint.id === rodId);
  const bodyA = scene.bodies.find((body) => rod?.kind === "rod" && body.id === rod.bodyAId);
  const bodyB = scene.bodies.find((body) => rod?.kind === "rod" && body.id === rod.bodyBId);

  if (bodyA === undefined || bodyB === undefined) {
    return { scene, entityId: rodId };
  }

  const [held, sliding] = bodyB.kind === "dynamic" ? [bodyA, bodyB] : [bodyB, bodyA];
  const from = held.pose.positionMeters;
  const to = sliding.pose.positionMeters;
  const scale = lengthMeters / Math.hypot(to.x - from.x, to.y - from.y);
  const moved = moveEntityInScene(scene, sliding.id, { x: from.x + (to.x - from.x) * scale, y: from.y + (to.y - from.y) * scale }).scene;
  // The move re-fits the rod to the measured distance; store the typed length, free of rounding.
  const joints = (moved.joints ?? []).map((joint) => joint.id === rodId && joint.kind === "rod" ? { ...joint, lengthMeters } : joint);
  return { scene: { ...moved, joints }, entityId: rodId };
}

// The push F0 cos(ω(t − start)) on a ball or box.
export type DriveProperties = Pick<SinusoidalForceDefinition, "amplitudeNewtons" | "angularFrequencyRadiansPerSecond" | "startTimeSeconds" | "endTimeSeconds">;

// 1 N upward, for a ball hanging on a spring.
export const DEFAULT_DRIVE: DriveProperties = { amplitudeNewtons: { x: 0, y: 1 }, angularFrequencyRadiansPerSecond: 2, startTimeSeconds: 0, endTimeSeconds: 60 };

// Adds or changes the body's drive; null removes it.
export function updateDriveInScene(scene: SceneDefinition, bodyId: string, properties: DriveProperties | null): SceneDraftChange {
  const forces = scene.sinusoidalForces ?? [];
  const current = forces.find((force) => force.bodyId === bodyId);
  const others = forces.filter((force) => force !== current);
  const sinusoidalForces = properties === null ? others : [...others, { ...(current ?? { forceVersion: 1 as const, id: `drive-${bodyId}`, bodyId }), ...properties }];
  return { scene: { ...scene, revision: scene.revision + 1, sinusoidalForces }, entityId: bodyId };
}

// Removes a body, target, region or joint. A removed body takes its joints and drive with it, so nothing refers to a missing body.
export function deleteEntityFromScene(
  scene: SceneDefinition,
  entityId: string,
): SceneDraftChange {
  const joints = scene.joints?.filter((joint) => joint.id !== entityId && !jointBodyIds(joint).includes(entityId));
  const sinusoidalForces = scene.sinusoidalForces?.filter((force) => force.bodyId !== entityId);

  return {
    scene: {
      ...scene,
      revision: scene.revision + 1,
      bodies: scene.bodies.filter((body) => body.id !== entityId),
      triggers: scene.triggers.filter((trigger) => trigger.id !== entityId),
      ...(scene.regions === undefined ? {} : { regions: scene.regions.filter((region) => region.id !== entityId) }),
      ...(joints === undefined ? {} : { joints }),
      ...(sinusoidalForces === undefined ? {} : { sinusoidalForces }),
    },
    entityId,
  };
}

export function deleteEntitiesFromScene(scene: SceneDefinition, entityIds: readonly string[]): SceneGroupChange {
  const kept = entityIds.reduce((current, entityId) => deleteEntityFromScene(current, entityId).scene, scene);
  return { scene: { ...kept, revision: scene.revision + 1 }, entityIds };
}

// Every body a joint holds: the pinned body, or both rope ends and any pulley.
export function jointBodyIds(joint: Joint): string[] {
  if (joint.kind === "pin") {
    return [joint.bodyId];
  }

  return joint.kind === "rope" && joint.pulley !== undefined ? [joint.bodyAId, joint.bodyBId, joint.pulley.bodyId] : [joint.bodyAId, joint.bodyBId];
}
