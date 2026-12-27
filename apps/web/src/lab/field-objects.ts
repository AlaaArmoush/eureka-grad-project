// Charges, particles, planets, satellites and field regions as the editor sees them: their real values, what a new one starts with,
// and the edits only they have. Everything here turns one scene into another; the controller sends the difference to the engine.
import type { Body, DynamicBody, DynamicCircleBody, FieldRegion, Material, SceneDefinition, StaticCircleBody, TargetTrigger, Vector2 } from "@eureka/contracts";
import { electricStrength, gravityStrength } from "@eureka/engine";
import { opticObject, type OpticObject } from "./optic-objects.js";
import { textObject, type TextObject } from "./text-objects.js";
import { SHOWCASE_SCENE } from "./showcase-scene.js";

export const ELEMENTARY_CHARGE_COULOMBS = 1.602176634e-19;
// Points smaller than this are particles; larger ones are satellites.
const PARTICLE_RADIUS_METERS = 1e-12;
// The electron's stored radius: it has no known size.
export const SIZELESS_RADIUS_METERS = 1e-19;

export type ParticleKind = "electron" | "positron" | "proton" | "alpha-particle" | "ion";

// All but the ion are real and never change; it starts as sodium with the size of its nucleus.
export const PARTICLES: Readonly<Record<ParticleKind, { readonly charges: number; readonly massKilograms: number; readonly radiusMeters: number; readonly color: number; readonly dotRadiusPixels: number }>> = {
  electron: { charges: -1, massKilograms: 9.1093837139e-31, radiusMeters: SIZELESS_RADIUS_METERS, color: 0x3d6fb4, dotRadiusPixels: 10 },
  positron: { charges: 1, massKilograms: 9.1093837139e-31, radiusMeters: SIZELESS_RADIUS_METERS, color: 0xc8523a, dotRadiusPixels: 10 },
  proton: { charges: 1, massKilograms: 1.67262192595e-27, radiusMeters: 0.841e-15, color: 0xc8523a, dotRadiusPixels: 11.5 },
  "alpha-particle": { charges: 2, massKilograms: 6.644657345e-27, radiusMeters: 1.678e-15, color: 0x97690f, dotRadiusPixels: 13 },
  ion: { charges: 1, massKilograms: 3.81754e-26, radiusMeters: 2.994e-15, color: 0x6b5ca5, dotRadiusPixels: 12 },
};

export const FIELD_OBJECT_KINDS = ["charged-ball", "electric-region", "magnetic-region", "electron", "proton", "alpha-particle", "ion", "planet", "satellite"] as const;
export type FieldObjectKind = (typeof FIELD_OBJECT_KINDS)[number];

// A region with the shape and pose every other object has, so selecting, moving and drawing treat it alike.
export interface RegionObject {
  readonly kind: "region";
  readonly id: string;
  readonly shape: { readonly kind: "box"; readonly widthMeters: number; readonly heightMeters: number };
  readonly pose: { readonly positionMeters: Vector2; readonly angleRadians: number };
  readonly region: FieldRegion;
}

export type EditorObject = Body | TargetTrigger | RegionObject | OpticObject | TextObject;

export function regionObject(region: FieldRegion): RegionObject {
  return { kind: "region", id: region.id, shape: { kind: "box", widthMeters: region.widthMeters, heightMeters: region.heightMeters }, pose: { positionMeters: region.centerMeters, angleRadians: 0 }, region };
}

// Everything that can be selected and moved by itself, from the bottom of the drawing to the top.
export function sceneObjects(scene: SceneDefinition): EditorObject[] {
  return [...(scene.regions ?? []).map(regionObject), ...(scene.texts ?? []).map(textObject), ...scene.triggers, ...scene.bodies, ...(scene.optics ?? []).map(opticObject)];
}

export function isPoint(object: EditorObject): object is DynamicCircleBody {
  return object.kind === "dynamic" && object.shape.kind === "circle" && "point" in object && object.point === true;
}

