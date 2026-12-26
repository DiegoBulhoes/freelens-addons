import type { Common } from "@freelensapp/extensions";
import { catalogName, OFFLINE_CONTEXT, type SavedProfile } from "../common/profiles";
import { sessionId } from "./connections";
import { createProbeConfig } from "./probe-config";

type ClusterData = ConstructorParameters<typeof Common.Catalog.KubernetesCluster>[0];

export interface Registered {
  remove: () => void;
  /** Ends what Freelens keeps running for the cluster. */
  disconnect: () => void;
}

/** The catalog's clusters: one per open session, and one per saved connection without a session. */
export class Clusters {
  private online = new Set<string>();
  private ended = new Map<string, Registered>();
  private offline = new Map<string, { name: string; remove: () => void }>();
  private config?: ReturnType<typeof createProbeConfig>;

  constructor(
    private readonly source: string,
    private readonly register: (sourceId: string, cluster: ClusterData) => Registered,
  ) {}

  open({ id, name, path, context }: { id: string; name: string; path: string; context: string }) {
    this.removeOffline(id);
    const registered = this.register(id, this.data(id, name, path, context));
    this.ended.delete(id);
    this.online.add(id);
    return () => {
      this.online.delete(id);
      this.ended.set(id, registered);
      registered.remove();
    };
  }

  show(saved: SavedProfile[]): void {
    // Not on removal: a renamed session is removed and opened again, and stays connected.
    for (const { disconnect } of this.ended.values()) disconnect();
    this.ended.clear();

    const wanted = new Map(
      saved.map((entry) => [
        sessionId(entry, entry.context),
        catalogName(entry.context, entry.destination, entry.name),
      ]),
    );
    for (const [id, { name }] of this.offline) {
      if (wanted.get(id) !== name) this.removeOffline(id);
    }
    for (const [id, name] of wanted) {
      if (this.online.has(id) || this.offline.has(id)) continue;
      this.config ??= createProbeConfig(OFFLINE_CONTEXT);
      const { path, context } = this.config;
      const { remove } = this.register(`offline-${id}`, this.data(id, name, path, context));
      this.offline.set(id, { name, remove });
    }
  }

  dispose(): void {
    this.show([]);
    this.config?.dispose();
    this.config = undefined;
  }

  private removeOffline(id: string): void {
    this.offline.get(id)?.remove();
    this.offline.delete(id);
  }

  private data(id: string, name: string, path: string, context: string): ClusterData {
    return {
      metadata: { uid: `ssh-connect-${id}`, name, source: this.source, labels: {} },
      spec: { kubeconfigPath: path, kubeconfigContext: context },
      status: { phase: "disconnected" },
    };
  }
}
