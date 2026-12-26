// The light of a Curriculum picture: the optical objects, the rays of a trace, dashed back to a virtual image, and the angles of a single ray.
import type { OpticalTrace, SceneDefinition, Vector2 } from "@eureka/contracts";
import { angleHits, hitNormal, lightFocus } from "../lab/light-readings.js";
import { opticPieces } from "../lab/art/optics.js";
import { PieceArt } from "../lab/PieceArt.js";

const NORMAL_PIXELS = 34;
const ARC_PIXELS = 20;
const LABEL_PIXELS = 36;
// A number with no room inside its angle stands this far beyond the normal, still at its own corner.
const NARROW_RADIANS = 25 * Math.PI / 180;
const BEYOND_RADIANS = 0.5;
const WIDEST_RADIANS = 75 * Math.PI / 180;
// Lamps are drawn small here, or they would hide an image that forms just behind them.
const LAMP_SIZE = 0.6;

export function PreviewLight({ scene, trace, scale, reach, toX, toY }: {
  readonly scene: SceneDefinition;
  // Missing until the student has predicted: the objects are shown without their light.
  readonly trace: OpticalTrace | undefined;
  readonly scale: number;
  // Longer than the picture is wide, in metres, for a ray that leaves it.
  readonly reach: number;
  toX(x: number): number;
  toY(y: number): number;
}) {
  const optics = scene.optics ?? [];
  const pixel = ({ x, y }: Vector2) => `${toX(x).toFixed(1)},${toY(y).toFixed(1)}`;
  const element = (item: (typeof optics)[number]) => (
    <g key={item.id} transform={`translate(${toX(item.centerMeters.x)} ${toY(item.centerMeters.y)}) rotate(${-item.angleRadians * 180 / Math.PI})${item.kind === "light" && item.spreadRadians > 0 ? ` scale(${LAMP_SIZE})` : ""}`}>
      {/* A lamp or laser is dark until its rays may be shown. */}
      <PieceArt pieces={opticPieces(item.kind === "light" && trace === undefined ? { ...item, off: true } : item, scale)} />
    </g>
  );
  // Dashed lines from the lens or mirror back to where its rays seem to come from.
  const virtual = trace === undefined ? [] : optics.flatMap((light) => {
    const focus = light.kind === "light" ? lightFocus(scene, trace, light) : undefined;
    const meeting = focus?.middle;

    if (focus === undefined || meeting?.kind !== "virtual") {
      return [];
    }

    // Only the two outermost: all of them would run into one band beside the real rays.
    return [focus.leaving[0], focus.leaving.at(-1)].flatMap((ray) => ray ?? []).map(({ from, direction }) => {
      const back = (meeting.point.x - from.x) * direction.x + (meeting.point.y - from.y) * direction.y;
      return `M${pixel(from)}L${pixel({ x: from.x + back * direction.x, y: from.y + back * direction.y })}`;
    });
  });
  // Where they meet, marked because the dashed lines may end on the lamp itself.
  const images = trace === undefined ? [] : optics.flatMap((light) => {
    const meeting = light.kind === "light" ? lightFocus(scene, trace, light)?.middle : undefined;
    return meeting?.kind === "virtual" ? [meeting.point] : [];
  });
  const hits = trace === undefined ? [] : angleHits(trace, scene);

  return (
    <g>
      {/* Glass lies under the rays that cross it, everything else over their ends. */}
      {optics.filter((item) => item.kind === "glass").map(element)}
      {trace?.rays.map((ray, index) => ray.segments.map((segment, part) => {
        const end = segment.endMeters ?? { x: segment.startMeters.x + reach * segment.direction.x, y: segment.startMeters.y + reach * segment.direction.y };
        const count = optics.find((item) => item.id === ray.lightId && item.kind === "light");
        // A dimmer ray carries less of its light.
        const share = count?.kind === "light" ? segment.power * count.rayCount : 1;
        return <path key={`${index}-${part}`} className="preview-ray" d={`M${pixel(segment.startMeters)}L${pixel(end)}`} opacity={0.35 + 0.65 * Math.min(1, share)} />;
      }))}
      {optics.filter((item) => item.kind !== "glass").map(element)}
      {/* Over the objects, because a virtual image often lies behind the lamp. */}
      {virtual.length > 0 && <path className="preview-ray-edge" d={virtual.join("")} />}
      {virtual.length > 0 && <path className="preview-ray is-virtual" d={virtual.join("")} />}
      {images.map((point, index) => <circle key={index} className="preview-image" cx={toX(point.x)} cy={toY(point.y)} r={4} />)}
      {hits.map(({ hit, before, after }, index) => {
        const normal = hitNormal(hit, before, after);
        const x = toX(hit.pointMeters.x);
        const y = toY(hit.pointMeters.y);
        const at = (turn: number, radius: number) => ({ x: x + radius * Math.cos(turn), y: y + radius * Math.sin(turn) });
        // An arc from the normal to the ray, and its number. Between two surfaces both corners share little room, so it goes beyond the normal.
        const angle = (ray: Vector2, side: Vector2, radians: number, between: boolean) => {
          // Along the normal there is no angle to mark.
          if (radians < 0.001) {
            return null;
          }

          const from = Math.atan2(-side.y, side.x);
          const way = side.x * ray.y - side.y * ray.x > 0 ? -1 : 1;
          const start = at(from, ARC_PIXELS);
          const end = at(from + way * radians, ARC_PIXELS);
          // The two equal numbers of a total reflection would touch inside their angles, so each goes past its ray.
          const turn = between || radians < NARROW_RADIANS ? -BEYOND_RADIANS : hit.kind === "totallyReflected" ? Math.min(radians + BEYOND_RADIANS, WIDEST_RADIANS) : radians / 2;
          const place = at(from + way * turn, hit.kind === "totallyReflected" ? LABEL_PIXELS + 6 : LABEL_PIXELS);

          return (
            <>
              <path className="preview-arc" d={`M${start.x},${start.y}A${ARC_PIXELS},${ARC_PIXELS} 0 0 ${way > 0 ? 1 : 0} ${end.x},${end.y}`} />
              <text className="preview-angle" x={place.x} y={place.y} textAnchor="middle" dominantBaseline="central">{(radians * 180 / Math.PI).toFixed(1)}°</text>
            </>
          );
        };
        const outSide = hit.kind === "refracted" ? { x: -normal.x, y: -normal.y } : normal;

        return (
          <g key={index}>
            <path className="preview-normal" d={`M${x - normal.x * NORMAL_PIXELS},${y + normal.y * NORMAL_PIXELS}L${x + normal.x * NORMAL_PIXELS},${y - normal.y * NORMAL_PIXELS}`} />
            {angle({ x: -before.x, y: -before.y }, normal, hit.incomingAngleRadians, hits.length > 1 && index === 1)}
            {angle(after, outSide, hit.outgoingAngleRadians, hits.length > 1 && index === 0)}
          </g>
        );
      })}
    </g>
  );
}
