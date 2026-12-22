import { expect, it } from "vitest";
import type { Body, CommandPayload, FieldRegion, SceneDefinition } from "@eureka/contracts";
import { validateScene } from "../../src/index.js";
import { advanceTo, makeBall, makeEarth, makeFixedCharge, makeScene, withEngine } from "./scene-fixtures.js";

const fixedCharge = makeFixedCharge("fixed-charge", { x: 0, y: 0 }, 0.1, 1e-6);
const ball = makeBall({ id: "ball", position: { x: 1, y: 0 }, velocity: { x: 0, y: 0.5 }, massKilograms: 1, radiusMeters: 0.1, chargeCoulombs: 1e-6 });
const goodScene = makeScene({ id: "bad-input", bodies: [fixedCharge, ball], tickSeconds: 1 / 60, substeps: 4 });

const overlappingBall = makeBall({ id: "second-ball", position: { x: 0.05, y: 0 }, massKilograms: 1, radiusMeters: 0.1 });
// Centred on the origin, so the moving ball is inside it.
const earth = makeEarth({ restitution: 0 });
const pointBox = { ...makeBall({ id: "box", position: { x: 3, y: 0 }, massKilograms: 1, radiusMeters: 0.1 }), shape: { kind: "box", widthMeters: 0.2, heightMeters: 0.2 }, point: true } as unknown as Body;
const zeroWidthRegion: FieldRegion = { id: "region", centerMeters: { x: 3, y: 0 }, widthMeters: 0, heightMeters: 1, magneticFieldTeslas: 1 };
const fieldlessRegion: FieldRegion = { id: "region", centerMeters: { x: 3, y: 0 }, widthMeters: 1, heightMeters: 1 };

interface BadInput {
  readonly name: string;
  readonly code: string;
  readonly scenePath: string;
  readonly scene: SceneDefinition;
  readonly commandPath: string;
  readonly payload: CommandPayload;
}

// Each bad scene is the good one after its command.
it.each<BadInput>([
  {
    name: "a ball starting inside a fixed charge",
    code: "INVALID_INITIAL_OVERLAP",
    scenePath: "bodies[2].pose.positionMeters",
    scene: { ...goodScene, bodies: [fixedCharge, ball, overlappingBall] },
    commandPath: "bodies[2].pose.positionMeters",
    payload: { kind: "addEntity", entity: overlappingBall },
  },
  {
    name: "a ball starting inside a planet",
    code: "INVALID_INITIAL_OVERLAP",
    scenePath: "bodies[1].pose.positionMeters",
    scene: { ...goodScene, bodies: [fixedCharge, ball, earth] },
    commandPath: "bodies[1].pose.positionMeters",
    payload: { kind: "addEntity", entity: earth },
  },
  {
    name: "a negative attracting mass",
    code: "OUT_OF_RANGE",
    scenePath: "bodies[0].attractingMassKilograms",
    scene: { ...goodScene, bodies: [{ ...fixedCharge, attractingMassKilograms: -1 }, ball] },
    commandPath: "payload.changes.attractingMassKilograms",
    payload: { kind: "editBody", bodyId: fixedCharge.id, changes: { attractingMassKilograms: -1 } },
  },
  {
    name: "a nonfinite charge",
    code: "NONFINITE_NUMBER",
    scenePath: "bodies[1].chargeCoulombs",
    scene: { ...goodScene, bodies: [fixedCharge, { ...ball, chargeCoulombs: Number.NaN }] },
    commandPath: "payload.changes.chargeCoulombs",
    payload: { kind: "editBody", bodyId: ball.id, changes: { chargeCoulombs: Number.NaN } },
  },
  {
    name: "a region with zero width",
    code: "OUT_OF_RANGE",
    scenePath: "regions[0].widthMeters",
    scene: { ...goodScene, regions: [zeroWidthRegion] },
    commandPath: "payload.regions[0].widthMeters",
    payload: { kind: "setRegions", regions: [zeroWidthRegion] },
  },
  {
    name: "a region with no field",
    code: "OUT_OF_RANGE",
    scenePath: "regions[0]",
    scene: { ...goodScene, regions: [fieldlessRegion] },
    commandPath: "payload.regions[0]",
    payload: { kind: "setRegions", regions: [fieldlessRegion] },
  },
  {
    name: "a point box",
    code: "INVALID_BODY_KIND",
    scenePath: "bodies[2].point",
    scene: { ...goodScene, bodies: [fixedCharge, ball, pointBox] },
    commandPath: "payload.entity.point",
    payload: { kind: "addEntity", entity: pointBox },
  },
])("refuses $name in a scene and as a command, leaving a running engine unchanged", ({ code, scenePath, scene, commandPath, payload }) => {
  const refusedAt = (path: string) => ({ ok: false, diagnostics: expect.arrayContaining([expect.objectContaining({ code, path })]) as unknown });

  expect(validateScene(scene)).toEqual(refusedAt(scenePath));

  withEngine(goodScene, (untouched) => {
    withEngine(goodScene, (running) => {
      advanceTo(running, 30);
      expect(running.enqueue({ commandVersion: 1, id: "bad-command", targetTick: 30, payload })).toEqual(refusedAt(commandPath));

      expect(advanceTo(running, 30)).toEqual(advanceTo(untouched, 30));
      expect(advanceTo(running, 60)).toEqual(advanceTo(untouched, 60));
    });
  });
});
