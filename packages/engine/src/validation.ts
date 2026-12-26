// Rejects bad input before it reaches the simulation, so the solver can assume every number is finite and every
// reference points at something real. It checks whole scenes when an engine is created or restarted and each
// command when it is queued, and reports exactly which field is wrong.
import { OBJECT_NAME_LIMIT, TEXT_LIMIT, type Body, type BoxShape, type CircleShape, type Command, type FieldRegion, type Joint, type LightElement, type Material, type OpticalElement, type SceneDefinition, type SceneText, type SinusoidalForceDefinition, type TargetTrigger, type TrackShape, type Vector2 } from "@eureka/contracts";
import { failure, type EngineFailure, type EngineResult } from "./diagnostics.js";
import { findInitialSurfaceOverlap } from "./geometry.js";
import { glassOverlaps, indexAt, placeGlass, type GlassPiece } from "./glass.js";

function checkId(value: string, path: string): EngineFailure | undefined {
  if (value.trim().length === 0) {
    return failure("EMPTY_ID", path, "ID must not be empty.");
  }

  return undefined;
}

function checkName(name: string | undefined, path: string): EngineFailure | undefined {
  return name === undefined || (name.trim().length > 0 && name.length <= OBJECT_NAME_LIMIT) ? undefined : failure("OUT_OF_RANGE", path, `A name must have 1 to ${OBJECT_NAME_LIMIT} characters.`);
}

function checkFinite(value: number, path: string): EngineFailure | undefined {
  if (!Number.isFinite(value)) {
    return failure("NONFINITE_NUMBER", path, "Value must be finite.");
  }

  return undefined;
}

function checkPositive(value: number, path: string): EngineFailure | undefined {
  return checkFinite(value, path) ??
    (value <= 0
      ? failure("OUT_OF_RANGE", path, "Value must be greater than zero.")
      : undefined);
}

function checkNonnegative(value: number, path: string): EngineFailure | undefined {
  return checkFinite(value, path) ??
    (value < 0
      ? failure("OUT_OF_RANGE", path, "Value must be nonnegative.")
      : undefined);
}

function checkSafeInteger(value: number, path: string, minimum?: number): EngineFailure | undefined {
  if (
    !Number.isSafeInteger(value) ||
    (minimum !== undefined && value < minimum)
  ) {
    const requirement = minimum === undefined
      ? "Value must be a safe integer."
      : `Value must be a safe integer greater than or equal to ${minimum}.`;

    return failure(
      "INVALID_INTEGER",
      path,
      requirement
    );
  }

  return undefined;
}

function validateVector(value: Vector2, path: string): EngineFailure | undefined {
  return checkFinite(value.x, `${path}.x`) ??
    checkFinite(value.y, `${path}.y`);
}

function validateMaterial(material: Material, path: string): EngineFailure | undefined {
  const restitutionPath = `${path}.restitution`;
  // Omitted friction coefficients mean zero.
  const staticFriction = material.staticFrictionCoefficient ?? 0;
  const kineticFriction = material.kineticFrictionCoefficient ?? 0;

  return checkFinite(material.restitution, restitutionPath) ??
    (material.restitution < 0 || material.restitution > 1 ? failure("OUT_OF_RANGE", restitutionPath, "Restitution must be between zero and one.") : undefined) ??
    checkNonnegative(staticFriction, `${path}.staticFrictionCoefficient`) ??
    checkNonnegative(kineticFriction, `${path}.kineticFrictionCoefficient`) ??
    (kineticFriction > staticFriction ? failure("OUT_OF_RANGE", `${path}.kineticFrictionCoefficient`, "Kinetic friction must not exceed static friction.") : undefined);
}

