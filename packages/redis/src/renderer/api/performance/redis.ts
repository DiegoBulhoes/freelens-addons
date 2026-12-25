import { currentNodes, type RedisNode, setsOf } from "../objects/nodes";
import { keyOf, type RedisRow } from "../objects/rows";
import type { Tone } from "../shared/verdict";
import { execIn } from "../writes/actions";
import { performanceCommand } from "../writes/operations";
import { type Info, parseInfo } from "./info";
import {
  type CardFact,
  collectionState,
  diskFact,
  execDenied,
  inBatches,
  isCurrent,
  MEMORY_USAGE,
  mib,
  NEAR_LIMIT,
  numberOf,
  type Reading,
  readInfrastructure,
  type TargetPod,
} from "./samples";

const SOURCE = "Redis INFO";
const LAG_BYTES = 16 * 1024 ** 2;
const LAG_SECONDS = 30;
const METRICS = [
  ["Connected clients", "clients", "connected_clients"],
  ["Blocked clients", "clients", "blocked_clients"],
  ["Commands", "commands/s", "instantaneous_ops_per_sec"],
  ["Input traffic", "MiB/s", "total_net_input_bytes", true, 1024 ** 2],
  ["Output traffic", "MiB/s", "total_net_output_bytes", true, 1024 ** 2],
  ["Evictions", "keys/s", "evicted_keys", true],
] as const;

export function redisReadings(target: string, info: Info, state?: Reading["state"]): Reading[] {
  const max = numberOf(info.maxmemory);
  const epoch = info.run_id;
  const hits = numberOf(info.keyspace_hits);
  const misses = numberOf(info.keyspace_misses);
  const base = { target, source: SOURCE, state, epoch };
  const aof = info.aof_enabled;
  const disabled = state ?? (aof === "0" ? "Disabled" : undefined);
  const status = (value: string | undefined) =>
    value === "ok" ? 1 : value === "err" ? 0 : undefined;
  return [
    ...METRICS.map(([metric, unit, field, counter, divisor]) => ({
      ...base,
      metric,
      unit,
      counter,
      divisor,
      value: numberOf(info[field]),
    })),
    { ...base, metric: "Memory used", unit: "MiB", value: mib(numberOf(info.used_memory)) },
    {
      ...base,
      metric: "Maxmemory",
      unit: "MiB",
      value: max ? mib(max) : undefined,
      state: state ?? (max === 0 ? "Disabled" : undefined),
    },
    {
      ...base,
      metric: "Cache hit rate",
      unit: "%",
      value: misses === undefined ? undefined : hits,
      total: hits !== undefined && misses !== undefined ? hits + misses : undefined,
      counter: true,
    },
    {
      ...base,
      metric: "Last RDB snapshot",
      unit: "1=ok, 0=error",
      value: status(info.rdb_last_bgsave_status),
    },
    {
      ...base,
      metric: "AOF write",
      unit: "1=ok, 0=error",
      state: disabled,
      value: status(info.aof_last_write_status),
    },
    {
      ...base,
      metric: "Last AOF rewrite",
      unit: "1=ok, 0=error",
      state: disabled,
      value: status(info.aof_last_bgrewrite_status),
    },
    {
      ...base,
      metric: "AOF rewrite running",
      unit: "1=yes, 0=no",
      state: disabled,
      value: numberOf(info.aof_rewrite_in_progress),
    },
  ];
}

interface ClusterNode {
  id: string;
  flags: string[];
  address: string;
  primary: string;
  slots: string;
}

export function clusterNodes(text: string): ClusterNode[] {
  return text
    .trim()
    .split("\n")
    .flatMap((line) => {
      const [id, address, flags, primary, , , , , ...slots] = line.trim().split(/\s+/);
      if (!id || !address || !flags || !primary) return [];
      return [
        {
          id,
          address,
          flags: flags.split(","),
          primary,
          slots: slots.filter((part) => !part.startsWith("[")).join(", "),
        },
      ];
    });
}

interface Probe {
  node: RedisNode;
  info: Info;
  cluster: ClusterNode[];
  quorum?: string;
  state?: Reading["state"];
}

