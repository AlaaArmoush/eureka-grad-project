// The small pictures of the panels, in a square 48 each way: the canvas drawings at a fixed size, on the light look.
import type { OpticalElement } from "@eureka/contracts";
import type { ObjectIconKind, OpticIconKind } from "../ObjectIcons.js";
import { colorPigment } from "../materials.js";
import { cssColor } from "../object-style.js";
import { chargedBall, electricRegion, magneticRegion, particle } from "./fields.js";
import { DEGREE, walk, type Point, type Shape } from "./geometry.js";
import { coilStrands, eyePieces, knotPieces, pinPieces, ropeColours, rodPieces, springColours, strand } from "./joints.js";
import { beamPieces, GLASS, lampPieces, laserPieces, opticPieces } from "./optics.js";
import { cratePieces, diskPieces, ironRingPieces, pulleyPieces, spherePieces, targetPieces, toneOfColor, wheelPieces, mirrorBallPieces, mirrorBoxPieces } from "./objects.js";
import { PANEL_INKS, TONES, type Inks, type Tone } from "./palette.js";
import { fill, line, type Piece } from "./pieces.js";
import { groundLook, quayPieces, railPieces, timberPieces, trackLook, wallLook, wallPieces } from "./surfaces.js";
import { planet, satellite } from "./worlds.js";
import { isRocky } from "../field-art.js";

export const ICON_BOX = 48;
// Where the point of the pin's picture is in that square.
export const PIN_POINT = { x: 15, y: 42 };

// Pieces made bigger or smaller, turned clockwise on screen and then moved.
export function movePieces(pieces: readonly Piece[], x: number, y: number, angle = 0, scale = 1): Piece[] {
  const [cosine, sine] = [Math.cos(angle) * scale, Math.sin(angle) * scale];
  const at = ([u, v]: Point): Point => [x + u * cosine - v * sine, y + u * sine + v * cosine];
  return pieces.map((piece): Piece => {
    if (piece.kind === "fill") {
      return { ...piece, shape: piece.shape.map(at), ...(piece.hole === undefined ? {} : { hole: piece.hole.map(at) }) };
    }

    if (piece.kind === "line") {
      return { ...piece, shape: piece.shape.map(at), width: piece.width * scale };
    }

    const [px, py] = at([piece.x, piece.y]);
    return piece.kind === "dot" ? { ...piece, x: px, y: py, radius: piece.radius * scale } : { ...piece, x: px, y: py, radius: piece.radius * scale, width: piece.width * scale };
  });
}

// Laid rope along a line of any shape.
export function ropeWayPieces(way: Shape, thick: number, inks: Inks): Piece[] {
  return [
    line(way, ropeColours(inks).edge, thick * .8),
    ...walk(way, thick * .56).flatMap(({ x, y, along: [dx, dy] }) => strand(x, y, Math.atan2(dy, dx) - .62, thick, 1, inks)),
  ];
}

// A wound spring from (0, 0) to (length, 0).
export function coilPieces(length: number, half: number, turns: number, inks: Inks): Piece[] {
  const { wire, leads, behind, front } = coilStrands(length, half, turns);
  const colours = springColours(inks);
  return [...[...leads, ...behind].map((way) => line(way, colours.behind, wire * .85)), ...front.map((way) => line(way, colours.front, wire))];
}

const TRACKS: Readonly<Record<"trackSlope" | "trackValley" | "trackHill", readonly Point[]>> = {
  trackSlope: [[8, 24], [24, 36], [40, 49], [48, 53], [58, 55], [88, 55]],
  trackValley: [[8, 24], [22, 39], [34, 49], [48, 53], [62, 49], [74, 39], [88, 24]],
  trackHill: [[8, 54], [22, 39], [34, 29], [48, 25], [62, 29], [74, 39], [88, 54]],
};

// A tone's own colour, or any other colour's tones.
const toneFor = (color: number): Tone => Object.values(TONES).find(({ rim }) => rim === color) ?? toneOfColor(color);

const span = (width: number, height: number) => ({ left: -width / 2, right: width / 2, top: -height / 2, bottom: height / 2 });

