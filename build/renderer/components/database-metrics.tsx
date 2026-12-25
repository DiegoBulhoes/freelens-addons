import { useEffect, useState } from "react";
import { displaySeries, type Reading } from "../api/performance/samples";
import { usePerformance } from "../hooks/use-performance";
import { usePerformanceHistory } from "../hooks/use-performance-history";
import { measured } from "./metric-plot";
import { MetricsSelect, PerformanceCharts } from "./performance";

export interface MetricsDatabase {
  key: string;
  namespace: string;
  name: string;
  /** What tells it from another of the same name. */
  kind?: string;
  uid?: string;
  /** Some instance answers. */
  up: boolean;
  health: { tone: string; reason: string };
  instances: string[];
  claims: string[];
}

const priority = ({ up, health }: MetricsDatabase) => Number(up) * 2 + Number(health.tone === "ok");

/** The Metrics page under its title: the database asked for, or the first that has samples. */
export function DatabaseMetrics({
  databases,
  requestedKey,
  target,
  read,
  openDatabase,
}: {
  databases: MetricsDatabase[];
  requestedKey: string;
  target: string;
  read: (key: string, signal: AbortSignal) => Promise<Reading[]>;
  openDatabase: (key: string) => void;
}) {
  const [period, setPeriod] = useState<number>();
  const [tried, setTried] = useState<string[]>([]);
  const candidates = [...databases].sort(
    (a, b) =>
      priority(b) - priority(a) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key),
  );
  const database = requestedKey
    ? candidates.find(({ key }) => key === requestedKey)
    : (candidates.find(({ key }) => !tried.includes(key)) ?? candidates[0]);
  const key = database?.key ?? "";
  const { history, at, started } = usePerformance(
    key,
    async (signal) => ({ [key]: await read(key, signal) }),
    (latest) => latest[key] ?? [],
  );
  const prometheus = usePerformanceHistory(
    database ? JSON.stringify([key, database.uid]) : "",
    database?.namespace ?? "",
    database?.instances ?? [],
    database?.claims ?? [],
  );

  const canTryAnother =
    !requestedKey && candidates.some((other) => other.key !== key && !tried.includes(other.key));
  const waiting = prometheus.status === "loading" || history.length < 2;
  const hasSamples =
    prometheus.samples.length > 0 ||
    displaySeries(history).some(({ points }) => points.some(measured));
  useEffect(() => {
    if (!canTryAnother || waiting || hasSamples) return;
    setTried((previous) => (previous.includes(key) ? previous : [...previous, key]));
  }, [canTryAnother, waiting, hasSamples, key]);

  const picker = candidates.length > 0 && (
    <MetricsSelect
      label="Database"
      value={key}
      options={candidates.map(({ key, namespace, name, kind }) => ({
        value: key,
        label: `${namespace} / ${name}${kind ? ` · ${kind}` : ""}`,
      }))}
      onChange={(next) => {
        if (next !== key) openDatabase(next);
      }}
    />
  );

  if (!database) {
    return (
      <>
        {picker}
        <p role="status">
          {requestedKey
            ? "Resource unavailable in the selected namespace."
            : "No database resources available."}
        </p>
      </>
    );
  }

  return (
    <PerformanceCharts
      key={JSON.stringify([key, target])}
      history={history}
      prometheus={prometheus}
      period={period}
      setPeriod={setPeriod}
      started={started}
      at={at}
      target={target || undefined}
      database={picker}
      instances={database.instances}
      reason={database.health.tone === "ok" ? undefined : database.health.reason}
    />
  );
}
