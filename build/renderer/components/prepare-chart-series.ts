import {
  CPU_USAGE,
  displaySeries,
  MEMORY_USAGE,
  type Reading,
  SAMPLE_MS,
  type Snapshot,
  STALE_MS,
} from "../api/performance/samples";
import { measured } from "./metric-plot";

type ChartSeries = Pick<Reading, "metric" | "unit" | "target" | "source">;

interface ChartSelection {
  from: number;
  to: number;
  selected?: number;
  /** "" is all of them; without it, the first that has a sample. */
  instance?: string;
  instances: string[];
}

const GROUPS = ["Database", "CPU and memory", "Storage", "Network"] as const;

// Others keep the order they are collected in, after these.
const ORDER = [
  CPU_USAGE,
  MEMORY_USAGE,
  "Volume occupancy",
  "Volume used",
  "Volume available",
  "Volume capacity",
  "Container disk read",
  "Container disk write",
  "Network received",
  "Network sent",
];
const rank = (metric: string) => (ORDER.indexOf(metric) + ORDER.length + 1) % (ORDER.length + 1);

function groupOf(metric: string): (typeof GROUPS)[number] {
  if (metric === CPU_USAGE || metric === MEMORY_USAGE) return "CPU and memory";
  if (/^(?:Volume|Container disk) /.test(metric)) return "Storage";
  if (/^(?:Network|Input traffic|Output traffic)/.test(metric)) return "Network";
  return "Database";
}

// A volume carries its claim's name, which ends with the pod's or starts with it.
const matches = ({ metric, target }: ChartSeries, instance: string) =>
  !instance ||
  target === instance ||
  target.startsWith(`${instance} / `) ||
  (metric.startsWith("Volume ") &&
    (target.endsWith(`-${instance}`) || target.startsWith(`${instance}-`)));

const chartKey = ({ metric, unit }: ChartSeries) => JSON.stringify([metric, unit]);
const lineKey = ({ metric, unit, target }: ChartSeries) => JSON.stringify([metric, unit, target]);

export function prepareChartSeries(
  history: Snapshot[],
  remote: Snapshot[],
  { from, to, selected, instance, instances }: ChartSelection,
) {
  const series = [history, remote]
    // A counter's first rate needs the sample before the window.
    .flatMap((snapshots) => displaySeries(snapshots.filter(({ at }) => at >= from - STALE_MS)))
    .map((item) => ({
      ...item,
      points: item.points.filter(({ at }) => at >= from && at <= to),
    }));
  const targets = [...new Set(instances)].sort((left, right) => left.localeCompare(right));
  const focus =
    instance ??
    targets.find((target) =>
      series.some((item) => matches(item, target) && item.points.some(measured)),
    ) ??
    "";
  const visible = series.filter((item) => matches(item, focus));

  // Two sources can measure one metric. The chart keeps the one that is current and goes back
  // furthest, for all its lines, because lines of two sources do not share their sample times.
  const weight = new Map<string, number>();
  const sourceKey = (item: ChartSeries) => JSON.stringify([chartKey(item), item.source]);
  for (const item of visible) {
    const samples = item.points.filter(measured);
    const current = (samples.at(-1)?.at ?? 0) > to - 2 * STALE_MS;
    const key = sourceKey(item);
    weight.set(key, Math.max(weight.get(key) ?? 0, samples.length + (current ? 1e6 : 0)));
  }
  const lines = new Map<string, (typeof visible)[number]>();
  for (const item of visible) {
    if (!item.points.some(measured)) continue;
    const other = lines.get(lineKey(item));
    if (!other || (weight.get(sourceKey(item)) ?? 0) > (weight.get(sourceKey(other)) ?? 0)) {
      lines.set(lineKey(item), item);
    }
  }
  const plotted = [...lines.values()];
  const partialHistory =
    selected !== undefined &&
    plotted.length > 0 &&
    !plotted.some(({ points }) =>
      points.some((point) => point.at <= from + SAMPLE_MS && measured(point)),
    );

  const unmeasured = visible.filter((item) => !lines.has(lineKey(item)));
  const configured = unmeasured.filter(({ allocation }) => allocation);
  const unavailable = unmeasured.filter(({ allocation }) => !allocation);

  const charts = new Map<string, { metric: string; unit: string; lines: typeof plotted }>();
  for (const item of [...plotted, ...configured]) {
    const chart = charts.get(chartKey(item)) ?? { metric: item.metric, unit: item.unit, lines: [] };
    chart.lines.push(item);
    charts.set(chartKey(item), chart);
  }
  const groups = GROUPS.map((name) => ({
    name,
    charts: [...charts.values()]
      .filter(({ metric }) => groupOf(metric) === name)
      .sort((a, b) => rank(a.metric) - rank(b.metric)),
  })).filter(({ charts }) => charts.length > 0);

  return { targets, focus, plotted, groups, unavailable, partialHistory };
}
