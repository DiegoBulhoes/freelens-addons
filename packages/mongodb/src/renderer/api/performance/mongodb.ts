import { dataMembers, primaryLabel, readyCount } from "../clusters/members";
import { keyOf } from "../clusters/replica-sets";
import type { ReplicaSetRow } from "../clusters/rows";
import type { Tone } from "../shared/verdict";
import { execIn } from "../writes/actions";
import { formatValue } from "./metric-format";
import {
  type CardFact,
  collectionState,
  diskFact,
  execDenied,
  inBatches,
  isCurrent,
  numberOf,
  type Reading,
  readInfrastructure,
  type TargetPod,
  volumeIssues,
} from "./samples";

const SOURCE = "MongoDB mongosh";
const METRICS = [
  ["Connections open", "connections"],
  ["Connections active", "connections"],
  ["Logical sessions in cache", "sessions"],
  ["Transactions open", "transactions"],
  ["Transaction commits", "commits/s", true],
  ["Transaction aborts", "aborts/s", true],
  ["Oplog window", "s"],
  ["Oplog size", "MiB"],
  ["WiredTiger cache used", "MiB"],
  ["WiredTiger cache limit", "MiB"],
  ["Replication apply lag", "s"],
] as const;

const PROBE = `
const n = (value) => value == null ? undefined : Number(value);
try {
  const admin = db.getSiblingDB("admin");
  if (process.env.FREELENS_MONGO_MONITOR_USER && process.env.FREELENS_MONGO_MONITOR_PASSWORD) {
    admin.auth(process.env.FREELENS_MONGO_MONITOR_USER, process.env.FREELENS_MONGO_MONITOR_PASSWORD);
  }
  const s = admin.runCommand({serverStatus: 1});
  if (!s.ok) throw s;
  const oplog = db.getReplicationInfo();
  const repl = admin.runCommand({replSetGetStatus: 1});
  const health = repl.members ?? [];
  const self = health.find(m => m.self);
  const primary = health.find(m => m.state === 1 && m.health === 1);
  const optime = m => m?.optimeDate instanceof Date ? m.optimeDate.getTime() : undefined;
  const local = optime(self);
  const lead = optime(primary);
  const cache = s.wiredTiger?.cache;
  print(JSON.stringify({
    epoch: s.localTime instanceof Date && s.uptimeMillis != null ? Math.round((s.localTime.getTime() - n(s.uptimeMillis))/1000) : undefined,
    role: self?.stateStr,
    values: [
      n(s.connections?.current), n(s.connections?.active), n(s.logicalSessionRecordCache?.activeSessionsCount),
      n(s.transactions?.currentOpen), n(s.transactions?.totalCommitted), n(s.transactions?.totalAborted),
      n(oplog.timeDiff), n(oplog.usedMB), n(cache?.["bytes currently in the cache"])/1048576,
      n(cache?.["maximum bytes configured"])/1048576,
      self?.state === 2 && local > 0 && lead > 0 ? Math.max(0, lead-local)/1000 : undefined
    ]
  }));
} catch (error) {
  print(JSON.stringify({denied: [13, 18].includes(error.code), unavailable: true}));
}
`;

/** mongosh takes some 150 MB of mongod's own memory limit, and going over it kills the database. */
const WITH_ROOM = `
exec 9>/tmp/freelens-mongosh.lock
flock -w 8 9
v2=/sys/fs/cgroup/memory
v1=/sys/fs/cgroup/memory/memory
for files in "$v2.max $v2.current $v2.stat" "$v1.limit_in_bytes $v1.usage_in_bytes $v1.stat"; do
  [ -r "\${files%% *}" ] || continue
  awk '
    FILENAME ~ /(max|limit_in_bytes)$/ { limit = $1 }
    FILENAME ~ /(current|usage_in_bytes)$/ { used = $1 }
    $1 ~ /^(in)?active_file$/ { cache += $2 }
    END { exit limit != "max" && limit - used + cache < 200e6 }
  ' $files || { echo '{"lowMemory":true}'; exit 0; }
done
`;

type Probe = {
  values?: unknown[];
  epoch?: number;
  role?: string;
  unavailable?: boolean;
  lowMemory?: boolean;
  denied?: boolean;
};

export function mongoReadings(target: string, probe?: Probe, state?: Reading["state"]): Reading[] {
  return METRICS.filter(
    ([metric]) => metric !== "Replication apply lag" || probe?.role !== "PRIMARY",
  ).map(([metric, unit, counter]) => ({
    metric,
    unit,
    counter,
    target,
    source: SOURCE,
    value: numberOf(probe?.values?.[METRICS.findIndex(([label]) => label === metric)]),
    epoch: probe?.epoch === undefined ? undefined : String(probe.epoch),
    state,
  }));
}

function stateOf(probe: Probe): Reading["state"] {
  if (probe.lowMemory) return "Not enough free memory";
  if (probe.denied) return "Access denied";
  return probe.unavailable ? "Unavailable" : undefined;
}

