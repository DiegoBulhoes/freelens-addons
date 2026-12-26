import { COLOURS, type Colour, type Colours, colourOf, completeColours } from "./colours";

export const channels = { load: "groups:load", set: "groups:set" } as const;

/** The catalog's kind for a group. */
export const GROUPS = { group: "cluster-groups.freelens-addons", kind: "ClusterGroup" } as const;

/** The group's name by the catalog entity's uid. */
export type Groups = Record<string, string>;

export const MAX_NAME = 40;

export function readGroupName(value: unknown): string {
  if (typeof value !== "string") throw new Error("The group's name must be text.");
  // Half an emoji, as a cut paste leaves, has no place in the group's uid.
  const name = value
    .replace(/\p{Surrogate}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  if (name.length > MAX_NAME) {
    throw new Error(`The group's name can have up to ${MAX_NAME} characters.`);
  }
  return name;
}

export interface Saved {
  groups: Groups;
  colours: Colours;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** A damaged file or entry reads as no group: it must not keep the catalog from opening. */
export function readSaved(text: string): Saved {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  if (!isRecord(value)) return { groups: {}, colours: {} };
  // The first files had only the groups, at the top.
  const entries = isRecord(value.groups) ? value.groups : value;
  const groups = Object.fromEntries(
    Object.entries(entries).flatMap(([uid, group]) => {
      try {
        const name = readGroupName(group);
        return name ? [[uid, name]] : [];
      } catch {
        return [];
      }
    }),
  );
  const colours = isRecord(value.colours) ? value.colours : {};
  return { groups, colours: completeColours(colours, groupNames(groups)) };
}

/** The new group of each cluster to change, by uid; empty takes it out of its group. */
export function readChanges(value: unknown): Groups {
  if (!isRecord(value)) throw new Error("The clusters to change are missing.");
  return Object.fromEntries(
    Object.entries(value).map(([uid, group]) => {
      if (!uid) throw new Error("The cluster has no id.");
      return [uid, readGroupName(group)];
    }),
  );
}

export function withChanges(groups: Groups, changes: Groups): Groups {
  const others = Object.fromEntries(Object.entries(groups).filter(([uid]) => !(uid in changes)));
  const joined = Object.entries(changes).flatMap(([uid, group]) =>
    group ? [[uid, matchingName(others, group)]] : [],
  );
  return { ...others, ...Object.fromEntries(joined) };
}

/** The colour goes to the groups the changes name; a group without clusters loses its own. */
export function withSaved(saved: Saved, changes: Groups, colour?: Colour): Saved {
  const groups = withChanges(saved.groups, changes);
  const colours = { ...saved.colours };
  if (colour) {
    for (const name of Object.values(changes)) if (name) colours[name.toLowerCase()] = colour;
  }
  return { groups, colours: completeColours(colours, groupNames(groups)) };
}

/** Members the catalog does not list now, as a disconnected one, follow the group's new name. */
export function groupChanges(
  groups: Groups,
  edited: string | undefined,
  name: string,
  selected: ReadonlySet<string>,
  listed: string[],
): Groups {
  const members = Object.keys(groups).filter((uid) => groups[uid] === edited);
  const left = new Set(listed.filter((uid) => !selected.has(uid)));
  return Object.fromEntries(
    [...members, ...selected].map((uid) => [uid, left.has(uid) ? "" : name]),
  );
}

export function groupNames(groups: Groups): string[] {
  return [...new Set(Object.values(groups))].sort((a, b) => a.localeCompare(b));
}

/** The existing spelling when only the case differs, so "prod" joins "Prod". */
export function matchingName(groups: Groups, name: string): string {
  return groupNames(groups).find((each) => each.toLowerCase() === name.toLowerCase()) ?? name;
}

export interface GroupItem {
  uid: string;
  name: string;
  background: string;
}

/** The uid follows the name, so a pinned group survives a restart and a change of its clusters. */
export const groupItems = ({ groups, colours }: Saved): GroupItem[] =>
  groupNames(groups).map((name) => ({
    uid: `cluster-group-${encodeURIComponent(name.toLowerCase())}`,
    name,
    background: COLOURS[colourOf(colours, name)],
  }));
