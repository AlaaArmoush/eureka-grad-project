// The scene the lab opens on: one chain reaction, from the launched starter ball to the word "eureka!" with a rainbow under it about
// 17 seconds later. Everything in it causes the next step or holds something that does. The path runs to the right along the top,
// back along the middle with the buggy, and to the right again along the ground, through the fields to the catapult and the tower.
// The buggy's jump switches on a laser whose light the tower holds back. The fall of the tower lets the light through to the
// prism and the "!" drop beside the word. The scene is listed in that order.
import type { DynamicBoxBody, DynamicCircleBody, Joint, Material, OpticalElement, SceneDefinition, StaticBoxBody, StaticTrackBody } from "@eureka/contracts";
import { buildTrack } from "./tracks.js";

// Colour says what a thing is for.
const FIXED = "#1fa79a";
const TRACK = "#4777b8";
const CARRIER = "#f36b3f";
const KNOCKED = "#e0a21a";
const HEAVY = "#4b5563";
const MINT = "#9ce9c9";
const MINT_SHADE = "#7fd0b4";
const DIM = "#1c565e";
const YELLOW = "#f7c548";
const TRIGGER = "#e94b67";

const GRIPPY: Material = { restitution: 0.2, staticFrictionCoefficient: 0.5, kineticFrictionCoefficient: 0.4 };
const SMOOTH: Material = { restitution: 0 };
const STICKY: Material = { restitution: 0, sticky: true };
const ROUGH: Material = { restitution: 0, staticFrictionCoefficient: 0.9, kineticFrictionCoefficient: 0.8 };
const STEADY: Material = { restitution: 0, staticFrictionCoefficient: 0.6, kineticFrictionCoefficient: 0.5 };
const BLOCK: Material = { restitution: 0.7, staticFrictionCoefficient: 0.3, kineticFrictionCoefficient: 0.24 };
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

const STARTER: DynamicCircleBody = { ...ball("starter-ball", 0.743, 15.691, 0.4, 2.4, CARRIER, { ...GRIPPY, restitution: 0.93 }), velocity: { linearMetersPerSecond: { x: 2.72, y: 7.507 }, angularRadiansPerSecond: 0 } };

const BOARD_TILT = -7.7 * DEGREES;

// Each domino is a little taller than the one before.
let dominoX = 6.151;
const DOMINOES = row(5, (index) => {
  const height = 1 * 0.92 ** index;
  const domino = box(`domino-${index + 1}`, dominoX, 17.1 + height / 2, height * 0.2, height, 0.2 * height * height, KNOCKED, { ...GRIPPY, restitution: 0.5 });
  dominoX += height * 0.50143;
  return domino;
});

// Glue holds from the first hit, so a glued part starts with a slight turn that presses a corner into its neighbour.
const pressed = (body: DynamicBoxBody, angularRadiansPerSecond = 0.5): DynamicBoxBody => ({ ...body, velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond } });

// The windmill: four sails glued to a sticky hub. The slight turns that press them on cancel out, so it stands still until the ball comes.
const WINDMILL = { x: 10.36, y: 16.85, hub: 0.26, sail: 1.04 };
const SAILS = row(4, (index) => {
  const angle = (index + 0.08) * Math.PI / 2;
  const [reach, aside] = [WINDMILL.hub + WINDMILL.sail / 2, index % 2 === 0 ? 0.08 : -0.08];
  return pressed(box(`windmill-sail-${index + 1}`, WINDMILL.x + reach * Math.cos(angle) - aside * Math.sin(angle), WINDMILL.y + reach * Math.sin(angle) + aside * Math.cos(angle), WINDMILL.sail, 0.16, 0.2, index % 2 === 0 ? CARRIER : TRACK, { ...SMOOTH, restitution: 0.6 }, angle), index % 2 === 0 ? -2 : 2);
});

// Two radii and two millimetres apart.
const CRADLE_PITCH = 0.842;
const CRADLE_X = 12.72;
const cradleX = (index: number) => CRADLE_X + CRADLE_PITCH * index;
const CRADLE_BARS = row(5, (index) => wall(`cradle-bar-${index + 1}`, cradleX(index - 0.5), 18.45, CRADLE_PITCH, 0.2, GRIPPY, FIXED));
const CRADLE_BALLS = row(5, (index) => ball(`cradle-ball-${index + 1}`, cradleX(index), 15.82, 0.42, 1.2, KNOCKED, ELASTIC));
const CRADLE_STRINGS = row(5, (index) => rope(`cradle-string-${index + 1}`, `cradle-bar-${index + 1}`, `cradle-ball-${index + 1}`, 2.6));