// An ordinary moving ball.
export function isFreeBall(object: EditorObject): object is DynamicCircleBody {
  return object.kind === "dynamic" && object.shape.kind === "circle" && !isPoint(object);
}

// Equal but for rounding: a saved question works its particle's mass out from a setting.
function isClose(value: number, exact: number): boolean {
  return Math.abs(value - exact) <= 1e-9 * Math.abs(exact);
}

// The proton comes before the positron: a held charge of +1 e is a proton.
const REAL_PARTICLES = ["electron", "proton", "positron", "alpha-particle"] as const;

// Which particle a body is, by its charge and mass, or its charge alone when it is held in place; undefined for everything larger.
export function particleOf(object: EditorObject): ParticleKind | undefined {
  if (isFixedBall(object)) {
    return object.shape.radiusMeters >= PARTICLE_RADIUS_METERS ? undefined : REAL_PARTICLES.find((kind) => isClose(object.chargeCoulombs ?? 0, PARTICLES[kind].charges * ELEMENTARY_CHARGE_COULOMBS));
  }

  if (!isPoint(object) || object.shape.radiusMeters >= PARTICLE_RADIUS_METERS) {
    return undefined;
  }

  return REAL_PARTICLES.find((kind) => isClose(object.massKilograms, PARTICLES[kind].massKilograms) && isClose(object.chargeCoulombs ?? 0, PARTICLES[kind].charges * ELEMENTARY_CHARGE_COULOMBS)) ?? "ion";
}

export const isParticle = (object: EditorObject): boolean => particleOf(object) !== undefined;

export function isSatellite(object: EditorObject | undefined): boolean {
  return object !== undefined && isPoint(object) && particleOf(object) === undefined;
}

export function isPlanet(object: EditorObject): object is StaticCircleBody {
  return object.kind === "static" && object.shape.kind === "circle" && "attractingMassKilograms" in object;
}

export const hasGravity = ({ environment: { gravityMetersPerSecondSquared: { x, y } } }: SceneDefinition): boolean => x !== 0 || y !== 0;

// Everyday objects within this distance of each other are one room.
export const ROOM_REACH_METERS = 3000;

// Whether a loose body is part of no room. The only everyday object of a scene with its own gravity is a room by itself.
export function isAlone(body: DynamicBody, scene: SceneDefinition): boolean {
  const { x, y } = body.pose.positionMeters;
  const others = scene.bodies.filter((other) => other !== body && isEveryday(other));
  return (others.length > 0 || !hasGravity(scene)) && others.every((other) => Math.hypot(other.pose.positionMeters.x - x, other.pose.positionMeters.y - y) > ROOM_REACH_METERS);
}

export const isEveryday = (body: Body): boolean => !isPlanet(body) && !isPoint(body) && !isParticle(body);

export function isFixedBall(object: EditorObject): object is StaticCircleBody {
  return object.kind === "static" && object.shape.kind === "circle" && !isPlanet(object);
}

// g on a planet's surface, G·M/R².
export function surfaceGravity(planet: StaticCircleBody): number {
  return -gravityStrength(planet, { kind: "dynamic", massKilograms: 1 }) / planet.shape.radiusMeters ** 2;
}

export interface ViewSize {
  readonly widthMeters: number;
  readonly heightMeters: number;
}

const FREE_BALL_MASS_KILOGRAMS = 0.01;
const CHARGED_BALL_RADIUS_METERS = 0.2;
const CHARGED_BALL_COULOMBS = 5e-6;
const EARTH = { radiusMeters: 6.371e6, massKilograms: 5.972168e24 };
const SATELLITE = { radiusMeters: 1, massKilograms: 1000 };
const ELECTRON_SPEED = 1e7;
const PARTICLE_SPEED = 1e5;
// In a view narrower than this particles are placed as parts of an atom.
const ATOM_VIEW_METERS = 1e-9;
// Regions this high hold charged balls; in smaller and larger ones only particles move visibly.
const BALL_REGION_METERS = { from: 1, to: 100 };
// An electric region pushes a ball about twice as hard as the Earth pulls it.
const BALL_PUSH_METERS_PER_SECOND_SQUARED = 20;
// An electron that crosses more volts than this comes too close to the speed of light.
const MOST_REGION_VOLTS = 2e5;
// A circle of this share of a region's smaller side fits in it from its centre.
const CIRCLE_SHARE = 0.2;

