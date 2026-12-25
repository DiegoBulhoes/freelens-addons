import { describe, expect, it } from "vitest";
import { chartPoints, metricPlotView } from "../renderer/components/metric-plot";

const series = {
  target: "db-0 / engine",
  metric: "CPU usage",
  unit: "mCPU",
  points: [
    { at: 0, value: 10 },
    { at: 30, value: 12 },
  ],
};
const options = { to: 30, stale: 90, showFullScale: false };

describe("shared metric plot", () => {
  it("uses the allocation for the same metric and container only", () => {
    const allocation = { request: 11, limit: 1000 };
    const readings = [
      { ...series, metric: "Memory working set", allocation: { request: 400, limit: 500 } },
      { ...series, target: "db-0 / sidecar", allocation: { request: 1, limit: 2 } },
      { ...series, allocation },
    ];
    const usage = metricPlotView(series, readings, options);
    expect(usage.state).toBe("12 mCPU");
    expect(usage.references).toMatchObject([
      { kind: "request", text: "11 mCPU", aboveChart: false },
      { kind: "limit", text: "1 CPU", aboveChart: true },
    ]);
    expect(usage.canToggleScale).toBe(true);

    const full = metricPlotView(series, readings, { ...options, showFullScale: true });
    expect(full.references[1]?.aboveChart).toBe(false);
    expect(full.canToggleScale).toBe(true);
  });

  it("keeps an unconfigured limit out of both the scale and the plot", () => {
    const view = metricPlotView(
      series,
      [{ ...series, allocation: { request: 2, limit: "Not set" } }],
      options,
    );
    expect(view.references).toEqual([
      { kind: "request", amount: 2, text: "2 mCPU", aboveChart: false },
      { kind: "limit", amount: undefined, text: "Not set", aboveChart: false },
    ]);
  });

  it("leaves a gap where a sample is missing, and draws a level across it", () => {
    const points = [{ at: 0, value: 0 }, { at: 30 }, { at: 60, value: Number.NaN }];

    expect(chartPoints(points).map(({ y }) => y)).toEqual([0, null, null]);
    expect(chartPoints(points, 1, 5)).toEqual([
      { x: 0, y: 5 },
      { x: 30, y: 5 },
      { x: 60, y: 5 },
    ]);
  });

  it("describes a missing or delayed sample without fabricating usage", () => {
    const pending = { ...series, points: [], counter: true, value: 0 };
    expect(metricPlotView(pending, [], options)).toMatchObject({
      plot: undefined,
      canToggleScale: false,
      state: "Waiting for consecutive samples",
    });
    expect(metricPlotView({ ...pending, observedAt: 0 }, [], { ...options, to: 90 }).state).toBe(
      "Collection delayed",
    );
    expect(metricPlotView({ ...pending, state: "Access denied" }, [], options).state).toBe(
      "Access denied",
    );
  });
});
