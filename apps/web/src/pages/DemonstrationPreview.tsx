import { useId } from "react";
import type { Body, FieldRegion, Joint, OpticalTrace, SceneDefinition, Vector2 } from "@eureka/contracts";
import { ropeOverPulley, springZigzag } from "../lab/authoring.js";
import { isPlanet, isPoint, isSatellite, particleOf } from "../lab/field-objects.js";
import { gridStepMeters, gridUnit, lengthText, readoutText, speedMeasure } from "../lab/length-units.js";
import { bodyPigment, circlePaint, circleReachPixels, HUGE_PIXELS, sceneColors } from "../lab/materials.js";
import { cssColor } from "../lab/object-style.js";
import { trackLinePixels } from "../lab/tracks.js";
import type { CameraView } from "../lab/coordinates.js";
import type { PreviewBall } from "../lab/demonstration-preview.js";
import { timeText } from "../lab/timescale.js";
import { isLightPicture } from "../lab/light-readings.js";
import { ballMarks, ionLabel, ownArt, WASHES, type ArtPiece } from "./preview-art.js";
import { PreviewLight } from "./PreviewLight.js";

export interface PreviewSetup {
  readonly key: "A" | "B";
  readonly scene: SceneDefinition;
  // Present only after the setup has been run; before that the picture shows the starting scene.
  readonly balls?: readonly PreviewBall[] | undefined;
  // A light question's rays, present once they may be shown.
  readonly trace?: OpticalTrace | undefined;
}

const CANVAS_WIDTH = 960;
// Every picture has the same shape; a tall or narrow flight is shown by zooming out, never by a taller picture.
const CANVAS_HEIGHT = 300;
const GRID_STEPS = [1, 2, 5, 10, 20, 50];
// A moving body drawn at least this large (half its smaller side, in pixels) carries its mass and its direction arrows.
const ANNOTATE_SIZE = 14;
// Arrow length per metre per second, and the longest arrow.
const ARROW_PIXELS_PER_SPEED = 15;
const ARROW_MAXIMUM_PIXELS = 120;
// Satellites get that length per kilometre per second, so the faster one has the longer arrow.
const arrowPixels = (body: Body | undefined): number => isSatellite(body) ? ARROW_PIXELS_PER_SPEED / 1000 : ARROW_PIXELS_PER_SPEED;

// Pick a grid spacing that gives roughly eight lines across a full-width picture, in its own row for an atom or a planet.
function gridStep(widthMeters: number, width: number): number {
  const wanted = widthMeters * CANVAS_WIDTH / (9 * width);

  if (wanted < 0.6 || wanted > 100) {
    return gridStepMeters(60 / wanted);
  }

  return GRID_STEPS.find((step) => widthMeters / step <= 9 * width / CANVAS_WIDTH) ?? 100;
}

// Setup A's balls are filled and setup B's are rings of the same size, so two balls at one spot both stay visible.
function ballClass(key: "A" | "B"): string {
  return key === "A" ? "preview-ball series-a" : "preview-ball is-ring series-b";
}

// A ring sits just outside the ball it may share a spot with.
const RING_GAP = 2.5;

// Prefer a label just above its point; when that would leave the picture, put it below instead.
function labelY(pointY: number, gap: number, row: number, rowHeight: number): number {
  const above = pointY - gap - row * rowHeight;
  return above >= 14 ? above : pointY + gap + 8 + row * rowHeight;
}

// Keep a label inside the picture: near an edge it grows inward instead of being cut off.
function labelAnchor(x: number, width: number): { readonly x: number; readonly textAnchor: "start" | "middle" | "end" } {
  if (x > width - 120) {
    return { x: Math.min(x, width - 6), textAnchor: "end" };
  }

  if (x < 120) {
    return { x: Math.max(x, 6), textAnchor: "start" };
  }

  return { x, textAnchor: "middle" };
}

// The distance from a body's centre to its top, for placing a label above it. A point is drawn larger than it is.
function halfHeight(body: Body | undefined, scale: number): number {
  return body === undefined ? 0 : body.shape.kind === "circle" && isPoint(body) ? circleReachPixels(body, body.shape.radiusMeters, scale) / scale : body.shape.kind === "circle" ? body.shape.radiusMeters : body.shape.kind === "box" ? body.shape.heightMeters / 2 : 0;
}

