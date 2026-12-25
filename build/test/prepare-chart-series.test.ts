import { describe, expect, it } from "vitest";
import { type Reading, SAMPLE_MS, type Snapshot } from "../renderer/api/performance/samples";
import { prepareChartSeries } from "../renderer/components/prepare-chart-series";

const from = 100_000;
const to = 190_000;
const reading = (
  metric: string,
  target: string,
  value: number | undefined,
  extra: Partial<Reading> = {},
): Reading => ({ metric, target, value, source: "Freelens Prometheus", unit: "samples", ...extra });
const measurement = (at: number, ...readings: Reading[]): Snapshot => ({ at, readings });
const query = { from, to, selected: 5, instance: "", instances: ["idle", "database"] };
const prepare = (
  history: Snapshot[],
  remote: Snapshot[],
  options: Partial<Parameters<typeof prepareChartSeries>[2]> = {},
) => prepareChartSeries(history, remote, { ...query, ...options });

describe("preparing performance charts", () => {
  it("uses a baseline before the window to calculate the first visible counter rate", () => {
    const result = prepare(
      [
        measurement(from - SAMPLE_MS, reading("transactions", "database", 10, { counter: true })),
        measurement(from, reading("transactions", "database", 40, { counter: true })),
        measurement(to + 1, reading("transactions", "database", 100, { counter: true })),
      ],
      [],
    );

    expect(result.plotted[0]?.points).toEqual([{ at: from, value: 1 }]);
    expect(result.partialHistory).toBe(false);
  });

  it("picks a measured instance and keeps source arrays independent", () => {
    const engine1 = reading("first", "database", 0, { source: "engine" });
    const engine2 = reading("second", "database", 2, { source: "engine" });
    const host = reading("CPU", "database / postgres", 12);
    const idle = reading("idle-only", "idle", undefined);
    const history = [measurement(to, engine1, engine2, idle)];
    const remote = [measurement(160_000, host), measurement(to, host)];

    const dashboard = prepare(history, remote, {
      instance: undefined,
      instances: ["idle", "database", "idle"],
    });
    expect(dashboard.targets).toEqual(["database", "idle"]);
    expect(dashboard.focus).toBe("database");
    expect(dashboard.plotted.map(({ metric }) => metric)).toEqual(["first", "second", "CPU"]);
    expect(dashboard.partialHistory).toBe(true);
    expect(dashboard.plotted[0]?.points).toEqual([{ at: to, value: 0 }]);

    const all = prepare(history, remote);
    expect(all.focus).toBe("");
    expect(all.unavailable.map(({ metric }) => metric)).toEqual(["idle-only"]);

    const explicit = prepare(history, remote, { instance: "removed" });
    expect(explicit.focus).toBe("removed");
    expect(explicit.plotted).toHaveLength(0);
    expect(explicit.partialHistory).toBe(false);

    expect(prepare(history, remote, { selected: undefined }).partialHistory).toBe(false);
    expect(prepare([], [], { instance: undefined }).focus).toBe("");
  });

  it("keeps allocation-only cards visible and leaves unavailable series for collapsed details", () => {
    const result = prepare(
      [
        measurement(
          to,
          reading("memory", "database", undefined, { allocation: { request: 128, limit: 256 } }),
          reading("transactions", "database", undefined, { state: "Access denied" }),
        ),
      ],
      [],
    );

    expect(result.plotted).toHaveLength(0);
    expect(result.groups.flatMap(({ charts }) => charts.map(({ metric }) => metric))).toEqual([
      "memory",
    ]);
    expect(result.unavailable.map(({ metric }) => metric)).toEqual(["transactions"]);
  });

  it("puts the containers of a metric in one chart, and the charts in their groups", () => {
    const result = prepare(
      [
        measurement(
          to,
          reading("Network received", "database", 1),
          reading("CPU usage", "database / sidecar", 1),
          reading("Container disk read", "database / postgres", 1),
          reading("Volume used", "database", 1),
          reading("CPU usage", "database / postgres", 2),
          reading("Sessions", "database", 3),
          reading("Lag", "database", 3, { unit: "s" }),
        ),
      ],
      [],
    );

    expect(
      result.groups.map(({ name, charts }) => [
        name,
        charts.map(({ metric, lines }) => [metric, lines.map(({ target }) => target)]),
      ]),
    ).toEqual([
      [
        "Database",
        [
          ["Sessions", ["database"]],
          ["Lag", ["database"]],
        ],
      ],
      ["CPU and memory", [["CPU usage", ["database / sidecar", "database / postgres"]]]],
      [
        "Storage",
        [
          ["Volume used", ["database"]],
          ["Container disk read", ["database / postgres"]],
        ],
      ],
      ["Network", [["Network received", ["database"]]]],
    ]);
  });

  it("draws one source per line: the longest that is still current", () => {
    const local = reading("CPU usage", "database", 1, { source: "kubelet" });
    const remote = reading("CPU usage", "database", 2);
    const sources = (history: Snapshot[], prometheus: Snapshot[], end = to) =>
      prepare(history, prometheus, { from: 0, to: end }).plotted.map(({ source }) => source);

    expect(
      sources(
        [measurement(to, local)],
        [measurement(to - 30_000, remote), measurement(to, remote)],
      ),
    ).toEqual(["Freelens Prometheus"]);
    expect(
      sources(
        [measurement(to * 10, local)],
        [measurement(from, remote), measurement(to, remote)],
        to * 10,
      ),
    ).toEqual(["kubelet"]);

    const sidecar = { ...local, target: "database / sidecar" };
    expect(
      sources(
        [measurement(to, local, sidecar)],
        [measurement(from, remote), measurement(to, remote)],
      ),
    ).toEqual(["Freelens Prometheus", "kubelet"]);

    const unread = reading("CPU usage", "database", undefined, { source: "kubelet" });
    const result = prepare([measurement(to, unread)], [measurement(to, remote)]);
    expect(result.unavailable).toEqual([]);
  });

  it("counts a volume as its instance's by the claim's name", () => {
    const result = prepare(
      [
        measurement(
          to,
          reading("Volume used", "data-volume-db-0", 1),
          reading("Volume used", "db-0-wal", 1),
          reading("Volume used", "data-volume-db-1", 1),
          reading("Connections", "data-volume-db-0", 1),
        ),
      ],
      [],
      { instance: "db-0" },
    );

    expect(result.plotted.map(({ metric, target }) => [metric, target])).toEqual([
      ["Volume used", "data-volume-db-0"],
      ["Volume used", "db-0-wal"],
    ]);
  });
});
