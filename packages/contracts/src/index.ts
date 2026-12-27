export interface Vector2 {
  readonly x: number;
  readonly y: number;
}

export interface Pose {
  readonly positionMeters: Vector2;
  readonly angleRadians: number;
}

export interface Velocity {
  readonly linearMetersPerSecond: Vector2;
  readonly angularRadiansPerSecond: number;
}

export interface Material {
  readonly restitution: number;

  // Resistance to starting a slide
  readonly staticFrictionCoefficient?: number;

  // Resistance during sliding
  readonly kineticFrictionCoefficient?: number;

  // A contact between moving bodies welds if either is sticky; a fixed surface holds only when it is itself sticky.
  // Missing means false.
  readonly sticky?: boolean;
}
export interface CircleShape {
  readonly kind: "circle";
  readonly radiusMeters: number;
}

export interface BoxShape {
  readonly kind: "box";
  readonly widthMeters: number;
  readonly heightMeters: number;
}

// circles or boxes
// The longest name an object can have, in characters.
export const OBJECT_NAME_LIMIT = 40;

// Display only; the engine never reads it, and two objects may share one. Missing means the lab's name made from the ID.
interface Named {
  readonly name?: string;
}

interface DynamicBodyProperties extends Named {
  readonly id: string;
  readonly kind: "dynamic";
  readonly massKilograms: number;
  readonly material: Material;
  // Display only, "#rrggbb"; the engine never reads it. Missing means the lab's own colour for the object.
  readonly color?: string;
  readonly pose: Pose;
  readonly velocity: Velocity;
  // Inertia about the centre; omission selects the uniform model for the shape
  readonly momentOfInertiaKilogramMetersSquared?: number;
  // Missing means uncharged.
  readonly chargeCoulombs?: number;
  // A polished surface: reflects light fully instead of blocking it, with no effect on motion. Missing means it blocks light.
  readonly mirrored?: true;
}

// A moving circle has a radius
export interface DynamicCircleBody extends DynamicBodyProperties {
  readonly shape: CircleShape;
  // Moves as a point, without spin, friction or welding: particles and satellites. Missing means an ordinary ball.
  readonly point?: true;
}

// A moving box has width and height
export interface DynamicBoxBody extends DynamicBodyProperties {
  readonly shape: BoxShape;
}
// A dynamic body may use either supported collision shape
export type DynamicBody = DynamicCircleBody | DynamicBoxBody;
// A straight piece runs along the heading; length must be positive.
export interface TrackStraightPiece {
  readonly kind: "straight";
  readonly lengthMeters: number;
}

// An arc piece turns the heading by turnRadians (counterclockwise positive, nonzero) on a circle of radiusMeters (positive).
export interface TrackArcPiece {
  readonly kind: "arc";
  readonly radiusMeters: number;
  readonly turnRadians: number;
}

export type TrackPiece = TrackStraightPiece | TrackArcPiece;

// One surface line, not a solid. It starts at the body's position heading along the body's angle; each piece starts where
// the one before ends, with the same heading, so joins are smooth. A body rides on the left of the travel direction; the right is solid.
export interface TrackShape {
  readonly kind: "track";
  readonly pieces: readonly TrackPiece[];
}

interface StaticBodyProperties extends Named {
  readonly id: string;
  readonly kind: "static";
  readonly material: Material;
  // Display only, "#rrggbb"; the engine never reads it. Missing means the lab's own colour for the object.
  readonly color?: string;
  readonly pose: Pose;
  // Missing means uncharged.
  readonly chargeCoulombs?: number;
}

export interface StaticBoxBody extends StaticBodyProperties {
  readonly shape: BoxShape;
  // As on a moving body.
  readonly mirrored?: true;
}

export interface StaticTrackBody extends StaticBodyProperties {
  readonly shape: TrackShape;
}

// A fixed charge or planet: a solid ball that pushes or pulls from its centre.
export interface StaticCircleBody extends StaticBodyProperties {
  readonly shape: CircleShape;
  // A planet's mass, which pulls every moving body by Newton's law; nonnegative, missing means none.
  readonly attractingMassKilograms?: number;
  // As on a moving body.
  readonly mirrored?: true;
}

export type StaticBody = StaticBoxBody | StaticTrackBody | StaticCircleBody;

export type Body = DynamicBody | StaticBody;

export interface TargetTrigger extends Named {
  readonly id: string;
  readonly kind: "target";
  readonly shape: CircleShape;
  readonly pose: Pose;
}