// The light things around the middle of the square, each with the light it sends or changes.
function opticIconPieces(kind: OpticIconKind): Piece[] {
  const base = { id: kind, centerMeters: { x: 0, y: 0 }, angleRadians: 0 };
  // As on the canvas, but on a pale panel light and the edges of glass need deeper colours.
  const drawn = (element: OpticalElement) => opticPieces(element, 90, .12).map((piece): Piece => piece.color === GLASS.edge ? { ...piece, color: 0x3a86d8, alpha: .9 } : piece);
  const placed = (pieces: readonly Piece[], x: number, y: number, angle = 0) => movePieces(pieces, x, y, angle);
  const ray = (...way: readonly Point[]) => line(way, 0xf2a900, 2.6);

  switch (kind) {
    case "laser": return placed([ray([0, 0], [13, 0]), ...laserPieces(34, true)], 9, -5, -.5);
    case "light-beam": return [...[-12, -4, 4, 12].map((y) => ray([-2, y], [22, y])), ...placed(beamPieces(17, 34, true, []), 0, 0)];
    case "point-lamp": return [...[-54, -18, 18, 54].map((angle) => ray([3 + 14 * Math.cos(angle * DEGREE), 14 * Math.sin(angle * DEGREE)], [3 + 20 * Math.cos(angle * DEGREE), 20 * Math.sin(angle * DEGREE)])), ...placed(lampPieces(38, true).slice(2), 3, 0)];
    case "flat-mirror": return [ray([-20, -13], [8, 0], [-20, 13]), ...placed(drawn({ ...base, kind: "mirror", lengthMeters: .33 }), 8, 0)];
    case "curved-mirror": return [ray([-20, -10], [10, -10], [-4, 0]), ray([-20, 10], [10, 10], [-4, 0]), ...placed(drawn({ ...base, kind: "mirror", lengthMeters: .32, radiusMeters: .3 }), 13, 0, Math.PI)];
    case "lens": return [...drawn({ ...base, kind: "lens", heightMeters: .42, focalLengthMeters: .4 }), ray([-22, -9], [0, -9], [21, 0]), ray([-22, 9], [0, 9], [21, 0])];
    case "glass-block": return [...drawn({ ...base, kind: "glass", shape: { kind: "block", widthMeters: .42, heightMeters: .27 }, refractiveIndex: 1.5 }), ray([-18, -20], [-5, -12], [5, 12], [18, 20])];
    case "prism": return [...placed(drawn({ ...base, kind: "glass", shape: { kind: "prism", sideMeters: .43, apexRadians: 60 * DEGREE }, refractiveIndex: 1.5 }), 0, 4), ray([-22, 8], [-9, 0], [9, 0], [22, 8])];
    case "sensor": return [ray([-22, 0], [5, 0]), ...placed(drawn({ ...base, kind: "sensor", lengthMeters: .31 }), 8, 0)];
  }
}

