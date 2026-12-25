import { Renderer } from "@freelensapp/extensions";
import { Fragment, type ReactNode, useId, useRef, useState } from "react";
import { chartRange } from "../api/performance/history";
import { type HistoryView, historyMessage } from "../api/performance/prometheus-history";
import { type Snapshot, STALE_MS, WINDOWS } from "../api/performance/samples";
import { metricChartView } from "./metric-plot";
import { MetricPlot } from "./metric-plot-card";
import { metricSummary } from "./metric-summary";
import { engineMetrics, performanceSection } from "./performance-options";
import { prepareChartSeries } from "./prepare-chart-series";
import { StatCard } from "./stat-card";

interface MetricsOption {
  value: string;
  label: string;
}

export function MetricsSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: "Database" | "Instance" | "Time range";
  value: string;
  options: MetricsOption[];
  onChange: (value: string) => void;
}) {
  const id = useId();

  return (
    <div className="__ADDON_PREFIX__-form__field" style={{ minWidth: 0 }}>
      <label htmlFor={id}>{label}</label>
      <Renderer.Component.Select<string, MetricsOption>
        id={id}
        name={`metrics-${label.toLowerCase().replace(" ", "-")}`}
        value={value}
        options={options}
        themeName="lens"
        menuPlacement="auto"
        onChange={(option) => {
          if (option) onChange(option.value);
        }}
      />
    </div>
  );
}

export function PerformanceCharts({
  history,
  prometheus,
  period,
  setPeriod,
  started,
  at,
  target,
  database,
  instances,
  reason,
}: {
  history: Snapshot[];
  prometheus: HistoryView;
  period?: number;
  setPeriod: (minutes: number | undefined) => void;
  started?: number;
  at?: number;
  target?: string;
  database?: ReactNode;
  instances: string[];
  reason?: string;
}) {
  const { samples: remote, status: historyStatus } = prometheus;
  const [instance, setInstance] = useState(target);
  const { from, to, selected } = chartRange(history, remote, at, period);
  const podReadings = history.at(-1)?.readings ?? [];
  const [showFullScale, setShowFullScale] = useState(false);
  const section = useRef<HTMLElement>(null);
  const { targets, focus, plotted, groups, unavailable, partialHistory } = prepareChartSeries(
    history,
    remote,
    { from, to, selected, instance, instances },
  );
  const views = groups.map(({ name, charts }) => ({
    name,
    charts: charts
      .map((chart) => metricChartView(chart, podReadings, { to, stale: STALE_MS, showFullScale }))
      // A trend is worth the room; a lone number goes after them.
      .sort((a, b) => Number(b.drawn) - Number(a.drawn)),
  }));
  const canToggleScale = views.some(({ charts }) =>
    charts.some((chart) => chart.drawn && chart.canToggleScale),
  );
  const summary = plotted.length > 0 ? metricSummary(plotted, podReadings, engineMetrics) : [];
  const time = (value: number) =>
    new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const show = (metric: string) =>
    section.current
      ?.querySelector(`[data-metric="${metric}"]`)
      ?.scrollIntoView({ block: "center", behavior: "smooth" });

  return (
    <section className="__ADDON_PREFIX__-section" data-section={performanceSection} ref={section}>
      <div
        className="__ADDON_PREFIX__-form"
        style={{
          gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 13rem), 1fr))",
        }}
      >
        {database}
        <MetricsSelect
          label="Instance"
          value={focus || "*"}
          options={[
            { value: "*", label: "All instances" },
            ...(focus && !targets.includes(focus) ? [focus, ...targets] : targets).map((item) => ({
              value: item,
              label: item,
            })),
          ]}
          onChange={(value) => setInstance(value === "*" ? "" : value)}
        />
        <MetricsSelect
          label="Time range"
          value={selected?.toString() ?? "available"}
          options={[
            {
              value: "available",
              label: remote.length ? "Available history" : "Since collection started",
            },
            ...WINDOWS.map((minutes) => ({
              value: String(minutes),
              label: minutes === 60 ? "1 h" : `${minutes} min`,
            })),
          ]}
          onChange={(value) => setPeriod(Number(value) || undefined)}
        />
      </div>
      <div className="__ADDON_PREFIX__-section__bar">
        <p
          className="__ADDON_PREFIX__-muted"
          title={
            started ? `Local collection since ${new Date(started).toLocaleTimeString()}` : undefined
          }
        >
          {to > from && `${time(from)}–${time(to)} · `}
          <span data-prometheus-history={historyStatus} aria-live="polite">
            {historyStatus === "ready" ? "Prometheus" : historyMessage(prometheus)}
          </span>
          {at ? ` · updated ${time(at)}` : " · collecting the first sample"}
          {partialHistory && " · Partial history for this period"}
        </p>
        {canToggleScale && (
          <button
            type="button"
            className="__ADDON_PREFIX__-button"
            title={
              showFullScale
                ? "Fits every chart to its usage"
                : "Stretches the CPU and memory charts up to their limits"
            }
            onClick={() => setShowFullScale((full) => !full)}
          >
            {showFullScale ? "Zoom to usage" : "Show full resource scale"}
          </button>
        )}
      </div>
      {summary.length > 0 && (
        <div
          className="__ADDON_PREFIX__-cards"
          data-summary
          style={{ gridTemplateColumns: "repeat(auto-fill, minmax(12rem, 1fr))" }}
        >
          {summary.map(({ label, metric, value, tone, detail }) => (
            <StatCard
              key={label}
              value={value ?? "—"}
              label={label}
              tone={tone}
              title={
                value === undefined
                  ? "No sample for this selection"
                  : [detail, "Shows its chart"].filter(Boolean).join(". ")
              }
              onOpen={value === undefined ? undefined : () => show(metric)}
            />
          ))}
        </div>
      )}
      {plotted.length === 0 && (
        <p role="status">
          {at && historyStatus !== "loading"
            ? "No samples available for this selection and period."
            : "Waiting for telemetry."}
          {at && reason ? ` ${reason}` : ""}
        </p>
      )}
      {views.map(({ name, charts }) => (
        <section key={name} className="__ADDON_PREFIX__-section" data-group={name}>
          <h2 className="__ADDON_PREFIX__-section__title">{name}</h2>
          <div className="__ADDON_PREFIX__-charts">
            {charts.map((view) => (
              <MetricPlot key={`${view.metric}/${view.unit}`} view={view} from={from} to={to} />
            ))}
          </div>
        </section>
      ))}
      {unavailable.length > 0 && (
        <details>
          <summary>
            {unavailable.length} metrics without samples ·{" "}
            {[...new Set(unavailable.map(({ source }) => source))].join(", ")}
          </summary>
          <dl className="__ADDON_PREFIX__-facts">
            {unavailable.map(({ id, metric, target, source, state }) => (
              <Fragment key={id}>
                <dt>
                  {metric} · {target}
                </dt>
                <dd data-metric={metric}>
                  {state ?? "Metric unavailable"} · {source}
                </dd>
              </Fragment>
            ))}
          </dl>
        </details>
      )}
    </section>
  );
}
