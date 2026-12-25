import { Renderer } from "@freelensapp/extensions";
import { observer } from "mobx-react";
import {
  axisLabel,
  formatValue,
  isScaled,
  isState,
  scaleOf,
} from "../api/performance/metric-format";
import { CPU_USAGE, type displaySeries, MEMORY_USAGE } from "../api/performance/samples";
import { chartPoints, type metricChartView } from "./metric-plot";

const {
  Component: { BarChart, cpuOptions },
  Theme,
} = Renderer;

type Series = ReturnType<typeof displaySeries>[number];
export type ChartView = ReturnType<typeof metricChartView<Series>>;

// The host's own pod chart colours.
const COLOURS: Record<string, string> = {
  [CPU_USAGE]: "#00a7a0",
  [MEMORY_USAGE]: "#c93dce",
  "Network received": "#64c5d6",
  "Network sent": "#46cd9e",
  "Volume used": "#ffc63d",
  "Volume occupancy": "#ffc63d",
};
const LINE_COLOURS = ["#3d90ce", "#ff9800", "#8e6bbf", "#ce3933", "#7a8b99", "#b58900"];
const REQUEST_COLOUR = "#30b24d";

const LEVEL = { type: "line", fill: false, borderWidth: 2, borderDash: [4, 4], tension: 0 };
const LINE = { type: "line", fill: false, borderWidth: 2, tension: 0, pointRadius };

// A sample between two gaps has no line to show it.
function pointRadius({ dataset, dataIndex }: PointContext) {
  const has = (index: number) => typeof dataset.data[index]?.y === "number";

  return has(dataIndex) && !has(dataIndex - 1) && !has(dataIndex + 1) ? 2 : 0;
}

interface PointContext {
  dataset: { data: { y: number | null }[] };
  dataIndex: number;
}

interface TooltipItem {
  dataset: { label?: string };
  parsed: { y: number | null };
}

function chartOptions(unit: string, sharedTimes: boolean) {
  // Samples of two sources pair up by position, not by time, so each line answers for itself.
  const hover = { mode: sharedTimes ? "index" : "nearest", axis: "x", intersect: false };

  return {
    interaction: hover,
    scales: {
      y: { ticks: { callback: (value: number | string) => axisLabel(Number(value), unit) } },
    },
    plugins: {
      tooltip: {
        ...hover,
        callbacks: {
          label: ({ dataset, parsed }: TooltipItem) =>
            `${dataset.label}: ${parsed.y === null ? "no data" : formatValue(parsed.y, unit)}`,
        },
      },
    },
  };
}

/** One metric: a line for each instance, container or volume. */
export const MetricPlot = observer(
  ({ view, from, to }: { view: ChartView; from: number; to: number }) => {
    const { metric, unit, plot, drawn, lines, levels } = view;
    const { chartCapacityColor } = Theme.activeTheme.get().colors;
    const isResource = metric === CPU_USAGE || metric === MEMORY_USAGE;
    const single = lines.length === 1;
    const targets = lines.map(({ series }) => series.target);
    const sources = [...new Set(lines.map(({ series }) => series.source))];
    const pods = [...new Set(targets.map((target) => target.split(" / ")[0]))];
    const longest = lines.reduce<Series["points"]>(
      (points, { series }) => (series.points.length > points.length ? series.points : points),
      [],
    );
    const colour = COLOURS[metric] ?? "#00a7a0";
    // In the unit it is read in, so that the axis steps in round numbers of it.
    const top = Math.max(plot?.max ?? 0, ...levels.map(({ amount }) => amount));
    const scale = scaleOf(top, unit);
    const datasets = [
      ...lines.map(({ series, name }, index) => ({
        ...LINE,
        id: single ? "usage" : `usage:${series.target}`,
        label: single ? (isResource ? "Usage" : metric) : name,
        borderColor: index === 0 ? colour : LINE_COLOURS[(index - 1) % LINE_COLOURS.length],
        data: chartPoints(series.points, scale.factor),
      })),
      ...levels.map(({ kind, amount, label }) => ({
        ...LEVEL,
        id: `${kind}:${amount}`,
        label,
        borderColor: kind === "request" ? REQUEST_COLOUR : chartCapacityColor,
        pointRadius: 0,
        data: chartPoints(longest, scale.factor, amount),
      })),
    ];

    return (
      <section
        className="__ADDON_PREFIX__-section __ADDON_PREFIX__-box __ADDON_PREFIX__-chart"
        data-metric={metric}
      >
        <h3>
          {metric} {!isScaled(unit) && <span className="__ADDON_PREFIX__-muted">({unit})</span>}
        </h3>
        <p className="__ADDON_PREFIX__-muted">
          {single
            ? targets[0]
            : pods.length === 1
              ? pods[0]
              : `${pods.length} ${metric.startsWith("Volume") ? "volumes" : "instances"}`}{" "}
          · {sources.join(", ")}
        </p>
        {lines.map(({ series, name, state, references }) => (
          <ul
            key={series.id}
            className="__ADDON_PREFIX__-chart__values"
            data-target={series.target}
            aria-label={`${metric} of ${series.target}`}
            title={isResource ? "Request and limit reflect the current pod spec." : undefined}
          >
            <li data-legend="usage">
              <strong>{single ? (isResource ? "Usage" : "Now") : name}</strong> {state}
            </li>
            {isResource &&
              references.map(({ kind, text, aboveChart }) => (
                <li key={kind} data-legend={kind}>
                  <strong>{kind === "request" ? "Request" : "Limit"}</strong> {text}
                  {drawn && aboveChart && " (above chart)"}
                </li>
              ))}
          </ul>
        ))}
        {plot && drawn && (
          <div
            role="img"
            data-samples={plot.samples}
            aria-label={`${metric} for ${targets.join(", ")}, values ${formatValue(plot.min, unit)} to ${formatValue(plot.max, unit)}, from ${new Date(from).toLocaleString()} to ${new Date(to).toLocaleString()}. Gaps indicate missing samples.`}
          >
            <BarChart
              // The host's update drops a line that came, so a new set remounts.
              key={datasets.map(({ id }) => id).join("|")}
              name={`${targets.join("-")}-${metric}`}
              // A null y is a gap to Chart.js; the host's point type leaves null out.
              data={{ datasets: datasets as unknown as Renderer.Component.ChartDataSets[] }}
              options={
                chartOptions(scale.unit, sources.length === 1) as unknown as typeof cpuOptions
              }
              minTime={to > from ? from / 1000 : undefined}
              maxTime={to > from ? to / 1000 : undefined}
            />
          </div>
        )}
        {plot && !drawn && !isState(unit) && (
          <p className="__ADDON_PREFIX__-hint">The chart appears after a few samples.</p>
        )}
      </section>
    );
  },
);
