import { afterEach, describe, expect, it, vi } from "vitest";
import type * as history from "../../src/renderer/api/performance/history";
import type * as samples from "../../src/renderer/api/performance/samples";

type Samples = Pick<
  typeof samples,
  | "collectionState"
  | "displaySeries"
  | "infrastructure"
  | "memoryLimit"
  | "nearLimit"
  | "readInfrastructure"
  | "uniqueReadings"
  | "STALE_MS"
>;

export function testInfrastructure(api: Samples) {
  const {
    collectionState,
    displaySeries,
    infrastructure,
    memoryLimit,
    nearLimit,
    readInfrastructure,
    uniqueReadings,
    STALE_MS,
  } = api;
  const mib = 1024 ** 2;
  const at = Date.UTC(2026, 0, 1);
  const time = new Date(at).toISOString();
  const pod = { name: "db-0", namespace: "db", node: "node/a", uid: "new" };

  describe("performance infrastructure", () => {
    afterEach(() => vi.unstubAllGlobals());

    it.each([
      [undefined, undefined],
      ["invalid", undefined],
      ["123", 123],
      ["500m", 0.5],
      ["500u", 0.0005],
      ["500n", 0.0000005],
      ["+.5Gi", 512 * mib],
      ["2e6", 2_000_000],
      ["1.5G", 1_500_000_000],
      ["64Mi", 64 * mib],
    ])("decodes Kubernetes memory quantity %s", (input, bytes) => {
      expect(memoryLimit(input)).toBe(bytes);
    });

    it("combines declared and sampled containers and ignores non-local PVCs", () => {
      const readings = infrastructure(
        {
          ...pod,
          containers: [
            {
              name: "db",
              resources: {
                requests: { cpu: "400m", memory: "32Mi" },
                limits: { cpu: "2", memory: "64Mi" },
              },
            },
            { name: "pending", resources: { limits: { cpu: "invalid" } } },
          ],
        },
        {
          podRef: pod,
          startTime: time,
          network: { time, rxBytes: 5, txBytes: 0 },
          containers: [
            {
              name: "db",
              cpu: { time, usageNanoCores: 125_000_000 },
              memory: { time, workingSetBytes: 32 * mib },
            },
            { name: "sidecar", memory: { time: "invalid", workingSetBytes: 0 } },
          ],
          volume: [
            { usedBytes: 90, capacityBytes: 100 },
            { pvcRef: { name: "foreign", namespace: "other" }, usedBytes: 90, capacityBytes: 100 },
            { pvcRef: { name: "unknown", namespace: "db" }, usedBytes: 5, capacityBytes: 0 },
            { pvcRef: { name: "missing", namespace: "db" }, capacityBytes: 100 },
            { pvcRef: { name: "invalid", namespace: "db" }, usedBytes: 5, capacityBytes: -1 },
            {
              pvcRef: { name: "full", namespace: "db" },
              usedBytes: 9 * mib,
              capacityBytes: 10 * mib,
              availableBytes: mib,
              time,
            },
            { pvcRef: { name: "untimed", namespace: "db" }, usedBytes: 85, capacityBytes: 100 },
          ],
        },
      );
      const value = (metric: string, target: string) =>
        readings.find((r) => r.metric === metric && r.target === target);
      expect(value("Network sent", pod.name)).toMatchObject({
        value: 0,
        epoch: time,
        observedAt: at,
      });
      expect(value("CPU usage", "db-0 / db")).toMatchObject({
        value: 125,
        unit: "mCPU",
        observedAt: at,
        allocation: { request: 400, limit: 2000 },
      });
      expect(value("CPU usage", "db-0 / pending")).toMatchObject({
        value: undefined,
        allocation: { request: "Not set", limit: "Unavailable" },
      });
      expect(value("Memory working set", "db-0 / db")).toMatchObject({
        value: 32,
        unit: "MiB",
        allocation: { request: 32, limit: 64 },
      });
      expect(value("Memory working set", "db-0 / sidecar")).toMatchObject({
        value: 0,
        observedAt: undefined,
        allocation: { request: "Unavailable", limit: "Unavailable" },
      });
      expect(value("Memory working set", "db-0 / pending")).toMatchObject({
        value: undefined,
        allocation: { request: "Not set", limit: "Not set" },
      });
      expect(value("Volume available", "full")).toMatchObject({ value: 1 });
      expect(value("Volume occupancy", "foreign")).toBeUndefined();
      for (const target of ["unknown", "missing", "invalid"])
        expect(value("Volume occupancy", target)).toMatchObject({ value: undefined });
      expect(nearLimit(readings, at).map(({ target }) => target)).toEqual(["full", "untimed"]);
      expect(nearLimit(readings, at + STALE_MS).map(({ target }) => target)).toEqual(["untimed"]);
      expect(
        nearLimit(
          infrastructure(
            pod,
            {
              podRef: pod,
              volume: [
                { pvcRef: { name: "denied", namespace: "db" }, usedBytes: 90, capacityBytes: 100 },
              ],
            },
            "Access denied",
          ),
          at,
        ),
      ).toEqual([]);
    });

    it("drops timed PVC pressure exactly when the sample expires", () => {
      const full = {
        metric: "Volume occupancy",
        target: "data",
        unit: "%",
        source: "kubelet",
        value: 85,
        observedAt: at,
      };
      expect(nearLimit([full], at + STALE_MS - 1)).toEqual([full]);
      expect(nearLimit([full], at + STALE_MS)).toEqual([]);
    });

    it("fetches once per node and matches pod identity, propagating API errors", async () => {
      const fetch = vi.fn(async (url: string) => {
        if (url.includes("blocked")) return new Response(null, { status: 403 });
        if (url.includes("empty")) return Response.json({});
        return Response.json({
          pods: [
            { podRef: { ...pod, namespace: "other" }, network: { rxBytes: 1 } },
            { podRef: { ...pod, name: "wrong" }, network: { rxBytes: 2 } },
            { podRef: { ...pod, uid: "old" }, network: { rxBytes: 3 } },
            { podRef: pod, network: { rxBytes: 4 } },
          ],
        });
      });
      vi.stubGlobal("fetch", fetch);
      const signal = new AbortController().signal;
      const result = await readInfrastructure(
        [
          pod,
          { ...pod, uid: undefined },
          { ...pod, node: "blocked" },
          { ...pod, node: "empty" },
          { ...pod, node: undefined },
        ],
        signal,
      );
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(fetch).toHaveBeenCalledWith("/api-kube/api/v1/nodes/node%2Fa/proxy/stats/summary", {
        signal,
      });
      expect(result.map(({ readings }) => readings[0]?.value)).toEqual([
        4,
        3,
        undefined,
        undefined,
        undefined,
      ]);
      expect(result.map(({ readings }) => readings[0]?.state)).toEqual([
        undefined,
        undefined,
        "Access denied",
        undefined,
        undefined,
      ]);
      expect(collectionState(new Error("did not answer"))).toBe("Collection delayed");
      expect(collectionState("unexpected")).toBe("Unavailable");
    });

    it("uses observation times for counter rates and gaps, keeping the latest duplicate reading", () => {
      const base = {
        metric: "Network received",
        target: pod.name,
        source: "Kubelet",
        unit: "MiB/s",
      };
      const counter = { ...base, counter: true, divisor: mib, epoch: time };
      const gauge = { ...base, metric: "Memory" };
      const archive = { ...base, metric: "Archives", counter: "interval" as const };
      const frames = [
        {
          at,
          readings: [
            { ...counter, value: 0, observedAt: at },
            { ...gauge, value: 0 },
            { ...archive, value: 2 },
          ],
        },
        {
          at: at + 30_000,
          readings: [
            { ...counter, value: mib * 10, observedAt: at + 10_000 },
            { ...gauge, value: 1, state: "Unavailable" as const },
            { ...archive, value: 5 },
          ],
        },
        { at: at + 60_000, readings: [{ ...counter, value: mib * 10, observedAt: at + 10_000 }] },
        {
          at: at + 120_000,
          readings: [
            { ...counter, value: mib * 20, observedAt: at + 110_000 },
            { ...gauge, value: 2, observedAt: at },
          ],
        },
        {
          at: at + 150_000,
          readings: [
            { ...counter, value: undefined },
            { ...gauge, value: 3 },
          ],
        },
      ];
      const series = displaySeries(frames);
      const points = (metric: string) =>
        series.find((entry) => entry.metric === metric)?.points.map(({ value }) => value);
      expect(points("Network received")).toEqual([undefined, 1, undefined, undefined, undefined]);
      expect(points("Memory")).toEqual([0, undefined, undefined, undefined, 3]);
      expect(points("Archives")).toEqual([undefined, 3, undefined, undefined, undefined]);
      expect(
        uniqueReadings([
          { ...gauge, value: 1 },
          { ...gauge, value: 0 },
          { ...gauge, source: "other" },
        ]),
      ).toEqual([
        { ...gauge, value: 0 },
        { ...gauge, source: "other" },
      ]);
    });
  });
}

