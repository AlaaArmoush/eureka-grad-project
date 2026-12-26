// The scene the lab opens on: one chain reaction, from the launched starter ball to the tower that a catapult knocks down
// about 14 seconds later. Everything in it causes the next step or holds something that does. The path runs to the right
// along the top, back along the middle with the buggy, and to the right again along the ground, from the gate through the
// fields to the catapult and the tower. The scene is listed in that order.
import type { DynamicBoxBody, DynamicCircleBody, Joint, Material, SceneDefinition, StaticBoxBody, StaticTrackBody } from "@eureka/contracts";
import { buildTrack } from "./tracks.js";

// Colour says what a thing is for.
const FIXED = "#7fb89b";
const TRACK = "#5b8ab5";
const CARRIER = "#f2703d";
const KNOCKED = "#f0bf4c";
const HEAVY = "#4c5a53";
const TRIGGER = "#d9503f";

const GRIPPY: Material = { restitution: 0.2, staticFrictionCoefficient: 0.5, kineticFrictionCoefficient: 0.4 };
const SMOOTH: Material = { restitution: 0 };
const STICKY: Material = { restitution: 0, sticky: true };
const ROUGH: Material = { restitution: 0, staticFrictionCoefficient: 0.9, kineticFrictionCoefficient: 0.8 };
const STEADY: Material = { restitution: 0, staticFrictionCoefficient: 0.6, kineticFrictionCoefficient: 0.5 };
const BLOCK: Material = { ...STEADY, restitution: 0.7 };
const SLICK: Material = { restitution: 0.2, staticFrictionCoefficient: 0.05, kineticFrictionCoefficient: 0.02 };
const ELASTIC: Material = { restitution: 0.95 };
const DEAD: Material = { ...GRIPPY, restitution: 0 };

const DEGREES = Math.PI / 180;

const SOLID_SPHERE = 0.4;
const SOLID_DISK = 0.5;

function ball(id: string, x: number, y: number, radiusMeters: number, massKilograms: number, color: string, material: Material = GRIPPY, inertiaFactor = SOLID_SPHERE): DynamicCircleBody {
  return {
    id, kind: "dynamic", shape: { kind: "circle", radiusMeters }, massKilograms, momentOfInertiaKilogramMetersSquared: inertiaFactor * massKilograms * radiusMeters * radiusMeters, material, color,
    pose: { positionMeters: { x, y }, angleRadians: 0 }, velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
  };
}

function box(id: string, x: number, y: number, widthMeters: number, heightMeters: number, massKilograms: number, color: string, material: Material = GRIPPY, angleRadians = 0): DynamicBoxBody {
  return {
    id, kind: "dynamic", shape: { kind: "box", widthMeters, heightMeters }, massKilograms, material, color,
    pose: { positionMeters: { x, y }, angleRadians }, velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 0 },
  };
}

// A fixed box, given by its left end and top so a surface's height is what is written.
function wall(id: string, left: number, top: number, widthMeters: number, heightMeters: number, material: Material, color: string): StaticBoxBody {
  return { id, kind: "static", shape: { kind: "box", widthMeters, heightMeters }, material, color, pose: { positionMeters: { x: left + widthMeters / 2, y: top - heightMeters / 2 }, angleRadians: 0 } };
}

// A fixed box whose surface runs from one point down to another.
function ramp(id: string, x1: number, y1: number, x2: number, y2: number, heightMeters: number, color: string, material: Material = GRIPPY): StaticBoxBody {
  const angleRadians = Math.atan2(y1 - y2, x1 - x2);
  const middle = { x: (x1 + x2) / 2 + heightMeters / 2 * Math.sin(angleRadians), y: (y1 + y2) / 2 - heightMeters / 2 * Math.cos(angleRadians) };
  return { id, kind: "static", shape: { kind: "box", widthMeters: Math.hypot(x1 - x2, y1 - y2), heightMeters }, material, color, pose: { positionMeters: middle, angleRadians } };
}

