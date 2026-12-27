// The names of the things in a scene: the one a learner gave, or else one made from the ID, which stays the stable reference. A text
// goes by its own words.
import { OBJECT_NAME_LIMIT, type SceneDefinition } from "@eureka/contracts";

interface Named {
  readonly id: string;
  readonly name?: string;
}

// "platform-1" reads as "Platform 1".
export function defaultName(id: string): string {
  const words = id.replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export const nameOf = ({ id, name }: Named): string => name ?? defaultName(id);

export function namedThings(scene: SceneDefinition): readonly Named[] {
  return [...scene.bodies, ...scene.triggers, ...(scene.regions ?? []), ...(scene.joints ?? []), ...(scene.optics ?? []), ...(scene.texts ?? []).map(({ id, text }) => ({ id, name: text }))];
}

// What a typed text sets; undefined is the default name again.
export function typedName(id: string, text: string): string | undefined {
  const name = text.replace(/\s+/g, " ").trim().slice(0, OBJECT_NAME_LIMIT).trim();
  return name === "" || name === defaultName(id) ? undefined : name;
}

export function withName<T extends Named>(thing: T, name: string | undefined): T {
  const copy: T & { name?: string } = { ...thing };

  if (name === undefined) {
    delete copy.name;
  } else {
    copy.name = name;
  }

  return copy;
}

export function renameInScene(scene: SceneDefinition, id: string, name: string | undefined): SceneDefinition {
  const renamed = <T extends Named>(things: readonly T[]): T[] => things.map((thing) => thing.id === id ? withName(thing, name) : thing);
  return {
    ...scene,
    bodies: renamed(scene.bodies),
    triggers: renamed(scene.triggers),
    ...(scene.regions === undefined ? {} : { regions: renamed(scene.regions) }),
    ...(scene.joints === undefined ? {} : { joints: renamed(scene.joints) }),
    ...(scene.optics === undefined ? {} : { optics: renamed(scene.optics) }),
  };
}

// A copy's name: the same when it is free, else with the next free number: "Red ball" gives "Red ball 2".
export function copiedName(scene: SceneDefinition, name: string | undefined): string | undefined {
  const taken = new Set(namedThings(scene).map(nameOf));

  if (name === undefined || !taken.has(name)) {
    return name;
  }

  const [, base = name, digits = "1"] = /^(.*?)(?: (\d{1,6}))?$/.exec(name) ?? [];

  for (let number = Number(digits) + 1; ; number += 1) {
    const candidate = `${base.slice(0, OBJECT_NAME_LIMIT - String(number).length - 1)} ${number}`;

    if (!taken.has(candidate)) {
      return candidate;
    }
  }
}
