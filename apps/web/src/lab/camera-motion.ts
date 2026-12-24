// Moves the camera by itself, in three ways. A jump swaps one view for another far away in size: the old one fades as it grows or
// shrinks a little and the new one settles, with no size in between. A travel is a real camera move to an object and back.
// A glide eases the zoom to a nearby scale about the canvas centre, and takes on further steps without stopping.
// The renderer advances it once per drawn frame and stops it when the learner takes over.
import type { Vector2 } from "@eureka/contracts";

const JUMP_OUT_MILLISECONDS = 170;
const JUMP_IN_MILLISECONDS = 250;
const TRAVEL_MILLISECONDS = 500;
const LONG_TRAVEL_MILLISECONDS = 750;
// A glide closes about two thirds of what is left in each such time.
const GLIDE_MILLISECONDS = 50;
// A travel shows at most this much growth and this many canvas diagonals of distance; it skips what lies between.
const SHOWN_GROWTH = 200;
const SHOWN_DIAGONALS = 3;
// The share of a travel's time in which it covers its first half: it sets off quickly and slows as it arrives.
const SETTING_OFF = 0.4;

export interface CameraPose {
  readonly center: Vector2;
  readonly pixelsPerMeter: number;
}

export interface CameraMotionHost {
  camera(): CameraPose;
  setCamera(pose: CameraPose): void;
  // How the drawn scene fades and grows about the canvas centre during a jump.
  setAppearance(alpha: number, scale: number): void;
}

interface Motion {
  readonly target: CameraPose;
  // Whether stopping early still goes to the target.
  readonly finishes: boolean;
  startMilliseconds: number | null;
  // Draws the moment and reports whether more is to come.
  show(elapsedMilliseconds: number): boolean;
}

// The camera at a share of the way. The finer of the two views is approached in screen space, so what it shows only grows.
function travelPath(from: CameraPose, to: CameraPose, diagonalPixels: number): { readonly skips: boolean; at(share: number): CameraPose } {
  const inward = to.pixelsPerMeter >= from.pixelsPerMeter;
  const [coarse, fine] = inward ? [from, to] : [to, from];
  const growth = Math.log(fine.pixelsPerMeter / coarse.pixelsPerMeter);
  const offset = { x: fine.center.x - coarse.center.x, y: fine.center.y - coarse.center.y };
  const distanceMeters = Math.hypot(offset.x, offset.y);
  const distance = distanceMeters * coarse.pixelsPerMeter;
  const shownGrowth = Math.min(growth, Math.log(SHOWN_GROWTH));
  const shownDistance = Math.min(distance, SHOWN_DIAGONALS * diagonalPixels);

  return {
    skips: shownGrowth < growth || shownDistance < distance,
    at(share) {
      const near = inward ? share : 1 - share;
      const pastMiddle = near >= 0.5;
      const pixelsPerMeter = coarse.pixelsPerMeter * Math.exp(pastMiddle ? growth - shownGrowth * (1 - near) : shownGrowth * near);
      const left = (pastMiddle ? shownDistance * (1 - near) : distance - shownDistance * near) / pixelsPerMeter;
      const along = distanceMeters === 0 ? 0 : left / distanceMeters;
      return { center: { x: fine.center.x - offset.x * along, y: fine.center.y - offset.y * along }, pixelsPerMeter };
    },
  };
}

function travelShare(time: number): number {
  return time < SETTING_OFF ? 0.5 * (time / SETTING_OFF) ** 2 : 1 - 0.5 * ((1 - time) / (1 - SETTING_OFF)) ** 3;
}

export function createCameraMotion(host: CameraMotionHost) {
  let motion: Motion | null = null;

  function stop(): void {
    const stopped = motion;
    motion = null;

    if (stopped?.finishes === true) {
      host.setCamera(stopped.target);
      host.setAppearance(1, 1);
    }
  }

  function start(target: CameraPose, finishes: boolean, show: Motion["show"]): void {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      host.setCamera(target);
      return;
    }

    motion = { target, finishes, startMilliseconds: null, show };
  }

  function jump(target: CameraPose): void {
    stop();
    const direction = target.pixelsPerMeter >= host.camera().pixelsPerMeter ? 1 : -1;
    let arrived = false;

    start(target, true, (elapsed) => {
      if (elapsed < JUMP_OUT_MILLISECONDS) {
        const time = elapsed / JUMP_OUT_MILLISECONDS;
        host.setAppearance(1 - time ** 2, 1 + direction * 0.15 * time ** 2);
        return true;
      }

      if (!arrived) {
        arrived = true;
        host.setCamera(target);
      }

      const left = Math.max(0, 1 - (elapsed - JUMP_OUT_MILLISECONDS) / JUMP_IN_MILLISECONDS) ** 3;
      host.setAppearance(1 - left, 1 - direction * 0.08 * left);
      return left > 0;
    });
  }

  function travel(target: CameraPose, diagonalPixels: number): void {
    stop();
    const path = travelPath(host.camera(), target, diagonalPixels);
    const duration = path.skips ? LONG_TRAVEL_MILLISECONDS : TRAVEL_MILLISECONDS;

    start(target, false, (elapsed) => {
      host.setCamera(elapsed >= duration ? target : path.at(travelShare(elapsed / duration)));
      return elapsed < duration;
    });
  }

  let glideScale = 0;
  let glideElapsed = 0;

  function glideStep(elapsed: number): boolean {
    const share = 1 - Math.exp(-(elapsed - glideElapsed) / GLIDE_MILLISECONDS);
    glideElapsed = elapsed;
    const { center, pixelsPerMeter } = host.camera();
    const left = Math.log(glideScale / pixelsPerMeter) * (1 - share);
    const arrived = Math.abs(left) < 0.003;
    host.setCamera({ center, pixelsPerMeter: arrived ? glideScale : glideScale * Math.exp(-left) });
    return !arrived;
  }

  // `aim` turns the scale the camera is heading for into the new one.
  function glide(aim: (pixelsPerMeter: number) => number): void {
    const gliding = motion?.show === glideStep;

    if (!gliding) {
      stop();
    }

    glideScale = aim(gliding ? glideScale : host.camera().pixelsPerMeter);

    if (!gliding) {
      glideElapsed = 0;
      start({ center: host.camera().center, pixelsPerMeter: glideScale }, false, glideStep);
    }
  }

  // Called before each frame is drawn; true while another frame is needed.
  function advance(nowMilliseconds: number): boolean {
    const current = motion;

    if (current === null) {
      return false;
    }

    current.startMilliseconds ??= nowMilliseconds;

    if (!current.show(nowMilliseconds - current.startMilliseconds)) {
      motion = null;
    }

    return motion !== null;
  }

  return { jump, travel, glide, stop, advance };
}