// A line of joined pieces: at least one, each with a positive length or radius, and an arc turns by less than a full circle.
function validateTrack(shape: TrackShape, path: string): EngineFailure | undefined {
  if (shape.pieces.length === 0) {
    return failure("OUT_OF_RANGE", `${path}.pieces`, "A track needs at least one piece.");
  }

  for (const [index, piece] of shape.pieces.entries()) {
    const piecePath = `${path}.pieces[${index}]`;
    const failureFound = piece.kind === "straight"
      ? checkPositive(piece.lengthMeters, `${piecePath}.lengthMeters`)
      : checkPositive(piece.radiusMeters, `${piecePath}.radiusMeters`) ?? checkFinite(piece.turnRadians, `${piecePath}.turnRadians`) ??
        (piece.turnRadians === 0 || Math.abs(piece.turnRadians) >= 2 * Math.PI ? failure("OUT_OF_RANGE", `${piecePath}.turnRadians`, "An arc must turn by more than zero and less than a full circle.") : undefined);
    if (failureFound !== undefined) {
      return failureFound;
    }
  }

  return undefined;
}

function validateShape(shape: CircleShape | BoxShape | TrackShape, path: string): EngineFailure | undefined {
  if (shape.kind === "track") {
    return validateTrack(shape, path);
  }

  return shape.kind === "circle"
    ? checkPositive(shape.radiusMeters, `${path}.radiusMeters`)
    : checkPositive(shape.widthMeters, `${path}.widthMeters`) ?? checkPositive(shape.heightMeters, `${path}.heightMeters`);
}

