import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axisLabel } from "../renderer/api/performance/metric-format";
import { CPU_USAGE, MEMORY_USAGE, SAMPLE_MS } from "../renderer/api/performance/samples";
import {
  type AllocationReading,
  metricChartView,
  metricPlotView,
} from "../renderer/components/metric-plot";
import { MetricPlot } from "../renderer/components/metric-plot-card";
import { metricSummary } from "../renderer/components/metric-summary";
import { drawn } from "./freelens-host";
import { mount } from "./react-harness";

const to = 6 * SAMPLE_MS;
const series = {
  id: "cpu",
  metric: CPU_USAGE,
  target: "db-0 / engine",
  source: "Pod metrics",
  unit: "mCPU",
  points: [
    { at: 0, value: 20 },
    { at: SAMPLE_MS },
    { at: 2 * SAMPLE_MS, value: 25 },
    { at: to, value: 30 },
  ],
};
const sidecar = { ...series, id: "sidecar", target: "db-0 / sidecar" };
const readings: AllocationReading[] = [{ ...series, allocation: { request: 10, limit: 100 } }];

it("leaves the unit off the axis when the title says it", () => {
  expect(axisLabel(1500, "connections")).toBe("1,500");
  expect(axisLabel(2048, "MiB")).toBe("2 GiB");
});

describe("the numbers above the charts", () => {
  const of = (metric: string, unit: string, value: number, target = "db-0") => ({
    ...series,
    metric,
    unit,
    target,
    points: [{ at: 0, value }, { at: to }],
  });
  const engine = [
    { label: "Clients", metric: "Connections" },
    { label: "Lag", metric: "Lag", warnAt: 30 },
  ];

  it("adds up the containers and warns from the one nearest its limit", () => {
    const [cpu, memory] = metricSummary([series, sidecar], readings, []);
    expect(cpu).toMatchObject({ value: "60 mCPU", tone: undefined });
    expect(cpu?.detail).toBe("db-0 / engine is at 30% of its limit");
    expect(memory).toEqual({ label: "Memory", metric: MEMORY_USAGE });

    const tone = (limit: number | "Not set") =>
      metricSummary([series], [{ ...series, allocation: { request: 1, limit } }], [])[0]?.tone;
    expect([tone(100), tone(34), tone(31), tone("Not set")]).toEqual([
      undefined,
      "warning",
      "critical",
      undefined,
    ]);
  });

  it("sums a count, and takes the worst of a lag and of the volumes", () => {
    const items = metricSummary(
      [
        of("Connections", "connections", 4),
        of("Connections", "connections", 5, "db-1"),
        of("Lag", "s", 2),
        of("Lag", "s", 40, "db-1"),
        of("Volume occupancy", "%", 10),
        of("Volume occupancy", "%", 90, "db-1"),
      ],
      [],
      engine,
    );
    expect(items.slice(2)).toMatchObject([
      { label: "Clients", value: "9" },
      { label: "Lag", value: "40 s", tone: "warning", detail: "Worst: db-1" },
      { label: "Disk", value: "90%", tone: "warning", detail: "Fullest: db-1" },
    ]);
  });

  it("works the disk out of its size, and says nothing it did not measure", () => {
    const disk = (...items: ReturnType<typeof of>[]) => metricSummary(items, [], engine).at(-1);
    expect(disk(of("Volume used", "MiB", 97), of("Volume capacity", "MiB", 100))).toMatchObject({
      value: "97%",
      tone: "critical",
    });
    expect(disk(of("Volume used", "MiB", 97))?.value).toBeUndefined();
    expect(metricSummary([], [], engine).every(({ value }) => value === undefined)).toBe(true);
    expect(metricSummary([of("Lag", "s", 1)], [], engine)[3]?.tone).toBeUndefined();
  });
});

it("reports unavailable, delayed and pending counter readings separately", () => {
  const options = { to, stale: SAMPLE_MS, showFullScale: false };
  const missing = { ...series, points: [{ at: to }] };
  expect(metricPlotView(missing, [], options)).toMatchObject({
    plot: undefined,
    state: "Metric unavailable",
    canToggleScale: false,
  });
  expect(metricPlotView({ ...missing, counter: true, value: 42 }, [], options).state).toBe(
    "Waiting for consecutive samples",
  );
  expect(metricPlotView({ ...series, observedAt: to - SAMPLE_MS }, [], options).state).toBe(
    "Collection delayed",
  );
  expect(metricPlotView({ ...series, state: "Disabled", observedAt: 0 }, [], options).state).toBe(
    "Disabled",
  );
});

