import { formatValue, isState } from "../api/performance/metric-format";
import type { Reading } from "../api/performance/samples";

export interface MetricPoint {
  at: number;
  value?: number;
}

export function measured(point: MetricPoint): point is { at: number; value: number } {
  return point.value !== undefined && Number.isFinite(point.value);
}

/** Fewer samples than this are a number to read, not a trend to look at. */
export const CHART_SAMPLES = 3;

export type AllocationReading = Pick<Reading, "metric" | "target" | "allocation">;

export type PlotSeries = Omit<Reading, "source"> & { points: MetricPoint[] };

interface PlotOptions {
  to: number;
  stale: number;
  showFullScale: boolean;
}

function usageState(series: PlotSeries, to: number, stale: number) {
  if (series.state) return series.state;
  if (series.observedAt !== undefined && to - series.observedAt >= stale) {
    return "Collection delayed";
  }
  const last = series.points.at(-1)?.value;
  if (last !== undefined) return formatValue(last, series.unit);
  if (series.counter && series.value !== undefined) return "Waiting for consecutive samples";
  return "Metric unavailable";
}

function plotOf(points: readonly MetricPoint[]) {
  const values = points.filter(measured).map(({ value }) => value);

  return values.length > 0
    ? { samples: values.length, min: Math.min(...values), max: Math.max(...values) }
    : undefined;
}

/** `top` is the highest usage on the chart, which another line may set. */
export function metricPlotView(
  series: PlotSeries,
  podReadings: readonly AllocationReading[],
  { to, stale, showFullScale }: PlotOptions,
  top?: number,
) {
  const allocation = podReadings.find(
    ({ metric, target }) => metric === series.metric && target === series.target,
  )?.allocation;
  const plot = plotOf(series.points);
  const highest = top ?? plot?.max;

  const references = (["request", "limit"] as const).map((kind) => {
    const value = allocation?.[kind];
    const amount = typeof value === "number" ? value : undefined;

    return {
      kind,
      amount,
      // A limit far above the usage would flatten it, so it waits for the full scale.
      aboveChart:
        amount !== undefined && highest !== undefined && !showFullScale && amount > highest,
      text:
        amount === undefined ? String(value ?? "Unavailable") : formatValue(amount, series.unit),
    };
  });

  return {
    plot,
    references,
    state: usageState(series, to, stale),
    canToggleScale:
      highest !== undefined &&
      references.some(({ amount }) => amount !== undefined && amount > highest),
  };
}

/** What tells one line from the others: its container, its pod, or both. */
function lineNames(targets: string[]) {
  const parts = targets.map((target) => target.split(" / "));
  const [first] = parts;
  const samePod = parts.every(([pod]) => pod === first?.[0]);
  const sameContainer = parts.every(([, container]) => container === first?.[1]);

  return targets.map((target, index) => {
    const [pod = target, container] = parts[index] ?? [];
    if (targets.length === 1 || !container || samePod === sameContainer) return target;
    return samePod ? container : pod;
  });
}

/** One chart: every container or instance of a metric, and the levels they share. */
export function metricChartView<Series extends PlotSeries>(
  { metric, unit, lines }: { metric: string; unit: string; lines: Series[] },
  podReadings: readonly AllocationReading[],
  options: PlotOptions,
) {
  const plots = lines.flatMap(({ points }) => plotOf(points) ?? []);
  const plot =
    plots.length > 0
      ? {
          samples: Math.max(...plots.map(({ samples }) => samples)),
          min: Math.min(...plots.map(({ min }) => min)),
          max: Math.max(...plots.map(({ max }) => max)),
        }
      : undefined;
  const names = lineNames(lines.map(({ target }) => target));
  const views = lines.map((series, index) => ({
    series,
    name: names[index] ?? series.target,
    ...metricPlotView(series, podReadings, options, plot?.max),
  }));

  const levels = new Map<string, { kind: "request" | "limit"; amount: number; names: string[] }>();
  for (const { name, references } of views) {
    for (const { kind, amount, aboveChart } of references) {
      if (amount === undefined || aboveChart) continue;
      const level = levels.get(`${kind}/${amount}`) ?? { kind, amount, names: [] };
      level.names.push(name);
      levels.set(`${kind}/${amount}`, level);
    }
  }

  return {
    metric,
    unit,
    plot,
    drawn: plot !== undefined && plot.samples >= CHART_SAMPLES && !isState(unit),
    lines: views,
    levels: [...levels.values()].map(({ kind, amount, names }) => {
      const label = kind === "request" ? "Request" : "Limit";
      return {
        kind,
        amount,
        label: names.length === lines.length ? label : `${label} · ${names.join(", ")}`,
      };
    }),
    canToggleScale: views.some(({ canToggleScale }) => canToggleScale),
  };
}

/** Points for the host's chart: x in milliseconds, and a null y where a sample is missing. */
export function chartPoints(points: readonly MetricPoint[], factor = 1, level?: number) {
  return points.map((point) => ({
    x: point.at,
    y: level !== undefined ? level * factor : measured(point) ? point.value * factor : null,
  }));
}
