import { createRequire } from "node:module";
import { act, type ComponentProps, createElement, type ReactNode, useState } from "react";
import { afterEach, beforeEach, expect } from "vitest";
import type { PerformanceCharts } from "../../src/renderer/components/performance";

const require = createRequire(import.meta.url);
const host = createRequire(require.resolve("@freelensapp/extensions/package.json"));
const select = createRequire(host.resolve("react-select"));
const { createRoot } = select("react-dom/client") as {
  createRoot(container: HTMLElement): {
    render(node: ReactNode): void;
    unmount(): void;
  };
};

type ChartsProps = ComponentProps<typeof PerformanceCharts>;

function NativeMetricsSelect({
  id,
  name,
  value,
  options,
  onChange,
}: {
  id: string;
  name: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (option: { value: string; label: string } | null) => void;
}) {
  return createElement(
    "select",
    {
      id,
      name,
      value,
      onChange: (event: React.ChangeEvent<HTMLSelectElement>) =>
        onChange(options.find((option) => option.value === event.currentTarget.value) ?? null),
    },
    options.map((option) =>
      createElement("option", { key: option.value, value: option.value }, option.label),
    ),
  );
}

/** The host's chart draws on a canvas; its legend names the lines it was given. */
function NativeBarChart({ data }: { data: { datasets: { id: string; label: string }[] } }) {
  return createElement(
    "figure",
    null,
    data.datasets.map(({ id, label }) =>
      createElement("figcaption", { key: id, "data-line": id }, label),
    ),
  );
}

export const Renderer = {
  Component: { BarChart: NativeBarChart, Select: NativeMetricsSelect },
  Theme: { activeTheme: { get: () => ({ colors: { chartCapacityColor: "gray" } }) } },
};

function Harness({
  Charts,
  props,
}: {
  Charts: typeof PerformanceCharts;
  props: Omit<ChartsProps, "setPeriod">;
}) {
  const [period, setPeriod] = useState(props.period);
  return createElement(Charts, { ...props, period, setPeriod });
}

export function metricsUiCases(Charts: typeof PerformanceCharts) {
  let container: HTMLElement;
  let root: ReturnType<typeof createRoot>;
  const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const at = 3_600_000;
  const cpu = {
    metric: "CPU usage",
    target: "db-0 / engine",
    unit: "mCPU",
    source: "Pod metrics",
    allocation: { request: 20, limit: 500 },
  };
  const history = [
    { at: at - 60_000, readings: [{ ...cpu, value: 20 }] },
    { at: at - 30_000, readings: [{ ...cpu, value: 20 }] },
    {
      at,
      readings: [
        { ...cpu, value: 22 },
        { ...cpu, target: "db-1 / engine", value: 8 },
        { metric: "Connections", target: "db-0", unit: "connections", source: "Exporter" },
      ],
    },
  ];

  beforeEach(() => {
    environment.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("main");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    delete environment.IS_REACT_ACT_ENVIRONMENT;
  });

  function render(props: Omit<ChartsProps, "setPeriod">) {
    act(() => root.render(createElement(Harness, { Charts, props })));
  }

  function selectOption(name: string, value: string) {
    const control = container.querySelector<HTMLSelectElement>(`select[name="${name}"]`);
    expect(control).toBeInstanceOf(HTMLSelectElement);
    if (!control) throw new Error(`Missing select ${name}`);
    act(() => {
      control.value = value;
      control.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(control.value).toBe(value);
  }

  function selectHistory() {
    render({
      history,
      prometheus: {
        status: "ready",
        samples: [
          {
            at: at - 30_000,
            readings: [
              {
                metric: "Volume used",
                target: "db-0",
                unit: "MiB",
                source: "Prometheus",
                observedAt: at - 30_000,
                value: 15,
              },
            ],
          },
        ],
      },
      at,
      started: at - 30_000,
      target: "db-0",
      instances: ["db-0", "db-1"],
    });
    expect(container.textContent).toContain("Available history");
    expect(container.textContent).not.toContain("Partial history");
    for (const range of ["5", "15", "60"]) {
      selectOption("metrics-time-range", range);
      expect(container.textContent).toContain("Partial history");
    }
    selectOption("metrics-instance", "db-1");
    const cpuLines = () =>
      [...container.querySelectorAll('[data-metric="CPU usage"] [data-target]')].map((line) =>
        line.getAttribute("data-target"),
      );
    expect(cpuLines()).toEqual(["db-1 / engine"]);
    // One sample is a number, not a trend.
    expect(container.querySelector("figure")).toBeNull();
    selectOption("metrics-instance", "*");
    expect(cpuLines()).toEqual(["db-0 / engine", "db-1 / engine"]);
    expect(container.querySelectorAll('[data-metric="CPU usage"] figure')).toHaveLength(1);
    expect(
      [...container.querySelectorAll("[data-group] > h2")].map((title) => title.textContent),
    ).toEqual(["CPU and memory", "Storage"]);
    selectOption("metrics-time-range", "available");
    expect(container.textContent).not.toContain("Partial history");
  }

  function showAllocation() {
    render({
      history,
      prometheus: { status: "idle", samples: [] },
      at,
      instances: ["db-0"],
      target: "db-0",
    });
    const lines = () =>
      [...container.querySelectorAll('[data-metric="CPU usage"] [data-line]')].map(
        (line) => line.textContent,
      );
    expect(lines()).toEqual(["Usage", "Request"]);
    expect(container.querySelector('[data-legend="limit"]')?.textContent).toContain("500 mCPU");
    const toggle = [...container.querySelectorAll("button")].find(({ textContent }) =>
      /scale|Zoom/.test(textContent ?? ""),
    );
    expect(container.querySelector("[data-summary]")?.textContent).toContain("22 mCPU");
    expect(toggle?.textContent).toBe("Show full resource scale");
    act(() => toggle?.click());
    expect(lines()).toEqual(["Usage", "Request", "Limit"]);
    expect(toggle?.textContent).toBe("Zoom to usage");
    act(() => toggle?.click());
    expect(lines()).toEqual(["Usage", "Request"]);
    expect(container.querySelector("details summary")?.textContent).toContain(
      "1 metrics without samples",
    );
  }

  function emptyChart(status: "loading" | "empty", message: string) {
    render({
      history: [],
      prometheus: { status, samples: [] },
      at,
      instances: ["db-0"],
      reason: "Instance is not ready.",
    });
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      `${message} Instance is not ready.`,
    );
    expect(container.querySelector("figure")).toBeNull();
  }

  return [
    ["changes the time range and instance and identifies a partial history", selectHistory],
    ["renders the request and limit at the appropriate scale", showAllocation],
    ["shows that telemetry is loading", () => emptyChart("loading", "Waiting for telemetry.")],
    [
      "explains an empty period",
      () => emptyChart("empty", "No samples available for this selection and period."),
    ],
  ] as const;
}