// The loop's straight start is nearly as steep as the ball falls there, so a faster or slower ball is caught as well.
const LOOP_RADIUS = 1.5;
const LOOP_CENTRE = { x: 23.612, y: 12.35 };
const LOOP = track("loop", [
  [LOOP_CENTRE.x - LOOP_RADIUS * Math.sin(60 * DEGREES) - 1.2 * Math.cos(60 * DEGREES), LOOP_CENTRE.y - LOOP_RADIUS * Math.cos(60 * DEGREES) + 1.2 * Math.sin(60 * DEGREES)],
  [LOOP_CENTRE.x - LOOP_RADIUS * Math.tan(30 * DEGREES), LOOP_CENTRE.y - LOOP_RADIUS],
  [LOOP_CENTRE.x + LOOP_RADIUS, LOOP_CENTRE.y - LOOP_RADIUS],
  [LOOP_CENTRE.x + LOOP_RADIUS, LOOP_CENTRE.y + LOOP_RADIUS * Math.tan(30 * DEGREES)],
  [LOOP_CENTRE.x + LOOP_RADIUS * Math.cos(60 * DEGREES), LOOP_CENTRE.y + LOOP_RADIUS * Math.sin(60 * DEGREES)],
], [LOOP_RADIUS, LOOP_RADIUS, LOOP_RADIUS], TRACK, SMOOTH);

// The buggy, facing left: metres from its middle and above the track. The sticky chassis and window hold the other parts, a rod
// ties each wheel to the engine as a trailing arm, and a spring above the wheel carries the weight. The sticky bed keeps the ball
// on board through the jump.
const BUGGY = { x: 19.132, y: 11.457 };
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
  pressed(buggyBox("bed", 0.74, 1.73, 1.54, 0.06, 0.1, TRIGGER, STICKY)),
  pressed(buggyBox("window", -0.5, 2.2, 0.7, 0.28, 0.1, TRACK, STICKY)),
  pressed(buggyBox("roof", -0.47, 2.39, 0.94, 0.1, 0.1, CARRIER, DEAD)),
];
const BUGGY_WHEELS = [["front", -1] as const, ["back", 1] as const].map(([end, side]) => ball(`buggy-${end}-wheel`, BUGGY.x + side * WHEEL.x, BUGGY.y + WHEEL.radius, WHEEL.radius, 1.2, HEAVY, DEAD, SOLID_DISK));
const BUGGY_JOINTS = ["front", "back"].flatMap((end): Joint[] => [
  rod(`buggy-${end}-arm`, `buggy-${end}-wheel`, "buggy-engine", Math.hypot(WHEEL.x, 1.12 - WHEEL.radius)),
  { kind: "spring", id: `buggy-${end}-spring`, bodyAId: `buggy-${end}-wheel`, bodyBId: `buggy-${end}-mount`, restLengthMeters: 0.935, stiffnessNewtonsPerMeter: 1700, dampingNewtonSecondsPerMeter: 31 },
]);

// The laser waits for the buggy to hit the target. Its beam then ends on the tower, and only once that has fallen do two mirrors on
// the end wall send it up and down into the prism, which lays the rainbow under the word.
const BEAM_Y = 5.25;
const LIGHTS: OpticalElement[] = [
  { kind: "light", id: "laser", centerMeters: { x: 15.55, y: BEAM_Y }, angleRadians: 0, rayCount: 1, beamWidthMeters: 0, spreadRadians: 0, wavelengthMeters: "white", sizeMeters: 1.4, turnsOnAt: "laser-target" },
  { kind: "mirror", id: "low-mirror", centerMeters: { x: 32.85, y: BEAM_Y }, angleRadians: 135 * DEGREES, lengthMeters: 0.7 },
  { kind: "mirror", id: "high-mirror", centerMeters: { x: 32.85, y: 9.243 }, angleRadians: 255.82 * DEGREES, lengthMeters: 0.7 },
  { kind: "glass", id: "prism", centerMeters: { x: 31.142, y: 7.488 }, angleRadians: 212.04 * DEGREES, shape: { kind: "prism", sideMeters: 2.8, apexRadians: 60 * DEGREES }, refractiveIndex: 1.72, dispersionMetersSquared: 1.15e-14 },
];