// The largest 1, 2 or 5 times a power of ten that is not above a value.
function roundDown(value: number): number {
  const power = 10 ** Math.floor(Math.log10(value));
  const digit = value / power;
  return (digit >= 5 ? 5 : digit >= 2 ? 2 : 1) * power;
}

function freeBall(id: string, pose: Body["pose"], radiusMeters: number, massKilograms: number): DynamicCircleBody {
  return {
    id,
    kind: "dynamic",
    shape: { kind: "circle", radiusMeters },
    massKilograms,
    // A solid sphere.
    momentOfInertiaKilogramMetersSquared: 0.4 * massKilograms * radiusMeters ** 2,
    material: { restitution: 0, staticFrictionCoefficient: 0, kineticFrictionCoefficient: 0 },
    pose,
    velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
  };
}

function newPoint(id: string, positionMeters: Vector2, radiusMeters: number, massKilograms: number, velocity: Vector2): DynamicCircleBody {
  return { ...freeBall(id, { positionMeters: { ...positionMeters }, angleRadians: 0 }, radiusMeters, massKilograms), point: true, material: { restitution: 1 }, velocity: { linearMetersPerSecond: velocity, angularRadiansPerSecond: 0 } };
}

// Whether a fixed charge or planet holds a moving body, which then circles it instead of leaving.
export function isHeldBy(body: DynamicBody, centre: Body): boolean {
  const { x, y } = body.velocity.linearMetersPerSecond;
  const distance = Math.hypot(body.pose.positionMeters.x - centre.pose.positionMeters.x, body.pose.positionMeters.y - centre.pose.positionMeters.y);
  const strength = electricStrength(body, centre) + gravityStrength(body, centre);
  return centre.kind === "static" && (x !== 0 || y !== 0) && 0.5 * body.massKilograms * (x * x + y * y) < -strength / distance;
}

// The velocity of an anticlockwise circle around the nearest thing that attracts the body, or undefined when nothing does.
function orbitVelocity(body: DynamicBody, scene: SceneDefinition): Vector2 | undefined {
  const { x, y } = body.pose.positionMeters;
  const distanceTo = (other: Body) => Math.hypot(x - other.pose.positionMeters.x, y - other.pose.positionMeters.y);
  const strengthOf = (other: Body) => electricStrength(body, other) + gravityStrength(body, other);
  const centre = scene.bodies.filter((other) => strengthOf(other) < 0 && distanceTo(other) > 0).sort((a, b) => distanceTo(a) - distanceTo(b))[0];

  if (centre === undefined) {
    return undefined;
  }

  const distance = distanceTo(centre);
  const reducedMass = centre.kind === "dynamic" ? body.massKilograms * centre.massKilograms / (body.massKilograms + centre.massKilograms) : body.massKilograms;
  const speed = Math.sqrt(-strengthOf(centre) / (reducedMass * distance));
  const carried = centre.kind === "dynamic" ? centre.velocity.linearMetersPerSecond : { x: 0, y: 0 };
  return { x: carried.x - speed * (y - centre.pose.positionMeters.y) / distance, y: carried.y + speed * (x - centre.pose.positionMeters.x) / distance };
}

export function holds({ centerMeters, widthMeters, heightMeters }: FieldRegion, { x, y }: Vector2): boolean {
  return Math.abs(x - centerMeters.x) <= widthMeters / 2 && Math.abs(y - centerMeters.y) <= heightMeters / 2;
}

// Whether a body is in a region, or near enough to be on its way into it.
export function isByRegion({ pose: { positionMeters: { x, y } } }: Pick<Body, "pose">, { centerMeters, widthMeters, heightMeters }: FieldRegion): boolean {
  return Math.hypot(x - centerMeters.x, y - centerMeters.y) <= 1.5 * Math.max(widthMeters, heightMeters);
}

