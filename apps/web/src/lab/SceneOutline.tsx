import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { TEXT_LIMIT, type Joint, type SceneDefinition } from "@eureka/contracts";
import { isPlanet, isPoint, particleOf, sceneObjects, type EditorObject } from "./field-objects.js";
import { ChevronDown, ChevronRight, Crosshair, Layers, Pencil, Search } from "../icons.js";
import { useStore } from "zustand";
import { labStore } from "./store.js";
// Supplies the same colours the canvas draws each object in.
import { bodyTone, colorPigment, isQuay } from "./materials.js";
import { ballShapeOf, isAxle, isPulley } from "./authoring.js";
import { opticKind } from "./optic-objects.js";
import { ObjectIcon } from "./ObjectIcons.js";
// Supplies readable object names and kinds.
import { GROUP_NAMES, GROUPS, objectName, objectSummary, type Group } from "./lab-messages.js";
import { defaultName } from "./names.js";
import { NameInput } from "./NameInput.js";
import type { ContextMenuRequest } from "./renderer.js";

// A small drawing in the object's canvas colour: a ball in its own colour and shape, a box, a surface, a target as it looks before a hit.
export function OutlineIcon({ entity, scene, ballColours, size = 24 }: { entity: EditorObject | Joint; scene: SceneDefinition; ballColours: ReadonlyMap<string, number>; size?: number }) {
  if (entity.kind === "spring" || entity.kind === "rod" || entity.kind === "rope" || entity.kind === "pin" || entity.kind === "target") {
    return <ObjectIcon kind={entity.kind} size={size} />;
  }

  if (entity.kind === "optic") {
    return <ObjectIcon kind={opticKind(entity.element)} size={size} />;
  }

  if (entity.kind === "text") {
    return <ObjectIcon kind="text" size={size} />;
  }

  if (entity.kind === "region") {
    return <ObjectIcon kind={entity.region.electricFieldNewtonsPerCoulomb === undefined ? "magnetic-region" : "electric-region"} size={size} />;
  }

  const ballCharge = entity.shape.kind === "circle" ? entity.chargeCoulombs ?? 0 : 0;
  const special = particleOf(entity) ?? (isPoint(entity) ? "satellite" : isPlanet(entity) ? "planet" : ballCharge < 0 ? "negative-ball" : ballCharge > 0 ? "charged-ball" : undefined);
  const own = entity.color === undefined ? undefined : colorPigment(entity.color).fill;
  const mirrored = "mirrored" in entity && entity.mirrored === true;

  if (special !== undefined) {
    return <ObjectIcon kind={special} size={size} color={own} />;
  }

  if (entity.kind === "static") {
    const kind = entity.shape.kind === "track" ? "trackSlope" : isQuay(entity) ? "ground" : entity.id.toLowerCase().includes("ramp") ? "ramp" : "platform";
    return <ObjectIcon kind={kind} size={size} color={own} mirrored={mirrored} />;
  }

  if (isPulley(scene, entity)) {
    const carriesRope = (scene.joints ?? []).some((joint) => joint.kind === "rope" && (joint.pulley?.bodyId === entity.id || joint.bodyAId === entity.id || joint.bodyBId === entity.id));
    return <ObjectIcon kind={carriesRope ? "pulley" : "wheel"} size={size} />;
  }

  // Until the canvas has given a ball its colour, it is the one the ball's place in the scene will get.
  const color = bodyTone(entity, ballColours.get(entity.id) ?? scene.bodies.filter((body) => body.kind === "dynamic").findIndex((body) => body.id === entity.id)).rim;
  return <ObjectIcon kind={entity.shape.kind === "circle" ? ballShapeOf(entity.momentOfInertiaKilogramMetersSquared, entity.massKilograms, entity.shape.radiusMeters) : "box"} size={size} color={color} mirrored={mirrored} />;
}

// A list this short, or of one kind, has no headings.
const UNGROUPED_OBJECTS = 7;
// A scene with more objects than this starts with its groups folded.
const OPEN_OBJECTS = 20;

// The object library's group for what the object is now.
function groupOf(entity: EditorObject | Joint, scene: SceneDefinition): Group {
  if (entity.kind === "target") {
    return "surfaces";
  }

  if (entity.kind !== "dynamic" && entity.kind !== "static") {
    return entity.kind === "region" ? "fields" : entity.kind === "optic" ? "light" : entity.kind === "text" ? "writing" : "connectors";
  }

  if ((entity.shape.kind === "circle" && (entity.chargeCoulombs ?? 0) !== 0) || particleOf(entity) !== undefined || isPoint(entity) || isPlanet(entity)) {
    return "fields";
  }

  return entity.kind === "static" ? "surfaces" : isPulley(scene, entity) ? "connectors" : "bodies";
}

