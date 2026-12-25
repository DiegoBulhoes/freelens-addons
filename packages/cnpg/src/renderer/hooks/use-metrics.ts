import { useEffect, useState } from "react";
import { type Metrics, parseMetrics } from "../api/clusters/metrics";
import type { ClusterLike } from "../api/shared/types";
import { readMetrics } from "../api/writes/actions";

const REFRESH_MS = 30_000;

/** The primary's uptime and database sizes, from its exporter, while the drawer is open. */
export function useMetrics(cluster: ClusterLike | undefined): Metrics | undefined {
  const [sample, setSample] = useState<{ key: string; metrics: Metrics }>();
  const primary = cluster?.status?.currentPrimary;
  const key = cluster && primary ? `${cluster.getNs()}/${cluster.getName()}/${primary}` : "";

  // biome-ignore lint/correctness/useExhaustiveDependencies: key stands for the cluster and its primary.
  useEffect(() => {
    setSample(undefined);

    if (!cluster || !primary) return;

    let cancelled = false;
    const read = () =>
      void readMetrics(cluster, primary)
        .then((text) => {
          if (!cancelled) setSample({ key, metrics: parseMetrics(text) });
        })
        .catch(() => undefined);

    read();
    const timer = setInterval(read, REFRESH_MS);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [key]);

  return sample?.key === key ? sample.metrics : undefined;
}
