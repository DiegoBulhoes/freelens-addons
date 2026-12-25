import type { Common } from "@freelensapp/extensions";
import { createProbeConfig } from "./probe-config";

type ClusterData = ConstructorParameters<typeof Common.Catalog.KubernetesCluster>[0];
type Register = (sourceId: string, cluster: ClusterData) => () => void;

export class CatalogProbe {
  private dispose?: () => void;

  activate(source: string, register: Register): void {
    if (process.env.FREELENS_SSH_CONNECT_CATALOG_PROBE !== "1" || this.dispose) {
      return;
    }

    const config = createProbeConfig();

    try {
      const unregister = register("catalog-probe", {
        metadata: {
          uid: "freelens-addons-ssh-connect-catalog-probe",
          name: "SSH Connect catalog probe",
          source,
          labels: {},
        },
        spec: { kubeconfigPath: config.path, kubeconfigContext: config.context },
        status: { phase: "disconnected" },
      });

      process.once("exit", config.dispose);
      this.dispose = () => {
        try {
          unregister();
        } finally {
          process.off("exit", config.dispose);
          config.dispose();
        }
      };
    } catch (error) {
      config.dispose();
      throw error;
    }
  }

  deactivate(): void {
    const dispose = this.dispose;
    this.dispose = undefined;
    dispose?.();
  }
}
