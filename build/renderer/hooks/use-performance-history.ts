import { useEffect, useState } from "react";
import { startHistory } from "../api/performance/history";
import {
  type HistoryView,
  resolveHistory,
  watchHistory,
} from "../api/performance/prometheus-history";

export function usePerformanceHistory(
  resource: string,
  namespace: string,
  pods: string[],
  claims: string[],
) {
  const key = JSON.stringify([
    resource,
    namespace,
    [...new Set(pods)].sort((left, right) => left.localeCompare(right)),
    [...new Set(claims)].sort((left, right) => left.localeCompare(right)),
  ]);
  const enabled = Boolean(resource && namespace && (pods.length || claims.length));
  const initial: HistoryView = { status: enabled ? "loading" : "idle", samples: [] };
  const [history, setHistory] = useState<{ key: string; view: HistoryView }>({
    key,
    view: initial,
  });
  if (history.key !== key) setHistory({ key, view: initial });

  useEffect(() => {
    if (!enabled) return;
    const [resourceId, ns, names, volumes] = JSON.parse(key) as [
      string,
      string,
      string[],
      string[],
    ];
    return watchHistory(
      () => startHistory(ns, names, volumes, Date.now(), resourceId),
      (result) =>
        setHistory((previous) =>
          previous.key === key ? { key, view: resolveHistory(previous.view, result) } : previous,
        ),
    );
  }, [enabled, key]);
  return history.key === key ? history.view : initial;
}