function circleRadius({ widthMeters, heightMeters }: FieldRegion): number {
  return CIRCLE_SHARE * Math.min(widthMeters, heightMeters);
}

function newParticle(kind: ParticleKind, id: string, positionMeters: Vector2, scene: SceneDefinition, view: ViewSize): DynamicCircleBody {
  const { charges, massKilograms, radiusMeters } = PARTICLES[kind];
  const chargeCoulombs = charges * ELEMENTARY_CHARGE_COULOMBS;
  const region = scene.regions?.find((candidate) => (candidate.magneticFieldTeslas ?? 0) !== 0 && holds(candidate, positionMeters));
  // A magnetic region of an atom's size turns only what moves, and far harder than a nucleus pulls.
  const inAtom = view.widthMeters < ATOM_VIEW_METERS && (region === undefined || region.widthMeters >= ATOM_VIEW_METERS);
  const particle: DynamicCircleBody = { ...newPoint(id, positionMeters, radiusMeters, massKilograms, { x: kind === "electron" ? ELECTRON_SPEED : inAtom ? 0 : PARTICLE_SPEED, y: 0 }), chargeCoulombs };
  // Around a particle in view only: circling a charged ball metres away takes more than the speed of light.
  const near = scene.bodies.filter((body) => isParticle(body) && Math.hypot(body.pose.positionMeters.x - positionMeters.x, body.pose.positionMeters.y - positionMeters.y) <= view.widthMeters);
  const orbit = kind === "electron" && inAtom ? orbitVelocity(particle, { ...scene, bodies: near }) : undefined;
  // In a magnetic region it starts with the speed whose circle fits, unless that is more than its usual speed.
  const fitting = region === undefined ? Infinity : Math.abs(chargeCoulombs * (region.magneticFieldTeslas ?? 0)) * circleRadius(region) / massKilograms;
  const start = orbit ?? { x: Math.min(particle.velocity.linearMetersPerSecond.x, Number(fitting.toPrecision(2))), y: 0 };
  return { ...particle, velocity: { linearMetersPerSecond: start, angularRadiansPerSecond: 0 } };
}

function newRegion(kind: "electric-region" | "magnetic-region", id: string, centerMeters: Vector2, scene: SceneDefinition, view: ViewSize): FieldRegion {
  const region: FieldRegion = { id, centerMeters: { ...centerMeters }, widthMeters: roundDown(0.7 * view.widthMeters), heightMeters: roundDown(0.7 * view.heightMeters) };

  const { widthMeters, heightMeters } = region;
  const holdsBalls = heightMeters >= BALL_REGION_METERS.from && heightMeters <= BALL_REGION_METERS.to;
  // The charges it may act on: those in it first, then the nearest particle that is not far outside it.
  const distance = ({ pose }: Body) => holds(region, pose.positionMeters) ? 0 : Math.hypot(pose.positionMeters.x - centerMeters.x, pose.positionMeters.y - centerMeters.y);
  const charges = scene.bodies.filter((body): body is DynamicBody => body.kind === "dynamic" && (body.chargeCoulombs ?? 0) !== 0 && (isEveryday(body) ? holdsBalls && distance(body) === 0 : distance(body) <= widthMeters)).sort((a, b) => distance(a) - distance(b));

  if (kind === "electric-region") {
    const { massKilograms, chargeCoulombs = 0 } = charges.find(isEveryday) ?? { massKilograms: FREE_BALL_MASS_KILOGRAMS, chargeCoulombs: CHARGED_BALL_COULOMBS };
    // For a particle, the strength that bends an electron at its usual speed by a quarter of the height on its way out from the middle.
    const strength = holdsBalls ? Math.min(BALL_PUSH_METERS_PER_SECOND_SQUARED * massKilograms / Math.abs(chargeCoulombs), MOST_REGION_VOLTS / heightMeters)
      : 2 * PARTICLES.electron.massKilograms * ELECTRON_SPEED ** 2 * heightMeters / (ELEMENTARY_CHARGE_COULOMBS * widthMeters ** 2);
    return { ...region, electricFieldNewtonsPerCoulomb: { x: 0, y: Number(strength.toPrecision(2)) } };
  }

  // The strength that turns the moving charge in a circle that fits. A ball that gravity pulls soon moves as fast as after a fall through the region.
  const speed = (body: DynamicBody) => Math.max(Math.hypot(body.velocity.linearMetersPerSecond.x, body.velocity.linearMetersPerSecond.y), isEveryday(body) ? Math.sqrt(Math.hypot(scene.environment.gravityMetersPerSecondSquared.x, scene.environment.gravityMetersPerSecondSquared.y) * heightMeters) : 0);
  const charge = charges.find((body) => speed(body) > 0);
  // Before there is one, the strength for an electron at its usual speed, so that one added next also circles in plain sight.
  const momentumPerCharge = charge === undefined ? PARTICLES.electron.massKilograms * ELECTRON_SPEED / ELEMENTARY_CHARGE_COULOMBS : charge.massKilograms * speed(charge) / Math.abs(charge.chargeCoulombs ?? 0);
  const magneticFieldTeslas = Number((momentumPerCharge / circleRadius(region)).toPrecision(2));
  return { ...region, magneticFieldTeslas };
}

