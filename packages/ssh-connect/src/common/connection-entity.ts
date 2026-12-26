import { Common } from "@freelensapp/extensions";
import { CONNECTIONS, type ConnectionStatus, catalogName, type SavedProfile } from "./profiles";

const { CatalogCategory, CatalogEntity, categoryVersion } = Common.Catalog;

type Column = Common.Catalog.CategoryColumnRegistration;

/** A saved connection as an item of the catalog, there also while its cluster is not. */
export class Connection extends CatalogEntity<
  Common.Catalog.CatalogEntityMetadata,
  ConnectionStatus,
  { entry: SavedProfile; clusterId: string; icon: { material: string } }
> {
  readonly apiVersion = `${CONNECTIONS.group}/v1alpha1`;
  readonly kind = CONNECTIONS.kind;
}

export const connectionEntity = (
  id: string,
  entry: SavedProfile,
  status: ConnectionStatus,
  source: string,
) =>
  new Connection({
    metadata: {
      uid: `ssh-connection-${id}`,
      name: catalogName(entry.context, entry.destination, entry.name),
      source,
      // Freelens shows and searches the labels, so the context stays out of them.
      labels: { server: entry.destination },
    },
    status,
    spec: { entry, clusterId: `ssh-connect-${id}`, icon: { material: "dns" } },
  });

/** Both processes need it: main drops the entities of a kind without a category. */
export function connectionCategory(
  entityClass: typeof Connection = Connection,
  displayColumns: Column[] = [],
) {
  return new (class extends CatalogCategory {
    readonly apiVersion = "catalog.k8slens.dev/v1alpha1";
    readonly kind = "CatalogCategory";
    readonly metadata = {
      name: "SSH Connect",
      icon: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M20 13H4a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1v-6a1 1 0 0 0-1-1zM7 19a2 2 0 1 1 0-4 2 2 0 0 1 0 4zM20 3H4a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1V4a1 1 0 0 0-1-1zM7 9a2 2 0 1 1 0-4 2 2 0 0 1 0 4z"/></svg>',
    };
    readonly spec = {
      group: CONNECTIONS.group,
      versions: [categoryVersion("v1alpha1", entityClass)],
      names: { kind: CONNECTIONS.kind },
      displayColumns,
    };
  })();
}
