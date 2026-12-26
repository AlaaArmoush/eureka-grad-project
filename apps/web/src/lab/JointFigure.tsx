import type { Body, Joint, SceneDefinition, Vector2 } from "@eureka/contracts";
import { useStore } from "zustand";
import { coilPieces, ICON_BOX, movePieces, PIN_POINT, ropeWayPieces } from "./art/icons.js";
import type { Point } from "./art/geometry.js";
import { rodPieces } from "./art/joints.js";
import { pulleyPieces } from "./art/objects.js";
import { PANEL_INKS } from "./art/palette.js";
import type { Piece } from "./art/pieces.js";
import { ropeLengthMeters, ropeOverPulley } from "./authoring.js";
import { objectName } from "./lab-messages.js";
import { sizeText } from "./length-units.js";
import { ObjectIcon } from "./ObjectIcons.js";
import { PieceArt } from "./PieceArt.js";
import { OutlineIcon } from "./SceneOutline.js";
import { labStore } from "./store.js";

// Sizes in CSS pixels; the ends' own are in App.css.
const WIDTH = 220;
const TILE = 42;
const ICON = 28;
const NAME_WIDTH = 84;
// From the middle to an end, for a spring at its natural length and for every rope and rod.
const REACH = 54;
const PULLEY_DROP = 64;
const PIN_ICON = 24;
const WHEEL = 12;

// Points of a rope hanging by `sag` between two places.
function hanging(from: Vector2, to: Vector2, sag: number): Point[] {
  return Array.from({ length: 25 }, (_, index): Point => {
    const along = index / 24;
    return [from.x + (to.x - from.x) * along, from.y + (to.y - from.y) * along + 4 * sag * along * (1 - along)];
  });
}

// Where a pin goes through its body, as shares of the body's half width and half height.
function pinPlace(body: Body, anchor: Vector2): Vector2 {
  const [dx, dy] = [anchor.x - body.pose.positionMeters.x, anchor.y - body.pose.positionMeters.y];
  const [cos, sin] = [Math.cos(body.pose.angleRadians), Math.sin(body.pose.angleRadians)];
  const [halfWidth, halfHeight] = body.shape.kind === "circle" ? [body.shape.radiusMeters, body.shape.radiusMeters] : body.shape.kind === "box" ? [body.shape.widthMeters / 2, body.shape.heightMeters / 2] : [Infinity, Infinity];
  const share = (value: number) => Math.max(-1, Math.min(1, value));
  return { x: share((dx * cos + dy * sin) / halfWidth), y: share((dy * cos - dx * sin) / halfHeight) };
}

