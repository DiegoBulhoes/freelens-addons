import { observer } from "mobx-react";
import { keyOf } from "../api/clusters/replica-sets";
import { readMongoPerformance } from "../api/performance/mongodb";
import { DatabaseMetrics } from "../components/database-metrics";
import { MongoDBStyles } from "../components/styles";
import { paramText, type RouteProps } from "../hooks/route-params";
import { useInventory } from "../hooks/use-inventory";

export const PerformancePage = observer(
  ({ params, openDatabase }: RouteProps & { openDatabase: (key: string) => void }) => {
    const { rows } = useInventory();
    const namespace = paramText(params, "namespace");
    const name = paramText(params, "name");

    return (
      <div className="MongoDB MongoDB-page">
        <MongoDBStyles />
        <h1 className="MongoDB-page__headline">Metrics</h1>
        <DatabaseMetrics
          databases={rows.map(({ rs, members, health }) => ({
            key: keyOf(rs),
            namespace: rs.getNs() ?? "",
            name: rs.getName(),
            uid: rs.metadata.uid,
            up: members.some(({ ready, arbiter }) => ready && !arbiter),
            health,
            instances: members.map(({ name }) => name),
            claims: members.flatMap(({ pvc }) => pvc ?? []),
          }))}
          requestedKey={namespace && name ? `${namespace}/${name}` : ""}
          target={paramText(params, "target")}
          read={async (key, signal) => {
            const own = rows.filter(({ rs }) => keyOf(rs) === key);
            return (await readMongoPerformance(own, signal))[key] ?? [];
          }}
          openDatabase={openDatabase}
        />
      </div>
    );
  },
);
