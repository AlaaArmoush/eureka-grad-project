import { it } from "vitest";
import { expectNear } from "../test-support.js";
import { advanceTo, bodyOf, electronMassKilograms, elementaryCharge, makeBall, makeElectron, makeScene, speedOf, withEngine } from "./scene-fixtures.js";

const origin = { x: 0, y: 0 };

// r = m|v|/|qBz|, T = 2πm/|qBz|; the force q(vy·Bz, −vx·Bz) first points toward +y, so the centre is (0, r).
it.each([
  {
    name: "model ball",
    body: makeBall({ id: "ball", position: origin, velocity: { x: 1, y: 0 }, massKilograms: 1e-6, radiusMeters: 0.1, chargeCoulombs: 1e-6 }),
    speed: 1,
    magneticFieldTeslas: -1,
    regionSizeMeters: 4,
    radius: 1,
    period: 2 * Math.PI,
    tickSeconds: 1 / 60,
    substeps: 4,
  },
  {
    name: "real electron",
    body: makeElectron(origin, { x: 1e7, y: 0 }),
    speed: 1e7,
    magneticFieldTeslas: 1e-3,
    regionSizeMeters: 0.2,
    // 5.6856 cm and 35.724 ns
    radius: electronMassKilograms * 1e7 / (elementaryCharge * 1e-3),
    period: 2 * Math.PI * electronMassKilograms / (elementaryCharge * 1e-3),
    tickSeconds: 1e-8 / 60,
    substeps: 1,
  },
])("turns a $name in a circle at constant speed", ({ name, body, speed, magneticFieldTeslas, regionSizeMeters, radius, period, tickSeconds, substeps }) => {
  const region = { id: "magnet", centerMeters: { x: 0, y: radius }, widthMeters: regionSizeMeters, heightMeters: regionSizeMeters, magneticFieldTeslas };
  withEngine(makeScene({ id: name, bodies: [body], regions: [region], tickSeconds, substeps }), (engine) => {
    const quarterTick = Math.round(period / 4 / tickSeconds);
    const lastTurnTick = Math.ceil(1.1 * period / tickSeconds);
    let previousX = 0;
    let measuredPeriod: number | undefined;
    for (let tick = 1; tick <= lastTurnTick && measuredPeriod === undefined; tick += 1) {
      const { x, y } = bodyOf(advanceTo(engine, tick), body.id).pose.positionMeters;
      expectNear(Math.hypot(x, y - radius), radius, 0.005 * radius);
      if (tick === quarterTick) {
        // x = r sin(2πt/T), y = r(1 − cos(2πt/T)), close to (r, r)
        const angle = 2 * Math.PI * tick * tickSeconds / period;
        expectNear(Math.hypot(x - radius * Math.sin(angle), y - radius * (1 - Math.cos(angle))), 0, 0.005 * radius);
      }
      // x turns positive again only when the first turn is complete.
      if (previousX < 0 && x >= 0) {
        measuredPeriod = (tick - x / (x - previousX)) * tickSeconds;
      }
      previousX = x;
    }
    expectNear(measuredPeriod ?? Number.NaN, period, 0.005 * period);

    // 97 ticks is under half a turn and no simple fraction of one, so the samples cover all directions.
    const hundredTurnsTick = Math.ceil(100 * period / tickSeconds);
    for (let tick = lastTurnTick; tick < hundredTurnsTick + 97; tick += 97) {
      expectNear(speedOf(bodyOf(advanceTo(engine, tick), body.id)), speed, 1e-9 * speed);
    }
  });
}, 60_000);
