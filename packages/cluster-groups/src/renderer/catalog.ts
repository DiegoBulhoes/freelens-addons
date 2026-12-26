import type { Renderer } from "@freelensapp/extensions";
import { type Groups, groupNames } from "../common/groups";

type Category = NonNullable<ReturnType<typeof Renderer.Catalog.catalogCategories.getForGroupKind>>;

export interface NamedEntity {
  getId(): string;
  getName(): string;
}

/** By group, then by name, those without one last. All text: the host misorders text mixed with numbers. */
export function sortKey(groups: Groups, entity: NamedEntity): string[] {
  const group = groups[entity.getId()];

  return [group ? "0" : "1", group?.toLowerCase() ?? "", entity.getName()];
}

export const NO_GROUP = "No group";

export interface ClusterGroup<Entity> {
  /** Empty for the clusters in no group. */
  name: string;
  clusters: Entity[];
}

/** Each group with its clusters in the catalog, by name, though none; those in no group last. */
export function byGroup<Entity extends NamedEntity>(
  groups: Groups,
  entities: Entity[],
): ClusterGroup<Entity>[] {
  const found = new Map<string, Entity[]>(groupNames(groups).map((name) => [name, []]));
  for (const entity of entities) {
    const name = groups[entity.getId()] ?? "";
    found.set(name, [...(found.get(name) ?? []), entity]);
  }
  return [...found]
    .map(([name, clusters]) => ({
      name,
      clusters: clusters.sort((a, b) => a.getName().localeCompare(b.getName())),
    }))
    .sort((a, b) => Number(!a.name) - Number(!b.name) || a.name.localeCompare(b.name));
}

/** A group removed or renamed is gone, so the catalog shows every cluster again. */
export function shownGroup(
  chosen: string | undefined,
  groups: ClusterGroup<unknown>[],
): string | undefined {
  return groups.some(({ name }) => name === chosen) ? chosen : undefined;
}

/** The empty group is the clusters in none; undefined takes every cluster. */
export const inGroup = (groups: Groups, group: string | undefined, id: string): boolean =>
  group === undefined || (groups[id] ?? "") === group;

export function addToClusterMenu(category: Category, open: (entity: NamedEntity) => void) {
  const addItem: Parameters<typeof category.on<"contextMenuOpen">>[1] = (entity, { menuItems }) => {
    menuItems.push({ icon: "folder", title: "Set group", onClick: () => open(entity) });
  };
  category.on("contextMenuOpen", addItem);
  return () => {
    category.off("contextMenuOpen", addItem);
  };
}

export function addToAddMenu(category: Category, open: () => void) {
  const addItem: Parameters<typeof category.on<"catalogAddMenu">>[1] = ({ menuItems }) => {
    menuItems.push({ icon: "folder", title: "Add cluster group", onClick: open });
  };
  category.on("catalogAddMenu", addItem);
  return () => {
    category.off("catalogAddMenu", addItem);
  };
}