export interface NumericalProfile {
  readonly fixedTimeStepSeconds: number;
  readonly substeps: number;
  //minimum collision speed required for objects to bounce
  // Omission selects 0.01 times the profile velocity scale; zero disables the cutoff.
  readonly restitutionSpeedThresholdMetersPerSecond?: number;
  readonly scales: {
    readonly lengthMeters: number;
    readonly massKilograms: number;
    readonly timeSeconds: number;
  };
}
// A scheduled external cosine force, expressed as portable data
export interface SinusoidalForceDefinition {
  readonly forceVersion: 1;
  readonly id: string;
  readonly bodyId: string;

  // World-space force amplitude in newtons.
  readonly amplitudeNewtons: Vector2; // force
  // World-frame offset from the body centre where the force acts; missing = centre.
  readonly applicationOffsetMeters?: Vector2;
  readonly angularFrequencyRadiansPerSecond: number; // How quickly the cosine phase change
  // The cosine starts at its amplitude at start time
  readonly startTimeSeconds: number;
  readonly endTimeSeconds: number;
}
// The body turns freely about a fixed world point.
export interface PinJoint extends Named {
  readonly kind: "pin";
  readonly id: string;
  readonly bodyId: string;
  readonly anchorMeters: Vector2;
}

// Joins two body centres; pulls only when stretched to its length, never pushes.
export interface RopeJoint extends Named {
  readonly kind: "rope";
  readonly id: string;
  readonly bodyAId: string;
  readonly bodyBId: string;
  readonly lengthMeters: number;
  // A pinned circle the rope wraps without slipping, turning in this direction from A to B.
  readonly pulley?: {
    readonly bodyId: string;
    readonly wrap: "clockwise" | "counterclockwise";
  };
}

// Joins two body centres: Hooke force along the line, plus damping on the rate of stretch.
export interface SpringJoint extends Named {
  readonly kind: "spring";
  readonly id: string;
  readonly bodyAId: string;
  readonly bodyBId: string;
  readonly restLengthMeters: number;
  readonly stiffnessNewtonsPerMeter: number;
  readonly dampingNewtonSecondsPerMeter: number;
}

// Holds two body centres at a fixed distance: pulls when stretched and pushes when squeezed, unlike a rope.
export interface RodJoint extends Named {
  readonly kind: "rod";
  readonly id: string;
  readonly bodyAId: string;
  readonly bodyBId: string;
  readonly lengthMeters: number;
}

export type Joint = PinJoint | RopeJoint | SpringJoint | RodJoint;

// A level rectangle holding a uniform electric field, magnetic field or both; at least one must be present and nonzero.
export interface FieldRegion extends Named {
  readonly id: string;
  readonly centerMeters: Vector2;
  readonly widthMeters: number;
  readonly heightMeters: number;
  readonly electricFieldNewtonsPerCoulomb?: Vector2;
  // Signed Bz: positive points out of the page.
  readonly magneticFieldTeslas?: number;
}

interface OpticalElementProperties extends Named {
  readonly id: string;
  // The middle of a light's beam where it starts, of a mirror's, lens's or sensor's surface (on the arc when curved), or of the glass.
  readonly centerMeters: Vector2;
  // Direction of the element's axis from +x, counterclockwise. A light shoots along it; a mirror, lens or sensor stands across it, so the axis is its normal.
  readonly angleRadians: number;
}

// Emits a total power of 1, split equally between its rays. Rays start evenly spaced across the beam and fan evenly over the
// spread, edges included, both from the clockwise side to the counterclockwise side; a single ray leaves the centre along the axis.
export interface LightElement extends OpticalElementProperties {
  readonly kind: "light";
  readonly rayCount: number;
  // Zero: all rays start from one point.
  readonly beamWidthMeters: number;
  // Total angle between the outer rays; zero: parallel.
  readonly spreadRadians: number;
  // From 380 to 750 nm, or white: all colors at once. Missing means the yellow 589.3 nm.
  readonly wavelengthMeters?: number | "white";
  // How long the device behind the start of the light is; display only. Missing means 1 m.
  readonly sizeMeters?: number;
  // Missing means on.
  readonly off?: true;
  // A target's ID: the light stays dark until a body has entered it in this run.
  readonly turnsOnAt?: string;
}

// Reflects on both sides, so the back of a concave mirror is a convex one.
export interface MirrorElement extends OpticalElementProperties {
  readonly kind: "mirror";
  // Straight distance between the edges, also when curved; at most twice the radius.
  readonly lengthMeters: number;
  // Positive; the hollow side faces along the axis, so the circle's centre is centre + radius × axis. Missing means flat.
  readonly radiusMeters?: number;
  // From 0 to 1; the rest is absorbed. Missing means 1.
  readonly reflectivity?: number;
}

// An ideal thin lens. A ray past its edge goes by unchanged.
export interface LensElement extends OpticalElementProperties {
  readonly kind: "lens";
  readonly heightMeters: number;
  // Nonzero: positive converges, negative diverges.
  readonly focalLengthMeters: number;
}