// Checks every body needs before its ID is compared with the others.
function validateBodyCommon(body: Body, path: string): EngineFailure | undefined {
  return checkId(body.id, `${path}.id`) ??
    checkName(body.name, `${path}.name`) ??
    validateMaterial(body.material, `${path}.material`) ??
    (body.color === undefined || /^#[0-9a-fA-F]{6}$/.test(body.color) ? undefined : failure("OUT_OF_RANGE", `${path}.color`, "Color must look like #rrggbb.")) ??
    validateVector(body.pose.positionMeters, `${path}.pose.positionMeters`) ??
    checkFinite(body.pose.angleRadians, `${path}.pose.angleRadians`) ??
    (body.chargeCoulombs === undefined ? undefined : checkFinite(body.chargeCoulombs, `${path}.chargeCoulombs`));
}

function validateBodyKind(body: Body, path: string): EngineFailure | undefined {
  const isCircle = body.shape.kind === "circle";
  const isTrack = body.shape.kind === "track";
  if ("mirrored" in body && body.mirrored !== undefined && isTrack) {
    return failure("INVALID_BODY_KIND", `${path}.mirrored`, "Only a ball or box can have a mirror surface.", body.id);
  }
  if ("point" in body && body.point !== undefined && !(isCircle && body.kind === "dynamic")) {
    return failure("INVALID_BODY_KIND", `${path}.point`, "Only a moving circle can be a point.", body.id);
  }
  if ("attractingMassKilograms" in body && body.attractingMassKilograms !== undefined) {
    const massFailure = isCircle && body.kind === "static"
      ? checkNonnegative(body.attractingMassKilograms, `${path}.attractingMassKilograms`)
      : failure("INVALID_BODY_KIND", `${path}.attractingMassKilograms`, "Only a fixed circle can have an attracting mass.", body.id);
    if (massFailure !== undefined) {
      return massFailure;
    }
  }

  if (body.kind === "static") {
    return validateShape(body.shape, `${path}.shape`);
  }

  return validateShape(body.shape, `${path}.shape`) ??
    checkPositive(body.massKilograms, `${path}.massKilograms`) ??
    validateVector(body.velocity.linearMetersPerSecond, `${path}.velocity.linearMetersPerSecond`) ??
    checkFinite(body.velocity.angularRadiansPerSecond, `${path}.velocity.angularRadiansPerSecond`) ??
    (body.momentOfInertiaKilogramMetersSquared === undefined ? undefined : checkPositive(body.momentOfInertiaKilogramMetersSquared, `${path}.momentOfInertiaKilogramMetersSquared`));
}

function validateTarget(target: TargetTrigger, path: string): EngineFailure | undefined {
  return checkId(target.id, `${path}.id`) ??
    checkName(target.name, `${path}.name`) ??
    checkPositive(target.shape.radiusMeters, `${path}.shape.radiusMeters`) ??
    validateVector(target.pose.positionMeters, `${path}.pose.positionMeters`) ??
    checkFinite(target.pose.angleRadians, `${path}.pose.angleRadians`);
}

function validateEnvironment(environment: SceneDefinition["environment"], path: string): EngineFailure | undefined {
  return validateVector(environment.gravityMetersPerSecondSquared, `${path}.gravityMetersPerSecondSquared`) ??
    checkNonnegative(environment.linearDragKilogramsPerSecond, `${path}.linearDragKilogramsPerSecond`);
}

// Adds each region's ID to the ones already taken.
function validateRegions(regions: readonly FieldRegion[], path: string, entityIds: Set<string>): EngineFailure | undefined {
  for (const [index, region] of regions.entries()) {
    const regionPath = `${path}[${index}]`;
    const electric = region.electricFieldNewtonsPerCoulomb ?? { x: 0, y: 0 };
    const magnetic = region.magneticFieldTeslas ?? 0;
    const regionFailure =
      checkId(region.id, `${regionPath}.id`) ??
      checkName(region.name, `${regionPath}.name`) ??
      (entityIds.has(region.id) ? failure("DUPLICATE_ENTITY_ID", `${regionPath}.id`, `Entity ID "${region.id}" is duplicated.`, region.id) : undefined) ??
      validateVector(region.centerMeters, `${regionPath}.centerMeters`) ??
      checkPositive(region.widthMeters, `${regionPath}.widthMeters`) ??
      checkPositive(region.heightMeters, `${regionPath}.heightMeters`) ??
      validateVector(electric, `${regionPath}.electricFieldNewtonsPerCoulomb`) ??
      checkFinite(magnetic, `${regionPath}.magneticFieldTeslas`) ??
      (electric.x === 0 && electric.y === 0 && magnetic === 0 ? failure("OUT_OF_RANGE", regionPath, "A region needs an electric or a magnetic field that is not zero.", region.id) : undefined);

    if (regionFailure !== undefined) {
      return regionFailure;
    }

    entityIds.add(region.id);
  }

  return undefined;
}

// Visible light.
const SHORTEST_WAVELENGTH_METERS = 380e-9;
const LONGEST_WAVELENGTH_METERS = 750e-9;

function validateWavelength({ id, wavelengthMeters }: LightElement, path: string): EngineFailure | undefined {
  return wavelengthMeters === undefined || wavelengthMeters === "white" ? undefined : checkFinite(wavelengthMeters, path) ??
    (wavelengthMeters < SHORTEST_WAVELENGTH_METERS || wavelengthMeters > LONGEST_WAVELENGTH_METERS ? failure("OUT_OF_RANGE", path, "A wavelength must be visible, from 380 to 750 nm.", id) : undefined);
}

function validateOpticalElement(element: OpticalElement, path: string): EngineFailure | undefined {
  const placeFailure = validateVector(element.centerMeters, `${path}.centerMeters`) ?? checkFinite(element.angleRadians, `${path}.angleRadians`);
  if (placeFailure !== undefined) {
    return placeFailure;
  }

  switch (element.kind) {
    case "light":
      return checkSafeInteger(element.rayCount, `${path}.rayCount`, 1) ??
        checkNonnegative(element.beamWidthMeters, `${path}.beamWidthMeters`) ??
        checkNonnegative(element.spreadRadians, `${path}.spreadRadians`) ??
        (element.sizeMeters === undefined ? undefined : checkPositive(element.sizeMeters, `${path}.sizeMeters`)) ??
        validateWavelength(element, `${path}.wavelengthMeters`) ??
        (element.spreadRadians > 2 * Math.PI ? failure("OUT_OF_RANGE", `${path}.spreadRadians`, "A light cannot spread over more than a full circle.", element.id) : undefined);

    case "mirror": {
      const reflectivity = element.reflectivity ?? 1;
      return checkPositive(element.lengthMeters, `${path}.lengthMeters`) ??
        checkFinite(reflectivity, `${path}.reflectivity`) ??
        (reflectivity < 0 || reflectivity > 1 ? failure("OUT_OF_RANGE", `${path}.reflectivity`, "Reflectivity must be between zero and one.", element.id) : undefined) ??
        (element.radiusMeters === undefined ? undefined : checkPositive(element.radiusMeters, `${path}.radiusMeters`) ??
          (element.lengthMeters > 2 * element.radiusMeters ? failure("OUT_OF_RANGE", `${path}.lengthMeters`, "A curved mirror cannot be longer than its circle is wide.", element.id) : undefined));
    }

    case "sensor":
      return checkPositive(element.lengthMeters, `${path}.lengthMeters`);

    case "glass": {
      const { shape, refractiveIndex, dispersionMetersSquared = 0 } = element;
      const shapeFailure = shape.kind === "block"
        ? checkPositive(shape.widthMeters, `${path}.shape.widthMeters`) ?? checkPositive(shape.heightMeters, `${path}.shape.heightMeters`)
        : checkPositive(shape.sideMeters, `${path}.shape.sideMeters`) ?? checkPositive(shape.apexRadians, `${path}.shape.apexRadians`) ??
          (shape.apexRadians >= Math.PI ? failure("OUT_OF_RANGE", `${path}.shape.apexRadians`, "An apex angle must be less than half a turn.", element.id) : undefined);
      return shapeFailure ??
        checkFinite(refractiveIndex, `${path}.refractiveIndex`) ??
        (refractiveIndex < 1 ? failure("OUT_OF_RANGE", `${path}.refractiveIndex`, "A refractive index must be at least one.", element.id) : undefined) ??
        checkNonnegative(dispersionMetersSquared, `${path}.dispersionMetersSquared`) ??
        (indexAt(element, LONGEST_WAVELENGTH_METERS) < 1 || !Number.isFinite(indexAt(element, SHORTEST_WAVELENGTH_METERS)) ? failure("OUT_OF_RANGE", `${path}.dispersionMetersSquared`, "The refractive index must stay at least one for all visible light.", element.id) : undefined);
    }

    case "lens":
      return checkPositive(element.heightMeters, `${path}.heightMeters`) ??
        checkFinite(element.focalLengthMeters, `${path}.focalLengthMeters`) ??
        (element.focalLengthMeters === 0 ? failure("OUT_OF_RANGE", `${path}.focalLengthMeters`, "A focal length cannot be zero.", element.id) : undefined);
  }
}

// Adds each element's ID to the ones already taken.
// Without targetIds, what a light turns on at is checked later, against the world.
function validateOptics(optics: readonly OpticalElement[], path: string, entityIds: Set<string>, targetIds?: ReadonlySet<string>): EngineFailure | undefined {
  const pieces: GlassPiece[] = [];
  for (const [index, element] of optics.entries()) {
    const elementPath = `${path}[${index}]`;
    const elementFailure =
      checkId(element.id, `${elementPath}.id`) ??
      checkName(element.name, `${elementPath}.name`) ??
      (entityIds.has(element.id) ? failure("DUPLICATE_ENTITY_ID", `${elementPath}.id`, `Entity ID "${element.id}" is duplicated.`, element.id) : undefined) ??
      validateOpticalElement(element, elementPath) ??
      (element.kind === "light" && element.turnsOnAt !== undefined && targetIds?.has(element.turnsOnAt) === false ? failure("UNKNOWN_ENTITY_ID", `${elementPath}.turnsOnAt`, `Target "${element.turnsOnAt}" does not exist.`, element.id) : undefined);

    if (elementFailure !== undefined) {
      return elementFailure;
    }

    if (element.kind === "glass") {
      const piece = placeGlass(element);
      const overlapped = pieces.find((earlier) => glassOverlaps(earlier, piece));
      if (overlapped !== undefined) {
        return failure("INVALID_INITIAL_OVERLAP", elementPath, `Glass "${element.id}" overlaps glass "${overlapped.objectId}".`, element.id);
      }
      pieces.push(piece);
    }

    entityIds.add(element.id);
  }

  return undefined;
}

// Adds each text's ID to the ones already taken.
function validateTexts(texts: readonly SceneText[], path: string, entityIds: Set<string>): EngineFailure | undefined {
  for (const [index, { id, text, positionMeters, heightMeters, angleRadians }] of texts.entries()) {
    const textPath = `${path}[${index}]`;
    const textFailure =
      checkId(id, `${textPath}.id`) ??
      (entityIds.has(id) ? failure("DUPLICATE_ENTITY_ID", `${textPath}.id`, `Entity ID "${id}" is duplicated.`, id) : undefined) ??
      (text.trim().length === 0 || text.length > TEXT_LIMIT || /[\r\n]/.test(text) ? failure("OUT_OF_RANGE", `${textPath}.text`, `A text must be one line of 1 to ${TEXT_LIMIT} characters.`, id) : undefined) ??
      validateVector(positionMeters, `${textPath}.positionMeters`) ??
      checkPositive(heightMeters, `${textPath}.heightMeters`) ??
      checkFinite(angleRadians, `${textPath}.angleRadians`);

    if (textFailure !== undefined) {
      return textFailure;
    }

    entityIds.add(id);
  }

  return undefined;
}

function validateSinusoidalForce(force: SinusoidalForceDefinition, path: string, bodies: readonly Pick<Body, "id" | "kind">[]): EngineFailure | undefined {
  if (force.forceVersion !== 1) {
    return failure("UNSUPPORTED_SCENE_FEATURE", `${path}.forceVersion`, "Unsupported force version.");
  }

  const fieldFailure =
    checkId(force.id, `${path}.id`) ??
    checkId(force.bodyId, `${path}.bodyId`) ??
    validateVector(force.amplitudeNewtons, `${path}.amplitudeNewtons`) ??
    (force.applicationOffsetMeters === undefined ? undefined : validateVector(force.applicationOffsetMeters, `${path}.applicationOffsetMeters`)) ??
    checkNonnegative(force.angularFrequencyRadiansPerSecond, `${path}.angularFrequencyRadiansPerSecond`) ??
    checkNonnegative(force.startTimeSeconds, `${path}.startTimeSeconds`) ??
    checkFinite(force.endTimeSeconds, `${path}.endTimeSeconds`);

  if (fieldFailure !== undefined) {
    return fieldFailure;
  }

  if (force.endTimeSeconds <= force.startTimeSeconds) {
    return failure("OUT_OF_RANGE", `${path}.endTimeSeconds`, "End time must be later than start time.");
  }

  const body = bodies.find((candidate) => candidate.id === force.bodyId);

  if (body === undefined) {
    return failure("UNKNOWN_ENTITY_ID", `${path}.bodyId`, `Force body "${force.bodyId}" does not exist.`, force.bodyId);
  }

  return body.kind === "dynamic" ? undefined : failure("INVALID_BODY_KIND", `${path}.bodyId`, "A scheduled force requires a dynamic body.", force.bodyId);
}

export function validateSinusoidalForces(forces: readonly SinusoidalForceDefinition[], path: string, bodies: readonly Pick<Body, "id" | "kind">[]): EngineFailure | undefined {
  const seenIds = new Set<string>();

  for (const [forceIndex, force] of forces.entries()) {
    const forcePath = `${path}[${forceIndex}]`;
    const forceFailure = validateSinusoidalForce(force, forcePath, bodies);

    if (forceFailure !== undefined) {
      return forceFailure;
    }

    if (seenIds.has(force.id)) {
      return failure("DUPLICATE_ENTITY_ID", `${forcePath}.id`, `Force ID "${force.id}" is duplicated.`, force.id);
    }

    seenIds.add(force.id);
  }

  return undefined;
}

function findJointBody(bodies: readonly Body[], id: string, path: string): EngineResult<Body> {
  const body = bodies.find((candidate) => candidate.id === id);
  if (body !== undefined && "point" in body && body.point) {
    return failure("INVALID_BODY_KIND", path, "A point cannot be joined to anything.", id);
  }
  return body === undefined ? failure("UNKNOWN_ENTITY_ID", path, `Joint body "${id}" does not exist.`, id) : { ok: true, value: body };
}

export function validateJoint(joint: Joint, path: string, scene: Pick<SceneDefinition, "bodies" | "joints">): EngineFailure | undefined {
  const idFailure = checkId(joint.id, `${path}.id`) ?? checkName(joint.name, `${path}.name`);
  if (idFailure !== undefined) {
    return idFailure;
  }

  if (joint.kind === "pin") {
    const body = findJointBody(scene.bodies, joint.bodyId, `${path}.bodyId`);
    if (!body.ok) {
      return body;
    }
    return validateVector(joint.anchorMeters, `${path}.anchorMeters`) ??
      (body.value.kind === "dynamic" ? undefined : failure("INVALID_BODY_KIND", `${path}.bodyId`, "A pin needs a dynamic body.", joint.bodyId));
  }

  const bodyA = findJointBody(scene.bodies, joint.bodyAId, `${path}.bodyAId`);
  const bodyB = findJointBody(scene.bodies, joint.bodyBId, `${path}.bodyBId`);
  if (!bodyA.ok) {
    return bodyA;
  }
  if (!bodyB.ok) {
    return bodyB;
  }
  const sizeFailure = joint.kind === "spring"
    ? checkPositive(joint.restLengthMeters, `${path}.restLengthMeters`) ??
      checkPositive(joint.stiffnessNewtonsPerMeter, `${path}.stiffnessNewtonsPerMeter`) ??
      checkNonnegative(joint.dampingNewtonSecondsPerMeter, `${path}.dampingNewtonSecondsPerMeter`)
    : checkPositive(joint.lengthMeters, `${path}.lengthMeters`);
  if (sizeFailure !== undefined) {
    return sizeFailure;
  }
  if (joint.bodyAId === joint.bodyBId) {
    return failure("INVALID_BODY_KIND", `${path}.bodyBId`, `A ${joint.kind} joins two different bodies.`, joint.bodyBId);
  }
  if (bodyA.value.kind === "static" && bodyB.value.kind === "static") {
    return failure("INVALID_BODY_KIND", `${path}.bodyBId`, `A ${joint.kind} needs at least one dynamic body.`, joint.bodyBId);
  }
  if (joint.kind !== "rope" || joint.pulley === undefined) {
    return undefined;
  }

  const pulleyPath = `${path}.pulley.bodyId`;
  const pulley = findJointBody(scene.bodies, joint.pulley.bodyId, pulleyPath);
  if (!pulley.ok) {
    return pulley;
  }
  const pinned = (scene.joints ?? []).some((other) => other.kind === "pin" && other.bodyId === joint.pulley?.bodyId);
  const usable = pulley.value.kind === "dynamic" && pulley.value.shape.kind === "circle" && pinned && joint.pulley.bodyId !== joint.bodyAId && joint.pulley.bodyId !== joint.bodyBId;
  return usable ? undefined : failure("INVALID_BODY_KIND", pulleyPath, "A pulley must be a pinned dynamic circle that is not a rope end.", joint.pulley.bodyId);
}

function validateJoints(scene: SceneDefinition, entityIds: Set<string>): EngineFailure | undefined {
  for (const [jointIndex, joint] of (scene.joints ?? []).entries()) {
    const jointPath = `joints[${jointIndex}]`;
    const jointFailure = validateJoint(joint, jointPath, scene);

    if (jointFailure !== undefined) {
      return jointFailure;
    }

    if (entityIds.has(joint.id)) {
      return failure("DUPLICATE_ENTITY_ID", `${jointPath}.id`, `Entity ID "${joint.id}" is duplicated.`, joint.id);
    }

    entityIds.add(joint.id);
  }

  return undefined;
}

// Reject a proposed placement that starts a projectile inside a static body.
export function validateBodyPlacements(bodies: readonly Body[], changedIds?: ReadonlySet<string>): EngineFailure | undefined {
  const initialOverlap = findInitialSurfaceOverlap(bodies, changedIds);

  if (initialOverlap === undefined) {
    return undefined;
  }

  return failure(
    "INVALID_INITIAL_OVERLAP",
    `bodies[${initialOverlap.bodyIndex}].pose.positionMeters`,
    (
      `Body "${initialOverlap.bodyId}" initially overlaps ` +
      `static surface "${initialOverlap.surfaceBodyId}".`
    ),
    initialOverlap.bodyId
  );
}

export function validateScene(scene: SceneDefinition): EngineResult<SceneDefinition> {
  const sceneFailure =
    checkId(scene.id, "id") ??
    checkSafeInteger(scene.revision, "revision", 0) ??
    checkSafeInteger(scene.seed, "seed") ??
    checkPositive(
      scene.numericalProfile.fixedTimeStepSeconds,
      "numericalProfile.fixedTimeStepSeconds"
    ) ??
    checkSafeInteger(scene.numericalProfile.substeps, "numericalProfile.substeps", 1) ??
    checkPositive(
      scene.numericalProfile.scales.lengthMeters,
      "numericalProfile.scales.lengthMeters"
    ) ??
    checkPositive(
      scene.numericalProfile.scales.massKilograms,
      "numericalProfile.scales.massKilograms"
    ) ??
    checkPositive(
      scene.numericalProfile.scales.timeSeconds,
      "numericalProfile.scales.timeSeconds"
    ) ??
    validateEnvironment(scene.environment, "environment");

  if (sceneFailure !== undefined) {
    return sceneFailure;
  }

  const threshold = scene.numericalProfile.restitutionSpeedThresholdMetersPerSecond;
  const thresholdFailure = threshold === undefined ? undefined : checkNonnegative(threshold, "numericalProfile.restitutionSpeedThresholdMetersPerSecond");

  if (thresholdFailure !== undefined) {
    return thresholdFailure;
  }

  const entityIds = new Set<string>();

  for (const [bodyIndex, body] of scene.bodies.entries()) {
    const bodyPath = `bodies[${bodyIndex}]`;
    const bodyFailure = validateBodyCommon(body, bodyPath);

    if (bodyFailure !== undefined) {
      return bodyFailure;
    }

    if (entityIds.has(body.id)) {
      return failure(
        "DUPLICATE_ENTITY_ID",
        `${bodyPath}.id`,
        `Entity ID "${body.id}" is duplicated.`,
        body.id
      );
    }

    entityIds.add(body.id);

    const kindFailure = validateBodyKind(body, bodyPath);

    if (kindFailure !== undefined) {
      return kindFailure;
    }
  }

  for (const [triggerIndex, trigger] of scene.triggers.entries()) {
    const triggerPath = `triggers[${triggerIndex}]`;
    const triggerFailure = validateTarget(trigger, triggerPath);

    if (triggerFailure !== undefined) {
      return triggerFailure;
    }

    if (entityIds.has(trigger.id)) {
      return failure(
        "DUPLICATE_ENTITY_ID",
        `${triggerPath}.id`,
        `Entity ID "${trigger.id}" is duplicated.`,
        trigger.id
      );
    }

    entityIds.add(trigger.id);
  }

  const relationFailure = validateRegions(scene.regions ?? [], "regions", entityIds) ?? validateOptics(scene.optics ?? [], "optics", entityIds, new Set(scene.triggers.map(({ id }) => id))) ?? validateTexts(scene.texts ?? [], "texts", entityIds) ?? validateSinusoidalForces(scene.sinusoidalForces ?? [], "sinusoidalForces", scene.bodies) ?? validateJoints(scene, entityIds);

  if (relationFailure !== undefined) {
    return relationFailure;
  }

  // Reject initial overlaps before accepting the scene.
  return validateBodyPlacements(scene.bodies) ?? { ok: true, value: scene };
}

export function validateCommand(command: Command): EngineFailure | undefined {
  const commandFailure =
    checkId(command.id, "id") ??
    checkSafeInteger(command.targetTick, "targetTick", 0);

  if (commandFailure !== undefined) {
    return commandFailure;
  }

  const payload = command.payload;

  switch (payload.kind) {
    case "editBody": {
      const changes = payload.changes;

      if (changes.massKilograms !== undefined) {
        const massFailure = checkPositive(
          changes.massKilograms,
          "payload.changes.massKilograms"
        );

        if (massFailure !== undefined) {
          return massFailure;
        }
      }

      if (changes.momentOfInertiaKilogramMetersSquared !== undefined) {
        const inertiaFailure = checkPositive(changes.momentOfInertiaKilogramMetersSquared, "payload.changes.momentOfInertiaKilogramMetersSquared");

        if (inertiaFailure !== undefined) {
          return inertiaFailure;
        }
      }

      if (changes.chargeCoulombs !== undefined) {
        const chargeFailure = checkFinite(changes.chargeCoulombs, "payload.changes.chargeCoulombs");

        if (chargeFailure !== undefined) {
          return chargeFailure;
        }
      }

      if (changes.attractingMassKilograms !== undefined) {
        const attractingMassFailure = checkNonnegative(changes.attractingMassKilograms, "payload.changes.attractingMassKilograms");

        if (attractingMassFailure !== undefined) {
          return attractingMassFailure;
        }
      }

      if (changes.material !== undefined) {
        const materialFailure = validateMaterial(
          changes.material,
          "payload.changes.material"
        );

        if (materialFailure !== undefined) {
          return materialFailure;
        }
      }

      if (changes.pose !== undefined) {
        const poseFailure = validateVector(
          changes.pose.positionMeters,
          "payload.changes.pose.positionMeters"
        ) ?? checkFinite(
          changes.pose.angleRadians,
          "payload.changes.pose.angleRadians"
        );

        if (poseFailure !== undefined) {
          return poseFailure;
        }
      }

      if (changes.velocity !== undefined) {
        const velocityFailure = validateVector(
          changes.velocity.linearMetersPerSecond,
          "payload.changes.velocity.linearMetersPerSecond"
        ) ?? checkFinite(
          changes.velocity.angularRadiansPerSecond,
          "payload.changes.velocity.angularRadiansPerSecond"
        );

        if (velocityFailure !== undefined) {
          return velocityFailure;
        }
      }

      if (changes.shape !== undefined) {
        return validateShape(changes.shape, "payload.changes.shape");
      }

      return undefined;
    }

    case "launchBody":
      return validateVector(payload.positionMeters, "payload.positionMeters") ??
        validateVector(
          payload.velocity.linearMetersPerSecond,
          "payload.velocity.linearMetersPerSecond"
        ) ??
        checkFinite(
          payload.velocity.angularRadiansPerSecond,
          "payload.velocity.angularRadiansPerSecond"
        );

    case "setForceInteraction": {
      const interactionFailure = checkId(payload.interactionId, "payload.interactionId") ??
        validateVector(payload.localAnchorMeters, "payload.localAnchorMeters") ??
        validateVector(
          payload.targetPositionMeters,
          "payload.targetPositionMeters"
        ) ??
        checkNonnegative(
          payload.stiffnessNewtonsPerMeter,
          "payload.stiffnessNewtonsPerMeter"
        ) ??
        checkNonnegative(
          payload.dampingKilogramsPerSecond,
          "payload.dampingKilogramsPerSecond"
        );

      if (interactionFailure !== undefined) {
        return interactionFailure;
      }

      if (payload.maximumForceNewtons !== undefined) {
        return checkPositive(payload.maximumForceNewtons, "payload.maximumForceNewtons");
      }

      return undefined;
    }

    case "endForceInteraction":
      return checkId(payload.interactionId, "payload.interactionId");

    case "addEntity":
      return payload.entity.kind === "target"
        ? validateTarget(payload.entity, "payload.entity")
        : validateBodyCommon(payload.entity, "payload.entity") ?? validateBodyKind(payload.entity, "payload.entity");

    // The rest is checked against the bodies it joins.
    case "addJoint":
      return checkId(payload.joint.id, "payload.joint.id");

    case "removeEntity":
      return checkId(payload.entityId, "payload.entityId");

    case "editTarget":
      return checkId(payload.targetId, "payload.targetId") ??
        (payload.changes.pose === undefined
          ? undefined
          : validateVector(payload.changes.pose.positionMeters, "payload.changes.pose.positionMeters") ??
            checkFinite(payload.changes.pose.angleRadians, "payload.changes.pose.angleRadians")) ??
        (payload.changes.shape === undefined ? undefined : validateShape(payload.changes.shape, "payload.changes.shape"));

    case "setEnvironment":
      return validateEnvironment(payload.environment, "payload.environment");

    case "setRegions":
      return validateRegions(payload.regions, "payload.regions", new Set());

    // Checked against the bodies it pushes.
    case "setDrives":
      return undefined;

    case "setOptics":
      return validateOptics(payload.optics, "payload.optics", new Set());

    case "setTexts":
      return validateTexts(payload.texts, "payload.texts", new Set());
  }
}