// The bridge lies with one end on the tower. When that falls, it swings down on a small hub and hangs as the stick of the "!", with
// the ball under it as the dot. Its parts, from the hub outwards, are held together by glue between them.
const BRIDGE = { hubX: 25.2, y: 9.83, hub: 0.1, thick: 0.52, cap: 0.42, foot: 0.94, neck: 0.2, dot: 0.26 };
let bridgeEnd = BRIDGE.hub;
const BRIDGE_PARTS = ([["cap", BRIDGE.cap, MINT_SHADE], ["glue-1", 0.04, DIM], ["foot", BRIDGE.foot, MINT], ["neck", BRIDGE.neck, DIM]] as const).map(([id, length, color], index): DynamicBoxBody => {
  const isGlue = index % 2 === 1;
  bridgeEnd += length;
  return pressed(box(`bridge-${id}`, BRIDGE.hubX + bridgeEnd - length / 2, BRIDGE.y, length, id === "neck" ? 0.08 : isGlue ? BRIDGE.thick * 0.6 : BRIDGE.thick, length, color, isGlue ? STICKY : { ...SLICK, restitution: 0 }), [-2, 2, -1, 3][index]);
});

// The catapult lies level, its heavy end ready to drop, because a prop stands between its tip and a fixed bracket.
const PIVOT = { x: 17.2, y: 1.56 };