async function readProbe(row: RedisRow, node: RedisNode, denied: boolean): Promise<Probe> {
  const empty = { node, info: {}, cluster: [] };
  if (denied) return { ...empty, state: "Access denied" };
  if (!node.ready || !node.container) return { ...empty, state: "Unavailable" };
  try {
    const output = await execIn(
      row.object.getNs() ?? "default",
      node.name,
      node.container,
      performanceCommand(row.object),
    );
    const [raw, topology] = output.split(/\n---(?:cluster|quorum)---\n/);
    const info = parseInfo(raw ?? "");
    if (!info.run_id) return { ...empty, state: collectionState(raw) };
    return {
      node,
      info,
      cluster: row.kind === "Cluster" ? clusterNodes(topology ?? "") : [],
      quorum: row.kind === "Sentinel" ? topology?.trim() : undefined,
    };
  } catch (error) {
    return { ...empty, state: collectionState(error) };
  }
}

export function offsetDifference(primary: string | undefined, replica: string | undefined) {
  if (!primary || !replica || !/^\d+$/.test(primary) || !/^\d+$/.test(replica)) return undefined;
  const difference = BigInt(primary) - BigInt(replica);
  return difference < 0n ? undefined : Number(difference);
}

function acknowledgements(primary: Info, replicaIp: string | undefined) {
  if (!replicaIp) return undefined;
  return Object.entries(primary).flatMap(([key, data]) => {
    if (!/^slave\d+$/.test(key)) return [];
    const row = Object.fromEntries(data.split(",").map((field) => field.split("=")));
    return row.ip === replicaIp && row.state === "online" ? [row] : [];
  })[0];
}

function ownClusterNode(probe: Probe) {
  return probe.cluster.find(({ flags }) => flags.includes("myself"));
}

interface Issue {
  category: "primary" | "replica" | "memory" | "persistence";
  reason: string;
  target?: string;
}

const hasFailed = ({ flags }: ClusterNode) =>
  flags.some((flag) => ["fail", "fail?", "noaddr"].includes(flag));

function primaryIssues({ kind, nodes }: RedisRow, primary: Probe | undefined): Issue[] {
  if (kind !== "Standalone" && (kind !== "Replication" || primary)) return [];

  const expected = nodes.find(({ role }) => role === "master" || role === "standalone");
  if (!expected || expected.ready) return [];
  const { name } = expected;
  return [{ category: "primary", target: name, reason: `${name} is unavailable` }];
}

/** Every node tells the whole topology, and one that sees an owner failed is enough. */
function shardsOf(probes: Probe[]) {
  const owners = probes
    .flatMap(({ cluster }) => cluster)
    .filter(({ flags, slots }) => flags.includes("master") && slots);
  const failed = new Set(owners.filter(hasFailed).map(({ id }) => id));

  return [...new Map(owners.map((owner) => [owner.id, owner])).values()].map((shard) => {
    const label = `Shard ${shard.id.slice(0, 8)} (slots ${shard.slots})`;
    if (!failed.has(shard.id)) return { label, issues: [] };

    const owner = probes.find(({ node, cluster }) => {
      const ip = node.pod?.status?.podIP;
      return (
        cluster.some(({ id, flags }) => id === shard.id && flags.includes("myself")) ||
        (ip && shard.address.startsWith(`${ip}:`))
      );
    });
    const issue: Issue = {
      category: "primary",
      target: owner?.node.name,
      reason: `${label} has an unavailable primary`,
    };
    return { label, issues: [issue] };
  });
}

function sentinelQuorum({ node: { name }, state, quorum = "" }: Probe) {
  const known = quorum.startsWith("OK")
    ? { value: 1, text: "OK" }
    : /\bNOQUORUM\b/.test(quorum)
      ? { value: 0, text: "Unavailable" }
      : undefined;
  const reading: Reading = {
    target: name,
    metric: "Sentinel quorum",
    unit: "1=ok, 0=failed",
    source: "SENTINEL CKQUORUM",
    value: known?.value,
    state: state ?? (known ? undefined : collectionState(quorum)),
  };
  const issues: Issue[] =
    known?.value === 0
      ? [{ category: "primary", target: name, reason: `${name} reports no quorum` }]
      : [];

  return { fact: `${name} quorum: ${known?.text ?? state ?? "Unknown"}`, reading, issues };
}

function memoryIssue(
  target: string,
  used: number | undefined,
  limit: unknown,
  reason: (share: string) => string,
): Issue[] {
  if (used === undefined || typeof limit !== "number" || limit <= 0) return [];
  const percent = (used / limit) * 100;
  return percent < NEAR_LIMIT
    ? []
    : [{ category: "memory", target, reason: `${target} ${reason(`${percent.toFixed(1)}%`)}` }];
}