// A selected joint and what it holds, as it is now: a slack rope hangs, a spring is as much longer or shorter as the real one.
// `bodies` are where the canvas shows them. Pressing an end selects it.
export function JointFigure({ joint, scene, bodies }: { readonly joint: Joint; readonly scene: SceneDefinition; readonly bodies: readonly Body[] }) {
  const ballColours = useStore(labStore, (state) => state.ballColours);
  const grid = useStore(labStore, (state) => state.grid);
  const find = (id: string) => bodies.find((body) => body.id === id);

  const end = (body: Body, isPulley = false) => (
    <button key={body.id} type="button" className={isPulley ? "joint-pulley" : undefined} onClick={(event) => {
      labStore.getState().selectEntity(body.id);

      // This drawing goes away; the keyboard stays in the panel.
      if (event.detail === 0) {
        document.getElementById("inspector-tab-properties")?.focus();
      }
    }}>
      {/* The wheel itself is under the rope, in the drawing behind. */}
      <span className="joint-tile">{!isPulley && <OutlineIcon entity={body} scene={scene} ballColours={ballColours} size={ICON} />}</span>
      <span className="joint-name">{objectName(body.id)}</span>
    </button>
  );

  if (joint.kind === "pin") {
    const body = find(joint.bodyId);

    if (body === undefined) {
      return null;
    }

    const place = pinPlace(body, joint.anchorMeters);
    // The body's drawing fills about three quarters of its icon.
    return (
      <div className="joint-figure is-pin" role="group" aria-label="Holds">
        {end(body)}
        <span className="joint-pin" style={{ left: WIDTH / 2 + place.x * ICON * .375 - PIN_ICON * PIN_POINT.x / ICON_BOX, top: TILE / 2 - place.y * ICON * .375 - PIN_ICON * PIN_POINT.y / ICON_BOX }}><ObjectIcon kind="pin" size={PIN_ICON} /></span>
      </div>
    );
  }

  const [a, b] = [find(joint.bodyAId), find(joint.bodyBId)];
  const rope = joint.kind === "rope" ? joint : undefined;
  const pulley = rope?.pulley === undefined ? undefined : find(rope.pulley.bodyId);
  const now = ropeLengthMeters(bodies, rope ?? { bodyAId: joint.bodyAId, bodyBId: joint.bodyBId });

  if (a === undefined || b === undefined) {
    return null;
  }

  // Left and right as in the scene the run started from, so nothing changes sides while it moves; over a pulley, as the rope turns.
  const startX = (id: string) => scene.bodies.find((body) => body.id === id)?.pose.positionMeters.x ?? 0;
  const isTurned = rope?.pulley === undefined ? startX(b.id) < startX(a.id) : rope.pulley.wrap === "counterclockwise";
  const reach = joint.kind === "spring" && now !== undefined ? REACH * Math.max(0.78, Math.min(1.22, now / joint.restLengthMeters)) : REACH;
  const y = TILE / 2 + (pulley === undefined ? 0 : PULLEY_DROP);
  const [left, right] = [{ x: WIDTH / 2 - reach, y }, { x: WIDTH / 2 + reach, y }];
  const inks = PANEL_INKS;
  let link: Piece[];

  if (joint.kind === "spring") {
    link = movePieces(coilPieces(2 * reach - TILE, 6, 7, inks), left.x + TILE / 2, y);
  } else if (joint.kind === "rod") {
    // Its two ends show clear of the tiles.
    link = movePieces(rodPieces(2 * reach - TILE - 12, 7, inks), left.x + TILE / 2 + 6, y);
  } else {
    const slack = rope === undefined || now === undefined || rope.lengthMeters - now <= 1e-3 * rope.lengthMeters ? 0 : Math.sqrt((rope.lengthMeters / now) ** 2 - 1);
    const sag = Math.min(24, slack * REACH);
    // The shared path counts y upwards.
    const over = pulley === undefined ? undefined : ropeOverPulley({ x: WIDTH / 2, y: -TILE / 2 }, WHEEL, "clockwise", { x: left.x, y: -y }, { x: right.x, y: -y });
    const [from, to] = [over?.tangentA, over?.tangentB].map((point) => point === undefined ? undefined : { x: point.x, y: -point.y });
    let way: Point[];

    if (from === undefined || to === undefined) {
      way = hanging(left, right, sag);
    } else {
      // Over the top of the wheel, clockwise on screen.
      const [first, last] = [from, to].map((point) => Math.atan2(point.y - TILE / 2, point.x - WIDTH / 2)) as [number, number];
      const turn = (last - first + 2 * Math.PI) % (2 * Math.PI);
      const around = Array.from({ length: 17 }, (_, index): Point => [WIDTH / 2 + WHEEL * Math.cos(first + turn * index / 16), TILE / 2 + WHEEL * Math.sin(first + turn * index / 16)]);
      way = [...hanging(left, from, sag / 2), ...around.slice(1, -1), ...hanging(to, right, sag / 2)];
    }

    link = [...(pulley === undefined ? [] : movePieces(pulleyPieces(WHEEL, .4, true, false, inks.ink), WIDTH / 2, TILE / 2)), ...ropeWayPieces(way, 4.5, inks)];
  }

  return (
    <div className="joint-figure" role="group" aria-label="Joins" style={{ gap: 2 * reach - NAME_WIDTH, paddingTop: y - TILE / 2 }}>
      <svg width={WIDTH} height={y + TILE / 2} aria-hidden="true"><PieceArt pieces={link} /></svg>
      {pulley !== undefined && end(pulley, true)}
      {(isTurned ? [b, a] : [a, b]).map((body) => end(body))}
      {/* A rod is always as long as its field says. */}
      {joint.kind !== "rod" && now !== undefined && <span className="joint-length" data-tip="Between the ends">{sizeText(now, grid, 2)}</span>}
    </div>
  );
}