// A track through these points, each corner between them rounded by its radius.
function track(id: string, points: readonly (readonly [number, number])[], radii: readonly number[], color: string, material: Material = GRIPPY): StaticTrackBody {
  const [start = [0, 0]] = points;
  const built = buildTrack(points.map(([x, y]) => ({ x, y })), radii);
  if (built === undefined) {
    throw new Error(`The track "${id}" has a corner that does not fit.`);
  }
  return { id, kind: "static", shape: built.shape, material, color, pose: { positionMeters: { x: start[0], y: start[1] }, angleRadians: built.angleRadians } };
}

const pin = (id: string, bodyId: string, x: number, y: number): Joint => ({ kind: "pin", id, bodyId, anchorMeters: { x, y } });
const rope = (id: string, bodyAId: string, bodyBId: string, lengthMeters: number): Joint => ({ kind: "rope", id, bodyAId, bodyBId, lengthMeters });
const rod = (id: string, bodyAId: string, bodyBId: string, lengthMeters: number): Joint => ({ kind: "rod", id, bodyAId, bodyBId, lengthMeters });

type Point = readonly [number, number];

// The length of a taut rope from A up over a pulley, clockwise, and down to B.
function overPulley([ax, ay]: Point, [x, y]: Point, radius: number, [bx, by]: Point): number {
  const [toA, toB] = [Math.hypot(ax - x, ay - y), Math.hypot(bx - x, by - y)];
  const turn = Math.atan2(ay - y, ax - x) - Math.acos(radius / toA) - Math.atan2(by - y, bx - x) - Math.acos(radius / toB);
  return Math.sqrt(toA ** 2 - radius ** 2) + Math.sqrt(toB ** 2 - radius ** 2) + radius * (turn + 2 * Math.PI);
}

const row = <T>(count: number, make: (index: number) => T): T[] => Array.from({ length: count }, (_, index) => make(index));

const STARTER: DynamicCircleBody = { ...ball("starter-ball", -0.858, 10.291, 0.4, 2.4, CARRIER, { ...GRIPPY, restitution: 0.93 }), velocity: { linearMetersPerSecond: { x: 2.71, y: 7.507 }, angularRadiansPerSecond: 0 } };

const BOARD_TILT = -7.7 * DEGREES;

// Each domino is 9% taller than the one before.
let dominoX = 4.55;
const DOMINOES = row(5, (index) => {
  const height = 1 * 1.09 ** index;
  const domino = box(`domino-${index + 1}`, dominoX, 11.7 + height / 2, height * 0.2, height, 0.2 * height * height, KNOCKED, { ...GRIPPY, restitution: 0.5 });
  dominoX += height * 0.5;
  return domino;
});

// Two radii and two millimetres apart.
const CRADLE_PITCH = 0.842;
const CRADLE_X = 9.72;
const cradleX = (index: number) => CRADLE_X + CRADLE_PITCH * index;
const CRADLE_BARS = row(5, (index) => wall(`cradle-bar-${index + 1}`, cradleX(index - 0.5), 14.05, CRADLE_PITCH, 0.2, GRIPPY, FIXED));
const CRADLE_BALLS = row(5, (index) => ball(`cradle-ball-${index + 1}`, cradleX(index), 11.42, 0.42, 1.2, KNOCKED, ELASTIC));
const CRADLE_STRINGS = row(5, (index) => rope(`cradle-string-${index + 1}`, `cradle-bar-${index + 1}`, `cradle-ball-${index + 1}`, 2.6));

