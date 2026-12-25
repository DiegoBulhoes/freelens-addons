import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import {
  testHistory,
  testInfrastructure,
  testMetricFormat,
} from "../../../mongodb/test/support/performance-contract";
import { testHistoryResilience } from "../../../mongodb/test/support/prometheus-history-contract";
import { clusterRows } from "../../src/renderer/api/overview/attention";
import { cnpgCard, exporterReadings } from "../../src/renderer/api/performance/cnpg";
import * as history from "../../src/renderer/api/performance/history";
import { formatValue } from "../../src/renderer/api/performance/metric-format";
import * as prometheusHistory from "../../src/renderer/api/performance/prometheus-history";
import * as samples from "../../src/renderer/api/performance/samples";
import { displaySeries } from "../../src/renderer/api/performance/samples";
import { fixtureNow, inventory } from "../support/fixtures";

const { requestMetrics } = vi.hoisted(() => ({ requestMetrics: vi.fn() }));
vi.mock("@freelensapp/extensions", async (importOriginal) => {
  const host = await importOriginal<typeof import("../support/freelens-host")>();
  return {
    ...host,
    Renderer: { ...host.Renderer, K8sApi: { ...host.Renderer.K8sApi, requestMetrics } },
  };
});

testInfrastructure(samples);
testHistory(history, requestMetrics);
testMetricFormat(formatValue);
testHistoryResilience(prometheusHistory);

it("shows WAL failure on a cluster whose instances are ready and flags hibernation separately", () => {
  const now = fixtureNow();
  const rows = clusterRows(inventory(), now);
  const rowsByName = new Map(rows.map((row) => [row.cluster.getName(), row]));
  const billing = rowsByName.get("billing-db");
  const reports = rowsByName.get("reports-db");
  if (!billing || !reports) throw new Error("expected billing and reports clusters");
  const affected = cnpgCard(billing, [], [], now);
  expect(affected.readiness).toEqual({ ready: 2, expected: 2 });
  expect(affected.issues.some(({ category }) => category === "archive")).toBe(true);
  expect(cnpgCard(reports, [], [], now).state).toMatchObject({ label: "Hibernated", tone: "info" });
});

it("preserves per-interval archives and makes resets and missing samples chart gaps", () => {
  const base = readFileSync(new URL("../fixtures/metrics.txt", import.meta.url), "utf8");
  const series = displaySeries(
    [11, 13, undefined, 14, 0, 1].map((value, index) => ({
      at: index * 30_000,
      readings: exporterReadings(
        "postgres",
        value === undefined
          ? ""
          : `${base}\ncnpg_pg_stat_archiver_archived_count ${value}\ncnpg_collector_pg_wal{value="size"} 4194304`,
        "pod",
      ),
    })),
  );
  expect(
    series.find(({ metric }) => metric === "Archives completed")?.points.map(({ value }) => value),
  ).toEqual([undefined, 2, undefined, undefined, undefined, 1]);
  expect(series.find(({ metric }) => metric === "pg_wal on disk")).toMatchObject({
    unit: "MiB",
    value: 4,
  });
  expect(
    exporterReadings("postgres", "", "pod", "Access denied").every(
      ({ state }) => state === "Access denied",
    ),
  ).toBe(true);
});
