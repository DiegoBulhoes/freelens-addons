import { observer } from "mobx-react";
import { keyOf } from "../api/objects/rows";
import { redisPerformance } from "../api/performance/redis";
import { DatabaseMetrics } from "../components/database-metrics";
import { RedisStyles } from "../components/styles";
import { paramText, type RouteProps } from "../hooks/route-params";
import { useInventory } from "../hooks/use-inventory";

export const PerformancePage = observer(
  ({ params, openDatabase }: RouteProps & { openDatabase: (key: string) => void }) => {
    const { rows } = useInventory();

    return (
      <div className="Redis Redis-page">
        <RedisStyles />
        <h1 className="Redis-page__headline">Metrics</h1>
        <DatabaseMetrics
          databases={rows.map(({ object, kind, nodes, health }) => ({
            key: keyOf(object),
            namespace: object.getNs() ?? "",
            name: object.getName(),
            kind,
            uid: object.metadata.uid,
            up: nodes.some(({ ready }) => ready),
            health,
            instances: nodes.map(({ name }) => name),
            claims: nodes.flatMap(({ claim }) => claim ?? []),
          }))}
          requestedKey={paramText(params, "key")}
          target={paramText(params, "target")}
          read={async (key, signal) => {
            const own = rows.filter(({ object }) => keyOf(object) === key);
            return (await redisPerformance(own, signal))[key]?.readings ?? [];
          }}
          openDatabase={openDatabase}
        />
      </div>
    );
  },
);
