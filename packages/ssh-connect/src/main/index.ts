import { Common, Main } from "@freelensapp/extensions";
import { observable } from "mobx";
import { channels } from "../common/profiles";
import { CatalogProbe } from "./catalog-probe";
import { Connections } from "./connections";
import { savedConnections } from "./saved-connections";

class SshConnectIpc extends Main.Ipc {}

export default class SshConnectExtension extends Main.LensExtension {
  private readonly probe = new CatalogProbe();
  private disposeConnections?: () => void;

  protected override onActivate(): void {
    const register: Parameters<CatalogProbe["activate"]>[1] = (sourceId, cluster) => {
      const entity = new Common.Catalog.KubernetesCluster(cluster);
      this.addCatalogSource(sourceId, observable.array([entity], { deep: false }));
      return () => this.removeCatalogSource(sourceId);
    };
    this.probe.activate(this.name, register);

    const connections = new Connections(({ id, name, path, context }) =>
      register(id, {
        metadata: { uid: `ssh-connect-${id}`, name, source: this.name, labels: {} },
        spec: { kubeconfigPath: path, kubeconfigContext: context },
        status: { phase: "disconnected" },
      }),
    );
    const dispose = () => connections.dispose();
    process.once("exit", dispose);
    this.disposeConnections = () => {
      process.off("exit", dispose);
      dispose();
    };

    const ipc = SshConnectIpc.createInstance(this);
    const saved = savedConnections(() => this.getExtensionFileFolder());
    ipc.handle(channels.load, () => saved.load());
    ipc.handle(channels.save, (_event, profiles: unknown) => saved.save(profiles));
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
  }

  protected override onDeactivate(): void {
    try {
      this.disposeConnections?.();
    } finally {
      this.disposeConnections = undefined;
      this.probe.deactivate();
    }
  }
}