export function testHistory(api: typeof history, requestMetrics: ReturnType<typeof vi.fn>) {
  const { chartRange, historyQuery, historySamples, readHistory } = api;
  describe("performance history", () => {
    afterEach(() => requestMetrics.mockReset());

    it("scopes queries and only includes volume expressions when there are claims", () => {
      expect(historyQuery("db", ["db.0"], [])).toContain('pod=~"db\\\\.0"');
      expect(historyQuery("db", ["db.0"], [])).not.toContain("kubelet_volume_stats");
      expect(historyQuery("db", ["db.0"], ["data"])).toContain('persistentvolumeclaim=~"data"');
    });

    it("normalizes historical container CPU rates to millicores", () => {
      expect(historyQuery("db", ["db-0"], [])).toContain(
        'rate(container_cpu_usage_seconds_total{namespace="db",pod=~"db-0",container!="",container!="POD",image!=""}[2m])',
      );
      expect(
        historySamples(
          [
            {
              metric: { pod: "db-0", container: "db", addon_metric: "cpu" },
              values: [[4000, "0.125"]],
            },
          ],
          4_000_000,
        )[0]?.readings,
      ).toMatchObject([{ metric: "CPU usage", target: "db-0 / db", unit: "mCPU", value: 125 }]);
    });

    it("uses available samples from before local collection by default", () => {
      const end = 4_000_000;
      const local = [{ at: end - 30_000, readings: [] }];
      const remote = [
        { at: end - 3_600_000, readings: [] },
        { at: end, readings: [] },
      ];
      expect(chartRange(local, remote, end)).toEqual({
        from: end - 3_600_000,
        to: end,
        selected: undefined,
      });
      expect(historyQuery("db", [], ["data"])).not.toContain("container_");
    });

    it.each([5, 15, 60])(
      "honors a %i-minute period with 30 seconds of data or no samples",
      (period) => {
        const end = 4_000_000;
        const usage = { metric: "CPU usage", target: "db-0", source: "Kubelet", unit: "mCPU" };
        const first = { at: end - 30_000, readings: [{ ...usage, value: 125 }] };
        const latest = { at: end, readings: [{ ...usage, value: 250 }] };
        const expected = { from: end - period * 60_000, to: end, selected: period };
        expect(chartRange([first, latest], [], end, period)).toEqual(expected);
        expect(chartRange([], [], undefined, period, end)).toEqual(expected);
        expect(chartRange([first, latest], [], end + 30_000, period)).toEqual({
          from: expected.from + 30_000,
          to: end + 30_000,
          selected: period,
        });
      },
    );

    it("converts and groups valid samples without inventing data for bad or absent series", () => {
      const end = 4_000_000;
      expect(
        historySamples(
          [
            {
              metric: { persistentvolumeclaim: "data", addon_metric: "used" },
              values: [
                [4000, "1048576"],
                [3990, "NaN"],
                [3990, " "],
                [100, "1"],
              ],
            },
            {
              metric: { pod: "db", container: "server", addon_metric: "mem" },
              values: [
                [4000, "0"],
                [3990, "2097152"],
                [4001, "20"],
                [Number.NaN, "1"],
              ],
            },
            { metric: { pod: "db", addon_metric: "rx" } },
            { metric: { addon_metric: "rx" }, values: [[4000, "1"]] },
            { metric: { pod: "db", addon_metric: "unknown" }, values: [[4000, "1"]] },
            { metric: { pod: "db" }, values: [[4000, "1"]] },
          ],
          end,
        ),
      ).toMatchObject([
        { at: 3_990_000, readings: [{ target: "db / server", value: 2, unit: "MiB" }] },
        {
          at: end,
          readings: [
            { target: "data", metric: "Volume used", value: 1 },
            { target: "db / server", metric: "Memory working set", value: 0 },
          ],
        },
      ]);
      expect(
        historySamples([{ metric: { cluster: "a" } }, { metric: { cluster: "b" } }], end),
      ).toEqual([]);
    });

    it("requests a quantized hour and tolerates an absent result or a failed proxy", async () => {
      expect(await readHistory("", ["db"], [], 4_000_000)).toMatchObject({ status: "empty" });
      expect(await readHistory("db", [], [], 4_000_000)).toMatchObject({ status: "empty" });
      expect(requestMetrics).not.toHaveBeenCalled();
      requestMetrics
        .mockResolvedValueOnce({
          data: {
            result: [{ metric: { pod: "db", addon_metric: "rx" }, values: [[3990, "1048576"]] }],
          },
        })
        .mockResolvedValueOnce({ data: {} })
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(new Error("offline"));
      expect(await readHistory("db", ["db"], [], 4_000_000)).toMatchObject({
        status: "ready",
        samples: [
          { at: 3_990_000, readings: [{ metric: "Network received", value: 1, unit: "MiB/s" }] },
        ],
      });
      expect(requestMetrics).toHaveBeenCalledExactlyOnceWith(historyQuery("db", ["db"], []), {
        start: 390,
        end: 3990,
        step: 30,
        namespace: "db",
      });
      for (const status of ["empty", "empty", "unavailable"])
        expect(await readHistory("db", ["db"], [], 4_000_000)).toMatchObject({ status });
    });
  });
}

