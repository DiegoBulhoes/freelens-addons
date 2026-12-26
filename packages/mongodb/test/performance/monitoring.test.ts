import { execFile } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Member } from "../../src/renderer/api/clusters/members";
import { replicaSetRows } from "../../src/renderer/api/clusters/rows";
import { mongoCard, readMongoPerformance } from "../../src/renderer/api/performance/mongodb";
import { STALE_MS } from "../../src/renderer/api/performance/samples";
import { execIn } from "../../src/renderer/api/writes/actions";
import { inventory } from "../support/fixtures";

vi.mock("../../src/renderer/api/writes/actions", () => ({ execIn: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

const podOf = (member: Member) => {
  if (!member.pod) throw new Error("expected a fixture pod");
  return member.pod;
};

it("collects only current ready MongoDB data members and combines their kubelet telemetry", async () => {
  const row = replicaSetRows(inventory()).find(({ rs }) => rs.getName() === "secure-rs");
  if (!row) throw new Error("expected the TLS fixture");
  const member = row.members.find(({ ready, pod }) => ready && pod);
  if (!member) throw new Error("expected a ready fixture member");
  const pod = { ...podOf(member), spec: { nodeName: "node/a" } };
  row.members = [
    { ...member, pod },
    { ...member, name: "pending", pod, ready: false },
    { ...member, name: "missing", pod: undefined },
    { ...member, name: "arbiter", pod, arbiter: true },
    { ...member, name: "removed", pod, extra: true },
  ];
  const signal = new AbortController().signal;
  const fetch = vi.fn(async (url: string) =>
    url.includes("selfsubjectaccessreviews")
      ? Response.json({ status: { allowed: true } })
      : Response.json({
          pods: [
            {
              podRef: { name: member.name, namespace: "mongodb", uid: pod.metadata.uid },
              network: { rxBytes: 100 },
            },
          ],
        }),
  );
  vi.stubGlobal("fetch", fetch);
  vi.mocked(execIn).mockResolvedValue(JSON.stringify({ role: "PRIMARY", epoch: 123, values: [7] }));

  const result = await readMongoPerformance([row], signal);
  const readings = result["mongodb/secure-rs"];
  expect(execIn).toHaveBeenCalledExactlyOnceWith("mongodb", member.name, "mongod", [
    "sh",
    "-ec",
    expect.stringContaining("--tls --tlsCAFile"),
    "mongosh",
    `mongodb://${member.name}.secure-rs-svc.mongodb.svc.cluster.local:27017/?directConnection=true&serverSelectionTimeoutMS=3000`,
    "--eval",
    expect.stringContaining("serverStatus"),
  ]);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenCalledWith("/api-kube/api/v1/nodes/node%2Fa/proxy/stats/summary", {
    signal,
  });
  expect(readings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        target: member.name,
        metric: "Connections open",
        value: 7,
        epoch: "123",
      }),
      expect.objectContaining({ target: member.name, metric: "Network received", value: 100 }),
      expect.objectContaining({ target: "pending", metric: "Connections open", value: undefined }),
    ]),
  );
  expect(
    readings
      ?.filter(({ metric }) => metric === "Replication apply lag")
      .map(({ target }) => target),
  ).toEqual(["pending"]);
  expect(new Set(readings?.map(({ target }) => target))).toEqual(new Set([member.name, "pending"]));
});