// Half the smaller side of a body in picture pixels: how much room it has for a label.
function drawnSize(body: Body, scale: number): number {
  if (body.shape.kind === "circle") {
    return circlePaint(body, body.shape.radiusMeters, scale).radius;
  }

  return (body.shape.kind === "box" ? Math.min(body.shape.widthMeters, body.shape.heightMeters) / 2 : 0) * scale;
}

function speedText(speed: number, body: Body | undefined): string {
  if (speed < 0.005) {
    return "at rest";
  }

  return isSatellite(body) ? `${speedMeasure(speed, true, 2, true).text} km/s` : `${readoutText(speed, 2, true)} m/s`;
}

// Where a body's speed is written: above it, or below and to the right of a rising satellite, clear of its arrow and the planet.
function speedLabel(x: number, y: number, reach: number, width: number, body: Body | undefined, velocityY: number) {
  return isSatellite(body) && velocityY > 0 ? { x, y: y + reach + 16, textAnchor: x > width - 120 ? "end" as const : "start" as const } : { ...labelAnchor(x, width), y: labelY(y - reach, 8, 0, 0) };
}

// Metres to one decimal, or the length's own unit when that would hide or flood it.
const distanceText = (meters: number): string => meters !== 0 && (Math.abs(meters) < 0.05 || Math.abs(meters) >= 1e4) ? `${meters < 0 ? "−" : ""}${lengthText(Number(Math.abs(meters).toPrecision(3)))}` : `${meters.toFixed(1)} m`;
// Screen y points down, so an anticlockwise angle turns the drawing the other way.
const screenDegrees = (radians: number): string => (-radians * 180 / Math.PI).toFixed(1);

// A velocity arrow that starts at a body's edge, `gap` pixels from (x, y), with its length set by the speed.
function VelocityArrow({ x, y, gap, velocity, className, perSpeed = ARROW_PIXELS_PER_SPEED }: { readonly perSpeed?: number | undefined; readonly x: number; readonly y: number; readonly gap: number; readonly velocity: { readonly x: number; readonly y: number }; readonly className: string }) {
  const speed = Math.hypot(velocity.x, velocity.y);

  if (speed < 0.005) {
    return null;
  }

  const ux = velocity.x / speed;
  const uy = -velocity.y / speed;
  const length = Math.min(speed * perSpeed, ARROW_MAXIMUM_PIXELS);
  const from = { x: x + ux * gap, y: y + uy * gap };
  const tip = { x: from.x + ux * length, y: from.y + uy * length };
  const head = (side: number) => `${(tip.x - 9 * ux + side * 5 * uy).toFixed(1)},${(tip.y - 9 * uy - side * 5 * ux).toFixed(1)}`;

  return <path className={className} d={`M${from.x.toFixed(1)},${from.y.toFixed(1)}L${tip.x.toFixed(1)},${tip.y.toFixed(1)}M${head(1)}L${tip.x.toFixed(1)},${tip.y.toFixed(1)}L${head(-1)}`} />;
}

const REGION_MARK_SPACING = 40;

// A field region as in the lab: dots for B out of the page, crosses for B into it, thin arrows along E.
function PreviewRegion({ region, scale, toX, toY }: { readonly region: FieldRegion; readonly scale: number; toX(x: number): number; toY(y: number): number }) {
  const { x: ex, y: ey } = region.electricFieldNewtonsPerCoulomb ?? { x: 0, y: 0 };
  const strength = Math.hypot(ex, ey);
  const magnetic = region.magneticFieldTeslas ?? 0;
  const width = region.widthMeters * scale;
  const height = region.heightMeters * scale;
  // Only the part of the picture's size is marked.
  const places = (size: number, shift: number, limit: number) => {
    const reach = Math.min(size / 2, limit) - 6;
    const count = Math.floor(reach / REGION_MARK_SPACING) + 1;
    return Array.from({ length: 2 * count + 1 }, (_, index) => (index - count) * REGION_MARK_SPACING + shift).filter((place) => Math.abs(place) <= reach);
  };
  const marks = (shift: number) => places(width, shift, CANVAS_WIDTH).flatMap((x) => places(height, shift, CANVAS_HEIGHT).map((y) => ({ x, y })));
  const arrow = ({ x, y }: { readonly x: number; readonly y: number }) => {
    const ux = ex / strength;
    const uy = -ey / strength;
    const tip = { x: x + 11 * ux, y: y + 11 * uy };
    return `M${x - 11 * ux},${y - 11 * uy}L${tip.x},${tip.y}` + [-1, 1].map((side) => `M${tip.x - 5 * ux + side * 3 * uy},${tip.y - 5 * uy - side * 3 * ux}L${tip.x},${tip.y}`).join("");
  };
  const color = cssColor(strength === 0 ? sceneColors.magneticRegion : sceneColors.electricRegion);

  return (
    <g transform={`translate(${toX(region.centerMeters.x)} ${toY(region.centerMeters.y)})`} fill="none" strokeLinecap="round">
      <rect x={-width / 2} y={-height / 2} width={width} height={height} fill={color} fillOpacity={0.08} stroke={color} strokeWidth={1.3} />
      {magnetic > 0 && marks(0).map(({ x, y }) => <circle key={`${x}:${y}`} cx={x} cy={y} r={2.2} fill={cssColor(sceneColors.magneticRegion)} />)}
      {magnetic < 0 && <path d={marks(0).map(({ x, y }) => `M${x - 4},${y - 4}L${x + 4},${y + 4}M${x + 4},${y - 4}L${x - 4},${y + 4}`).join("")} stroke={cssColor(sceneColors.magneticRegion)} strokeWidth={1.5} />}
      {strength > 0 && <path d={marks(magnetic === 0 ? 0 : REGION_MARK_SPACING / 2).map(arrow).join("")} stroke={cssColor(sceneColors.electricRegion)} strokeWidth={1.2} />}
    </g>
  );
}

