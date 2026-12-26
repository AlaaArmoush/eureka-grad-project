// The only way into the engine package. Apps and tests import from here, so everything else in src stays internal
// and can be reorganised freely. It exposes creating an engine, validating a scene, the result types, and the
// surface geometry the editor uses to keep balls resting on surfaces.
export { createEngine } from "./engine.js";

export { validateScene } from "./validation.js";

export type { AdvanceReceipt, CommandAcceptance, Engine } from "./engine.js";

export type {
  EngineDiagnostic,
  EngineDiagnosticCode,
  EngineResult,
  EngineStatus
} from "./diagnostics.js";

export { surfaceContactGeometry } from "./geometry.js";

export { electricStrength, gravityStrength, sampleField } from "./fields.js";

export { traceOptics } from "./optics.js";
