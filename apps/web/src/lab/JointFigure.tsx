import type { Body, Joint, SceneDefinition, Vector2 } from "@eureka/contracts";
import { useStore } from "zustand";
import { ropeLengthMeters, ropeOverPulley, springZigzag } from "./authoring.js";
import { objectName } from "./lab-messages.js";
import { sizeText } from "./length-units.js";
import { ObjectIcon } from "./ObjectIcons.js";
import { cssColor, objectFills } from "./object-style.js";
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
const PIN_ICON = 20;

const pathOf = (points: readonly Vector2[]) => `M${points.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join("L")}`;

function hanging(from: Vector2, to: Vector2, sag: number): string {
  return `M${from.x},${from.y}Q${(from.x + to.x) / 2},${(from.y + to.y) / 2 + 2 * sag} ${to.x},${to.y}`;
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

  // The rope over a pulley is this drawing's own, so the pulley is only its wheel.
  const end = (body: Body, isPulley = false) => (
    <button key={body.id} type="button" className={isPulley ? "joint-pulley" : undefined} onClick={(event) => {
      labStore.getState().selectEntity(body.id);

      // This drawing goes away; the keyboard stays in the panel.
      if (event.detail === 0) {
        document.getElementById("inspector-tab-properties")?.focus();
      }
    }}>
      <span className="joint-tile">{isPulley ? <ObjectIcon kind="wheel" size={ICON} /> : <OutlineIcon entity={body} scene={scene} ballColours={ballColours} size={ICON} />}</span>
      <span className="joint-name">{objectName(body.id)}</span>
    </button>
  );

  if (joint.kind === "pin") {
    const body = find(joint.bodyId);

    if (body === undefined) {
      return null;
    }

    const place = pinPlace(body, joint.anchorMeters);
    // The body's drawing fills two thirds of its icon, and the pin's point is at 12, 21.5 of 24.
    return (
      <div className="joint-figure is-pin" role="group" aria-label="Holds">
        {end(body)}
        <span className="joint-pin" style={{ left: WIDTH / 2 + place.x * ICON / 3 - PIN_ICON / 2, top: TILE / 2 - place.y * ICON / 3 - PIN_ICON * 21.5 / 24 }}><ObjectIcon kind="pin" size={PIN_ICON} /></span>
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
  let path: string;

  if (joint.kind === "spring") {
    path = pathOf(springZigzag({ x: left.x + TILE / 2, y }, { x: right.x - TILE / 2, y }, 6));
  } else {
    const slack = rope === undefined || now === undefined || rope.lengthMeters - now <= 1e-3 * rope.lengthMeters ? 0 : Math.sqrt((rope.lengthMeters / now) ** 2 - 1);
    const sag = Math.min(24, slack * REACH);
    const radius = ICON * 9 / 24;
    // The shared path counts y upwards.
    const over = pulley === undefined ? undefined : ropeOverPulley({ x: WIDTH / 2, y: -TILE / 2 }, radius, "clockwise", { x: left.x, y: -y }, { x: right.x, y: -y });
    const [from, to] = [over?.tangentA, over?.tangentB].map((point) => point === undefined ? undefined : { x: point.x, y: -point.y });
    path = from === undefined || to === undefined ? hanging(left, right, sag)
      : `${hanging(left, from, sag / 2)}A${radius},${radius} 0 0 1 ${to.x},${to.y}${hanging(to, right, sag / 2).replace("M", "L")}`;
  }

  return (
    <div className="joint-figure" role="group" aria-label="Joins" style={{ gap: 2 * reach - NAME_WIDTH, paddingTop: y - TILE / 2 }}>
      <svg className="object-icon" width={WIDTH} height={y + TILE / 2} fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" style={{ color: cssColor(objectFills[joint.kind]) }} aria-hidden="true"><path d={path} strokeWidth={joint.kind === "rod" ? 5 : 2} /></svg>
      {pulley !== undefined && end(pulley, true)}
      {(isTurned ? [b, a] : [a, b]).map((body) => end(body))}
      {/* A rod is always as long as its field says. */}
      {joint.kind !== "rod" && now !== undefined && <span className="joint-length" data-tip="Between the ends">{sizeText(now, grid, 2)}</span>}
    </div>
  );
}
