import { isHibernated } from "../clusters/clusters";
import { metricsPath } from "../clusters/metrics";
import type { ClusterRow } from "../overview/attention";
import { clusterLags, type ReplicaLag } from "../replication/replication";
import { keyOf } from "../shared/navigation";
import type { ClusterLike, InstanceStatus, PodLike } from "../shared/types";
import { ago, type Tone } from "../shared/verdict";
import { readInstanceStatus } from "../writes/actions";
import { formatValue } from "./metric-format";
import {
  type CardFact,
  collectionState,
  diskFact,
  inBatches,
  isCurrent,
  mib,
  numberOf,
  type Reading,
  readInfrastructure,
  type TargetPod,
  volumeIssues,
} from "./samples";

interface Sample {
  name: string;
  labels: string;
  value: number;
}

export function parseExporter(text: string): Sample[] {
  return text.split("\n").flatMap((line) => {
    const match = /^(\w+)(?:\{([^}]*)\})?\s+(\S+)/.exec(line);
    if (!match?.[1]) return [];
    const value = numberOf(match[3]);
    return value === undefined ? [] : [{ name: match[1], labels: match[2] ?? "", value }];
  });
}

const EXPORTER = "CNPG exporter";
const COUNTERS = [
  ["Commits", "commits/s", "cnpg_pg_stat_database_xact_commit"],
  ["Rollbacks", "rollbacks/s", "cnpg_pg_stat_database_xact_rollback"],
  ["WAL generated", "MiB/s", "cnpg_collector_wal_bytes"],
  ["Archives completed", "archives/interval", "cnpg_pg_stat_archiver_archived_count"],
  ["Archives failed", "archives/interval", "cnpg_pg_stat_archiver_failed_count"],
] as const;

export function exporterReadings(
  target: string,
  text: string,
  podUid?: string,
  state?: Reading["state"],
): Reading[] {
  const samples = parseExporter(text);
  const process = samples.find(({ name }) => name === "cnpg_pg_postmaster_start_time")?.value;
  const epoch = `${podUid ?? ""}/${process ?? ""}`;
  const activity = new Map<string, number>();
  for (const sample of samples) {
    if (sample.name !== "cnpg_backends_total") continue;
    const label = /(?:^|,)state="([^"]+)"/.exec(sample.labels)?.[1];
    if (label) activity.set(label, (activity.get(label) ?? 0) + sample.value);
  }
  const walSize = samples.find(
    ({ name, labels }) =>
      name === "cnpg_collector_pg_wal" && /(?:^|,)value="size"(?:,|$)/.test(labels),
  )?.value;
  const base = { target, source: EXPORTER, state };
  return [
    ...[
      ...new Set([
        "active",
        "idle",
        "idle in transaction",
        "idle in transaction (aborted)",
        "fastpath function call",
        "disabled",
        ...activity.keys(),
      ]),
    ].map((label) => ({
      ...base,
      metric: `Sessions: ${label}`,
      unit: "sessions",
      // The exporter leaves out a state no session is in.
      value: activity.get(label) ?? (activity.size ? 0 : undefined),
    })),
    { ...base, metric: "pg_wal on disk", unit: "MiB", value: mib(walSize) },
    ...COUNTERS.flatMap(([metric, unit, name]): Reading[] => {
      const matching = samples.filter((sample) => sample.name === name);
      const counter = unit === "archives/interval" ? "interval" : true;
      const divisor = unit === "MiB/s" ? 1024 ** 2 : undefined;
      if (!matching.length) return [{ ...base, metric, unit, counter, epoch, divisor }];
      return matching.map(({ value, labels }) => {
        const database = /(?:^|,)datname="([^"]+)"/.exec(labels)?.[1];
        return {
          ...base,
          target: database ? `${target} / ${database}` : target,
          metric,
          unit,
          counter,
          value,
          epoch,
          divisor,
        };
      });
    }),
  ];
}

async function readExporter(
  cluster: ClusterLike,
  name: string,
  uid: string | undefined,
  signal: AbortSignal,
) {
  try {
    const response = await fetch(`/api-kube${metricsPath(cluster, name)}`, { signal });
    if (!response.ok) throw new Error(String(response.status));
    return exporterReadings(name, await response.text(), uid);
  } catch (error) {
    return exporterReadings(name, "", uid, collectionState(error));
  }
}

/** How far each replica is behind, as the primary's status tells it. */
async function readLags(cluster: ClusterLike): Promise<Reading[]> {
  const ns = cluster.getNs();
  const primary = cluster.status?.currentPrimary;
  if (!primary || isHibernated(cluster)) return [];
  let status: InstanceStatus | undefined;
  let state: Reading["state"];
  try {
    status = await readInstanceStatus(ns, primary);
  } catch (error) {
    state = collectionState(error);
  }
  const lags = clusterLags(cluster, { [`${ns}/${primary}`]: status });
  const replicas = (cluster.status?.instanceNames ?? []).filter((name) => name !== primary);

  return replicas.flatMap((target) => {
    const lag = lags.find(({ replica }) => replica === target);
    const base = { target, source: "CNPG instance status", state };
    return [
      { ...base, metric: "Replay lag", unit: "s", value: lag?.seconds },
      { ...base, metric: "WAL not replayed", unit: "B", value: lag?.bytes },
    ];
  });
}

