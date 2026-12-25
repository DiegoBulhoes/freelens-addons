import { describe, expect, it, vi } from "vitest";
import * as history from "../../src/renderer/api/performance/history";
import { formatValue } from "../../src/renderer/api/performance/metric-format";
import { mongoReadings } from "../../src/renderer/api/performance/mongodb";
import * as prometheusHistory from "../../src/renderer/api/performance/prometheus-history";
import * as samples from "../../src/renderer/api/performance/samples";
import {
  collectionState,
  displaySeries,
  type Reading,
} from "../../src/renderer/api/performance/samples";
import {
  testExecPermission,
  testHistory,
  testInfrastructure,
  testMetricFormat,
} from "../support/performance-contract";
import { testHistoryResilience } from "../support/prometheus-history-contract";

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
testExecPermission(samples.execDenied);
testMetricFormat(formatValue);
testHistoryResilience(prometheusHistory);

describe("MongoDB performance samples", () => {
  it("preserves zero and units without assigning values to missing fields", () => {
    const entries = mongoReadings("member", { values: [0, null, undefined, 12, 35, 8, 600, 5] });
    expect(entries.find(({ metric }) => metric === "Connections open")).toMatchObject({
      value: 0,
      unit: "connections",
    });
    expect(entries.find(({ metric }) => metric === "Connections active")?.value).toBeUndefined();
    expect(entries.find(({ metric }) => metric === "Oplog size")).toMatchObject({
      value: 5,
      unit: "MiB",
    });
    expect(collectionState(new Error("403 Forbidden"))).toBe("Access denied");
  });

  it("breaks rates on restarts, counter rollback and absent samples", () => {
    const counter: Reading = {
      metric: "Commits",
      source: "MongoDB",
      target: "member",
      unit: "commits/s",
      counter: true,
      epoch: "a",
    };
    const samples = [100, 130, 5, 35, undefined, 95, 160, 190].map((value, index) => ({
      at: index * 30_000,
      readings: value === undefined ? [] : [{ ...counter, value, epoch: index >= 6 ? "b" : "a" }],
    }));
    expect(displaySeries(samples)[0]?.points.map(({ value }) => value)).toEqual([
      undefined,
      1,
      undefined,
      1,
      undefined,
      undefined,
      undefined,
      1,
    ]);
  });
});

it("keeps Prometheus units and excludes history that mixes clusters", async () => {
  const { historyQuery, historySamples } = await import(
    "../../src/renderer/api/performance/history"
  );
  expect(historyQuery("db", ["a.0"], ["data-a"])).toContain('pod=~"a\\\\.0"');
  const network = {
    metric: { cluster: "dev", addon_metric: "rx", pod: "a.0" },
    values: [
      [60, "0"],
      [90, "1048576"],
      [1000, "99"],
    ] as [number, string][],
  };
  const points = historySamples([network], 90_000);
  expect(points.map(({ at, readings }) => [at, readings[0]?.value, readings[0]?.unit])).toEqual([
    [60_000, 0, "MiB/s"],
    [90_000, 1, "MiB/s"],
  ]);
  expect(
    historySamples(
      [network, { ...network, metric: { ...network.metric, cluster: "prod" } }],
      90_000,
    ),
  ).toEqual([]);
});