// `color` is missing for what has its natural one.
export function iconPieces(kind: ObjectIconKind, color: number | undefined, mirrored = false): Piece[] {
  const inks = PANEL_INKS;
  const own = color === undefined ? undefined : toneFor(color);
  const centred = (pieces: readonly Piece[]) => movePieces(pieces, 24, 24);

  // A mirrored ball, box or wall, polished as on the canvas.
  if (mirrored) {
    if (kind === "solidSphere" || kind === "solidDisk" || kind === "hollow") return centred(mirrorBallPieces(19, own ?? TONES.coral, -.55));
    if (kind === "box") return centred(mirrorBoxPieces(38, 38, own ?? TONES.violet, 0, true));
    if (kind === "platform" || kind === "ground") return centred(mirrorBoxPieces(44, 18, own ?? TONES.teal, 0, false));
    if (kind === "ramp") return movePieces(mirrorBoxPieces(46, 12, own ?? TONES.amber, 0, false), 24, 24, -.5);
  }

  switch (kind) {
    case "solidSphere": return centred(spherePieces(19, own ?? TONES.coral, -.55, true));
    case "solidDisk": return centred(diskPieces(19, own ?? TONES.coral, -.55, true));
    case "hollow": return centred(ironRingPieces(19, own ?? TONES.coral, -.55, true));
    case "box": return centred(cratePieces(38, 38, own ?? TONES.violet, 0, true));
    case "platform": {
      const edges = span(44, 18);
      return centred(wallPieces(edges, edges, wallLook(own ?? TONES.teal, false)));
    }
    case "ground": {
      const edges = span(44, 18);
      const custom = own === undefined ? undefined : wallLook(own, false);
      return centred(quayPieces(edges, edges, { ...groundLook(false), ...(custom === undefined ? {} : { top: custom.top, face: custom.face, low: custom.low }) }));
    }
    case "ramp": {
      const edges = span(46, 12);
      return movePieces(timberPieces(edges, edges, wallLook(own ?? TONES.amber, false)), 24, 24, -.5);
    }
    case "trackSlope":
    case "trackValley":
    case "trackHill": return movePieces(railPieces(TRACKS[kind], own === undefined ? trackLook(true) : { top: own.lit, brace: own.rim, low: own.side }), 0, 0, 0, .5);
    case "target": return centred(targetPieces(20, "waiting", false));
    case "pin": return movePieces(pinPieces(inks), PIN_POINT.x, PIN_POINT.y);
    case "rope": {
      const way = Array.from({ length: 25 }, (_, index): Point => [7 + index * 34 / 24, 13 + 4 * 22 * (index / 24) * (1 - index / 24)]);
      return [...ropeWayPieces(way, 6, inks), ...eyePieces(7, 13, 4.5, inks), ...eyePieces(41, 13, 4.5, inks)];
    }
    case "spring": return movePieces(coilPieces(44, 11, 5, inks), 2, 24);
    case "rod": return movePieces(rodPieces(42, 8, inks), 9, 39, -Math.PI / 4);
    // A pulley has its rope over it; a wheel pinned at its centre with no rope is only the wheel.
    case "pulley": {
      const way: Point[] = [[11, 44], ...Array.from({ length: 19 }, (_, index): Point => [24 + 13 * Math.cos(Math.PI * (1 + index / 18)), 20 + 13 * Math.sin(Math.PI * (1 + index / 18))]), [37, 44]];
      return [...movePieces(pulleyPieces(14, .4, true, false, inks.ink), 24, 20), ...ropeWayPieces(way, 4, inks), ...movePieces(knotPieces(3.4, inks), 11, 44, -Math.PI / 2), ...movePieces(knotPieces(3.4, inks), 37, 44, -Math.PI / 2)];
    }
    case "wheel": return centred(wheelPieces(19, .4, true, inks.ink));
    case "charged-ball":
    case "negative-ball": {
      const positive = kind === "charged-ball";
      const tone = own ?? (positive ? TONES.red : TONES.blue);
      // The signs in the tone's own colour, which reads on a light panel and a dark one.
      return centred(chargedBall(12, positive ? 1.6e-6 : -1.6e-6, tone, false, false).map((piece) => piece.color === tone.side && piece.kind === "line" ? { ...piece, color: tone.rim } : piece));
    }
    case "electron": return centred(particle(kind, 0, 19, false, own));
    case "positron": return centred(particle(kind, 0, 19, false, own));
    case "proton": return centred(particle(kind, 0, 21, false, own));
    case "alpha-particle": return centred(particle(kind, 0, 21, false, own));
    case "ion": return centred(particle(kind, 0, 19, false, own));
    case "electric-region": {
      // The field points up, from the plus plate to the minus plate.
      const edges = { left: 9, right: 39, top: 10, bottom: 38 };
      return electricRegion(edges, edges, [0, -1], false);
    }
    case "magnetic-region": {
      const edges = { left: 5, right: 43, top: 5, bottom: 43 };
      return magneticRegion(edges, edges, 1, false, 0x553fa0);
    }
    case "planet": {
      const pigment = colorPigment(cssColor(color ?? 0x4d9fd0));
      return centred(planet(color === undefined ? "earth" : isRocky(color) ? "rocky" : "gas", 21, pigment));
    }
    case "laser":
    case "light-beam":
    case "point-lamp":
    case "flat-mirror":
    case "curved-mirror":
    case "lens":
    case "glass-block":
    case "prism":
    case "sensor": return centred(opticIconPieces(kind));
    case "text": {
      const letter: Shape = [[6, 9], [34, 9], [34, 17.5], [24.7, 17.5], [24.7, 39], [15.3, 39], [15.3, 17.5], [6, 17.5]];
      const { rim, side } = TONES.blue;
      // The line where the next letter goes.
      return [...movePieces([fill(letter, side)], 0, 2.4), fill(letter, rim), line([[41, 9], [41, 40]], TONES.coral.rim, 3)];
    }
    case "satellite": return movePieces(satellite(21.5, own ?? TONES.amber, 0x38404f), 23, 26);
  }
}