// A white + or −, over about half of a round body.
function ChargeSign({ charge, radius }: { readonly charge: number; readonly radius: number }) {
  const reach = radius / 2;
  return <path d={`M${-reach},0H${reach}${charge > 0 ? `M0,${-reach}V${reach}` : ""}`} fill="none" stroke="#fff" strokeWidth={Math.max(1.2, radius * 0.26)} strokeLinecap="round" />;
}

// The lab's drawing of an object, as SVG.
function Art({ pieces }: { readonly pieces: readonly ArtPiece[] }) {
  const id = useId().replace(/\W/g, "");
  const washes = [...new Map(pieces.flatMap(({ wash, fill }) => wash === undefined || fill === undefined ? [] : [[`${id}-${wash}-${fill}`, { ...WASHES[wash], color: cssColor(fill) }] as const]))];

  return (
    <g strokeLinecap="round" strokeLinejoin="round">
      <defs>
        {washes.map(([key, { line, stops, color }]) => {
          const colors = stops.map(([offset, opacity]) => <stop key={offset} offset={offset} stopColor={color} stopOpacity={opacity} />);
          return line === undefined ? <radialGradient key={key} id={key}>{colors}</radialGradient> : <linearGradient key={key} id={key} x1={line[0]} y1={line[1]} x2={line[2]} y2={line[3]}>{colors}</linearGradient>;
        })}
      </defs>
      {pieces.map(({ shape, fill, wash, alpha = 1, stroke, width }, index) => {
        const style = { fill: fill === undefined ? "none" : wash === undefined ? cssColor(fill) : `url(#${id}-${wash}-${fill})`, fillOpacity: alpha, stroke: stroke === undefined ? "none" : cssColor(stroke), strokeWidth: width, strokeOpacity: alpha };
        return shape.kind === "circle" ? <circle key={index} cx={shape.x} cy={shape.y} r={shape.radius} style={style} /> : <path key={index} d={`M${shape.points.map(({ x, y }) => `${x.toFixed(1)},${y.toFixed(1)}`).join("L")}${shape.closed ? "Z" : ""}`} style={style} />;
      })}
    </g>
  );
}

// Where a body travels during a run, in picture pixels, and its angle there: one value per engine tick, played over `duration` seconds.
interface PreviewMotion {
  readonly points: readonly { readonly x: number; readonly y: number }[];
  readonly angles: readonly number[];
  readonly duration: number;
}