export async function cnpgPerformance(
  rows: ClusterRow[],
  pods: readonly PodLike[],
  signal: AbortSignal,
  charts: boolean,
) {
  const result: Record<string, Reading[]> = Object.fromEntries(
    rows.map(({ cluster }) => [keyOf(cluster), []]),
  );
  const targets = rows.flatMap(({ cluster }) =>
    isHibernated(cluster)
      ? []
      : (cluster.status?.instanceNames ?? []).map((name) => {
          const namespace = cluster.getNs() ?? "default";
          const pod = pods.find((item) => item.getNs() === namespace && item.getName() === name);
          const spec = pod?.spec as
            | { nodeName?: string; containers?: TargetPod["containers"] }
            | undefined;
          return {
            cluster,
            pod: {
              name,
              namespace,
              node: spec?.nodeName,
              uid: pod?.metadata.uid,
              containers: spec?.containers,
            },
          };
        }),
  );
  const kube = readInfrastructure(
    targets.map(({ pod }) => pod),
    signal,
  );
  if (charts) {
    await inBatches(targets, signal, async ({ cluster, pod }) => {
      result[keyOf(cluster)]?.push(...(await readExporter(cluster, pod.name, pod.uid, signal)));
    });
    await Promise.all(
      rows.map(async ({ cluster }) => {
        if (!signal.aborted) result[keyOf(cluster)]?.push(...(await readLags(cluster)));
      }),
    );
  }
  (await kube).forEach(({ readings }, index) => {
    const entry = targets[index];
    if (entry) result[keyOf(entry.cluster)]?.push(...readings);
  });
  return result;
}

export const CNPG_FILTERS: [string, string, Tone][] = [
  ["ready", "Instances ready", "warning"],
  ["lag", "Lagging replicas", "warning"],
  ["volume", "Volumes near capacity", "warning"],
  ["archive", "WAL archiving failing", "critical"],
];

function lagFact(lags: ReplicaLag[]): CardFact {
  const behind = lags.filter(({ verdict }) => verdict.tone !== "ok");
  const [worst] = [...lags].sort(
    (a, b) => (b.bytes ?? -1) - (a.bytes ?? -1) || (b.seconds ?? -1) - (a.seconds ?? -1),
  );
  const amount = ({ bytes, seconds }: ReplicaLag) =>
    seconds !== undefined
      ? formatValue(seconds, "s")
      : bytes !== undefined
        ? formatValue(bytes, "B")
        : undefined;

  return {
    label: "Replay lag",
    items: behind.length
      ? behind.map((lag) => ({
          text: `${lag.replica}: ${amount(lag) ?? lag.verdict.label}`,
          tone: lag.verdict.tone,
          title: lag.verdict.reason,
          target: lag.replica,
        }))
      : worst
        ? [
            {
              text: amount(worst) ?? "Unknown",
              title: `Worst: ${worst.replica}${worst.bytes === undefined ? "" : `, ${formatValue(worst.bytes, "B")} behind`}`,
            },
          ]
        : [],
    missing: "No replica reports how far behind it is.",
  };
}

export function cnpgCard(
  row: ClusterRow,
  lags: ReplicaLag[],
  readings: Reading[],
  now: number,
  capturedAt?: number,
) {
  const { cluster, backupFacts } = row;
  const hibernated = isHibernated(cluster);
  const archive = backupFacts.archiving === "failing" && !hibernated;
  const overdue = ["Backup is old", "No backup yet", "Last backup failed", "No backup"].includes(
    row.backup.label,
  );
  const current = isCurrent(capturedAt, now) ? readings : [];
  const facts: CardFact[] = [
    lagFact(lags),
    {
      label: "WAL archive",
      items: [
        {
          text: backupFacts.archiving ?? (backupFacts.config.archivesWal ? "Unknown" : "Off"),
          tone: archive ? "critical" : undefined,
          title: archive ? backupFacts.archivingMessage : undefined,
        },
      ],
    },
    {
      label: "Last backup",
      items:
        row.lastBackup || overdue
          ? [
              {
                text: row.lastBackup ? ago(row.lastBackup, now) : "None",
                tone: overdue ? row.backup.tone : undefined,
                title: row.backup.reason,
              },
            ]
          : [],
      missing: row.backup.reason,
    },
    diskFact(current, now),
  ];

  return {
    key: keyOf(cluster),
    name: cluster.getName(),
    namespace: cluster.getNs() ?? "",
    state: hibernated
      ? { label: "Hibernated", tone: "info" as const, reason: "Its pods are stopped on purpose." }
      : row.health,
    primary: cluster.status?.currentPrimary,
    // The operator leaves readyInstances out while it is 0.
    readiness: hibernated
      ? undefined
      : { ready: cluster.status?.readyInstances ?? 0, expected: cluster.spec.instances },
    facts,
    issues: [
      ...(!hibernated && ["critical", "warning"].includes(row.health.tone)
        ? [{ category: "health", reason: row.health.reason }]
        : []),
      ...(archive
        ? [
            {
              category: "archive",
              reason: backupFacts.archivingMessage ?? "WAL archiving is failing.",
            },
          ]
        : []),
      ...(overdue ? [{ category: "backup", reason: row.backup.reason }] : []),
      ...lags
        .filter(({ verdict }) => verdict.tone !== "ok")
        .map(({ replica, verdict }) => ({
          category: "lag",
          target: replica,
          reason: `${replica}: ${verdict.reason}`,
        })),
      ...volumeIssues(current, now),
    ],
  };
}