// At angle 0 the width is along x and the height along y.
export interface GlassBlockShape {
  readonly kind: "block";
  readonly widthMeters: number;
  readonly heightMeters: number;
}

// Two equal sides meet at the apex. At angle 0 the apex points up (+y) and the base is level; the centre is the triangle's centroid.
export interface GlassPrismShape {
  readonly kind: "prism";
  readonly sideMeters: number;
  readonly apexRadians: number;
}

export interface GlassElement extends OpticalElementProperties {
  readonly kind: "glass";
  readonly shape: GlassBlockShape | GlassPrismShape;
  // At least 1, for light of 589.3 nm; outside is air, 1.
  readonly refractiveIndex: number;
  // Cauchy's B, how strongly colors split: at wavelength λ the index is refractiveIndex + B·(1/λ² − 1/(589.3 nm)²), at least 1 for all
  // visible light. Missing means 0.
  readonly dispersionMetersSquared?: number;
}

// A screen: absorbs and measures the light that reaches it.
export interface SensorElement extends OpticalElementProperties {
  readonly kind: "sensor";
  readonly lengthMeters: number;
}

export type OpticalElement = LightElement | MirrorElement | LensElement | GlassElement | SensorElement;

// The longest text on the canvas, in characters.
export const TEXT_LIMIT = 120;

// One line of writing on the canvas. Display only: nothing collides with it and light passes through it.
export interface SceneText {
  readonly id: string;
  readonly text: string;
  // The middle of the line.
  readonly positionMeters: Vector2;
  // The font size.
  readonly heightMeters: number;
  // Counterclockwise from level.
  readonly angleRadians: number;
  // Like "#f4ecdc".
  readonly color: string;
}

export interface SceneDefinition {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly revision: number;
  readonly seed: number;
  readonly numericalProfile: NumericalProfile;
  readonly environment: {
    readonly gravityMetersPerSecondSquared: Vector2;
    readonly linearDragKilogramsPerSecond: number;
    // D56: false = moving bodies pass through each other (overlaid trials); missing = true. Not for mutual-force scenes.
    readonly movingBodiesCollide?: boolean;
  };
  readonly bodies: readonly Body[];
  readonly sinusoidalForces?: readonly SinusoidalForceDefinition[];
  readonly triggers: readonly TargetTrigger[];
  readonly joints?: readonly Joint[];
  readonly regions?: readonly FieldRegion[];
  readonly optics?: readonly OpticalElement[];
  readonly texts?: readonly SceneText[];
}

// The fields at one point, or the body the point lies inside, where no value is given.
export type FieldSample =
  | { readonly kind: "inside"; readonly bodyId: string }
  | {
    readonly kind: "field";
    // Charges and regions together.
    readonly electricFieldNewtonsPerCoulomb: Vector2;
    // Charges only: a region that stops at an edge has no potential.
    readonly electricPotentialVolts: number;
    // Uniform gravity and planets together.
    readonly gravityMetersPerSecondSquared: Vector2;
    readonly magneticFieldTeslas: number;
  };

// One straight stretch of a ray. Power is on the scale where each light that is on emits 1.
export interface RaySegment {
  readonly startMeters: Vector2;
  // Unit vector.
  readonly direction: Vector2;
  // Missing only on the last segment of a ray that escapes.
  readonly endMeters?: Vector2;
  readonly power: number;
}

interface RayHitProperties {
  // The optical element or body the ray met.
  readonly objectId: string;
  readonly pointMeters: Vector2;
  // From the surface normal, 0 to π/2.
  readonly incomingAngleRadians: number;
}

export type RayHit =
  | RayHitProperties & {
    // "totallyReflected" is inside glass; "focused" is through a lens.
    readonly kind: "reflected" | "totallyReflected" | "refracted" | "focused";
    // From the surface normal, 0 to π/2; given even when the ray is cut off at this hit.
    readonly outgoingAngleRadians: number;
  }
  | RayHitProperties & { readonly kind: "absorbed" };

export interface TracedRay {
  readonly lightId: string;
  readonly wavelengthMeters: number;
  // In order from the light; each segment with an end stops at the hit of the same index.
  readonly segments: readonly RaySegment[];
  readonly hits: readonly RayHit[];
  // "sensor" and "absorbed": stopped by a sensor or by anything else. "tooWeak": fell below 1e-4 of its light's power.
  // "cutOff": reached a limit of the trace. The last two leave their power untraced.
  readonly ended: "sensor" | "absorbed" | "escaped" | "tooWeak" | "cutOff";
}