// The opening scene's ground with its top at the grid's zero, or at a whole metre at least one below something lower.
function groundUnder(y: number): Body[] {
  const top = Math.min(0, Math.floor(y - CHARGED_BALL_RADIUS_METERS - 1));
  return SHOWCASE_SCENE.bodies.flatMap((body) => body.id === "default-ground" && body.kind === "static" && body.shape.kind === "box" ? [{ ...body, pose: { positionMeters: { x: 0, y: top - body.shape.heightMeters / 2 }, angleRadians: 0 } }] : []);
}

// The scene with one new object at a point. `view` is what the canvas shows, which sizes a region.
export function placeFieldObject(scene: SceneDefinition, kind: FieldObjectKind, id: string, positionMeters: Vector2, view: ViewSize): SceneDefinition {
  const withBody = (body: Body): SceneDefinition => ({ ...scene, bodies: [...scene.bodies, body] });
  const pose = { positionMeters: { ...positionMeters }, angleRadians: 0 };

  switch (kind) {
    case "charged-ball": {
      const ball = { ...freeBall(id, pose, CHARGED_BALL_RADIUS_METERS, FREE_BALL_MASS_KILOGRAMS), chargeCoulombs: CHARGED_BALL_COULOMBS };
      // The first object of a scene with gravity brings the usual ground, or it would fall out of sight.
      const ground = scene.bodies.length === 0 && scene.environment.gravityMetersPerSecondSquared.y < 0 ? groundUnder(positionMeters.y) : [];
      return { ...scene, bodies: [...scene.bodies, ...ground, ball] };
    }
    case "electric-region":
    case "magnetic-region":
      return { ...scene, regions: [...(scene.regions ?? []), newRegion(kind, id, positionMeters, scene, view)] };
    case "planet":
      // A planet pulls by itself, so the uniform gravity goes, unless there is a room that it holds together.
      return {
        ...withBody({ id, kind: "static", shape: { kind: "circle", radiusMeters: EARTH.radiusMeters }, material: { restitution: 0.5, staticFrictionCoefficient: 0.5, kineticFrictionCoefficient: 0.4 }, pose, attractingMassKilograms: EARTH.massKilograms }),
        ...(scene.bodies.some((body) => body.kind === "dynamic" && !isPoint(body) && !isAlone(body, scene)) ? {} : { environment: { ...scene.environment, gravityMetersPerSecondSquared: { x: 0, y: 0 } } }),
      };
    case "satellite": {
      const satellite = newPoint(id, positionMeters, SATELLITE.radiusMeters, SATELLITE.massKilograms, { x: 0, y: 0 });
      return withBody({ ...satellite, velocity: { linearMetersPerSecond: orbitVelocity(satellite, scene) ?? { x: 0, y: 0 }, angularRadiansPerSecond: 0 } });
    }
    default:
      return withBody(newParticle(kind, id, positionMeters, scene, view));
  }
}