function serverIssues(target: string, info: Info): Issue[] {
  const aof =
    info.aof_enabled === "1" ? [info.aof_last_write_status, info.aof_last_bgrewrite_status] : [];
  const persistence: Issue = {
    category: "persistence",
    target,
    reason: `${target} reports a persistence failure`,
  };

  return [
    ...memoryIssue(
      target,
      numberOf(info.used_memory),
      numberOf(info.maxmemory),
      (share) => `uses ${share} of maxmemory`,
    ),
    ...([info.rdb_last_bgsave_status, ...aof].includes("err") ? [persistence] : []),
  ];
}

/** A server that does not answer has no role to tell, so its place in the set decides. */
function isReplica({ kind, nodes }: RedisRow, { node, info }: Probe, primary: Probe | undefined) {
  if (kind === "Standalone") return false;
  if (info.role) return info.role === "slave";
  if (node.role === "replica") return true;
  if (node.ready) return false;
  if (kind === "Cluster") return node.group === "follower";

  const expected = nodes.find(({ role }) => role === "master" || role === "standalone");
  return Boolean(primary) && ![primary?.node.name, expected?.name].includes(node.name);
}

function replication(probe: Probe, primary: Info | undefined) {
  const { node, info, state } = probe;
  const connected = info.master_link_status === "up";
  const ack = connected && primary ? acknowledgements(primary, node.pod?.status?.podIP) : undefined;
  const sameHistory = info.master_replid && primary?.master_replid === info.master_replid;
  const offset = offsetDifference(
    primary?.master_repl_offset,
    ack?.offset ?? (connected && sameHistory ? info.slave_repl_offset : undefined),
  );
  const ackAge = numberOf(ack?.lag);
  const base = { target: node.name, source: SOURCE, state };
  const readings: Reading[] = [
    { ...base, metric: "Replication offset difference", unit: "B", value: offset },
    { ...base, metric: "Time since replica acknowledgement", unit: "s", value: ackAge },
  ];
  const behind =
    info.master_link_status === "down" ||
    !node.ready ||
    (offset ?? 0) >= LAG_BYTES ||
    (ackAge ?? 0) >= LAG_SECONDS;
  const shard = ownClusterNode(probe)?.primary;
  const where = shard ? ` in shard ${shard.slice(0, 8)}` : "";
  const issues: Issue[] = behind
    ? [
        {
          category: "replica",
          target: node.name,
          reason: `${node.name}${where} is ${connected ? "lagging" : "disconnected"}`,
        },
      ]
    : [];

  return { readings, issues };
}

function primaryOf(row: RedisRow, probe: Probe, probes: Probe[], primary: Probe | undefined) {
  if (row.kind !== "Cluster") return primary;
  const own = ownClusterNode(probe);
  return probes.find(
    (other) => own && other.info.role === "master" && ownClusterNode(other)?.id === own.primary,
  );
}

function redisResource(row: RedisRow, probes: Probe[]): RedisSnapshot {
  if (row.kind === "Sentinel") {
    const quorums = probes.map(sentinelQuorum);
    return {
      facts: quorums.map(({ fact }) => fact),
      readings: quorums.map(({ reading }) => reading),
      issues: quorums.flatMap(({ issues }) => issues),
    };
  }

  const primary = probes.find(({ info }) => info.role === "master");
  const shards = shardsOf(probes);
  const servers = probes.map((probe) => {
    const { node, info, state } = probe;
    const replica = isReplica(row, probe, primary)
      ? replication(probe, primaryOf(row, probe, probes, primary)?.info)
      : { readings: [], issues: [] };
    return {
      readings: [...redisReadings(node.name, info, state), ...replica.readings],
      issues: [...serverIssues(node.name, info), ...replica.issues],
    };
  });

  return {
    facts: shards.map(({ label }) => label),
    readings: servers.flatMap(({ readings }) => readings),
    issues: [
      ...primaryIssues(row, primary),
      ...shards.flatMap(({ issues }) => issues),
      ...servers.flatMap(({ issues }) => issues),
    ],
  };
}

interface RedisSnapshot {
  readings: Reading[];
  facts: string[];
  issues: Issue[];
}