// The loop's straight start is nearly as steep as the ball falls there, so a faster or slower ball is caught as well.
const LOOP_RADIUS = 1.5;
const LOOP_CENTRE = { x: 20.612, y: 7.95 };
const LOOP = track("loop", [
  [LOOP_CENTRE.x - LOOP_RADIUS * Math.sin(60 * DEGREES) - 1.2 * Math.cos(60 * DEGREES), LOOP_CENTRE.y - LOOP_RADIUS * Math.cos(60 * DEGREES) + 1.2 * Math.sin(60 * DEGREES)],
  [LOOP_CENTRE.x - LOOP_RADIUS * Math.tan(30 * DEGREES), LOOP_CENTRE.y - LOOP_RADIUS],
  [LOOP_CENTRE.x + LOOP_RADIUS, LOOP_CENTRE.y - LOOP_RADIUS],
  [LOOP_CENTRE.x + LOOP_RADIUS, LOOP_CENTRE.y + LOOP_RADIUS * Math.tan(30 * DEGREES)],
  [LOOP_CENTRE.x + LOOP_RADIUS * Math.cos(60 * DEGREES), LOOP_CENTRE.y + LOOP_RADIUS * Math.sin(60 * DEGREES)],
], [LOOP_RADIUS, LOOP_RADIUS, LOOP_RADIUS], TRACK, SMOOTH);

// Glue holds from the first hit, so a glued part starts with a slight turn that presses a corner into its neighbour.
const pressed = (body: DynamicBoxBody, angularRadiansPerSecond = 0.5): DynamicBoxBody => ({ ...body, velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond } });

// The buggy, facing left: metres from its middle and above the track. The sticky chassis and window hold the other parts, a rod
// ties each wheel to the engine as a trailing arm, and a spring above the wheel carries the weight. The bed covers the glue, so
// the ball rides loose in it: a glued ball sets off no target.
const BUGGY = { x: 16.132, y: 7.107 };
const WHEEL = { x: 1.28, radius: 0.58 };
const buggyBox = (id: string, x: number, y: number, widthMeters: number, heightMeters: number, massKilograms: number, color: string, material: Material) => box(`buggy-${id}`, BUGGY.x + x, BUGGY.y + y, widthMeters, heightMeters, massKilograms, color, material);
const BUGGY_PARTS = [
  buggyBox("chassis", 0, 1.62, 3.1, 0.16, 0.6, CARRIER, STICKY),
  pressed(buggyBox("engine", 0, 1.12, 0.9, 0.84, 4, HEAVY, SMOOTH)),
  pressed(buggyBox("front-mount", -WHEEL.x, 1.49, 0.44, 0.1, 1.2, HEAVY, SMOOTH)),
  pressed(buggyBox("back-mount", WHEEL.x, 1.49, 0.44, 0.1, 1.2, HEAVY, SMOOTH)),
  pressed(buggyBox("bumper", -1.65, 1.65, 0.2, 0.42, 0.3, HEAVY, SMOOTH), 1),
  pressed(buggyBox("tailgate", 1.63, 1.89, 0.16, 0.7, 0.5, CARRIER, SMOOTH), -1),
  pressed(buggyBox("body", -0.8, 1.88, 1.5, 0.36, 0.3, CARRIER, SMOOTH)),
  pressed(buggyBox("bed", 0.74, 1.73, 1.54, 0.06, 0.1, HEAVY, SMOOTH)),
  pressed(buggyBox("window", -0.5, 2.2, 0.7, 0.28, 0.1, TRACK, STICKY)),
  pressed(buggyBox("roof", -0.47, 2.39, 0.94, 0.1, 0.1, CARRIER, DEAD)),
];
const BUGGY_WHEELS = [["front", -1] as const, ["back", 1] as const].map(([end, side]) => ball(`buggy-${end}-wheel`, BUGGY.x + side * WHEEL.x, BUGGY.y + WHEEL.radius, WHEEL.radius, 1.2, HEAVY, DEAD, SOLID_DISK));
const BUGGY_JOINTS = ["front", "back"].flatMap((end): Joint[] => [
  rod(`buggy-${end}-arm`, `buggy-${end}-wheel`, "buggy-engine", Math.hypot(WHEEL.x, 1.12 - WHEEL.radius)),
  { kind: "spring", id: `buggy-${end}-spring`, bodyAId: `buggy-${end}-wheel`, bodyBId: `buggy-${end}-mount`, restLengthMeters: 0.935, stiffnessNewtonsPerMeter: 1700, dampingNewtonSecondsPerMeter: 31 },
]);

