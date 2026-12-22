// The field a scene makes at one point, for drawing: electric field and potential, gravity and magnetic field. The
// app asks for it with the bodies' current positions; it never changes a run.
import type { FieldSample, SceneDefinition, SnapshotBody, Vector2 } from "@eureka/contracts";

export const sampleField: (scene: SceneDefinition, bodies: readonly SnapshotBody[], pointMeters: Vector2) => FieldSample = () => {
  throw new Error("Field sampling is not built yet.");
};