export async function redisPerformance(rows: RedisRow[], signal: AbortSignal) {
  const targets = rows.flatMap((row) => currentNodes(row.nodes).map((node) => ({ row, node })));
  const pods: TargetPod[] = targets.map(({ row, node }) => ({
    name: node.name,
    namespace: row.object.getNs() ?? "default",
    node: node.node,
    uid: node.pod?.metadata.uid,
    containers: node.pod?.spec?.containers,
  }));
  const kube = readInfrastructure(pods, signal);
  const namespaces = [...new Set(pods.map(({ namespace }) => namespace))];
  const denied = new Map(
    await Promise.all(namespaces.map(async (ns) => [ns, await execDenied(ns, signal)] as const)),
  );
  const probes = new Map(rows.map(({ object }) => [keyOf(object), [] as Probe[]]));
  await inBatches(targets, signal, async ({ row, node }) => {
    const probe = await readProbe(row, node, denied.get(row.object.getNs() ?? "default") === true);
    probes.get(keyOf(row.object))?.push(probe);
  });
  const snapshots: Record<string, RedisSnapshot> = Object.fromEntries(
    rows.map((row) => {
      const key = keyOf(row.object);
      return [key, redisResource(row, probes.get(key) ?? [])];
    }),
  );
  (await kube).forEach(({ readings }, index) => {
    const entry = targets[index];
    if (!entry) return;
    const { row, node } = entry;
    const snapshot = snapshots[keyOf(row.object)];
    if (!snapshot) return;
    snapshot.readings.push(...readings);
    const sample = readings.find(
      ({ target, metric }) =>
        target === `${node.name} / ${node.container}` && metric === MEMORY_USAGE,
    );
    const now = Date.now();
    if (!sample || !isCurrent(sample.observedAt ?? now, now)) return;
    // Its own maxmemory says it better.
    if (snapshot.issues.some((i) => i.category === "memory" && i.target === node.name)) return;
    snapshot.issues.push(
      ...memoryIssue(
        node.name,
        sample.value,
        sample.allocation?.limit,
        (share) => `working set is ${share} of its container limit`,
      ),
    );
  });
  return snapshots;
}

export const REDIS_FILTERS: [string, string, Tone][] = [
  ["ready", "Pods ready", "warning"],
  ["replica", "Replica disconnected or lagging", "warning"],
  ["memory", "Memory pressure", "warning"],
  ["persistence", "Persistence failure", "critical"],
];

function topology(kind: RedisRow["kind"], facts: string[]): CardFact["items"] {
  if (facts.length === 0) return [];
  const title = facts.join("\n");
  if (kind !== "Sentinel") return [{ text: `${facts.length} shards`, title }];

  const agreeing = facts.filter((fact) => fact.endsWith("quorum: OK")).length;
  return [
    {
      text: `Quorum ${agreeing}/${facts.length}`,
      tone: agreeing < facts.length ? ("warning" as const) : undefined,
      title,
    },
  ];
}

export function redisCard(
  row: RedisRow,
  snapshot: RedisSnapshot | undefined,
  now: number,
  capturedAt?: number,
) {
  const current = isCurrent(capturedAt, now) ? snapshot : undefined;
  const measured = current?.issues ?? [];
  const { tone, label } = row.health;
  // The pods can be read after the telemetry was, so the row's own state is taken as it is now.
  const down: Issue[] =
    tone === "critical" && !measured.some(({ category }) => category === "primary")
      ? [{ category: "primary", reason: label === "Down" ? "No pod is ready" : label }]
      : [];
  const issues = [...down, ...measured];
  const waiting = "Waiting for telemetry.";
  const masters = row.nodes.filter(({ role, ready }) => role === "master" && ready);
  const facts: CardFact[] = [
    { label: "Type", items: [{ text: row.kind }] },
    {
      label: "Topology",
      items: topology(row.kind, current?.facts ?? []),
      missing: current ? "It has no shards or quorum to report." : waiting,
    },
    current ? diskFact(current.readings, now) : { label: "Disk", items: [], missing: waiting },
    {
      label: "Problems",
      items: issues.map(({ category, reason, target }) => ({
        text: reason,
        tone: category === "primary" || category === "persistence" ? "critical" : "warning",
        title: target ? `Opens the metrics of ${target}` : row.health.reason,
        target,
      })),
      missing: current ? "Telemetry reports no problem." : waiting,
    },
  ];

  return {
    key: keyOf(row.object),
    name: row.object.getName(),
    namespace: row.object.getNs() ?? "",
    state: row.health,
    primary: masters.length === 1 ? masters[0]?.name : undefined,
    readiness: {
      ready: currentNodes(row.nodes).filter(({ ready }) => ready).length,
      expected: setsOf(row.object).reduce((sum, { wanted }) => sum + wanted, 0),
    },
    facts,
    issues,
  };
}
