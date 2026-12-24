import { memo, useEffect, useRef, useState } from "react";
import type { Joint, SceneDefinition } from "@eureka/contracts";
import { isPlanet, isPoint, particleOf, sceneObjects, type EditorObject } from "./field-objects.js";
import { Layers, Search } from "../icons.js";
import { useStore } from "zustand";
import { labStore } from "./store.js";
// Supplies the same colours the canvas draws each object in.
import { bodyPigment, colorPigment } from "./materials.js";
import { ballShapeOf, isPulley } from "./authoring.js";
import { ObjectIcon } from "./ObjectIcons.js";
import { objectFills } from "./object-style.js";
// Supplies readable object names and kinds.
import { objectName, objectSummary } from "./lab-messages.js";

// A small drawing in the object's canvas colour: a ball in its own colour and shape, a box, a surface, a target as it looks before a hit.
function OutlineIcon({ entity, scene, ballColours }: { entity: EditorObject | Extract<Joint, { kind: "spring" | "rod" }>; scene: SceneDefinition; ballColours: ReadonlyMap<string, number> }) {
  if (entity.kind === "spring" || entity.kind === "rod" || entity.kind === "target") {
    return <ObjectIcon kind={entity.kind} size={20} />;
  }

  if (entity.kind === "region") {
    return <ObjectIcon kind={entity.region.electricFieldNewtonsPerCoulomb === undefined ? "magnetic-region" : "electric-region"} size={20} />;
  }

  const ballCharge = entity.shape.kind === "circle" ? entity.chargeCoulombs ?? 0 : 0;
  const special = particleOf(entity) ?? (isPoint(entity) ? "satellite" : isPlanet(entity) ? "planet" : ballCharge < 0 ? "negative-ball" : ballCharge > 0 ? "charged-ball" : undefined);

  if (special !== undefined) {
    return <ObjectIcon kind={special} size={20} color={special === "satellite" && entity.color === undefined ? undefined : bodyPigment(entity, 0).fill} />;
  }

  if (entity.kind === "static") {
    const id = entity.id.toLowerCase();
    const own = entity.color === undefined ? undefined : colorPigment(entity.color).fill;
    return entity.shape.kind === "track" ? <ObjectIcon kind="trackSlope" size={20} color={own} /> : id.includes("ramp") ? <ObjectIcon kind="ramp" size={20} color={own} /> : <ObjectIcon kind="platform" size={20} color={own ?? (id.includes("ground") ? objectFills.ground : undefined)} />;
  }

  if (isPulley(scene, entity)) {
    const carriesRope = (scene.joints ?? []).some((joint) => joint.kind === "rope" && (joint.pulley?.bodyId === entity.id || joint.bodyAId === entity.id || joint.bodyBId === entity.id));
    return <ObjectIcon kind={carriesRope ? "pulley" : "wheel"} size={20} />;
  }

  // Until the canvas has given a ball its colour, it is the one the ball's place in the scene will get.
  const color = bodyPigment(entity, ballColours.get(entity.id) ?? scene.bodies.filter((body) => body.kind === "dynamic").findIndex((body) => body.id === entity.id)).fill;
  return <ObjectIcon kind={entity.shape.kind === "circle" ? ballShapeOf(entity.momentOfInertiaKilogramMetersSquared, entity.massKilograms, entity.shape.radiusMeters) : "box"} size={20} color={color} />;
}

// List the current scene independently of the property form and canvas lifetime.
// It redraws only when the scene or selection changes, not on every readout of a running scene.
export const SceneOutline = memo(function SceneOutline(props: {
  scene: SceneDefinition;
  selectedEntityIds: readonly string[];
  onClose(): void;
}) {
  const ballColours = useStore(labStore, (state) => state.ballColours);
  const heldBodyIds = useStore(labStore, (state) => state.heldBodyIds);
  // Group by kind so related objects sit together: balls, then surfaces, then targets, then springs and rods.
  const entities = [
    ...props.scene.bodies.filter((body) => body.kind === "dynamic"),
    ...props.scene.bodies.filter((body) => body.kind === "static"),
    ...props.scene.triggers,
    ...sceneObjects(props.scene).filter((object) => object.kind === "region"),
    ...(props.scene.joints ?? []).flatMap((joint) => (joint.kind === "spring" || joint.kind === "rod" ? [joint] : [])),
  ];
  const [search, setSearch] = useState("");
  const visibleEntities = entities.filter((entity) => entity.id.replaceAll("-", " ").toLowerCase().includes(search.trim().toLowerCase()));
  const outlineRef = useRef<HTMLElement>(null);

  useEffect(() => {
    // Opening from the Scene button moves focus; the initial desktop layout does not.
    if (document.activeElement?.getAttribute("aria-controls") !== "editor-panels") {
      return;
    }
    const outline = outlineRef.current;
    const selectedButton = outline?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    const firstButton = outline?.querySelector<HTMLButtonElement>(".bodies button");

    (selectedButton ?? firstButton)?.focus();
  }, []);

  return (
    <aside
      ref={outlineRef}
      id="scene-outline"
      className="scene-outline"
      aria-labelledby="scene-outline-title"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          props.onClose();
        }
      }}
    >
      <header className="outline-heading">
        <h3 id="scene-outline-title"><Layers size={14} />Scene objects <span className="count-badge">{entities.length}</span></h3>
      </header>
      <label className="scene-search"><Search size={13} /><span className="visually-hidden">Filter scene objects</span><input type="search" placeholder="Find an object…" value={search} onChange={(event) => setSearch(event.currentTarget.value)} /></label>
      <ul className="bodies" aria-label="Scene objects">
        {visibleEntities.map((entity) => {
          return (
            <li key={entity.id}>
              <button
                type="button"
                data-tip={entity.id}
                aria-pressed={props.selectedEntityIds.includes(entity.id)}
                onDoubleClick={() => {
                  labStore.getState().selectEntity(entity.id);
                  labStore.getState().requestCamera({ kind: "object", entityId: entity.id });
                }}
                onClick={() => {
                  // Clicking the selected object again clears the selection.
                  labStore.getState().selectEntity(props.selectedEntityIds.length === 1 && props.selectedEntityIds[0] === entity.id ? null : entity.id);
                  if (window.matchMedia("(max-width: 1100px)").matches) {
                    props.onClose();
                  }
                }}
              >
                <OutlineIcon entity={entity} scene={props.scene} ballColours={ballColours} />
                <span>{objectName(entity.id)}<small>{heldBodyIds.includes(entity.id) ? "Held" : objectSummary(entity)}</small></span>
              </button>
            </li>
          );
        })}
        {entities.length > 0 && visibleEntities.length === 0 && <li className="outline-empty" role="status">No matching objects.</li>}
      </ul>
    </aside>
  );
}, (before, after) => before.scene === after.scene && before.selectedEntityIds === after.selectedEntityIds);
