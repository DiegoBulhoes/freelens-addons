import { Common } from "@freelensapp/extensions";
import { GROUPS, type GroupItem } from "./groups";

const { CatalogCategory, CatalogEntity, categoryVersion } = Common.Catalog;

type Column = Common.Catalog.CategoryColumnRegistration;

/** A group as an item of the catalog, so it can be opened and pinned as a cluster is. */
export class ClusterGroup extends CatalogEntity {
  readonly apiVersion = `${GROUPS.group}/v1alpha1`;
  readonly kind = GROUPS.kind;
}

export const groupEntity = ({ uid, name, background }: GroupItem) =>
  new ClusterGroup({
    metadata: { uid, name, source: "groups", labels: {} },
    status: { phase: "available" },
    spec: { icon: { material: "folder", background } },
  });

/** Both processes need it: main drops the entities of a kind without a category. */
export function groupCategory(
  entityClass: typeof ClusterGroup = ClusterGroup,
  displayColumns: Column[] = [],
) {
  return new (class extends CatalogCategory {
    readonly apiVersion = "catalog.k8slens.dev/v1alpha1";
    readonly kind = "CatalogCategory";
    readonly metadata = {
      name: "Groups",
      icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M10 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8z"/></svg>',
    };
    readonly spec = {
      group: GROUPS.group,
      versions: [categoryVersion("v1alpha1", entityClass)],
      names: { kind: GROUPS.kind },
      displayColumns,
    };
  })();
}
