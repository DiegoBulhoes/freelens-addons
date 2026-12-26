import { Common, Main } from "@freelensapp/extensions";
import { observable } from "mobx";
import { type Connection, connectionCategory, connectionEntity } from "../common/connection-entity";
import { channels, type SavedProfile } from "../common/profiles";
import { CatalogProbe } from "./catalog-probe";
import { Clusters } from "./clusters";
import { Connections, sessionId } from "./connections";
import { savedConnections } from "./saved-connections";

class SshConnectIpc extends Main.Ipc {}

export default class SshConnectExtension extends Main.LensExtension {
  private readonly probe = new CatalogProbe();
  private disposeConnections?: () => void;
  private removeCategory?: () => void;

  protected override onActivate(): void {
    const register: ConstructorParameters<typeof Clusters>[1] = (sourceId, cluster) => {
      const entity = new Common.Catalog.KubernetesCluster(cluster);
      this.addCatalogSource(sourceId, observable.array([entity], { deep: false }));
      return {
        remove: () => this.removeCatalogSource(sourceId),
        disconnect: () =>
          void entity
            .disconnect()
            .catch((error: unknown) => Common.logger.warn("[ssh-connect]", error)),
      };
    };
    this.probe.activate(this.name, (sourceId, cluster) => register(sourceId, cluster).remove);
    const clusters = new Clusters(this.name, register);

    const items = observable.array<Connection>([], { deep: false });
    let profiles: SavedProfile[] = [];
    const show = () => {
      items.replace(
        profiles.map((entry) =>
          connectionEntity(
            sessionId(entry, entry.context),
            entry,
            connections.status(entry, entry.context),
            this.name,
          ),
        ),
      );
      clusters.show(profiles);
    };

    const connections = new Connections((session) => clusters.open(session), show);
    const dispose = () => {
      profiles = [];
      connections.dispose();
      clusters.dispose();
    };
    process.once("exit", dispose);
    this.disposeConnections = () => {
      process.off("exit", dispose);
      dispose();
    };

    const ipc = SshConnectIpc.createInstance(this);
    const saved = savedConnections(() => this.getExtensionFileFolder());
    const load = async () => {
      profiles = await saved.load();
      show();
      return profiles;
    };
    ipc.handle(channels.load, load);
    ipc.handle(channels.save, async (_event, next: unknown) => {
      await saved.save(next);
      await load();
    });
    ipc.handle(channels.contexts, (_event, profile: unknown) => connections.contexts(profile));
    ipc.handle(channels.connect, (_event, profile: unknown, context: unknown, name: unknown) =>
      connections.connect(profile, context, name),
    );
    ipc.handle(channels.disconnect, (_event, profile: unknown, context: unknown) =>
      connections.disconnect(profile, context),
    );
    ipc.handle(channels.status, (_event, profile: unknown, context: unknown) =>
      connections.status(profile, context),
    );

    const remove = Main.Catalog.catalogCategories.add(connectionCategory());
    this.addCatalogSource("connections", items);
    this.removeCategory = () => {
      this.removeCatalogSource("connections");
      remove();
    };
    void load().catch((error: unknown) => Common.logger.error("[ssh-connect]", error));
  }

  protected override onDeactivate(): void {
    try {
      this.disposeConnections?.();
    } finally {
      this.disposeConnections = undefined;
      this.removeCategory?.();
      this.removeCategory = undefined;
      this.probe.deactivate();
    }
  }
}