// Storeys of two pillars and a slab.
const TOWER = { x: 27.65, storeys: 8, pillar: 0.9763, slab: 0.22 };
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
    wall("left-wall", -9.231, 15.291, 0.7, 15.291, GRIPPY, FIXED),
    wall("starter-arm", -8.531, 15.291, 9.624, 0.25, GRIPPY, FIXED),
    box("springboard", 2.521 + 0.88 * Math.cos(BOARD_TILT), 17.35 + 0.88 * Math.sin(BOARD_TILT), 1.88, 0.12, 0.5421, TRIGGER, { ...GRIPPY, restitution: 0.93 }, BOARD_TILT),
    wall("springboard-foot", 3.201, 16.45, 0.4, 0.2, GRIPPY, FIXED),
    wall("springboard-arm", 3.601, 16.45, 1.67, 0.2, GRIPPY, FIXED),
    wall("springboard-post", 5.151, 16.85, 0.12, 0.4, GRIPPY, FIXED),
    wall("shelf-lip", 5.151, 17.13, 0.12, 0.28, SMOOTH, FIXED),
    wall("landing-pad", 5.271, 17.1, 0.45, 0.25, ROUGH, FIXED),
    wall("domino-shelf", 5.721, 17.1, 2.449, 0.25, ROUGH, FIXED),
    ball("windmill-hub", WINDMILL.x, WINDMILL.y, WINDMILL.hub, 0.3, HEAVY, STICKY, SOLID_DISK),
    ...SAILS,
    ...DOMINOES,

    // The last domino pushes a ball off the shelf on to a sail of the windmill. Its weight turns the windmill, whose lower sail throws
    // the next ball into the cradle. The far ball of the cradle knocks the parcel into the lift.
    ball("falling-ball", 8.45, 17.52, 0.42, 3, CARRIER, { ...GRIPPY, restitution: 0.2 }),
    track("run-off", [[8.17, 17.1], [8.505, 17.1], [9, 17]], [0.3], FIXED, DEAD),
    wall("tray-post", 8.05, 16.85, 0.12, 2.57, GRIPPY, FIXED),
    wall("ball-tray", 8.17, 14.4, 1.87, 0.12, STICKY, TRIGGER),
    wall("tray-end", 10.04, 15.4, 0.12, 1.12, GRIPPY, FIXED),
    wall("cradle-step", 10.16, 15.4, 2.07, 0.2, GRIPPY, FIXED),
    ball("windmill-ball", 11.26, 15.82, 0.42, 0.8, KNOCKED, { ...GRIPPY, restitution: 0.95 }),
    wall("sticky-stopper", 12.13, 15.48, 0.1, 0.08, STICKY, TRIGGER),
    ...CRADLE_BARS,
    ...CRADLE_BALLS,
    wall("parcel-shelf", 16.562, 15.4, 0.58, 0.2, SLICK, FIXED),
    box("parcel", 17.112, 15.85, 1, 0.9, 3.25, KNOCKED, { ...GRIPPY, restitution: 0.9 }),

    // The parcel weighs the lift down, and the rising counterweight tips the ball off its plank into the loop.
    box("lift", 17.862, 15.02, 1.35, 0.5, 0.55, KNOCKED, STEADY),
    wall("lift-guide", 17.052, 15.2, 0.12, 1.07, SMOOTH, FIXED),
    wall("lift-mast", 18.552, 17.28, 0.12, 3.15, SMOOTH, FIXED),
    wall("lift-floor", 17.052, 14.13, 1.62, 0.12, ROUGH, FIXED),
    ball("lift-pulley", 18.462, 17.9, 0.6, 0.42, HEAVY, SMOOTH, SOLID_DISK),
    box("counterweight", 19.062, 15.6, 0.6, 1, 0.65, HEAVY, STEADY),
    wall("beam", 18.712, 15.05, 2.05, 0.15, ROUGH, FIXED),
    box("tipping-plank", 19.887, 16.22, 2.05, 0.14, 0.33, KNOCKED, GRIPPY),
    wall("plank-rest", 20.012, 16.15, 0.2, 1.1, SMOOTH, FIXED),
    ball("loop-ball", 20.772, 16.71, 0.42, 5, CARRIER, { restitution: 0.5, staticFrictionCoefficient: 0.1, kineticFrictionCoefficient: 0.1 }),
    LOOP,

    // The loop turns the ball round into the bed of the buggy, which rolls down the hill and jumps the wide gap.
    ...BUGGY_PARTS,
    ...BUGGY_WHEELS,
    track("hills", [[6.351, 6.6], [9.45, 4], [17, 11.55], [19.132, 11.3], [20.832, 11.5]], [4.3, 1.48, 8], TRACK, DEAD),
    track("landing", [[-6.3, 4.7], [-5.65, 4.7], [-1.649, 6]], [3], TRACK, DEAD),

    // The buggy sticks to its stop and knocks the charged ball down the shaft. The plates fire it into the magnetic region, which
    // turns it up to the prop.
    wall("ledge", -7, 4.7, 0.7, 0.2, GRIPPY, FIXED),
    { ...ball("charged-ball", -6.62, 5.08, 0.38, 2, CARRIER, { restitution: 0.3 }), chargeCoulombs: 143.5e-3 },
    wall("stop-arm", -8.531, 6.7, 1.731, 0.3, GRIPPY, FIXED),
    wall("sticky-stop", -6.8, 6.95, 0.15, 0.85, STICKY, TRIGGER),
    wall("launch-floor", -8.531, 0.4, 15.331, 0.4, STEADY, FIXED),

    // The end wall keeps the falling blocks in the picture and holds the mirrors and the prism.
    wall("end-wall", 33.2, 10.4, 0.4, 10.4, GRIPPY, FIXED),
    wall("low-mirror-mount", 33, BEAM_Y + 0.2, 0.2, 0.4, GRIPPY, FIXED),
    wall("high-mirror-mount", 33, 9.443, 0.2, 0.4, GRIPPY, FIXED),
    wall("prism-arm", 31.8, 10.4, 1.4, 0.2, GRIPPY, FIXED),
    wall("prism-hanger", 31.85, 10.2, 0.1, 1.26, GRIPPY, FIXED),

    // Without its prop the catapult drops its weight and throws the boulder into the tower.
    wall("prop-bracket", 13.65, 7.75, 0.25, 4.29, STEADY, FIXED),
    box("prop", 13.87, 2.71, 0.12, 1.499, 12, TRIGGER, { restitution: 0, staticFrictionCoefficient: 0.02, kineticFrictionCoefficient: 0.02 }),
    wall("charge-stand", 12.875, 1.85, 0.2, 1.85, GRIPPY, FIXED),
    wall("charge-catch", 12.4, 1.97, 1.15, 0.12, STICKY, TRIGGER),
    box("catapult-arm", PIVOT.x - 1.42, PIVOT.y, 3.76, 0.18, 0.8, KNOCKED, ROUGH),
    pressed(box("catapult-clamp", PIVOT.x + 0.56, PIVOT.y + 0.23, 0.2, 0.64, 0.3, HEAVY, STICKY), -1),
    pressed(box("catapult-weight", PIVOT.x + 1.07, PIVOT.y, 0.82, 0.82, 180, HEAVY, ROUGH), 0.15),
    pressed(box("catapult-plate", PIVOT.x - 3.05, PIVOT.y - 0.15, 0.9, 0.12, 0.1, TRIGGER, STICKY)),
    pressed(box("catapult-lip", PIVOT.x - 3.4, PIVOT.y + 0.155, 0.2, 0.49, 0.1, KNOCKED, STEADY)),
    ball("boulder", PIVOT.x - 2.8, PIVOT.y + 0.54, 0.45, 6, HEAVY, { ...GRIPPY, restitution: 0.3 }),
    ramp("catapult-leg", PIVOT.x - 0.08, PIVOT.y - 0.35, PIVOT.x - 1.4, 0, 0.18, FIXED),
    ...TOWER_BLOCKS,
    // The bridge hangs from the loop. A slim bar beside it stops it upright.
    wall("bridge-post", BRIDGE.hubX - 0.06, 12.3, 0.12, 2.4, GRIPPY, FIXED),
    wall("bridge-stop-arm", BRIDGE.hubX - 0.36, BRIDGE.y + 0.3, 0.3, 0.06, GRIPPY, DIM),
    wall("bridge-stop-post", BRIDGE.hubX - 0.36, BRIDGE.y + 0.3, 0.06, 1.76, GRIPPY, DIM),
    wall("bridge-stop", BRIDGE.hubX - 0.3, BRIDGE.y - 1.4, 0.09, 0.06, SMOOTH, DIM),
    ball("bridge-hub", BRIDGE.hubX, BRIDGE.y - 0.05, BRIDGE.hub, 0.2, HEAVY, STICKY, SOLID_DISK),
    ...BRIDGE_PARTS,
    // Its slight spin rolls it on to the glue.
    { ...ball("dot", BRIDGE.hubX + bridgeEnd + BRIDGE.dot + 0.03, BRIDGE.y, BRIDGE.dot, 0.05, YELLOW, STEADY), velocity: { linearMetersPerSecond: { x: 0, y: 0 }, angularRadiansPerSecond: 4 } },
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
    pin("springboard-pin", "springboard", 2.521, 17.35),
    { kind: "spring", id: "springboard-spring", bodyAId: "springboard", bodyBId: "springboard-foot", restLengthMeters: 0.8838, stiffnessNewtonsPerMeter: 3035, dampingNewtonSecondsPerMeter: 0.42 },
    pin("windmill-pin", "windmill-hub", WINDMILL.x, WINDMILL.y),
    ...CRADLE_STRINGS,
    pin("bridge-pin", "bridge-hub", BRIDGE.hubX, BRIDGE.y - 0.05),
    pin("lift-pulley-pin", "lift-pulley", 18.462, 17.9),
    { kind: "rope", id: "lift-rope", bodyAId: "lift", bodyBId: "counterweight", lengthMeters: overPulley([17.862, 15.02], [18.462, 17.9], 0.6, [19.062, 15.6]), pulley: { bodyId: "lift-pulley", wrap: "clockwise" } },
    pin("tipping-plank-pin", "tipping-plank", 20.812, 16.22),
    ...BUGGY_JOINTS,
    pin("catapult-pin", "catapult-arm", PIVOT.x, PIVOT.y),
  ],
  regions: [
    { id: "electric-region", centerMeters: { x: -3.2, y: 1.57 }, widthMeters: 8.8, heightMeters: 2.3, electricFieldNewtonsPerCoulomb: { x: 154.1, y: 0 } },
    { id: "magnetic-region", centerMeters: { x: 9.075, y: 2.17 }, widthMeters: 2.99, heightMeters: 4, magneticFieldTeslas: -44.45 },
  ],
  triggers: [
    // Hangs in the gap, where the buggy flies through.
    { id: "laser-target", kind: "target", shape: { kind: "circle", radiusMeters: 0.7 }, pose: { positionMeters: { x: 1.2, y: 9.2 }, angleRadians: 0 } },
  ],
  optics: LIGHTS,
  // Stands left of the "!", with the resting rainbow under it.
  texts: [{ id: "eureka", text: "eureka", positionMeters: { x: 20, y: 8.695 }, heightMeters: 3, angleRadians: 0, color: "#f4ecdc" }],
} as const satisfies SceneDefinition;