function toggled(groups: ReadonlySet<Group>, group: Group): ReadonlySet<Group> {
  return new Set(GROUPS.filter((other) => groups.has(other) !== (other === group)));
}

// List the current scene independently of the property form and canvas lifetime.
// It redraws only when the scene or selection changes, not on every readout of a running scene.
export const SceneOutline = memo(function SceneOutline(props: {
  scene: SceneDefinition;
  selectedEntityIds: readonly string[];
  hasBegun: boolean;
  // Whether the list is on screen, not behind the object library.
  shown: boolean;
  // The row whose name is being changed; onRename ends it, with null when the name stays.
  renamingId: string | null;
  // Missing while the scene is locked.
  onStartRename: ((entityId: string) => void) | undefined;
  onRename(entityId: string, text: string | null): void;
  onDelete(entityIds: readonly string[]): void;
  onContextMenu(request: ContextMenuRequest): void;
  onClose(): void;
}) {
  const ballColours = useStore(labStore, (state) => state.ballColours);
  const followedId = useStore(labStore, (state) => state.followedId);
  // Group by kind so related objects sit together: balls, then surfaces, then targets, then joints. A pulley's own pin is part of the pulley.
  const entities = [
    ...props.scene.bodies.filter((body) => body.kind === "dynamic"),
    ...props.scene.bodies.filter((body) => body.kind === "static"),
    ...props.scene.triggers,
    ...sceneObjects(props.scene).filter((object) => object.kind === "region"),
    ...sceneObjects(props.scene).filter((object) => object.kind === "optic"),
    ...sceneObjects(props.scene).filter((object) => object.kind === "text"),
    ...(props.scene.joints ?? []).filter((joint) => !isAxle(props.scene, joint)),
  ];
  const [search, setSearch] = useState("");
  const wanted = search.trim().toLowerCase();
  const visibleEntities = entities.filter(({ id }) => id === props.renamingId || [objectName(id), defaultName(id)].some((name) => name.toLowerCase().includes(wanted)));
  const searching = search.trim() !== "";
  const primaryId = props.selectedEntityIds.at(-1);
  const groups = new Map(entities.map((entity) => [entity.id, groupOf(entity, props.scene)]));
  const grouped = entities.length > UNGROUPED_OBJECTS && new Set(groups.values()).size > 1;
  // Null while the scene is empty: what comes next starts afresh.
  const [folded, setFolded] = useState<ReadonlySet<Group> | null>(null);
  // A search opens every group and leaves the folding above as it was.
  const [searchFolded, setSearchFolded] = useState<ReadonlySet<Group>>(new Set());
  const closed = searching ? searchFolded : folded;

  if ((folded === null) !== (entities.length === 0)) {
    setFolded(entities.length === 0 ? null : new Set(grouped && entities.length > OPEN_OBJECTS ? GROUPS : []));
  }

  // Something picked elsewhere opens its group, once the scene has it.
  const [revealedId, setRevealedId] = useState(primaryId);
  const primaryGroup = primaryId === undefined ? undefined : groups.get(primaryId);

  if (primaryId !== revealedId && (primaryId === undefined || primaryGroup !== undefined)) {
    setRevealedId(primaryId);

    if (primaryGroup !== undefined && folded?.has(primaryGroup) && !(searching && visibleEntities.some(({ id }) => id === primaryId))) {
      setFolded(toggled(folded, primaryGroup));
    }
  }

  const rows = !grouped ? visibleEntities : GROUPS.flatMap((group) => {
    const members = visibleEntities.filter(({ id }) => groups.get(id) === group);
    return members.length === 0 ? [] : [{ group, count: members.length }, ...(closed?.has(group) ? members.filter(({ id }) => id === props.renamingId) : members)];
  });
  const outlineRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  // Something picked elsewhere comes into view, in the middle of the list.
  useLayoutEffect(() => {
    const list = listRef.current;
    const row = revealedId === undefined || !props.shown ? null : list?.querySelector(`[data-id="${CSS.escape(revealedId)}"]`);

    if (list === null || row === null || row === undefined) {
      return;
    }

    const [seen, wanted] = [list.getBoundingClientRect(), row.getBoundingClientRect()];

    if (wanted.top < seen.top || wanted.bottom > seen.bottom) {
      list.scrollTop += wanted.top - seen.top - (seen.height - wanted.height) / 2;
    }
  }, [revealedId, props.shown]);

  useEffect(() => {
    // Opening from the Scene button moves focus; the initial desktop layout does not.
    if (!props.shown || document.activeElement?.getAttribute("aria-controls") !== "editor-panels") {
      return;
    }
    const outline = outlineRef.current;
    const selectedButton = outline?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]');
    const firstButton = outline?.querySelector<HTMLButtonElement>(".bodies button");

    (selectedButton ?? firstButton)?.focus();
  }, [props.shown]);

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
        } else if ((event.key === "Delete" || event.key === "Backspace") && !(event.target instanceof HTMLInputElement) && !event.repeat && props.selectedEntityIds.length > 0) {
          event.preventDefault();
          props.onDelete(props.selectedEntityIds);
          // The row that had the focus is gone; Undo is still heard from here.
          listRef.current?.focus();
        }
      }}
    >
      <header className="outline-heading">
        <h3 id="scene-outline-title"><Layers size={14} />Scene objects <span className="count-badge">{entities.length}</span></h3>
      </header>
      <label className="scene-search"><Search size={13} /><span className="visually-hidden">Filter scene objects</span><input type="search" placeholder="Find an object…" value={search} onChange={(event) => { setSearch(event.currentTarget.value); setSearchFolded(new Set()); }} /></label>
      <ul ref={listRef} tabIndex={-1} className="bodies" aria-label="Scene objects">
        {rows.map((entity) => {
          if ("group" in entity) {
            const { group, count } = entity;
            const open = !closed?.has(group);
            return (
              <li key={group} className="outline-group">
                <button
                  type="button"
                  aria-expanded={open}
                  data-holds-selection={!open && props.selectedEntityIds.some((id) => groups.get(id) === group) || undefined}
                  onClick={() => (searching ? setSearchFolded : setFolded)(toggled(closed ?? new Set(), group))}
                >
                  {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  {GROUP_NAMES[group]} <small>{count}</small>
                </button>
              </li>
            );
          }

          return entity.id === props.renamingId ? (
            <li key={entity.id}>
              <div className="is-renaming">
                <OutlineIcon entity={entity} scene={props.scene} ballColours={ballColours} />
                <span>
                  <NameInput name={objectName(entity.id)} limit={entity.kind === "text" ? TEXT_LIMIT : undefined} onDone={(text, byKey) => {
                    props.onRename(entity.id, text);

                    if (byKey) {
                      requestAnimationFrame(() => listRef.current?.querySelector<HTMLButtonElement>(`button[data-id="${CSS.escape(entity.id)}"]`)?.focus());
                    }
                  }} />
                  <small>{objectSummary(entity, props.hasBegun)}</small>
                </span>
              </div>
            </li>
          ) : (
            <li
              key={entity.id}
              onContextMenu={(event) => {
                event.preventDefault();

                if (!props.selectedEntityIds.includes(entity.id)) {
                  labStore.getState().selectEntity(entity.id);
                }

                props.onContextMenu({ entityId: entity.id, clientX: event.clientX, clientY: event.clientY, positionMeters: null });
              }}
            >
              <button
                type="button"
                data-id={entity.id}
                data-tip={objectName(entity.id)}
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
                <span>
                  <b onDoubleClick={props.onStartRename && ((event) => {
                    // The rest of the row goes to the object.
                    event.stopPropagation();
                    props.onStartRename?.(entity.id);
                  })}>{objectName(entity.id)}</b>
                  <small>{objectSummary(entity, props.hasBegun)}</small>
                </span>
              </button>
              {props.onStartRename && <button type="button" className="rename-button" aria-label="Rename" data-tip="Rename" onClick={() => props.onStartRename?.(entity.id)}><Pencil size={15} /></button>}
              {entity.id === followedId && <button type="button" className="follow-button" aria-label={`Stop following ${objectName(entity.id)}`} data-tip="Stop following" onClick={() => labStore.setState({ followedId: null })}><Crosshair size={16} /></button>}
            </li>
          );
        })}
        {entities.length > 0 && visibleEntities.length === 0 && <li className="outline-empty" role="status">No matching objects.</li>}
      </ul>
    </aside>
  );
}, (before, after) => before.scene === after.scene && before.selectedEntityIds === after.selectedEntityIds && before.shown === after.shown && before.hasBegun === after.hasBegun && before.onDelete === after.onDelete && before.renamingId === after.renamingId && (before.onStartRename === undefined) === (after.onStartRename === undefined));