export function testExecPermission(execDenied: typeof samples.execDenied) {
  describe("performance exec permissions", () => {
    afterEach(() => vi.unstubAllGlobals());
    it("checks namespaced pod exec and leaves ambiguous reviews to the probe", async () => {
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(Response.json({ status: { denied: true } }))
        .mockResolvedValueOnce(Response.json({ status: { allowed: false } }))
        .mockResolvedValueOnce(Response.json({ status: { allowed: true } }))
        .mockResolvedValueOnce(Response.json({}))
        .mockResolvedValueOnce(new Response(null, { status: 500 }))
        .mockRejectedValueOnce(new Error("offline"));
      vi.stubGlobal("fetch", fetch);
      const signal = new AbortController().signal;
      const decisions = [];
      for (let i = 0; i < 6; i++) decisions.push(await execDenied("db", signal));
      expect(decisions).toEqual([true, true, false, false, false, false]);
      expect(fetch.mock.calls[0]?.[0]).toBe(
        "/api-kube/apis/authorization.k8s.io/v1/selfsubjectaccessreviews",
      );
      expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: "POST", signal });
      expect(JSON.parse(fetch.mock.calls[0]?.[1].body)).toMatchObject({
        spec: {
          resourceAttributes: {
            namespace: "db",
            verb: "create",
            resource: "pods",
            subresource: "exec",
          },
        },
      });
    });
  });
}

export function testMetricFormat(
  formatValue: typeof import("../../src/renderer/api/performance/metric-format").formatValue,
) {
  it.each([
    [27.74609, "MiB", "27.75 MiB"],
    [1_918_659.4321, "MiB", "1.83 TiB"],
    [0.000465314, "MiB/s", "487.92 B/s"],
    [0, "MiB", "0 MiB"],
    [0.2, "B", "0.2 B"],
    [2048, "B", "2 KiB"],
    [2 ** 41, "MiB", "2,048 PiB"],
    [0.00697, "mCPU", "0.00697 mCPU"],
    [1500, "mCPU", "1.5 CPU"],
    [90, "s", "90 s"],
    [600, "s", "10 min"],
    [7200, "s", "2 h"],
    [259_200, "s", "3 d"],
    [84.5678, "%", "84.57%"],
    [1, "1=ok, 0=error", "OK"],
    [0, "1=ok, 0=error", "Error"],
    [0.5, "1=yes, 0=no", ""],
    [19, "connections", "19 connections"],
  ])("writes %d %s as %s", (value, unit, text) => {
    expect(formatValue(value, unit)).toBe(text);
  });
}
