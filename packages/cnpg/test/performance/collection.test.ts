import { afterEach, expect, it, vi } from "vitest";
import { clusterRows } from "../../src/renderer/api/overview/attention";
import {
  cnpgCard,
  cnpgPerformance,
  exporterReadings,
} from "../../src/renderer/api/performance/cnpg";
import { STALE_MS } from "../../src/renderer/api/performance/samples";
import { keyOf } from "../../src/renderer/api/shared/navigation";
import { readInstanceStatus } from "../../src/renderer/api/writes/actions";
import { fixtureNow, inventory, pods, variantOf } from "../support/fixtures";

vi.mock("../../src/renderer/api/writes/actions", () => ({ readInstanceStatus: vi.fn() }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("merges exporter, replay lag and kubelet readings while skipping hibernated workloads", async () => {
  const rows = clusterRows(inventory(), fixtureNow());
  const billing = rows.find(({ cluster }) => cluster.getName() === "billing-db");
  const reports = rows.find(({ cluster }) => cluster.getName() === "reports-db");
  if (!billing || !reports) throw new Error("expected the CNPG fixtures");
  const primary = billing.cluster.status?.currentPrimary;
  const replica = billing.cluster.status?.instanceNames?.find((name) => name !== primary);
  if (!primary || !replica) throw new Error("expected the primary and replica");
  const namespace = billing.cluster.getNs();
  const pod = pods().find((each) => each.getName() === primary);
  if (!pod) throw new Error("expected the primary pod");
  const fetch = vi.fn(async (url: string) => {
    if (url.includes("/stats/summary"))
      return Response.json({
        pods: [
          {
            podRef: { namespace, name: primary, uid: pod.metadata.uid },
            network: { rxBytes: 40 },
          },
        ],
      });
    if (url.includes(`/${replica}:9187/`)) return new Response(null, { status: 403 });
    return new Response('cnpg_pg_stat_database_xact_commit{datname="billing"} 15');
  });
  vi.stubGlobal("fetch", fetch);
  vi.mocked(readInstanceStatus).mockResolvedValue({
    currentLsn: "0/100",
    replicationInfo: [
      { applicationName: replica, replayLsn: "0/F0", replayLag: "00:00:35", state: "streaming" },
    ],
  });
  const signal = new AbortController().signal;
  const key = keyOf(billing.cluster);
  const readings = await cnpgPerformance([billing, reports], pods(), signal, true);
  expect(readInstanceStatus).toHaveBeenCalledExactlyOnceWith(namespace, primary);
  expect(readings[keyOf(reports.cluster)]).toEqual([]);
  expect(readings[key]).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ target: `${primary} / billing`, metric: "Commits", value: 15 }),
      expect.objectContaining({ target: replica, metric: "Commits", state: "Access denied" }),
      expect.objectContaining({ target: replica, metric: "Replay lag", unit: "s", value: 35 }),
      expect.objectContaining({
        target: replica,
        metric: "WAL not replayed",
        unit: "B",
        value: 16,
      }),
      expect.objectContaining({ target: primary, metric: "Network received", value: 40 }),
    ]),
  );

  const light = await cnpgPerformance([billing], pods(), signal, false);
  expect(light[key]?.map(({ source }) => source)).not.toContain("CNPG exporter");
  expect(readInstanceStatus).toHaveBeenCalledTimes(1);

  vi.mocked(readInstanceStatus).mockRejectedValue(new Error("instance timeout"));
  const unavailable = await cnpgPerformance([billing], [], signal, true);
  expect(
    unavailable[key]?.filter(({ metric }) => ["Replay lag", "WAL not replayed"].includes(metric)),
  ).toMatchObject([
    { value: undefined, state: "Collection delayed" },
    { value: undefined, state: "Collection delayed" },
  ]);
  const cancelled = await cnpgPerformance([billing], [], AbortSignal.abort(), true);
  expect(cancelled[key]?.map(({ source }) => source)).not.toContain("CNPG exporter");
  expect(readInstanceStatus).toHaveBeenCalledTimes(2);
});

