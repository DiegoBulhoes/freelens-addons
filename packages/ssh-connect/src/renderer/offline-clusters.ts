import type { Common, Renderer } from "@freelensapp/extensions";
import { autorun } from "mobx";
import { OFFLINE_CONTEXT } from "../common/profiles";

type Entity = Common.Catalog.CatalogEntity;
type Registry = typeof Renderer.Catalog.catalogEntities;
type Category = NonNullable<ReturnType<typeof Renderer.Catalog.catalogCategories.getForGroupKind>>;

export const isOffline = (entity: Pick<Entity, "spec">) =>
  entity.spec?.kubeconfigContext === OFFLINE_CONTEXT;

export const connectionId = (clusterId: string) =>
  clusterId.replace(/^ssh-connect-/u, "ssh-connection-");

/** An offline cluster has no API to open, so opening it runs its connection instead. */
export function openOfflineClusters(options: {
  registry: Registry;
  clusters: Category;
  navigate: (path: string) => void;
  path: () => string;
}): (() => void)[] {
  const { registry, clusters } = options;
  const connect = (cluster: Entity) => {
    const connection = registry.getById(connectionId(cluster.getId()));
    void connection?.onRun?.({ navigate: options.navigate, setCommandPaletteContext: () => {} });
  };

  const stopRun = registry.addOnBeforeRun((event) => {
    if (!isOffline(event.target)) return;
    event.preventDefault();
    connect(event.target);
  });

  // The host's own Connect goes straight to the cluster's page.
  const onMenu: Parameters<typeof clusters.on<"contextMenuOpen">>[1] = (entity, { menuItems }) => {
    if (!isOffline(entity)) return;
    const item = menuItems.find(({ title }) => title === "Connect");
    if (item) item.onClick = () => connect(entity);
  };
  clusters.on("contextMenuOpen", onMenu);

  const stopLeaving = autorun(() => {
    const lost = [...registry.entities.values()].find(
      (entity) => isOffline(entity) && options.path() === `/cluster/${entity.getId()}`,
    );
    if (!lost) return;
    options.navigate("/catalog");
    // Its page asks Freelens to connect to it, which would leave it connecting.
    void (lost as Common.Catalog.KubernetesCluster).disconnect();
  });

  return [stopRun, () => void clusters.off("contextMenuOpen", onMenu), stopLeaving];
}