// Where all light goes at one moment. Not part of a snapshot, restart state or energy ledger.
export interface OpticalTrace {
  // Lights in scene order, each light's rays from the clockwise side to the counterclockwise side. White light has
  // seven rays of equal power in place of each, from red to violet: 700, 650, …, 400 nm.
  readonly rays: readonly TracedRay[];
  // Every sensor, also one that no light reaches.
  readonly sensors: readonly { readonly sensorId: string; readonly power: number }[];
  // Together they equal the emitted power: 1 for each light that is on.
  readonly totals: {
    readonly sensorPower: number;
    // Absorbed anywhere but at a sensor.
    readonly absorbedPower: number;
    readonly escapedPower: number;
    readonly untracedPower: number;
  };
  // False when a ray was cut off at 32 hits or the whole trace at 4096 segments.
  readonly complete: boolean;
}

export interface Diagnostic {
  readonly code: string;
  readonly path: string;
  readonly message: string;
  readonly entityId?: string;
}

export interface SnapshotBody {
  readonly id: string;
  readonly pose: Pose;
  readonly velocity: Velocity;
}

export interface ProjectileReadout {
  readonly bodyId: string;
  readonly flightTimeSeconds: number;
  readonly horizontalDisplacementMeters: number;
  readonly heightMeters: number;
}

export interface TargetEnteredEvent {
  readonly id: string;
  readonly kind: "targetEntered";
  readonly tick: number;
  readonly timeSeconds: number;
  readonly bodyId: string;
  readonly targetId: string;
}

export interface GroundContactEvent {
  readonly id: string;
  readonly kind: "groundContact";
  readonly tick: number;
  readonly timeSeconds: number;
  readonly bodyId: string;
  readonly surfaceBodyId: string;
  readonly pointMeters: Vector2;
  readonly normal: Vector2;
}

export type SnapshotEvent = TargetEnteredEvent | GroundContactEvent;

export interface ContactObservation {
  readonly id: string;

  // the tick at when the contact appeared
  readonly tick: number;
  readonly timeSeconds: number;

  // contacting bodies
  readonly bodyAId: string;
  readonly bodyBId: string;

  // contact position in metres
  readonly pointMeters: Vector2;

  // Unit direction from A toward B
  readonly normal: Vector2;

  // Nonnegative impulse delivered to B along the normal
  readonly normalImpulseNewtonSeconds: number;

  // Signed impulse delivered to B along (-normal.y, normal.x)
  readonly tangentImpulseNewtonSeconds: number;

  //Vi
  readonly bodyAVelocityBefore: Velocity;
  readonly bodyBVelocityBefore: Velocity;
  //Vf
  readonly bodyAVelocityAfter: Velocity;
  readonly bodyBVelocityAfter: Velocity;
}
// the joint body after collision
// Tension on each side; the sides differ only across a pulley with inertia.
export interface RopeObservation {
  readonly ropeId: string;
  readonly tensionANewtons: number;
  readonly tensionBNewtons: number;
}

// The force a rod holds its ends with: positive pulls them together, negative pushes them apart.
export interface RodObservation {
  readonly rodId: string;
  readonly tensionNewtons: number;
}

export interface WeldClusterObservation {
  readonly id: string;

  // Original body IDs remain unchanged after joining
  readonly bodyIds: readonly string[];
}
// describing the joining event
export interface WeldObservation {
  readonly id: string;
  readonly tick: number;
  readonly timeSeconds: number;
  readonly bodyAId: string;
  readonly bodyBId: string;
  readonly clusterId: string;
  readonly energyLossJoules: number;
}

//  physical losses since engine creation or reset
export interface CollisionEnergyLosses {
  readonly restitutionLossJoules: number;
  readonly frictionLossJoules: number;
  readonly weldLossJoules: number;
}
// Where the scene's energy is and where it went. Losses and edit energy are totals since create or reset.
export interface EnergyLedger {
  // Σ ½m|v|² + ½Iω² over dynamic bodies, never negative. A welded body counts through its members; fixed bodies are left out.
  readonly kineticJoules: number;
  // Σ −m g·r, r from the origin to each body's centre, plus Σ −GMm/r over planets. Signed: below y = 0 it is negative when gravity points along −y.
  readonly gravitationalPotentialJoules: number;
  // Σ ½k(d − L0)² over spring joints, never negative.
  readonly springPotentialJoules: number;
  // Σ ke·qi·qj/r over pairs of charged bodies, each pair once, signed. Pairs of fixed bodies are left out; missing means zero.
  readonly electricPotentialJoules?: number;
  readonly dragLossJoules: number;
  readonly springDampingLossJoules: number;
  // Taken from a slack rope when it is pulled taut.
  readonly ropeLossJoules: number;
  // Signed: energy after minus energy before each tick's commands, summed. Positive when an edit adds energy.
  readonly editedEnergyJoules: number;
  // E(t) + D(t) − E(0) − W(t) − X(t), signed: numerical error, never heat. D adds collisionEnergyLosses to the
  // losses above, W adds the three work fields, X is editedEnergyJoules.
  readonly residualJoules: number;
}
export interface Snapshot {
  readonly contractVersion: 1;
  readonly engineVersion: string;
  readonly engineBuild: string;
  readonly tick: number;
  readonly simulationTimeSeconds: number;
  readonly bodies: readonly SnapshotBody[];
  readonly projectileReadouts: readonly ProjectileReadout[];
  // Signed work done on bodies by user force interactions since create/reset; absence means zero.
  readonly userInteractionWorkJoules?: number;
  readonly events: readonly SnapshotEvent[];
  readonly diagnostics: readonly Diagnostic[];
  // Missing means unavailable [] means no contact observations this tick
  readonly contacts?: readonly ContactObservation[];
  // Current joined groups
  readonly weldClusters?: readonly WeldClusterObservation[];

