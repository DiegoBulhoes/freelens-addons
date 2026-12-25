import { afterEach, expect, it, vi } from "vitest";
import type { RedisNode } from "../../src/renderer/api/objects/nodes";
import { keyOf, redisRows } from "../../src/renderer/api/objects/rows";
import { redisCard, redisPerformance } from "../../src/renderer/api/performance/redis";
import { STALE_MS } from "../../src/renderer/api/performance/samples";
import { execIn } from "../../src/renderer/api/writes/actions";
import { inventory, variantOf } from "../support/fixtures";

vi.mock("../../src/renderer/api/writes/actions", () => ({ execIn: vi.fn() }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.useRealTimers();
});

function rowNamed(name: string) {
  const row = redisRows(inventory()).find(({ object }) => object.getName() === name);
  if (!row) throw new Error(`missing Redis fixture ${name}`);
  return row;
}

function node(name: string, patch: Partial<RedisNode> = {}): RedisNode {
  return { name, container: "redis", ready: true, restarts: 0, extra: false, ...patch };
}

function probeOutput(values: Record<string, string | number>) {
  return Object.entries({ run_id: "server", ...values })
    .map(([field, value]) => `${field}:${value}`)
    .join("\n");
}

function allowExec() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ status: { allowed: true } })),
  );
}

async function collect(row: ReturnType<typeof rowNamed>, signal = new AbortController().signal) {
  const value = (await redisPerformance([row], signal))[keyOf(row.object)];
  if (!value) throw new Error("expected a Redis snapshot");
  return value;
}

it("uses replica acknowledgements when available and the matching replication ID as a fallback", async () => {
  allowExec();
  const row = rowNamed("cache");
  const pod = row.nodes.find((each) => each.pod)?.pod;
  if (!pod) throw new Error("expected a fixture pod");
  row.nodes = [
    node("leader", { role: "master" }),
    node("acked", {
      role: "replica",
      pod: { ...pod, status: { ...pod.status, podIP: "10.0.0.2" } },
    }),
    node("local", {
      role: "replica",
      pod: { ...pod, status: { ...pod.status, podIP: "10.0.0.3" } },
    }),
    node("other-epoch", { role: "replica" }),
    node("offline", { ready: false }),
    node("link-down", { role: "replica" }),
    node("removed", { extra: true }),
  ];
  vi.mocked(execIn).mockImplementation(async (_ns, target) => {
    if (target === "leader")
      return probeOutput({
        role: "master",
        master_replid: "a",
        master_repl_offset: "9007199254740995",
        slave0: "ip=10.0.0.3,state=offline,offset=10,lag=90",
        slave1: "ip=10.0.0.2,state=online,offset=9007199254740993,lag=31",
        used_memory: 90,
        maxmemory: 100,
        aof_enabled: 1,
        aof_last_write_status: "ok",
        aof_last_bgrewrite_status: "err",
      });
    return probeOutput({
      role: "slave",
      master_link_status: target === "link-down" ? "down" : "up",
      master_replid: target === "other-epoch" ? "b" : "a",
      slave_repl_offset: "9007199254740994",
    });
  });
  const snapshot = await collect(row);
  const value = (target: string, metric: string) =>
    snapshot.readings.find((r) => r.metric === metric && r.target === target)?.value;
  expect(value("acked", "Replication offset difference")).toBe(2);
  expect(value("acked", "Time since replica acknowledgement")).toBe(31);
  expect(value("local", "Replication offset difference")).toBe(1);
  expect(value("local", "Time since replica acknowledgement")).toBeUndefined();
  expect(value("other-epoch", "Replication offset difference")).toBeUndefined();
  expect(new Set(snapshot.issues)).toEqual(
    new Set([
      { category: "memory", target: "leader", reason: "leader uses 90.0% of maxmemory" },
      { category: "persistence", target: "leader", reason: "leader reports a persistence failure" },
      { category: "replica", target: "acked", reason: "acked is lagging" },
      { category: "replica", target: "offline", reason: "offline is disconnected" },
      { category: "replica", target: "link-down", reason: "link-down is disconnected" },
    ]),
  );
  expect(vi.mocked(execIn).mock.calls.map(([, target]) => target)).toEqual([
    "leader",
    "acked",
    "local",
    "other-epoch",
    "link-down",
  ]);
  const now = Date.now();
  expect(redisCard(row, snapshot, now, now).issues).toEqual(snapshot.issues);
  expect(redisCard(row, snapshot, now, now - STALE_MS)).toMatchObject({
    state: row.health,
    facts: [
      { label: "Type", items: [{ text: "Replication" }] },
      { items: [], missing: "Waiting for telemetry." },
      { items: [], missing: "Waiting for telemetry." },
      { items: [], missing: "Waiting for telemetry." },
    ],
    issues: [],
  });
  expect(
    redisCard(row, snapshot, now, now)
      .facts.at(-1)
      ?.items.map(({ tone, target }) => [target, tone]),
  ).toEqual(
    snapshot.issues.map(({ target, category }) => [
      target,
      category === "persistence" ? "critical" : "warning",
    ]),
  );
});

