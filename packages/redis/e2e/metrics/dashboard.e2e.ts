import { expect, it } from "vitest";
import { clickSidebar, openWorkbench, waitFor } from "../../../../build/e2e/freelens";
import { checkHistoryRecovery } from "../../../../build/e2e/history-recovery";
import { checkMetricHover } from "../../../../build/e2e/metric-hover";
import {
  captureMetrics,
  chooseMetricsOption,
  openMetrics,
  openMetricsMenu,
  openUnavailableMetrics,
} from "../../../../build/e2e/metrics";

it("opens Metrics with real samples and keeps legacy-store details collapsed", async () => {
  const { session, frame } = await openWorkbench();
  try {
    await openMetrics(session, frame, "redis");
    await checkMetricHover(session, frame, "redis", "cache");

    await openUnavailableMetrics(session, frame, "redis", "legacy-store", "not bound");
    expect(
      await session.evaluate<string>(
        `document.querySelector('[data-section="redis-performance"] [role="status"]')?.textContent ?? ""`,
        frame,
      ),
    ).toContain("not bound");
    const chart = '[data-section="redis-performance"]';
    expect(
      await session.evaluate<boolean>(
        `(() => {
          const summary = document.querySelector('${chart} summary');
          summary.focus();
          summary.click();
          return summary === document.activeElement &&
            Boolean(summary.parentElement.querySelector("dd[data-metric]").getBoundingClientRect().height);
        })()`,
        frame,
      ),
    ).toBe(true);
  } finally {
    session.close();
  }
}, 180_000);

it("opens legacy-store from Overview and switches to cache with a one-hour range", async () => {
  const { session, frame } = await openWorkbench();
  const chart = '[data-section="redis-performance"]';

  try {
    await clickSidebar(session, frame, "redis-overview", "redis");
    await waitFor("View metrics for legacy-store", () =>
      session.evaluate<boolean>(
        `(() => {
          const action = [...document.querySelectorAll('[data-section="redis-monitoring"] tbody button')]
            .find((node) => node.textContent.trim() === "legacy-store");
          action?.click();
          return Boolean(action);
        })()`,
        frame,
      ),
    );
    await waitFor("legacy-store without samples on Metrics", () =>
      session.evaluate<boolean>(
        `(() => {
          const panel = document.querySelector('${chart}');
          const selected = panel?.querySelector('input[name="metrics-database"]')?.value;
          const status = panel?.querySelector('[role="status"]')?.textContent ?? "";
          return document.querySelector("h1.Redis-page__headline")?.textContent === "Metrics" &&
            selected?.endsWith("/legacy-store") && status.includes("No samples available") &&
            status.includes("not bound") && !panel.querySelector("[data-metric] canvas");
        })()`,
        frame,
      ),
    );

    for (const [label, minutes] of [
      ["5 min", "5"],
      ["15 min", "15"],
      ["1 h", "60"],
    ] as const) {
      const range = await openMetricsMenu(session, frame, "Time range");
      await chooseMetricsOption(session, frame, range, label);
      await waitFor(`legacy-store with the ${label} range`, () =>
        session.evaluate<boolean>(
          `document.querySelector('${chart} input[name="metrics-time-range"]')?.value === ${JSON.stringify(minutes)}`,
          frame,
        ),
      );
    }
    await captureMetrics(session, "redis-overview-legacy-store-one-hour");

    const database = await openMetricsMenu(session, frame, "Database");
    await chooseMetricsOption(session, frame, database, "cache", "database");
    await waitFor(
      "cache charts with the one-hour range retained",
      () =>
        session.evaluate<boolean>(
          `(() => {
          const panel = document.querySelector('${chart}');
          return Boolean(
            panel?.querySelector('input[name="metrics-database"]')?.value.endsWith("/cache") &&
            panel.querySelector('input[name="metrics-instance"]')?.value.startsWith("cache-") &&
            panel.querySelector('input[name="metrics-time-range"]')?.value === "60" &&
            [...panel.querySelectorAll("[data-metric] [data-samples] canvas")].some((mark) => mark.getBoundingClientRect().width > 0)
          );
        })()`,
          frame,
        ),
      // Without Prometheus a chart is drawn from its third local sample, 60 s after the switch.
      90_000,
    );
    await captureMetrics(session, "redis-cache-one-hour-after-legacy-store");

    await session.evaluate(
      `(() => {
        if (!location.pathname.endsWith("/metrics")) throw new Error("Expected the Metrics route");
        const legacy = new URL(location.href);
        legacy.pathname = legacy.pathname.replace(/[/]metrics$/, "/performance");
        legacy.searchParams.set("target", "cache-1");
        globalThis.FreelensExtensionApi.Renderer.Navigation.navigate(legacy.pathname + legacy.search);
      })()`,
      frame,
    );
    await waitFor("cache-1 selected on the legacy performance link", () =>
      session.evaluate<boolean>(
        `location.pathname.endsWith("/performance") &&
         document.querySelector("h1.Redis-page__headline")?.textContent === "Metrics" &&
         document.querySelector('${chart} input[name="metrics-instance"]')?.value === "cache-1"`,
        frame,
      ),
    );
    await openUnavailableMetrics(session, frame, "redis", "legacy-store", "not bound");
    expect(
      await session.evaluate<string>(
        `document.querySelector('[data-section="redis-performance"] [role="status"]')?.textContent ?? ""`,
        frame,
      ),
    ).toContain("not bound");
    expect(
      await session.evaluate<boolean>(
        `location.pathname.endsWith("/metrics") &&
         !new URLSearchParams(location.search).get("target") &&
         document.querySelector('${chart} input[name="metrics-instance"]')?.value !== "cache-1"`,
        frame,
      ),
    ).toBe(true);
  } finally {
    session.close();
  }
}, 180_000);

it("keeps Prometheus history on a transient failure and clears it on denial", async () => {
  const { session, frame } = await openWorkbench();
  try {
    const message = await checkHistoryRecovery(session, frame, "redis", "cache", "cache-0");
    expect(message).toContain("Prometheus history access denied");
  } finally {
    session.close();
  }
}, 130_000);