// The one place a scene object is drawn. It branches on the object's shape kind from the contracts, so ground, platforms,
// walls, ramps and moving boxes share one case. A later topic adds one case for each new shape kind, never per scene or question.
function PreviewObject({ body, setupKey, scale, toX, toY, motion }: {
  readonly body: Body;
  // The setup a launched ball belongs to: A is drawn filled, B as a ring.
  readonly setupKey: "A" | "B";
  readonly scale: number;
  toX(x: number): number;
  toY(y: number): number;
  // Present after a run: the ball moves along this path, or rests where it ended when motion is reduced.
  readonly motion?: (PreviewMotion & { readonly animate: boolean }) | undefined;
}) {
  const end = motion?.points.at(-1);
  const at = motion?.animate === false && end !== undefined ? end : { x: toX(body.pose.positionMeters.x), y: toY(body.pose.positionMeters.y) };
  const angle = motion?.animate === false ? motion.angles.at(-1) ?? body.pose.angleRadians : body.pose.angleRadians;
  const particle = particleOf(body);
  const charge = body.chargeCoulombs ?? 0;
  const round = body.shape.kind === "circle" ? circlePaint(body, body.shape.radiusMeters, scale) : undefined;
  const pigment = bodyPigment(body, 0);
  const art = round === undefined || round.radius > HUGE_PIXELS / 2 ? undefined : ownArt(body, round, pigment);
  const marks = round === undefined || (setupKey === "B" && body.kind === "dynamic") ? [] : ballMarks(body, round.radius, body.kind === "static" ? pigment : { ...pigment, edge: charge > 0 ? sceneColors.positive : sceneColors.negative });
  const ion = particle === "ion" && body.kind === "dynamic" && round?.ring !== undefined ? ionLabel(body.massKilograms, charge) : undefined;
  // A fixed charge shows its sign's colour and a planet close by its ground's.
  const ownColor = isPlanet(body) ? sceneColors.planetGround : body.kind === "static" && round !== undefined && charge !== 0 ? charge > 0 ? sceneColors.positive : sceneColors.negative : undefined;
  const showMass = body.kind === "dynamic" && charge === 0 && !isSatellite(body) && drawnSize(body, scale) >= ANNOTATE_SIZE;
  const className = body.kind === "dynamic" ? `${ballClass(setupKey)}${showMass ? " is-solid" : ""}` : body.id === "default-ground" ? "preview-ground" : "preview-solid";
  const timing = { dur: `${motion?.duration ?? 0}s`, fill: "freeze" } as const;

  // The body is drawn at the origin of a moving group, turned inside it; its mass label moves with it but stays upright.
  return (
    <g transform={`translate(${at.x} ${at.y})`}>
      {motion?.animate === true && <animateTransform attributeName="transform" type="translate" values={motion.points.map((point) => `${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(";")} {...timing} />}
      <g transform={`rotate(${screenDegrees(angle)})`}>
        {motion?.animate === true && body.shape.kind === "box" && <animateTransform attributeName="transform" type="rotate" values={motion.angles.map(screenDegrees).join(";")} {...timing} />}
        {round !== undefined
          ? art !== undefined
            // The ring of a particle has the setup's colour; a satellite has one only where it must be told from setup A's.
            ? <><Art pieces={art} />{(particle !== undefined ? round.ring !== undefined : isSatellite(body) && setupKey === "B") && <circle className={`preview-particle-ring series-${setupKey.toLowerCase()}`} r={round.radius + (round.ring ?? 4)} />}</>
            : <circle className={className} r={round.radius + (setupKey === "B" && body.kind === "dynamic" ? RING_GAP : 0)} style={ownColor === undefined ? undefined : { fill: cssColor(ownColor) }} />
          : body.shape.kind === "box" ? <rect className={className} x={-body.shape.widthMeters * scale / 2} y={-body.shape.heightMeters * scale / 2} width={body.shape.widthMeters * scale} height={body.shape.heightMeters * scale} />
          : body.shape.kind === "track" && <polyline className="preview-track" points={trackLinePixels(body.shape, 0, scale).map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ")} />}
      </g>
      {marks.length > 0 && <Art pieces={marks} />}
      {ion !== undefined && round !== undefined && <text className="preview-ion" x={round.radius + (round.ring ?? 0) + 3} y={-round.radius}>{ion.symbol}<tspan dy={ion.symbol === "" ? 0 : -6}>{ion.charge}</tspan></text>}
      {charge !== 0 && particle === undefined && drawnSize(body, scale) >= 5 && !(setupKey === "B" && body.kind === "dynamic") && <ChargeSign charge={charge} radius={drawnSize(body, scale)} />}
      {showMass && body.kind === "dynamic" && (
        <text className={`preview-mass series-${setupKey.toLowerCase()}${setupKey === "A" ? " is-on-fill" : ""}`} textAnchor="middle" dominantBaseline="central">{body.massKilograms} kg</text>
      )}
    </g>
  );
}

// A pin as a small ring at its anchor; a rope as straight pieces from body A to body B, over the top of its pulley;
// a rod as one thick piece and a spring as a zigzag. All move with the paths the run recorded for their ends.
function PreviewJoint({ joint, setup, toX, toY, run }: {
  readonly joint: Joint;
  readonly setup: PreviewSetup;
  toX(x: number): number;
  toY(y: number): number;
  // The timing of an end that moves; missing before a run.
  readonly run: { readonly duration: number; readonly animate: boolean } | undefined;
}) {
  if (joint.kind === "pin") {
    return <circle className="preview-pin" cx={toX(joint.anchorMeters.x)} cy={toY(joint.anchorMeters.y)} r={3} />;
  }

  const pulleyPath = joint.kind === "rope" ? joint.pulley : undefined;
  const startA = setup.scene.bodies.find((body) => body.id === joint.bodyAId)?.pose.positionMeters;
  const startB = setup.scene.bodies.find((body) => body.id === joint.bodyBId)?.pose.positionMeters;
  const pulley = setup.scene.bodies.find((body) => body.id === pulleyPath?.bodyId);

  if (startA === undefined || startB === undefined) {
    return null;
  }

  const trailA = setup.balls?.find((ball) => ball.id === joint.bodyAId)?.trail ?? [];
  const trailB = setup.balls?.find((ball) => ball.id === joint.bodyBId)?.trail ?? [];
  // Each frame's straight pieces: A to B, or A to the pulley and the pulley to B.
  const frames = Array.from({ length: Math.max(trailA.length, trailB.length, 1) }, (_, index): Vector2[][] => {
    const a = trailA[Math.min(index, trailA.length - 1)] ?? startA;
    const b = trailB[Math.min(index, trailB.length - 1)] ?? startB;

    if (pulleyPath === undefined || pulley?.shape.kind !== "circle") {
      return [[a, b]];
    }

    const path = ropeOverPulley(pulley.pose.positionMeters, pulley.shape.radiusMeters, pulleyPath.wrap, a, b);
    return path === undefined ? [[a, b], [a, b]] : [[a, path.tangentA], [path.tangentB, b]];
  });
  const shown = run === undefined || run.animate ? frames[0] : frames[frames.length - 1];
  const pixel = (point: Vector2 | undefined, attribute: "x1" | "y1" | "x2" | "y2"): number => attribute.startsWith("x") ? toX(point?.x ?? 0) : toY(point?.y ?? 0);

  if (joint.kind === "spring") {
    const zigzag = (frame: Vector2[][] | undefined): string => {
      const [a = startA, b = startB] = frame?.[0] ?? [];
      return springZigzag({ x: toX(a.x), y: toY(a.y) }, { x: toX(b.x), y: toY(b.y) }, 6).map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ");
    };

    return (
      <polyline className="preview-rope" points={zigzag(shown)}>
        {run?.animate === true && <animate attributeName="points" values={frames.map(zigzag).join(";")} dur={`${run.duration}s`} fill="freeze" />}
      </polyline>
    );
  }

  return (
    <g>
      {shown?.map((piece, index) => (
        <line key={index} className={joint.kind === "rod" ? "preview-rope is-rod" : "preview-rope"} x1={pixel(piece[0], "x1")} y1={pixel(piece[0], "y1")} x2={pixel(piece[1], "x2")} y2={pixel(piece[1], "y2")}>
          {run?.animate === true && (["x1", "y1", "x2", "y2"] as const).map((attribute) => (
            <animate key={attribute} attributeName={attribute} values={frames.map((frame) => pixel(frame[index]?.[attribute.endsWith("1") ? 0 : 1], attribute).toFixed(1)).join(";")} dur={`${run.duration}s`} fill="freeze" />
          ))}
        </line>
      ))}
    </g>
  );
}

// Whether the viewer asked for less motion; false when rendered on a server.
function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// How long a run plays in the picture: at its own timescale, within limits that keep it watchable.
const watchedSeconds = (seconds: number, timescaleSeconds: number): number => Math.min(Math.max(seconds / timescaleSeconds, 0.6), 8);

// One picture: the starting scene and, once run, each ball travelling its engine-computed path. A ball that lands is marked
// with its peak, landing distance and time; one still moving when the run ends (a joined group counts as one) with its speed.
function PreviewPicture({ setups, view, label, runId, width, timescaleSeconds, still = false, requested = false }: {
  readonly timescaleSeconds: number;
  readonly still?: boolean;
  readonly requested?: boolean;
  readonly setups: readonly PreviewSetup[];
  readonly view: CameraView;
  readonly label: string | undefined;
  readonly runId: string;
  readonly width: number;
}) {
  // Fit the requested view inside the fixed picture, keeping its left and bottom edges where they are.
  // Light has no ground to stand on, so its picture is centred instead.
  const centred = setups[0] !== undefined && isLightPicture(setups[0].scene);
  const scale = Math.min(width / view.widthMeters, CANVAS_HEIGHT / view.heightMeters);
  const height = CANVAS_HEIGHT;
  const xMin = view.centerWorldMeters.x - (centred ? width / scale : view.widthMeters) / 2;
  const yMax = view.centerWorldMeters.y + (centred ? CANVAS_HEIGHT / scale / 2 : CANVAS_HEIGHT / scale - view.heightMeters / 2);
  const shown = { widthMeters: width / scale, heightMeters: CANVAS_HEIGHT / scale };
  const toX = (x: number): number => (x - xMin) * scale;
  const toY = (y: number): number => (yMax - y) * scale;
  const step = gridStep(shown.widthMeters, width);
  const unit = gridUnit(step);
  const firstScene = setups[0]?.scene;
  const reducedMotion = !requested && prefersReducedMotion();
  // Each run ball's path in picture pixels. The engine records one position per tick, so evenly spaced animation values keep real time.
  const motions = new Map(setups.flatMap((setup) => (setup.balls ?? []).filter((ball) => ball.trail.length > 1).map((ball) => [`${setup.key}-${ball.id}`, {
    points: ball.trail.map((point) => ({ x: toX(point.x), y: toY(point.y) })),
    angles: ball.angles,
    duration: watchedSeconds(ball.flightTimeSeconds, timescaleSeconds),
    animate: !reducedMotion && !still,
  }] as const)));
  const verticalLines = Array.from({ length: Math.floor(shown.widthMeters / step) + 1 }, (_, index) => Math.ceil(xMin / step) * step + index * step)
    .filter((x) => x <= xMin + shown.widthMeters);
  const horizontalLines = Array.from({ length: Math.floor(shown.heightMeters / step) + 1 }, (_, index) => Math.ceil((yMax - shown.heightMeters) / step) * step + index * step)
    .filter((y) => y <= yMax);
  const annotate = setups.some((setup) => setup.scene.bodies.some((body) => body.kind === "dynamic" && drawnSize(body, scale) >= ANNOTATE_SIZE));
  // Name the setup in a label only when the picture holds both.
  const prefix = (key: "A" | "B"): string => setups.length > 1 ? `${key}: ` : "";

  return (
    // A new run gets a new picture, so its animations start from the beginning of the new picture's own timeline.
    <svg key={runId} className="demo-preview" data-requested={requested ? "" : undefined} viewBox={`0 0 ${width} ${height}`} role={label === undefined ? undefined : "img"} aria-label={label} aria-hidden={label === undefined ? true : undefined} preserveAspectRatio="xMidYMid meet">
      <rect className="preview-sky" width={width} height={height} />
      {verticalLines.map((x) => (
        <line key={`x${x}`} className="preview-grid" x1={toX(x)} x2={toX(x)} y1={0} y2={height} />
      ))}
      {horizontalLines.map((y) => (
        <line key={`y${y}`} className="preview-grid" x1={0} x2={width} y1={toY(y)} y2={toY(y)} />
      ))}
      {/* So are field regions, under everything. */}
      {firstScene?.regions?.map((region) => <PreviewRegion key={region.id} region={region} scale={scale} toX={toX} toY={toY} />)}
      {/* Fixed objects are shared by both setups, so they are drawn once from setup A's scene. */}
      {firstScene?.bodies.filter((body) => body.kind === "static").map((body) => (
        <PreviewObject key={body.id} body={body} setupKey="A" scale={scale} toX={toX} toY={toY} />
      ))}
      {/* Distance labels sit above the ground band, so a view that ends at the ground still shows them. */}
      {verticalLines.map((x) => {
        const text = `${Number((x / unit.meters).toPrecision(6))} ${unit.symbol}`;
        // One that the picture's edge would cut is left out.
        return toX(x) + 4 + 8 * text.length > width ? null : <text key={`t${x}`} className="preview-tick" x={toX(x) + 4} y={height - 6}>{text}</text>;
      })}
      {/* B is drawn first and wider, A on top and narrower, so identical paths show both colours. */}
      {[...setups].reverse().map((setup) => setup.balls?.map((ball, ballIndex) => {
        const run = motions.get(`${setup.key}-${ball.id}`);
        const last = ball.trail[ball.trail.length - 1];

        if (run === undefined || last === undefined) return null;

        const setupIndex = setups.indexOf(setup);
        const points = run.points;
        const labelRow = setupIndex * (setup.balls?.length ?? 1) + ballIndex;
        const apexIndex = ball.trail.reduce((best, point, index) => point.y > (ball.trail[best]?.y ?? -Infinity) ? index : best, 0);
        const apex = points[apexIndex] ?? points[0] ?? { x: 0, y: 0 };
        const lengths = points.reduce<number[]>((sum, point, index) => {
          const previous = points[index - 1];
          sum.push(previous === undefined ? 0 : (sum[index - 1] ?? 0) + Math.hypot(point.x - previous.x, point.y - previous.y));
          return sum;
        }, []);
        const total = lengths[lengths.length - 1] || 1;
        const dashValues = lengths.map((length) => (1 - length / total).toFixed(4)).join(";");
        const reveal = { animationDelay: run.animate ? `${run.duration}s` : "0s" };

        return (
          <g key={`${runId}-${setup.key}-${ball.id}`} className={setup.key === "A" ? "series-a" : "series-b"}>
            <path className={`preview-trail${setup.key === "B" && setups.length > 1 ? " is-wide" : ""}`} d={`M${points.map((point) => `${point.x},${point.y}`).join("L")}`} pathLength={1} strokeDasharray="1" strokeDashoffset={run.animate ? 1 : 0}>
              {run.animate && <animate attributeName="stroke-dashoffset" values={dashValues} dur={`${run.duration}s`} fill="freeze" />}
            </path>
            {ball.landed && <g className="preview-landing" style={reveal}>
              <circle className="preview-apex" cx={apex.x} cy={apex.y} r={3.5} />
              {ball.peakHeightMeters > 0.05 && <text className="preview-apex-label" {...labelAnchor(apex.x, width)} y={labelY(apex.y, 10, labelRow, 15)}>{setup.key}: peak {distanceText(ball.peakHeightMeters)}</text>}
              <circle cx={toX(last.x)} cy={toY(last.y)} r={5} />
              <text {...labelAnchor(toX(last.x), width)} y={labelY(toY(last.y), 14, labelRow, 17)}>{setup.key}: {distanceText(ball.rangeMeters)} in {timeText(ball.flightTimeSeconds, timescaleSeconds, 2)}</text>
            </g>}
          </g>
        );
      }))}
      {setups.map((setup) => setup.scene.optics !== undefined && <PreviewLight key={setup.key} scene={setup.scene} trace={setup.trace} scale={scale} reach={shown.widthMeters + shown.heightMeters} toX={toX} toY={toY} />)}
      {/* Launched objects last, on top of the paths: waiting at their start before a run, travelling their engine path after it. */}
      {setups.map((setup) => (setup.scene.joints ?? []).map((joint) => (
        <PreviewJoint key={`${setup.key}-${joint.id}`} joint={joint} setup={setup} toX={toX} toY={toY} run={joint.kind === "pin" ? undefined : motions.get(`${setup.key}-${joint.bodyAId}`) ?? motions.get(`${setup.key}-${joint.bodyBId}`)} />
      )))}
      {[...setups].reverse().map((setup) => setup.scene.bodies.filter((body) => body.kind === "dynamic").map((body) => (
        <PreviewObject key={`${setup.key}-${body.id}`} body={body} setupKey={setup.key} scale={scale} toX={toX} toY={toY} motion={motions.get(`${setup.key}-${body.id}`)} />
      )))}
      {/* Before a run, large moving bodies show their starting speed and direction. */}
      {annotate && setups.map((setup) => setup.balls === undefined && setup.scene.bodies.filter((body) => body.kind === "dynamic").map((body) => {
        const x = toX(body.pose.positionMeters.x);
        const y = toY(body.pose.positionMeters.y);
        const speed = Math.hypot(body.velocity.linearMetersPerSecond.x, body.velocity.linearMetersPerSecond.y);

        return speed < 0.005 ? null : (
          <g key={`${runId}-${setup.key}-start-${body.id}`} className={`preview-start ${setup.key === "A" ? "series-a" : "series-b"}`}>
            <VelocityArrow x={x} y={y} gap={drawnSize(body, scale) + 4} velocity={body.velocity.linearMetersPerSecond} perSpeed={arrowPixels(body)} className="preview-arrow" />
            <text {...speedLabel(x, y, halfHeight(body, scale) * scale, width, body, body.velocity.linearMetersPerSecond.y)}>{prefix(setup.key)}{speedText(speed, body)}</text>
          </g>
        );
      }))}
      {/* Bodies still moving when the run ends, on top of everything: each one's speed and direction, and a joined or touching group once at its centre. */}
      {setups.map((setup) => {
        if (setup.balls === undefined) {
          return null;
        }

        const balls = setup.balls;
        const moving = balls.filter((ball) => !ball.landed && ball.trail.length > 1);
        const groups = new Map<string, PreviewBall[]>();
        const body = (ball: PreviewBall) => setup.scene.bodies.find((item) => item.id === ball.id);
        const end = (ball: PreviewBall) => ball.trail.at(-1) ?? { x: 0, y: 0 };
        const size = (ball: PreviewBall) => halfHeight(body(ball), scale);
        // Balls that end touching at the same velocity travel together, so they share a label too.
        const together = (first: PreviewBall, second: PreviewBall) => Math.hypot(first.velocityAfter.x - second.velocityAfter.x, first.velocityAfter.y - second.velocityAfter.y) < 1e-3
          && Math.hypot(end(first).x - end(second).x, end(first).y - end(second).y) <= size(first) + size(second) + 0.01;

        for (const ball of moving) {
          const key = ball.groupId ?? [...groups.entries()].find(([, members]) => members.some((member) => together(member, ball)))?.[0] ?? ball.id;
          groups.set(key, [...(groups.get(key) ?? []), ball]);
        }

        const duration = watchedSeconds(moving[0]?.flightTimeSeconds ?? 0, timescaleSeconds);
        const reveal = { animationDelay: reducedMotion ? "0s" : `${duration}s` };
        const series = setup.key === "A" ? "series-a" : "series-b";

        return (
          <g key={`${runId}-${setup.key}-end`} className={`preview-landing ${series}`} style={reveal}>
            {[...groups.values()].map((members, index) => {
              const first = members[0] === undefined ? undefined : body(members[0]);
              const mass = members.reduce((sum, ball) => sum + ball.massKilograms, 0);
              const average = (pick: (ball: PreviewBall) => number): number => members.reduce((sum, ball) => sum + ball.massKilograms * pick(ball), 0) / mass;
              const centre = { x: average((ball) => end(ball).x), y: average((ball) => end(ball).y) };
              const velocity = { x: average((ball) => ball.velocityAfter.x), y: average((ball) => ball.velocityAfter.y) };
              const top = Math.max(...members.map((ball) => end(ball).y + size(ball)));
              const reach = Math.max(...members.map((ball) => Math.hypot(end(ball).x - centre.x, end(ball).y - centre.y) + size(ball))) * scale;

              return (
                <g key={index}>
                  {annotate && <VelocityArrow x={toX(centre.x)} y={toY(centre.y)} gap={reach + 4} velocity={velocity} perSpeed={arrowPixels(first)} className="preview-arrow" />}
                  <text {...speedLabel(toX(centre.x), toY(centre.y), (top - centre.y) * scale, width, first, velocity.y)}>{prefix(setup.key)}{speedText(Math.hypot(velocity.x, velocity.y), first)}</text>
                </g>
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}


// The Curriculum's picture of a question's setups: drawn over each other in one picture, or side by side in two panels of half width.
export function DemonstrationPreview({ setups, view, label, runId, layout = "overlay", timescaleSeconds = 1, still = false, requested = false }: {
  // The simulated time that passes in one second of watching.
  readonly timescaleSeconds?: number | undefined;
  // Draws the finished run without playing it.
  readonly still?: boolean | undefined;
  // The viewer pressed Run, so the run plays even when the system asks for reduced motion: here the motion is the lesson.
  readonly requested?: boolean | undefined;
  readonly setups: readonly PreviewSetup[];
  readonly view: CameraView;
  readonly label: string;
  // Changing this restarts the path animation.
  readonly runId: string;
  readonly layout?: "overlay" | "sideBySide" | undefined;
}) {
  if (layout === "overlay") {
    return <PreviewPicture setups={setups} view={view} label={label} runId={runId} width={CANVAS_WIDTH} timescaleSeconds={timescaleSeconds} still={still} requested={requested} />;
  }

  return (
    <div className="preview-panels" role="group" aria-label={label}>
      {setups.map((setup) => (
        <div key={setup.key} className={`preview-panel ${setup.key === "A" ? "series-a" : "series-b"}`}>
          <span className={`setup-key${setup.key === "B" ? " is-ring" : ""}`}>{setup.key}</span>
          <PreviewPicture setups={[setup]} view={view} label={undefined} runId={runId} width={CANVAS_WIDTH / 2} timescaleSeconds={timescaleSeconds} still={still} requested={requested} />
        </div>
      ))}
    </div>
  );
}