it("aggregates active sessions and preserves server restart identity in exporter samples", () => {
  const readings = exporterReadings(
    "primary",
    [
      "cnpg_pg_postmaster_start_time 123",
      'cnpg_backends_total{application_name="api",datname="one",state="active",usename="app"} 2',
      'cnpg_backends_total{application_name="",datname="two",state="active",usename="app"} 3',
      "cnpg_backends_total 99",
      'cnpg_backends_max_tx_duration_seconds{datname="one",state="active",usename="app"} 40',
      "cnpg_collector_wal_bytes 0",
    ].join("\n"),
  );
  expect(readings.find(({ metric }) => metric === "Sessions: active")?.value).toBe(5);
  expect(readings.find(({ metric }) => metric === "Sessions: idle")?.value).toBe(0);
  expect(
    exporterReadings("primary", "cnpg_collector_up 1").find(
      ({ metric }) => metric === "Sessions: active",
    )?.value,
  ).toBeUndefined();
  expect(readings.find(({ metric }) => metric === "WAL generated")).toMatchObject({
    value: 0,
    epoch: "/123",
    divisor: 1024 ** 2,
    counter: true,
  });
});

it("combines backup, replication and volume alerts while hiding stale occupancy", () => {
  const now = fixtureNow();
  const row = clusterRows(inventory(), now).find(
    ({ cluster }) => cluster.getName() === "billing-db",
  );
  if (!row) throw new Error("expected the billing fixture");
  const degraded = {
    ...row,
    cluster: variantOf(row.cluster, (raw) => {
      delete raw.status.readyInstances;
      delete raw.status.currentPrimary;
    }),
    health: { tone: "warning" as const, label: "Degraded", reason: "Instances are starting" },
    backup: { ...row.backup, label: "Backup is old", reason: "Last backup is too old" },
    backupFacts: { ...row.backupFacts, archivingMessage: undefined },
    lastBackup: new Date(now - 60_000).toISOString(),
  };
  const lag = { replica: "behind", bytes: 40, seconds: 35, paused: false, verdict: row.health };
  const unknown = { ...lag, replica: "unknown", bytes: undefined, seconds: undefined };
  const lags = [
    unknown,
    { ...lag, replica: "recent", seconds: 0, verdict: { ...lag.verdict, tone: "ok" as const } },
    { ...lag, verdict: { ...lag.verdict, tone: "warning" as const } },
  ];
  const volume = {
    metric: "Volume occupancy",
    target: "data",
    source: "Kubelet",
    unit: "%",
    value: 90,
  };
  const readings = [
    volume,
    { ...volume, target: "stale", observedAt: now - STALE_MS },
    { ...volume, target: "missing", value: undefined },
    { ...volume, target: "forbidden", state: "Access denied" as const },
    { ...volume, target: "small", value: 10, observedAt: now },
    { ...volume, metric: "Volume used" },
  ];
  const card = cnpgCard(degraded, lags, readings, now, now);
  expect(card).toMatchObject({ readiness: { ready: 0 }, primary: undefined });
  const cells = ({ facts }: typeof card) =>
    Object.fromEntries(
      facts.map(({ label, items }) => [label, items.map(({ text, tone }) => [text, tone])]),
    );
  expect(cells(card)).toMatchObject({
    "Replay lag": expect.arrayContaining([["behind: 35 s", "warning"]]),
    Disk: [["90.0%", "warning"]],
  });
  expect(card.facts.at(-1)?.items[0]?.title).toBe("data: 90.0% used\nsmall: 10.0% used");
  expect(card.issues.map(({ category }) => category)).toEqual([
    "health",
    "archive",
    "backup",
    "lag",
    "volume",
  ]);
  expect(cells(cnpgCard(degraded, [], readings, now, now - STALE_MS))).toMatchObject({
    "Replay lag": [],
    Disk: [],
  });
  const ok = { ...lag, verdict: { ...lag.verdict, tone: "ok" as const } };
  const lagOf = (...entries: (typeof ok)[]) =>
    cnpgCard(degraded, entries, [], now).facts[0]?.items.map(({ text }) => text);
  expect(lagOf(ok)).toEqual(["35 s"]);
  expect(lagOf({ ...ok, replica: "far", bytes: 41, seconds: 1 }, ok)).toEqual(["1 s"]);
  expect(lagOf({ ...ok, seconds: undefined } as unknown as typeof ok)).toEqual(["40 B"]);
  expect(lagOf({ ...ok, bytes: undefined, seconds: undefined } as unknown as typeof ok)).toEqual([
    "Unknown",
  ]);
});