it("matches cluster replicas to their own shard using topology and alerts on failed slot owners", async () => {
  allowExec();
  const row = rowNamed("shards");
  row.nodes = [
    node("first", { group: "leader" }),
    node("second", { group: "leader" }),
    node("replica", { group: "follower" }),
    node("offline-shard", { group: "follower", ready: false }),
  ];
  const topology = [
    "shard0001 addr master - 0 0 1 connected 0-5000 [1->-shard0002]",
    "shard0002 addr master - 0 0 2 connected 5001-16383",
    "follower1 addr slave shard0002 0 0 3 connected",
    "bad-row",
  ];
  vi.mocked(execIn).mockImplementation(async (_ns, target) => {
    const self = ["first", "second", "replica"].indexOf(target);
    const values: Record<string, string | number> =
      target === "replica"
        ? {
            role: "slave",
            master_link_status: "up",
            master_replid: "shard0002",
            slave_repl_offset: 1,
          }
        : {
            role: "master",
            master_replid: `shard000${target === "first" ? 1 : 2}`,
            master_repl_offset: 20_000_001,
          };
    return `${probeOutput(values)}\n---cluster---\n${topology.map((line, index) => (index === self ? line.replace("addr ", "addr myself,") : index === 0 && target === "second" ? line.replace("master", "master,fail?") : line)).join("\n")}`;
  });
  const snapshot = await collect(row);
  expect(
    snapshot.readings.find(
      ({ target, metric }) => target === "replica" && metric === "Replication offset difference",
    )?.value,
  ).toBe(20_000_000);
  expect(new Set(snapshot.issues)).toEqual(
    new Set([
      {
        category: "primary",
        target: "first",
        reason: "Shard shard000 (slots 0-5000) has an unavailable primary",
      },
      { category: "replica", target: "replica", reason: "replica in shard shard000 is lagging" },
      { category: "replica", target: "offline-shard", reason: "offline-shard is disconnected" },
    ]),
  );
  expect(vi.mocked(execIn).mock.calls[0]?.[3].join(" ")).toContain("CLUSTER NODES");
  expect(redisCard(row, snapshot, Date.now(), Date.now())).toMatchObject({
    primary: undefined,
    readiness: { ready: 3, expected: 6 },
    facts: [{}, { items: [{ text: "2 shards", title: snapshot.facts.join("\n") }] }, {}, {}],
  });
});

it("distinguishes Sentinel quorum failure, denied credentials, timeouts, and absent replies", async () => {
  allowExec();
  const row = rowNamed("cache-sentinel");
  row.nodes = ["ok", "no-quorum", "denied", "timeout", "unknown", "no-container"].map((name) =>
    node(name),
  );
  const last = row.nodes.at(-1);
  if (last) last.container = undefined;
  vi.mocked(execIn).mockImplementation(async (_ns, target) => {
    if (target === "timeout") throw new Error("did not answer");
    if (target === "denied") return "NOAUTH Authentication required";
    if (target === "unknown") return probeOutput({});
    return `${probeOutput({})}\n---quorum---\n${target === "ok" ? "OK 3 usable Sentinels" : "NOQUORUM 1 usable"}\n`;
  });
  const snapshot = await collect(row);
  const topologyOf = (facts: string[]) =>
    redisCard(row, { ...snapshot, facts }, Date.now(), Date.now()).facts[1]?.items;
  expect(topologyOf(snapshot.facts)).toMatchObject([{ text: "Quorum 1/6", tone: "warning" }]);
  expect(topologyOf(["ok quorum: OK"])).toMatchObject([{ text: "Quorum 1/1", tone: undefined }]);
  expect(topologyOf([])).toEqual([]);
  expect(new Set(snapshot.facts)).toEqual(
    new Set([
      "ok quorum: OK",
      "no-quorum quorum: Unavailable",
      "denied quorum: Access denied",
      "timeout quorum: Collection delayed",
      "unknown quorum: Unknown",
      "no-container quorum: Unavailable",
    ]),
  );
  expect(
    Object.fromEntries(
      snapshot.readings
        .filter(({ metric }) => metric === "Sentinel quorum")
        .map(({ target, value }) => [target, value]),
    ),
  ).toEqual({
    ok: 1,
    "no-quorum": 0,
    denied: undefined,
    timeout: undefined,
    unknown: undefined,
    "no-container": undefined,
  });
  expect(snapshot.issues).toEqual([
    { category: "primary", target: "no-quorum", reason: "no-quorum reports no quorum" },
  ]);
  expect(vi.mocked(execIn).mock.calls[0]?.[3].join(" ")).toContain("SENTINEL CKQUORUM");
});

