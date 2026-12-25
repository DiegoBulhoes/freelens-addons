import { observer } from "mobx-react";
import { clusterRows } from "../api/overview/attention";
import { cnpgPerformance } from "../api/performance/cnpg";
import { keyOf } from "../api/shared/navigation";
import { DatabaseMetrics } from "../components/database-metrics";
import { CNPGStyles } from "../components/styles";
import { paramText, type RouteProps } from "../hooks/route-params";
import { useCnpgStores } from "../hooks/use-cnpg-stores";

export const PerformancePage = observer(
  ({ params, openDatabase }: RouteProps & { openDatabase: (key: string) => void }) => {
    const stores = useCnpgStores("performance");
    const rows = clusterRows(stores, Date.now());
    const namespace = paramText(params, "namespace");
    const name = paramText(params, "name");

    return (
      <div className="CNPG CNPG-page">
        <CNPGStyles />
        <h1 className="CNPG-page__headline">Metrics</h1>
        <DatabaseMetrics
          databases={rows.map(({ cluster, health }) => ({
            key: keyOf(cluster),
            namespace: cluster.getNs() ?? "",
            name: cluster.getName(),
            uid: cluster.metadata.uid,
            up: (cluster.status?.readyInstances ?? 0) > 0,
            health,
            instances: cluster.status?.instanceNames ?? [],
            claims: cluster.status?.healthyPVC ?? [],
          }))}
          requestedKey={namespace && name ? `${namespace}/${name}` : ""}
          target={paramText(params, "target")}
          read={async (key, signal) => {
            const own = rows.filter(({ cluster }) => keyOf(cluster) === key);
            return (await cnpgPerformance(own, stores.pods ?? [], signal, true))[key] ?? [];
          }}
          openDatabase={openDatabase}
        />
      </div>
    );
  },
);