  // Joining events from this tick; missing means unavailable
  readonly welds?: readonly WeldObservation[];
  readonly collisionEnergyLosses?: CollisionEnergyLosses;

  // Missing means unavailable; supported runs start/reset at zero
  readonly sinusoidalForceWorkJoules?: number;
  // Signed work done on bodies by electric regions since create/reset; missing means zero.
  readonly fieldWorkJoules?: number;
  // Missing means unavailable
  readonly ropes?: readonly RopeObservation[];
  // Missing means unavailable
  readonly rods?: readonly RodObservation[];
  // Missing means unavailable; supported runs report it from tick 0.
  readonly energy?: EnergyLedger;
}

export interface EditBodyCommand {
  readonly kind: "editBody";
  readonly bodyId: string;
  readonly changes: {
    readonly massKilograms?: number;
    // A moving body's moment of inertia, for a ball that changes shape, mass or size.
    readonly momentOfInertiaKilogramMetersSquared?: number;
    readonly material?: Material;
    readonly pose?: Pose;
    readonly velocity?: Velocity;
    readonly shape?: CircleShape | BoxShape | TrackShape;
    readonly chargeCoulombs?: number;
    // Only for a fixed circle.
    readonly attractingMassKilograms?: number;
    // Only for a ball or box: true gives it a mirror surface, false takes it away.
    readonly mirrored?: boolean;
  };
}

export interface LaunchBodyCommand {
  readonly kind: "launchBody";
  readonly bodyId: string;
  readonly positionMeters: Vector2;
  readonly velocity: Velocity;
}

export interface SetForceInteractionCommand {
  readonly kind: "setForceInteraction";
  readonly interactionId: string;
  readonly bodyId: string;
  readonly localAnchorMeters: Vector2;
  readonly targetPositionMeters: Vector2;
  readonly stiffnessNewtonsPerMeter: number;
  readonly dampingKilogramsPerSecond: number;
  readonly maximumForceNewtons?: number;
}

export interface EndForceInteractionCommand {
  readonly kind: "endForceInteraction";
  readonly interactionId: string;
}

export interface AddEntityCommand {
  readonly kind: "addEntity";
  readonly entity: Body | TargetTrigger;
}

// Ties bodies together from where they stand. A changed joint is removed and added again at the same tick.
export interface AddJointCommand {
  readonly kind: "addJoint";
  readonly joint: Joint;
}

// A body, target or joint. A removed body takes its joints with it.
export interface RemoveEntityCommand {
  readonly kind: "removeEntity";
  readonly entityId: string;
}

export interface EditTargetCommand {
  readonly kind: "editTarget";
  readonly targetId: string;
  readonly changes: {
    readonly pose?: Pose;
    readonly shape?: CircleShape;
  };
}

export interface SetEnvironmentCommand {
  readonly kind: "setEnvironment";
  readonly environment: SceneDefinition["environment"];
}

// Replaces the whole list of regions from the command's tick.
export interface SetRegionsCommand {
  readonly kind: "setRegions";
  readonly regions: readonly FieldRegion[];
}

// Replaces the whole list of scheduled forces from the command's tick. Their times stay on the run's clock.
export interface SetDrivesCommand {
  readonly kind: "setDrives";
  readonly drives: readonly SinusoidalForceDefinition[];
}

// Replaces the whole list of optical elements from the command's tick.
export interface SetOpticsCommand {
  readonly kind: "setOptics";
  readonly optics: readonly OpticalElement[];
}

// Replaces the whole list of texts from the command's tick.
export interface SetTextsCommand {
  readonly kind: "setTexts";
  readonly texts: readonly SceneText[];
}

