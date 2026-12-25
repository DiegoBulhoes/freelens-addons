import { formatValue } from "../api/performance/metric-format";
import { CPU_USAGE, MEMORY_USAGE, NEAR_LIMIT } from "../api/performance/samples";
import { type AllocationReading, measured, type PlotSeries } from "./metric-plot";

export interface EngineMetric {
  label: string;
  metric: string;
  /** From this value on it is a warning, and the worst instance counts instead of the sum. */
  warnAt?: number;
}

export interface SummaryItem {
  label: string;
  metric: string;
  value?: string;
  tone?: "critical" | "warning";
  detail?: string;
}

const FULL = 95;

const toneOf = (percent: number | undefined) =>
  percent === undefined || percent < NEAR_LIMIT
    ? undefined
    : percent < FULL
      ? "warning"
      : "critical";

const latest = ({ points }: PlotSeries) => points.findLast(measured)?.value;

function highest<Item extends { value: number }>(items: Item[]) {
  return items.toSorted((a, b) => b.value - a.value)[0];
}

const withValues = (series: readonly PlotSeries[], metric: string) =>
  series.flatMap((item) => {
    const value = item.metric === metric ? latest(item) : undefined;
    return value === undefined ? [] : [{ target: item.target, unit: item.unit, value }];
  });

const total = (items: { value: number }[]) => items.reduce((sum, { value }) => sum + value, 0);

/** The numbers above the charts: what the selection uses now, and how near its limit it is. */
export function metricSummary(
  series: readonly PlotSeries[],
  podReadings: readonly AllocationReading[],
  engine: readonly EngineMetric[],
): SummaryItem[] {
  const resources = [
    { label: "CPU", metric: CPU_USAGE },
    { label: "Memory", metric: MEMORY_USAGE },
  ].map(({ label, metric }): SummaryItem => {
    const used = withValues(series, metric);
    const [first] = used;
    if (!first) return { label, metric };

    const near = highest(
      used.flatMap(({ target, value }) => {
        const limit = podReadings.find((item) => item.metric === metric && item.target === target)
          ?.allocation?.limit;
        return typeof limit === "number" && limit > 0
          ? [{ target, value: (value / limit) * 100 }]
          : [];
      }),
    );
    return {
      label,
      metric,
      value: formatValue(total(used), first.unit),
      tone: toneOf(near?.value),
      detail: near && `${near.target} is at ${formatValue(near.value, "%")} of its limit`,
    };
  });

  const engines = engine.map(({ label, metric, warnAt }): SummaryItem => {
    const items = withValues(series, metric);
    const worst = highest(items);
    if (!worst) return { label, metric };
    if (warnAt === undefined) {
      return { label, metric, value: total(items).toLocaleString() };
    }
    return {
      label,
      metric,
      value: formatValue(worst.value, worst.unit),
      tone: worst.value >= warnAt ? "warning" : undefined,
      detail: `Worst: ${worst.target}`,
    };
  });

  const capacity = new Map(
    withValues(series, "Volume capacity").map(({ target, value }) => [target, value]),
  );
  const occupied = withValues(series, "Volume occupancy");
  const used = withValues(series, "Volume used").flatMap(({ target, value }) => {
    const size = capacity.get(target);
    return size ? [{ target, value: (value / size) * 100 }] : [];
  });
  const fullest = highest<(typeof used)[number]>(occupied.length > 0 ? occupied : used);
  const disk: SummaryItem = {
    label: "Disk",
    metric: occupied.length > 0 ? "Volume occupancy" : "Volume used",
    value: fullest && formatValue(fullest.value, "%"),
    tone: toneOf(fullest?.value),
    detail: fullest && `Fullest: ${fullest.target}`,
  };

  return [...resources, ...engines, disk];
}