// The edits only these objects have. Charges, fixed sources and regions take them during a run too.
export type FieldEdit =
  | { readonly kind: "charge"; readonly chargeCoulombs: number }
  // `free` is the ball as it was before it was held.
  | { readonly kind: "held"; readonly held: boolean; readonly free?: DynamicCircleBody | undefined }
  | { readonly kind: "fixedBall"; readonly radiusMeters: number }
  | { readonly kind: "planet"; readonly massKilograms: number; readonly radiusMeters: number; readonly material: Material }
  | { readonly kind: "point"; readonly massKilograms: number; readonly velocityMetersPerSecond: Vector2; readonly restitution: number }
  | { readonly kind: "region"; readonly widthMeters: number; readonly heightMeters: number; readonly electricFieldNewtonsPerCoulomb: Vector2; readonly magneticFieldTeslas: number };

function editBody(body: Body, edit: FieldEdit): Body {
  switch (edit.kind) {
    case "charge": {
      const charged: Body & { chargeCoulombs?: number } = { ...body, chargeCoulombs: edit.chargeCoulombs };

      if (edit.chargeCoulombs === 0) {
        delete charged.chargeCoulombs;
      }

      return charged;
    }
    case "held": {
      if (body.shape.kind !== "circle" || edit.held === (body.kind === "static")) {
        return body;
      }

      const kept = { ...(body.name === undefined ? {} : { name: body.name }), ...(body.color === undefined ? {} : { color: body.color }), ...(body.chargeCoulombs === undefined ? {} : { chargeCoulombs: body.chargeCoulombs }), ...("mirrored" in body && body.mirrored ? { mirrored: true as const } : {}) };

      if (edit.held) {
        return { id: body.id, kind: "static", shape: body.shape, material: body.material, pose: body.pose, ...kept };
      }

      return { ...freeBall(body.id, body.pose, body.shape.radiusMeters, edit.free?.massKilograms ?? FREE_BALL_MASS_KILOGRAMS), material: body.material, ...kept };
    }
    case "fixedBall":
      return isFixedBall(body) ? { ...body, shape: { kind: "circle", radiusMeters: edit.radiusMeters } } : body;
    case "planet":
      return isPlanet(body) ? { ...body, shape: { kind: "circle", radiusMeters: edit.radiusMeters }, attractingMassKilograms: edit.massKilograms, material: edit.material } : body;
    case "point":
      return isPoint(body) ? { ...body, massKilograms: edit.massKilograms, momentOfInertiaKilogramMetersSquared: 0.4 * edit.massKilograms * body.shape.radiusMeters ** 2, material: { ...body.material, restitution: edit.restitution }, velocity: { linearMetersPerSecond: edit.velocityMetersPerSecond, angularRadiansPerSecond: 0 } } : body;
    case "region":
      return body;
  }
}

export function editFieldObject(scene: SceneDefinition, objectId: string, edit: FieldEdit): SceneDefinition {
  const next = { ...scene, revision: scene.revision + 1 };

  if (edit.kind !== "region") {
    return { ...next, bodies: scene.bodies.map((body) => body.id === objectId ? editBody(body, edit) : body) };
  }

  const { x, y } = edit.electricFieldNewtonsPerCoulomb;
  return {
    ...next,
    regions: (scene.regions ?? []).map((region) => region.id !== objectId ? region : {
      id: region.id,
      ...(region.name === undefined ? {} : { name: region.name }),
      centerMeters: region.centerMeters,
      widthMeters: edit.widthMeters,
      heightMeters: edit.heightMeters,
      ...(x === 0 && y === 0 ? {} : { electricFieldNewtonsPerCoulomb: { x, y } }),
      ...(edit.magneticFieldTeslas === 0 ? {} : { magneticFieldTeslas: edit.magneticFieldTeslas }),
    }),
  };
}