export type CommandPayload =
  | EditBodyCommand
  | LaunchBodyCommand
  | SetForceInteractionCommand
  | EndForceInteractionCommand
  | AddEntityCommand
  | AddJointCommand
  | RemoveEntityCommand
  | EditTargetCommand
  | SetEnvironmentCommand
  | SetRegionsCommand
  | SetDrivesCommand
  | SetOpticsCommand
  | SetTextsCommand;

export interface Command {
  readonly commandVersion: 1;
  readonly id: string;
  readonly targetTick: number;
  readonly payload: CommandPayload;
}

// The restart and replay records.
export type RestartValue = number | string | boolean | null | readonly RestartValue[] | { readonly [key: string]: RestartValue };

// A command accepted but not yet applied, with the sequence the engine gave it at acceptance.
export interface PendingCommand {
  readonly sequence: number;
  readonly command: Command;
}

// Everything the next tick reads, as plain JSON: the checkpoint round-trips through JSON text and restores an identical run.
// The engine build must match exactly; a different build restarts from a Replay instead.
export interface RestartState {
  readonly checkpointVersion: 1;
  readonly engineBuild: string;
  readonly tick: number;
  // What Reset returns to.
  readonly startScene: SceneDefinition;
  readonly nextSequence: number;
  // Every command ID accepted since the start, sorted.
  readonly usedCommandIds: readonly string[];
  // Ordered by target tick, then sequence.
  readonly pendingCommands: readonly PendingCommand[];
  // Engine-owned hidden state: bodies with flight records, targets and memberships, environment, pulls, saved contact
  // pushes, weld groups, scheduled-force and joint run state, all totals and the starting energy, and the current
  // events, contacts and welds. Maps and sets are lists in a fixed order; every number is finite.
  readonly world: { readonly [key: string]: RestartValue };
}

// A command as it was accepted: enqueued while the run stood at acceptedAtTick, for its own target tick.
export interface ReplayCommand {
  readonly acceptedAtTick: number;
  readonly command: Command;
}

// One run from tick 0 (no Reset inside): creating the engine from startScene, enqueuing each command at its
// acceptedAtTick in order and advancing to lastTick gives the same run.
export interface Replay {
  readonly replayVersion: 1;
  readonly engineBuild: string;
  readonly startScene: SceneDefinition;
  readonly commands: readonly ReplayCommand[];
  readonly lastTick: number;
}


// The saved world view a challenge opens with. Same shape as the lab camera view.
export interface ChallengeView {
  readonly centerWorldMeters: Vector2;
  readonly widthMeters: number;
  readonly heightMeters: number;
  readonly pixelsPerMeter: number;
}

// The lab's display switches; the list itself lives with the stored-record shapes.
export type OverlayKey = (typeof import("./data-shape.js").OVERLAY_KEYS)[number];
export type OverlaySwitches = { readonly [K in OverlayKey]: boolean };

// The switches a saved question or challenge sets when opened; the rest keep the viewer's choice.
export type ChallengeOverlays = Partial<OverlaySwitches>;

// The only values a challenge can open for editing or hold fixed. Angles are degrees; speed m/s; mass kg; gravity m/s²; drag kg/s.
export type ChallengeProperty = "launchSpeed" | "launchAngle" | "mass" | "gravity" | "linearDrag";

// A value the learner may change, inside a closed range.
export interface EditableProperty {
  readonly property: ChallengeProperty;
  // The body that owns the value, or null for an environment value such as drag.
  readonly bodyId: string | null;
  readonly label: string;
  readonly unit: string;
  readonly minimum: number;
  readonly maximum: number;
  readonly step: number;
}

// A value held fixed. The player compares it with the scene, and shows the reason to the learner.
export interface LockedProperty {
  readonly property: ChallengeProperty;
  readonly bodyId: string | null;
  readonly label: string;
  readonly unit: string;
  readonly value: number;
  readonly reason: string;
}

// What the player reads from a finished run. Each is an authoritative tick or event value, never a drawn pixel.
export type MeasurementQuantity =
  | "contactDistance"
  | "contactTime"
  | "apexHeight"
  | "dragFreeContactDistance"
  | "dragFreeContactTime";

export interface ChallengeMeasurement {
  readonly id: string;
  readonly label: string;
  readonly unit: string;
  readonly decimals: number;
  readonly quantity: MeasurementQuantity;
  // Only a first contact with one of these surfaces counts; any other first contact leaves the value absent. Null accepts any.
  readonly onSurfaces: readonly string[] | null;
}

// A measurement must lie inside [minimum, maximum]. Uncertainty is in the measurement's unit.
export interface IntervalCriterion {
  readonly id: string;
  readonly measurement: string;
  readonly label: string;
  readonly minimum: number;
  readonly maximum: number;
  readonly uncertainty: number;
}