// The catapult lies level, its heavy end ready to drop, because a prop stands between its tip and a fixed bracket.
const PIVOT = { x: 14.2, y: 1.56 };

// Storeys of two pillars and a slab.
const TOWER = { x: 23.97, storeys: 7, pillar: 0.86, slab: 0.22 };
const TOWER_BLOCKS = row(TOWER.storeys, (storey) => {
  const floor = storey * (TOWER.pillar + TOWER.slab);
  return [
    ...row(2, (index) => box(`tower-pillar-${storey * 2 + index + 1}`, TOWER.x + (index - 0.5) * 1.5, floor + TOWER.pillar / 2, 0.45, TOWER.pillar, 0.35, KNOCKED, BLOCK)),
    box(`tower-slab-${storey + 1}`, TOWER.x, floor + TOWER.pillar + TOWER.slab / 2, 2.3, TOWER.slab, 0.45, storey % 2 === 0 ? CARRIER : TRACK, BLOCK),
  ];
}).flat();

export const SHOWCASE_SCENE = {
  schemaVersion: 1,
  id: "showcase",
  revision: 1,
  seed: 0,
  numericalProfile: { fixedTimeStepSeconds: 1 / 60, substeps: 4, scales: { lengthMeters: 1, massKilograms: 1, timeSeconds: 1 } },
  environment: { gravityMetersPerSecondSquared: { x: 0, y: -9.81 }, linearDragKilogramsPerSecond: 0 },
  bodies: [
    // The starter ball flies off the left wall, and the springboard throws it on to the dominoes.
    STARTER,
    wall("left-wall", -1.208, 9.891, 0.7, 9.891, GRIPPY, FIXED),
    box("springboard", 0.92 + 0.88 * Math.cos(BOARD_TILT), 11.95 + 0.88 * Math.sin(BOARD_TILT), 1.88, 0.12, 0.5421, TRIGGER, { ...GRIPPY, restitution: 0.93 }, BOARD_TILT),
    wall("springboard-foot", 1.6, 11.05, 0.4, 0.2, GRIPPY, FIXED),
    wall("springboard-arm", 2.0, 11.05, 1.67, 0.2, GRIPPY, FIXED),
    wall("springboard-post", 3.55, 11.45, 0.12, 0.4, GRIPPY, FIXED),
    wall("shelf-lip", 3.55, 11.834, 0.12, 0.384, SMOOTH, FIXED),
    wall("landing-pad", 3.67, 11.7, 0.45, 0.25, ROUGH, FIXED),
    wall("domino-shelf", 4.12, 11.7, 3.23, 0.25, ROUGH, FIXED),
    ...DOMINOES,

    // The last domino knocks a ball into the cradle, whose far ball knocks the parcel into the lift.
    ball("rolling-ball", 7.43, 12.12, 0.42, 1.2, CARRIER, { ...GRIPPY, restitution: 0.95 }),
    track("slope", [[7.35, 11.7], [7.58, 11.7], [8.15, 11.1], [8.57, 11.1]], [0.3, 0.4], TRACK, DEAD),
    wall("cradle-step", 8.57, 11, 0.8, 0.25, GRIPPY, FIXED),
    wall("sticky-stopper", 9.13, 11.08, 0.1, 0.08, STICKY, TRIGGER),
    ...CRADLE_BARS,
    ...CRADLE_BALLS,
    wall("parcel-shelf", 13.562, 11, 0.58, 0.2, SLICK, FIXED),
    box("parcel", 14.112, 11.45, 1, 0.9, 3.25, KNOCKED, { ...GRIPPY, restitution: 0.9 }),

    // The parcel weighs the lift down, and the rising counterweight tips the ball off its plank into the loop.
    box("lift", 14.862, 10.62, 1.35, 0.5, 0.55, KNOCKED, STEADY),
    wall("lift-guide", 14.052, 10.8, 0.12, 1.07, SMOOTH, FIXED),
    wall("lift-mast", 15.552, 12.88, 0.12, 3.15, SMOOTH, FIXED),
    wall("lift-floor", 14.052, 9.73, 1.62, 0.12, ROUGH, FIXED),
    ball("lift-pulley", 15.462, 13.5, 0.6, 0.42, HEAVY, SMOOTH, SOLID_DISK),
    box("counterweight", 16.062, 11.2, 0.6, 1, 0.65, HEAVY, STEADY),
    wall("beam", 15.712, 10.65, 2.05, 0.15, ROUGH, FIXED),
    box("tipping-plank", 16.887, 11.82, 2.05, 0.14, 0.33, KNOCKED, GRIPPY),
    wall("plank-rest", 17.012, 11.75, 0.2, 1.1, SMOOTH, FIXED),
    ball("loop-ball", 17.772, 12.31, 0.42, 14, CARRIER, { restitution: 0.5, staticFrictionCoefficient: 0.1, kineticFrictionCoefficient: 0.1 }),
    LOOP,

    // The loop turns the ball round into the bed of the buggy, which rolls down the hill and jumps the gap.
    ...BUGGY_PARTS,
    ...BUGGY_WHEELS,
    track("hills", [[8.682, 5.39], [9.732, 5.15], [11.382, 5.15], [14.432, 7.15], [16.132, 6.95], [17.832, 7.15]], [3, 3.5, 0.8, 10], TRACK, DEAD),
    track("landing", [[2.95, 4.7], [3.8, 4.7], [5.73, 4.92], [6.33, 4.75]], [3, 1.5], TRACK, DEAD),

    // The buggy knocks the crate off its ledge and is caught by the sticky post, and the falling crate pulls the gate up.
    wall("ledge", 2.33, 4.7, 0.62, 0.2, GRIPPY, FIXED),
    box("crate", 2.48, 5.25, 1.1, 1.1, 26, KNOCKED, { restitution: 0.4, staticFrictionCoefficient: 0.02, kineticFrictionCoefficient: 0.01 }),
    ball("gate-pulley", 2.17, 8.08, 0.43, 1, HEAVY, SMOOTH, SOLID_DISK),
    wall("catch-post", 2.72, 9.7, 0.15, 2.85, SMOOTH, FIXED),
    wall("sticky-catch", 2.72, 6.85, 0.15, 0.8, STICKY, TRIGGER),
    wall("crate-landing", -0.508, 2.65, 2.868, 0.15, ROUGH, FIXED),
    box("gate", 2.6, 1.4, 0.4, 2, 6.1, HEAVY, STEADY),
    wall("gate-post-1", 2.22, 4.5, 0.14, 2.15, SMOOTH, FIXED),
    wall("gate-post-2", 2.84, 4.5, 0.14, 3, SMOOTH, FIXED),

    // The open gate lets go of the charged ball. The plates fire it into the magnetic region, which turns it up to the prop.
    wall("launch-floor", -0.508, 0.4, 4.308, 0.4, STEADY, FIXED),
    { ...ball("charged-ball", 2.01, 0.78, 0.38, 2, CARRIER, { restitution: 0.3 }), chargeCoulombs: 110e-3 },

    // Without its prop the catapult drops its weight and throws the boulder into the tower.
    wall("prop-bracket", 10.45, 4.61, 0.45, 1.15, STEADY, FIXED),
    box("prop", 10.87, 2.71, 0.12, 1.499, 0.2, TRIGGER, { restitution: 0, staticFrictionCoefficient: 0.02, kineticFrictionCoefficient: 0.02 }),
    box("catapult-arm", PIVOT.x - 1.42, PIVOT.y, 3.76, 0.18, 0.8, KNOCKED, ROUGH),
    pressed(box("catapult-clamp", PIVOT.x + 0.56, PIVOT.y + 0.23, 0.2, 0.64, 0.3, HEAVY, STICKY), -1),
    pressed(box("catapult-weight", PIVOT.x + 1.07, PIVOT.y, 0.82, 0.82, 280, HEAVY, ROUGH), 0.15),
    pressed(box("catapult-plate", PIVOT.x - 3.05, PIVOT.y - 0.15, 0.9, 0.12, 0.1, TRIGGER, STICKY)),
    pressed(box("catapult-lip", PIVOT.x - 3.4, PIVOT.y + 0.155, 0.2, 0.49, 0.1, KNOCKED, STEADY)),
    ball("boulder", PIVOT.x - 2.8, PIVOT.y + 0.54, 0.45, 5.5, HEAVY, { ...GRIPPY, restitution: 0.3 }),
    ramp("catapult-leg", PIVOT.x - 0.08, PIVOT.y - 0.35, PIVOT.x - 1.4, 0, 0.18, FIXED),
    ...TOWER_BLOCKS,
    ball("tower-crown", TOWER.x, TOWER.storeys * (TOWER.pillar + TOWER.slab) + 0.4, 0.4, 0.2, TRIGGER, GRIPPY),
    // Keeps the falling blocks in the picture.
    wall("end-wall", 27.07, 1.2, 0.3, 1.2, GRIPPY, FIXED),
    {
      id: "default-ground",
      kind: "static",
      // As wide as the Curriculum questions' ground, so the lab treats it as the ground plane and every landing stays on it.
      shape: { kind: "box", widthMeters: 1200, heightMeters: 0.5 },
      material: { restitution: 0.8, staticFrictionCoefficient: 0.5, kineticFrictionCoefficient: 0.4 },
      pose: { positionMeters: { x: 0, y: -0.25 }, angleRadians: 0 },
    },
  ],
  joints: [
    pin("springboard-pin", "springboard", 0.92, 11.95),
    { kind: "spring", id: "springboard-spring", bodyAId: "springboard", bodyBId: "springboard-foot", restLengthMeters: 0.8838, stiffnessNewtonsPerMeter: 3035, dampingNewtonSecondsPerMeter: 0.42 },
    ...CRADLE_STRINGS,
    pin("lift-pulley-pin", "lift-pulley", 15.462, 13.5),
    { kind: "rope", id: "lift-rope", bodyAId: "lift", bodyBId: "counterweight", lengthMeters: overPulley([14.862, 10.62], [15.462, 13.5], 0.6, [16.062, 11.2]), pulley: { bodyId: "lift-pulley", wrap: "clockwise" } },
    pin("tipping-plank-pin", "tipping-plank", 17.812, 11.82),
    ...BUGGY_JOINTS,
    pin("gate-pulley-pin", "gate-pulley", 2.17, 8.08),
    { kind: "rope", id: "gate-rope", bodyAId: "crate", bodyBId: "gate", lengthMeters: overPulley([2.48, 5.25], [2.17, 8.08], 0.43, [2.6, 1.4]), pulley: { bodyId: "gate-pulley", wrap: "clockwise" } },
    pin("catapult-pin", "catapult-arm", PIVOT.x, PIVOT.y),
  ],
  regions: [
    { id: "electric-region", centerMeters: { x: 2.6, y: 1.4 }, widthMeters: 2.4, heightMeters: 1.9, electricFieldNewtonsPerCoulomb: { x: 304, y: 0 } },
    { id: "magnetic-region", centerMeters: { x: 6.005, y: 2.22 }, widthMeters: 4.01, heightMeters: 4.1, magneticFieldTeslas: -119.5 },
  ],
  triggers: [
    // The buggy brings its ball here.
    { id: "delivery-target", kind: "target", shape: { kind: "circle", radiusMeters: 0.7 }, pose: { positionMeters: { x: 5.35, y: 7.6 }, angleRadians: 0 } },
  ],
} as const satisfies SceneDefinition;
