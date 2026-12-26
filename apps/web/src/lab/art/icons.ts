// The small pictures of the panels, in a square 48 each way: the canvas drawings at a fixed size, on the light look.
import type { ObjectIconKind } from "../ObjectIcons.js";
import { colorPigment } from "../materials.js";
import { cssColor } from "../object-style.js";
import { chargedBall, coil, needle, pageMark, particle, plate, potentialSteps } from "./fields.js";
import { walk, type Point, type Shape } from "./geometry.js";
import { coilStrands, eyePieces, knotPieces, pinPieces, ropeColours, rodPieces, springColours, strand } from "./joints.js";
import { cratePieces, diskPieces, ironRingPieces, pulleyPieces, spherePieces, targetPieces, toneOfColor, wheelPieces } from "./objects.js";
import { inksAt, TONES, type Inks, type Tone } from "./palette.js";
import { line, type Piece } from "./pieces.js";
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

// `color` is missing for what has its natural one.
export function iconPieces(kind: ObjectIconKind, color: number | undefined): Piece[] {
  const inks = inksAt(60);
  const own = color === undefined ? undefined : toneFor(color);
  const centred = (pieces: readonly Piece[]) => movePieces(pieces, 24, 24);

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
    case "trackHill": return movePieces(railPieces(TRACKS[kind], own === undefined ? trackLook(false) : { top: own.lit, brace: own.rim, low: own.side }), 0, 0, 0, .5);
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
      const edges = { left: 6, right: 42, top: 6, bottom: 42 };
      return [...potentialSteps(edges, edges, [0, -1], false), ...plate(edges, edges, 0, -1, false, [24]), ...plate(edges, edges, 0, 1, true, [24]), ...[16, 32].flatMap((x) => needle(x, 24, -Math.PI / 2, 10, inks.ink, 0xe6d8e4))];
    }
    case "magnetic-region": {
      const edges = { left: 6, right: 42, top: 6, bottom: 42 };
      return [...coil(edges, edges, 1, false), ...[16, 32].flatMap((x) => [16, 32].flatMap((y) => movePieces(pageMark(true, inks.magnetic), x, y, 0, .75)))];
    }
    case "planet": {
      const pigment = colorPigment(cssColor(color ?? 0x4d9fd0));
      return centred(planet(color === undefined ? "earth" : isRocky(color) ? "rocky" : "gas", 21, pigment));
    }
    case "satellite": return movePieces(satellite(21.5, own ?? TONES.amber, 0x38404f), 23, 26);
  }
}