// One of the scene's target objects used as a challenge zone. It shows red until reached and green once reached.
export interface ChallengeZone {
  // A target trigger of the scene.
  readonly targetId: string;
  readonly label: string;
  // Null: reached when the engine reports the projectile entering the target. Otherwise reached only when this criterion passes.
  readonly criterionId: string | null;
}

export interface ChallengeObjective {
  readonly summary: string;
  // Every criterion must hold. OR is not supported until a card needs it.
  readonly criteria: readonly IntervalCriterion[];
  readonly zones: readonly ChallengeZone[];
}

export interface ChallengeExplanation {
  readonly title: string;
  readonly message: string;
}

// Why an attempt cannot be judged at all. These are never a miss.
export type InvalidReason = "engineFailure" | "nonFiniteValue" | "incompleteRun" | "forbiddenEdit";

// One test inside a miss rule. A rule matches when all of its tests hold.
export type MissCondition =
  | { readonly kind: "criterion"; readonly criterionId: string; readonly side: "below" | "above" | "absent" }
  | { readonly kind: "measurement"; readonly measurementId: string; readonly side: "below" | "above"; readonly threshold: number }
  | { readonly kind: "firstContact"; readonly surfaceId: string };

export interface MissRule extends ChallengeExplanation {
  readonly id: string;
  readonly when: readonly MissCondition[];
}

export interface ChallengeExplanations {
  readonly success: ChallengeExplanation;
  readonly borderline: ChallengeExplanation;
  readonly invalid: Readonly<Record<InvalidReason, ChallengeExplanation>>;
  // Tried in order; the first matching rule explains the miss.
  readonly misses: readonly MissRule[];
  readonly fallbackMiss: ChallengeExplanation;
}

// A hint may also switch on one drawn aid, always computed from the learner's current launch values.
export type ChallengeReveal = "apexMarker" | "predictedCrossing";

export interface ChallengeHint {
  readonly text: string;
  readonly reveal: ChallengeReveal | null;
}

export interface ChallengeReset {
  // Keep the learner's last edited values, or return to the authored start.
  readonly editableValues: "keepLast" | "restoreStart";
  // Keep the previous attempt's path visible as a ghost, or clear it.
  readonly previousTrail: "ghost" | "clear";
}

// The seven core topics. A challenge names the one it mainly applies, even when its scene uses others too.
export type ChallengeTopic = "projectiles" | "collisions" | "rotationFriction" | "oscillations" | "energyMeasurement" | "fields" | "optics";

// How a finished attempt ended. Only a complete run can be judged.
export type ChallengeRunStatus = "complete" | "incomplete" | "engineFailure" | "forbiddenEdit";

// Everything the evaluator knows about one attempt: no scene, no pixels, no success flag.
export interface ChallengeAttempt {
  readonly runStatus: ChallengeRunStatus;
  // One value per measurement id. Absent means the run never produced it, which is a miss and not an error.
  readonly measurements: Readonly<Record<string, number | undefined>>;
  // The first surface the projectile touched after launching, or null when it touched none.
  readonly firstContact: string | null;
}

export type ChallengeStatus = "success" | "miss" | "borderline" | "invalid";

// A reviewed attempt calculated from formulas, never from the engine, with the verdict the evaluator must give it.
export interface ChallengeSample {
  readonly id: string;
  readonly label: string;
  // How the numbers were calculated, so a reviewer can recompute them.
  readonly source: string;
  readonly expectedStatus: ChallengeStatus;
  // "success", "borderline", an invalid reason, "fallbackMiss" or a miss rule id.
  readonly expectedReasonId: string;
  readonly attempt: ChallengeAttempt;
}

// One challenge. A published id and revision is immutable: a change to any bound or rule is a new revision.
export interface ChallengeDefinition {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly revision: number;
  readonly topic: ChallengeTopic;
  readonly level: "guided" | "independent" | "application";
  readonly title: string;
  readonly briefing: string;
  readonly scene: SceneDefinition;
  // The dynamic body that is launched and measured.
  readonly projectileId: string;
  readonly view: ChallengeView;
  readonly overlays: ChallengeOverlays;
  // A run that has not produced its landing by this time is incomplete, not a miss.
  readonly runLimitSeconds: number;
  // Stop at the first landing, or keep running after it until every zone is settled (entered, or its criterion judged) or the run limit passes.
  readonly attemptEnds: "firstContact" | "allZonesReached";
  readonly editable: readonly EditableProperty[];
  readonly locked: readonly LockedProperty[];
  readonly measurements: readonly ChallengeMeasurement[];
  readonly objective: ChallengeObjective;
  readonly explanations: ChallengeExplanations;
  // Shown one more at a time after each attempt that is not a success.
  readonly hints: readonly ChallengeHint[];
  readonly reset: ChallengeReset;
  // Draw the drag-free path of the current launch beside the real one.
  readonly comparison: "none" | "dragFreePath";
  // Curriculum questions that teach what this challenge applies.
  readonly relatedDemonstrationIds: readonly string[];
  // Reviewed formula-derived attempts, shown under "Review sample verdicts" and used to check the evaluator against the rubric.
  readonly samples: readonly ChallengeSample[];
}