describe("the metric card on the host's chart", () => {
  let view: ReturnType<typeof mount>;

  beforeEach(() => {
    drawn.chart = undefined;
    view = mount();
  });
  afterEach(() => {
    view.close();
    vi.unstubAllGlobals();
  });

  function render(
    lines = [series],
    { showFullScale = false, podReadings = readings, from = 0 } = {},
  ) {
    const { metric, unit } = lines[0] ?? series;
    const options = { to, stale: 2 * SAMPLE_MS, showFullScale };
    const chart = metricChartView({ metric, unit, lines }, podReadings, options);
    view.render(createElement(MetricPlot, { view: chart, from, to }));
  }
  function chart() {
    if (!drawn.chart) throw new Error("Host chart missing");
    return drawn.chart;
  }
  const labels = () => chart().data.datasets.map(({ label }) => label);
  const usage = () => {
    const [first] = chart().data.datasets;
    if (!first) throw new Error("Usage missing");
    return first;
  };
  const text = (selector: string) => view.container.querySelector(selector)?.textContent;

  it("draws the samples in the host's colours over the period, with a gap for a missing one", () => {
    render();
    expect(usage().data.map(({ y }) => y)).toEqual([20, null, 25, 30]);
    expect(usage().borderColor).toBe("#00a7a0");
    expect(chart()).toMatchObject({ minTime: 0, maxTime: to / 1000 });
    expect(view.container.querySelector('[role="img"]')?.getAttribute("data-samples")).toBe("3");

    render([{ ...series, metric: MEMORY_USAGE }]);
    expect(usage().borderColor).toBe("#c93dce");
  });

  it("draws every chart as lines, with a dot only for a sample between two gaps", () => {
    const types = () => new Set(chart().data.datasets.map(({ type }) => type));
    const dots = () => {
      const { data, pointRadius } = usage();
      return data.map((_, dataIndex) =>
        typeof pointRadius === "function"
          ? pointRadius({ dataset: { data }, dataIndex })
          : pointRadius,
      );
    };
    render([series, sidecar]);
    expect(types()).toEqual(new Set(["line"]));
    render([series], { from: to });
    expect(types()).toEqual(new Set(["line"]));
    expect(chart().minTime).toBeUndefined();
    expect(dots()).toEqual([2, 0, 0, 0]);
  });

  it("names the value and the unit in the tooltip and on the axis", () => {
    render();
    const { label } = chart().options.plugins.tooltip.callbacks;
    expect(label({ dataset: { label: "Usage" }, parsed: { y: 20 } })).toBe("Usage: 20 mCPU");
    expect(label({ dataset: { label: "Usage" }, parsed: { y: null } })).toBe("Usage: no data");
    expect(chart().options.scales.y.ticks.callback(1500)).toBe("1.5 CPU");
  });

  it("draws a small rate in the unit it reads best in", () => {
    const points = series.points.map(({ at }) => ({ at, value: 15 / 1024 }));
    render([{ ...series, metric: "Network sent", unit: "MiB/s", points }]);
    expect(usage().data[0]?.y).toBe(15);
    expect(chart().options.scales.y.ticks.callback(15)).toBe("15 KiB/s");
  });

  it("keeps a limit above the usage out until the full scale is asked for", () => {
    render();
    expect(labels()).toEqual(["Usage", "Request"]);
    expect(text('[data-legend="limit"]')).toBe("Limit 100 mCPU (above chart)");
    render([series], { showFullScale: true });
    expect(labels()).toEqual(["Usage", "Request", "Limit"]);
    expect(text('[data-legend="limit"]')).toBe("Limit 100 mCPU");
  });

  it("draws one line per container, and one level for those that share it", () => {
    const allocation = (request: number) => ({ request, limit: 25 });
    render([series, sidecar], {
      podReadings: [
        { ...series, allocation: allocation(10) },
        { ...sidecar, allocation: allocation(5) },
      ],
    });
    expect(labels()).toEqual([
      "engine",
      "sidecar",
      "Request · engine",
      "Limit",
      "Request · sidecar",
    ]);
    expect(new Set(chart().data.datasets.map(({ borderColor }) => borderColor)).size).toBe(4);
    expect(view.container.querySelectorAll("ul")).toHaveLength(2);
    expect(text('[data-target="db-0 / sidecar"]')).toContain("sidecar 30 mCPU");

    render([series, { ...series, id: "other", target: "db-1 / engine" }]);
    expect(labels().slice(0, 2)).toEqual(["db-0", "db-1"]);
    render([series, { ...sidecar, target: "db-1 / sidecar" }]);
    expect(labels().slice(0, 2)).toEqual(["db-0 / engine", "db-1 / sidecar"]);
    expect(text("p")).toContain("2 instances");
    const volume = { ...series, metric: "Volume occupancy" };
    render(["data", "logs"].map((target) => ({ ...volume, id: target, target })));
    expect(text("p")).toContain("2 volumes");
    render([series, { ...sidecar, target: "db-1 / sidecar" }]);
    expect(chart().options.plugins.tooltip.mode).toBe("index");
    render([series, { ...sidecar, source: "Prometheus" }]);
    expect(chart().options.plugins.tooltip.mode).toBe("nearest");
  });

  it("reads a state as a word, with no chart to wait for", () => {
    const points = series.points.map((point) => ({ ...point, value: 1 }));
    render([{ ...series, metric: "AOF write", unit: "1=ok, 0=error", points }]);
    expect(view.container.querySelector("canvas")).toBeNull();
    expect(text('[data-legend="usage"]')).toBe("Now OK");
    expect(view.container.textContent).not.toContain("The chart appears");
  });

  it("shows the number alone until there is a trend, and why there is none", () => {
    render([
      {
        ...series,
        points: [
          { at: 0, value: 20 },
          { at: to, value: 30 },
        ],
      },
    ]);
    expect(view.container.querySelector("canvas")).toBeNull();
    expect(text('[data-legend="usage"]')).toBe("Usage 30 mCPU");
    expect(text('[data-legend="limit"]')).toBe("Limit 100 mCPU");

    render([{ ...series, points: [] }]);
    expect(text('[data-legend="usage"]')).toContain("Metric unavailable");
    render([{ ...series, metric: "Connections", unit: "connections" }]);
    expect(view.container.querySelector('[data-legend="limit"]')).toBeNull();
    expect(labels()).toEqual(["Connections"]);
    expect(text("h3")).toBe("Connections (connections)");
  });
});
