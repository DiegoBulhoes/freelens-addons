import { expect, it, vi } from "vitest";
import {
  testExecPermission,
  testHistory,
  testInfrastructure,
  testMetricFormat,
} from "../../../mongodb/test/support/performance-contract";
import { testHistoryResilience } from "../../../mongodb/test/support/prometheus-history-contract";
import * as history from "../../src/renderer/api/performance/history";
import { parseInfo } from "../../src/renderer/api/performance/info";
import { formatValue } from "../../src/renderer/api/performance/metric-format";
import * as prometheusHistory from "../../src/renderer/api/performance/prometheus-history";
import {
  clusterNodes,
  offsetDifference,
  redisReadings,
} from "../../src/renderer/api/performance/redis";
import * as samples from "../../src/renderer/api/performance/samples";
import { displaySeries } from "../../src/renderer/api/performance/samples";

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

it("keeps byte offsets precise and identifies the primary of a cluster replica", () => {
  expect(offsetDifference("9007199254740995", "9007199254740993")).toBe(2);
  expect(offsetDifference("5", "6")).toBeUndefined();
  expect(offsetDifference(undefined, "6")).toBeUndefined();
  expect(
    clusterNodes(
      "abc 127.0.0.1:6379@16379 myself,master - 0 0 1 connected 0-4095\ndef 127.0.0.1:6380@16380 slave abc 0 0 2 connected",
    ),
  ).toMatchObject([
    { id: "abc", slots: "0-4095" },
    { id: "def", primary: "abc" },
  ]);
});

it("calculates interval hit ratios and preserves zero, disabled and denied states", () => {
  const history = [
    "run_id:a\nkeyspace_hits:10\nkeyspace_misses:10",
    "run_id:a\nkeyspace_hits:13\nkeyspace_misses:11",
    "run_id:a\nkeyspace_hits:13\nkeyspace_misses:15",
    "run_id:b\nkeyspace_hits:2\nkeyspace_misses:2",
  ].map((text, index) => ({
    at: index * 30_000,
    readings: redisReadings("redis", parseInfo(text)),
  }));
  expect(
    displaySeries(history)
      .find(({ metric }) => metric === "Cache hit rate")
      ?.points.map(({ value }) => value),
  ).toEqual([undefined, 75, 0, undefined]);
  const standalone = redisReadings(
    "redis",
    parseInfo("# Persistence\r\naof_enabled:0\r\nblocked_clients:0"),
  );
  expect(standalone.find(({ metric }) => metric === "Blocked clients")?.value).toBe(0);
  expect(standalone.find(({ metric }) => metric === "AOF write")?.state).toBe("Disabled");
  expect(
    redisReadings("redis", {}, "Access denied").every(({ state }) => state === "Access denied"),
  ).toBe(true);
});
