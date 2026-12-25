// Follows the light of a scene's lamps through its mirrors, lenses, glass, sensors and bodies, for drawing rays and
// reading sensors. Light arrives at once, so the app asks with the bodies' current positions; it never changes a run.
import type { OpticalTrace, SceneDefinition, SnapshotBody } from "@eureka/contracts";

export const traceOptics: (scene: SceneDefinition, bodies: readonly SnapshotBody[]) => OpticalTrace = () => {
  throw new Error("Light tracing is not built yet.");
};