async function readMongo(row: ReplicaSetRow, pod: string, denied: boolean) {
  if (denied) return mongoReadings(pod, undefined, "Access denied");
  try {
    const namespace = row.rs.getNs() ?? "default";
    const tls = row.rs.spec.security?.tls?.enabled;
    const host = tls
      ? `${pod}.${row.rs.getName()}-svc.${namespace}.svc.cluster.local`
      : "127.0.0.1";
    const uri = `mongodb://${host}:27017/?directConnection=true&serverSelectionTimeoutMS=3000`;
    const flags = tls ? " --tls --tlsCAFile /var/lib/tls/ca/*.pem" : "";
    const output = await execIn(namespace, pod, "mongod", [
      "sh",
      "-ec",
      `${WITH_ROOM}HOME=/tmp exec mongosh --norc --quiet${flags} "$@"`,
      "mongosh",
      uri,
      "--eval",
      PROBE,
    ]);
    const probe = JSON.parse(output.trim()) as Probe;
    return mongoReadings(pod, probe, stateOf(probe));
  } catch (error) {
    return mongoReadings(pod, undefined, collectionState(error));
  }
}

export async function readMongoPerformance(rows: ReplicaSetRow[], signal: AbortSignal) {
  const pods = rows.flatMap((row) =>
    dataMembers(row.members).flatMap((member) => {
      if (!member.pod) return [];
      const spec = member.pod.spec as
        | { containers?: TargetPod["containers"]; nodeName?: string }
        | undefined;
      return [
        {
          row,
          member,
          pod: {
            name: member.name,
            namespace: row.rs.getNs() ?? "default",
            uid: member.pod.metadata.uid,
            node: spec?.nodeName,
            containers: spec?.containers,
          },
        },
      ];
    }),
  );
  const namespaces = [...new Set(pods.map(({ pod }) => pod.namespace))];
  const permissions = Promise.all(
    namespaces.map(async (ns) => [ns, await execDenied(ns, signal)] as const),
  );
  const kube = readInfrastructure(
    pods.map(({ pod }) => pod),
    signal,
  );
  const denied = new Map(await permissions);
  const result: Record<string, Reading[]> = Object.fromEntries(
    rows.map(({ rs }) => [keyOf(rs), []]),
  );
  await inBatches(pods, signal, async ({ row, member, pod }) => {
    const readings = member.ready
      ? await readMongo(row, pod.name, denied.get(pod.namespace) === true)
      : mongoReadings(pod.name);
    result[keyOf(row.rs)]?.push(...readings);
  });
  (await kube).forEach(({ readings }, index) => {
    const entry = pods[index];
    if (entry) result[keyOf(entry.row.rs)]?.push(...readings);
  });
  return result;
}

export const MONGO_FILTERS: [string, string, Tone][] = [
  ["ready", "Members ready", "warning"],
  ["lag", "Lagging replicas", "warning"],
  ["volume", "Volumes near capacity", "warning"],
];

const LAG_SECONDS = 30;

export function mongoCard(
  row: ReplicaSetRow,
  readings: Reading[],
  now: number,
  capturedAt?: number,
) {
  const { rs, members } = row;
  const current = isCurrent(capturedAt, now) ? readings : [];
  const readable = current.flatMap(({ metric, target, value, state }) =>
    value === undefined || state ? [] : [{ metric, target, value }],
  );
  const lags = readable
    .filter(({ metric }) => metric === "Replication apply lag")
    .sort((a, b) => b.value - a.value);
  const worst = lags[0];
  const lagging = lags.filter(({ value }) => value >= LAG_SECONDS);
  const primary = primaryLabel(members);
  const window = readable.find(
    ({ metric, target }) => metric === "Oplog window" && target === primary,
  );
  const { ready, wanted } = readyCount(rs, members);
  const issues = [
    ...(["critical", "warning"].includes(row.health.tone)
      ? [{ category: "health", reason: row.health.reason }]
      : []),
    ...lagging.map(({ target, value }) => ({
      category: "lag",
      target,
      reason: `${target} apply lag is ${value.toFixed(1)} s`,
    })),
    ...volumeIssues(current, now),
  ];
  const facts: CardFact[] = [
    {
      label: "Secondary lag",
      items: lagging.length
        ? lagging.map(({ target, value }) => ({
            text: `${target}: ${formatValue(value, "s")}`,
            tone: "warning",
            title: `Opens the metrics of ${target}`,
            target,
          }))
        : worst
          ? [{ text: formatValue(worst.value, "s"), title: `Worst: ${worst.target}` }]
          : [],
      missing: "No secondary reports its lag.",
    },
    {
      label: "Oplog window",
      items: window === undefined ? [] : [{ text: formatValue(window.value, "s") }],
      missing: "The primary does not report its oplog.",
    },
    diskFact(current, now),
  ];

  return {
    key: keyOf(rs),
    namespace: rs.getNs() ?? "",
    name: rs.getName(),
    state: row.health,
    primary: primary === "—" ? undefined : primary,
    readiness: row.podsRead === "read" ? { ready, expected: wanted } : undefined,
    facts,
    issues,
  };
}