// ---------- Demonstrations: the Curriculum's predict-run-compare questions ----------

// A number in a demonstration's frame: fixed, or taken from one chosen setting as offset + scale × value.
export type DemonstrationNumber = number | { readonly parameter: string; readonly scale: number; readonly offset: number };

// Writes offset + scale × one setting's chosen value into the scene at a dot path, such as "bodies.1.massKilograms".
export interface DemonstrationNumberBinding {
  readonly setting: string;
  readonly path: string;
  readonly scale: number;
  readonly offset: number;
}

// Writes speed × (cos θ, sin θ) at a velocity path. θ in degrees is angleOffset + angleScale × the angle setting (defaults 0 and 1).
export interface DemonstrationVelocityBinding {
  readonly path: string;
  readonly speedSetting: string;
  readonly angleSetting: string;
  readonly angleScale?: number;
  readonly angleOffset?: number;
}

export type DemonstrationBinding = DemonstrationNumberBinding | DemonstrationVelocityBinding;

// The ideal flight a frame is sized around, from the origin down to height zero.
// level: R = v²·sin(2θ)/g and peak = (v·sinθ)²/(2g). fall: launched horizontally from heightMeters, R = v·√(2h/g) and peak = h.
export type DemonstrationFlight =
  | { readonly kind: "level"; readonly speedMetersPerSecond: DemonstrationNumber; readonly angleDegrees: DemonstrationNumber; readonly gravityMetersPerSecondSquared: DemonstrationNumber }
  | { readonly kind: "fall"; readonly speedMetersPerSecond: DemonstrationNumber; readonly heightMeters: DemonstrationNumber; readonly gravityMetersPerSecondSquared: DemonstrationNumber }
  | { readonly kind: "fixed"; readonly widthMeters: number; readonly heightMeters: number };

// The view that shows a whole flight: from x = −left to range + right and from y = −bottom to peak + top.
export interface DemonstrationFrame {
  readonly flight: DemonstrationFlight;
  readonly marginsMeters: { readonly left: number; readonly right: number; readonly bottom: number; readonly top: number };
  readonly pixelsPerMeter: number;
  // How long the preview runs; missing means until every ball lands (12 s at most).
  readonly runSeconds?: number;
  // The simulated time that passes in one second of watching; missing means 1 s.
  readonly timescaleSeconds?: number;
  // Setups drawn over each other in one picture (missing), or in two panels side by side.
  readonly layout?: "overlay" | "sideBySide";
}

export interface DemonstrationOption {
  readonly value: string;
  readonly label: string;
}

export interface DemonstrationControl {
  readonly key: string;
  readonly label: string;
  readonly options: readonly DemonstrationOption[];
}

// One stored Curriculum question: two setups that differ in the primary setting, and shared settings for both. Plain data only.
export interface SavedDemonstration {
  readonly schemaVersion: 1;
  readonly id: string;
  // A published id and revision is immutable; a change is a new revision.
  readonly revision: number;
  readonly topic: ChallengeTopic;
  // Position in its topic's question list, from 1.
  readonly order: number;
  readonly title: string;
  readonly question: string;
  readonly summary: string;
  readonly prediction: {
    readonly prompt: string;
    readonly choices: readonly string[];
    readonly answerIndex: number;
    readonly reason: string;
  };
  readonly scenarioReference: string;
  readonly primary: DemonstrationControl;
  readonly reference: string;
  readonly comparison: string;
  readonly shared: readonly DemonstrationControl[];
  readonly sharedDefaults: Readonly<Record<string, string>>;
  readonly overlays: ChallengeOverlays;
  // The starting scene; each {key} in its id is replaced by that setting's chosen value.
  readonly scene: SceneDefinition;
  // Where the chosen settings are written into a copy of the scene.
  readonly bindings: readonly DemonstrationBinding[];
  // How the view around one setup's flight is sized.
  readonly framing: DemonstrationFrame;
}

export { buildDemonstrationScene, demonstrationFrame, frameAround } from "./demonstration-builder.js";
export { findDemonstrationProblems } from "./demonstration-checks.js";
export { OVERLAY_KEYS } from "./data-shape.js";
export { findChallengeDefinitionProblems } from "./challenge-checks.js";
export { CHALLENGE_MESSAGE_TOKEN, evaluateAttempt, judgeCriterion, type ChallengeResult, type CriterionResult, type CriterionStatus } from "./challenge-evaluator.js";