describe("the command that runs mongosh in the database container", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "mongosh-"));
    mkdirSync(join(dir, "memory"));
    writeFileSync(
      join(dir, "mongosh"),
      `#!/bin/sh\necho start >>${dir}/log\nsleep 0.2\necho end >>${dir}/log\necho measured\n`,
    );
    chmodSync(join(dir, "mongosh"), 0o755);
  });
  afterEach(() => rmSync(dir, { recursive: true }));

  async function command() {
    const row = replicaSetRows(inventory()).find(({ rs }) => rs.getName() === "ledger-rs");
    const member = row?.members.find(({ ready, pod }) => ready && pod);
    if (!row || !member) throw new Error("expected a ready ledger member");
    row.members = [{ ...member, pod: { ...podOf(member), spec: undefined } }];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ status: { allowed: true } })),
    );
    vi.mocked(execIn).mockResolvedValue("{}");
    await readMongoPerformance([row], new AbortController().signal);
    const [shell, ...args] = vi.mocked(execIn).mock.calls[0]?.[3] ?? [];
    if (!shell) throw new Error("expected a command");
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}` };
    const local = args.map((arg) => arg.replaceAll("/sys/fs/cgroup", dir));

    return async () => (await promisify(execFile)(shell, local, { env })).stdout.trim();
  }

  it("runs one at a time, however many reads overlap", async () => {
    const run = await command();
    await Promise.all([run(), run(), run()]);
    expect(readFileSync(join(dir, "log"), "utf8").trim().split("\n")).toEqual([
      "start",
      "end",
      "start",
      "end",
      "start",
      "end",
    ]);
  });

  it.each([
    { version: "v2", limit: "500000000", used: 290_000_000, cache: 0, runs: true },
    { version: "v2", limit: "500000000", used: 310_000_000, cache: 0, runs: false },
    { version: "v2", limit: "500000000", used: 490_000_000, cache: 100_000_000, runs: true },
    { version: "v2", limit: "max", used: 490_000_000, cache: 0, runs: true },
    { version: "v1", limit: "500000000", used: 310_000_000, cache: 0, runs: false },
    { version: "v1", limit: "9223372036854771712", used: 310_000_000, cache: 0, runs: true },
  ])(
    "with cgroup $version, a limit of $limit, $used used and twice $cache of cache, runs: $runs",
    async ({ version, limit, used, cache, runs }) => {
      const [base, max, current] =
        version === "v2"
          ? [join(dir, "memory"), "max", "current"]
          : [join(dir, "memory", "memory"), "limit_in_bytes", "usage_in_bytes"];
      writeFileSync(`${base}.${max}`, `${limit}\n`);
      writeFileSync(`${base}.${current}`, `${used}\n`);
      writeFileSync(
        `${base}.stat`,
        `anon 1\ninactive_file ${cache}\nactive_file ${cache}\ntotal_active_file 900000000\n`,
      );
      expect(await (await command())()).toBe(runs ? "measured" : '{"lowMemory":true}');
    },
  );
});

it.each([
  { allowed: false, output: "{}", expected: "Access denied", executed: false },
  { allowed: true, output: '{"denied":true}', expected: "Access denied", executed: true },
  { allowed: true, output: '{"unavailable":true}', expected: "Unavailable", executed: true },
  {
    allowed: true,
    output: '{"lowMemory":true}',
    expected: "Not enough free memory",
    executed: true,
  },
  { allowed: true, output: "malformed", expected: "Unavailable", executed: true },
  {
    allowed: true,
    output: new Error("exec timeout"),
    expected: "Collection delayed",
    executed: true,
  },
])(
  "reports $expected when exec access is $allowed and the probe yields $output",
  async ({ allowed, output, expected, executed }) => {
    const row = replicaSetRows(inventory()).find(({ rs }) => rs.getName() === "ledger-rs");
    const member = row?.members.find(({ ready, pod }) => ready && pod);
    if (!row || !member) throw new Error("expected a ready ledger member");
    row.members = [{ ...member, pod: { ...podOf(member), spec: undefined } }];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ status: { allowed } })),
    );
    if (typeof output === "string") vi.mocked(execIn).mockResolvedValue(output);
    else vi.mocked(execIn).mockRejectedValue(output);
    const result = await readMongoPerformance([row], new AbortController().signal);

    expect(execIn).toHaveBeenCalledTimes(Number(executed));
    if (executed)
      expect(vi.mocked(execIn).mock.calls[0]?.[3]).toContain(
        "mongodb://127.0.0.1:27017/?directConnection=true&serverSelectionTimeoutMS=3000",
      );
    expect(
      result["mongodb/ledger-rs"]?.find(({ metric }) => metric === "Connections open"),
    ).toMatchObject({ value: undefined, state: expected });
  },
);

it("uses the primary oplog window and alerts only on fresh, readable lag and PVC usage", () => {
  const row = replicaSetRows(inventory()).find(({ rs }) => rs.getName() === "ledger-rs");
  if (!row) throw new Error("expected the ledger fixture");
  row.members = row.members.map((member, index) => ({
    ...member,
    role: index ? "secondary" : "primary",
  }));
  const primary = row.members[0]?.name;
  if (!primary) throw new Error("expected a primary fixture member");
  const now = Date.UTC(2026, 0, 1);
  const readings = [
    { metric: "Oplog window", target: "secondary", value: 8 },
    { metric: "Oplog window", target: primary, value: 7200 },
    { metric: "Replication apply lag", target: "minor", value: 5 },
    { metric: "Replication apply lag", target: "secondary", value: 30 },
    { metric: "Volume occupancy", target: "full", value: 85 },
    { metric: "Volume occupancy", target: "old", value: 99, observedAt: now - STALE_MS },
    { metric: "Volume occupancy", target: "small", value: 10, observedAt: now },
    { metric: "Volume occupancy", target: "missing" },
    {
      metric: "Replication apply lag",
      target: "unread",
      value: 100,
      state: "Unavailable" as const,
    },
  ].map((value) => ({ source: "fixture", unit: "", ...value }));
  expect(mongoCard(row, readings, now, now)).toMatchObject({
    primary,
    readiness: { expected: 3 },
    facts: [
      { label: "Secondary lag", items: [{ text: "secondary: 30 s", target: "secondary" }] },
      { label: "Oplog window", items: [{ text: "2 h" }] },
      {
        label: "Disk",
        items: [{ text: "85.0%", tone: "warning", title: "full: 85.0% used\nsmall: 10.0% used" }],
      },
    ],
    issues: [
      { category: "health" },
      { category: "lag", target: "secondary" },
      { category: "volume", reason: "full is 85.0% full" },
    ],
  });
  expect(mongoCard({ ...row, podsRead: "refused" }, readings, now, now - STALE_MS)).toMatchObject({
    readiness: undefined,
    facts: [{ items: [] }, { items: [] }, { items: [] }],
    issues: [{ category: "health" }],
  });
  const calm = readings
    .filter(({ target }) => target !== "secondary")
    .map((item) => (item.metric === "Oplog window" ? { ...item, value: 600 } : item));
  expect(mongoCard(row, calm, now, now).facts).toMatchObject([
    { items: [{ text: "5 s", title: "Worst: minor" }] },
    { items: [{ text: "10 min" }] },
    {},
  ]);
});