it("deduplicates memory pressure, ignores stale working sets, and reports unavailable primaries", async () => {
  const now = Date.UTC(2026, 0, 1);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  const row = rowNamed("sessions");
  const pod = row.nodes.find((each) => each.pod)?.pod;
  if (!pod) throw new Error("expected a fixture pod");
  const megabyte = 1024 ** 2;
  const targets = ["redis-memory", "kubelet-memory", "stale-memory", "healthy-memory"];
  const containers = [{ name: "redis", resources: { limits: { memory: "100Mi" } } }];
  row.nodes = targets.map((name) =>
    node(name, {
      node: "machine",
      pod: {
        ...pod,
        spec: {
          ...pod.spec,
          containers,
        },
      },
    }),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.includes("selfsubjectaccessreviews")
        ? Response.json({ status: { allowed: true } })
        : Response.json({
            pods: targets.map((name) => ({
              podRef: { name, namespace: row.object.getNs(), uid: pod.metadata.uid },
              containers: [
                {
                  name: "redis",
                  memory: {
                    time:
                      name === "kubelet-memory"
                        ? undefined
                        : new Date(name === "stale-memory" ? now - STALE_MS : now).toISOString(),
                    workingSetBytes: (name === "healthy-memory" ? 10 : 90) * megabyte,
                  },
                },
              ],
            })),
          }),
    ),
  );
  vi.mocked(execIn).mockImplementation(async (_ns, target) =>
    target === "redis-memory"
      ? probeOutput({ used_memory: 95, maxmemory: 100, rdb_last_bgsave_status: "err" })
      : probeOutput({ used_memory: 1, maxmemory: 0, rdb_last_bgsave_status: "ok" }),
  );
  const snapshot = await collect(row);
  expect(snapshot.issues).toEqual([
    { category: "memory", target: "redis-memory", reason: "redis-memory uses 95.0% of maxmemory" },
    {
      category: "persistence",
      target: "redis-memory",
      reason: "redis-memory reports a persistence failure",
    },
    {
      category: "memory",
      target: "kubelet-memory",
      reason: "kubelet-memory working set is 90.0% of its container limit",
    },
  ]);

  row.nodes = [node("stopped", { role: "standalone", ready: false })];
  expect((await collect(row)).issues).toEqual([
    { category: "primary", target: "stopped", reason: "stopped is unavailable" },
  ]);
  const replication = rowNamed("broken-cache");
  replication.nodes = [node("up", { role: "master" })];
  expect(redisCard(replication, undefined, Date.now()).primary).toBe("up");
  replication.nodes = [node("stopped", { role: "master", ready: false })];
  expect((await collect(replication)).issues).toEqual([
    { category: "primary", target: "stopped", reason: "stopped is unavailable" },
  ]);
  replication.nodes = [];
  expect((await collect(replication)).issues).toEqual([]);
});

it("names what is down even when the telemetry was read before the pods", () => {
  const row = rowNamed("broken-cache");
  const early = { readings: [], facts: [], issues: [] };
  const problems = (snapshot: Parameters<typeof redisCard>[1]) =>
    redisCard(row, snapshot, 0, 0).facts.at(-1)?.items;
  const down = { text: "No pod is ready", tone: "critical", title: row.health.reason };
  expect(row.health.label).toBe("Down");
  expect(problems(early)).toMatchObject([down]);
  expect(problems(undefined)).toMatchObject([down]);

  const known = { category: "primary" as const, target: "db", reason: "db is unavailable" };
  expect(problems({ ...early, issues: [known] })).toMatchObject([{ text: known.reason }]);

  row.health = { ...row.health, label: "No master" };
  expect(problems(early)).toMatchObject([{ text: "No master" }]);
});

it("skips Redis exec on explicit denial or cancellation and uses the default namespace", async () => {
  const row = rowNamed("legacy-store");
  row.object = variantOf(row.object, {}, "");
  row.nodes = [node("redis")];
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ status: { denied: true } })),
  );
  expect(
    (await collect(row)).readings.find(({ metric }) => metric === "Connected clients")?.state,
  ).toBe("Access denied");
  expect(
    (await collect(row, AbortSignal.abort())).readings.map(({ source }) => source),
  ).not.toContain("Redis INFO");
  expect(execIn).not.toHaveBeenCalled();
  expect(redisCard(row, undefined, Date.now()).namespace).toBe("");

  allowExec();
  vi.mocked(execIn).mockResolvedValue(probeOutput({ connected_clients: 0 }));
  expect(
    (await collect(row)).readings.find(({ metric }) => metric === "Connected clients")?.value,
  ).toBe(0);
  expect(execIn).toHaveBeenCalledExactlyOnceWith("default", "redis", "redis", expect.any(Array));
});
