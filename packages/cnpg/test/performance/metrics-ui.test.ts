// @vitest-environment jsdom
import { it, vi } from "vitest";
import { PerformanceCharts } from "../../src/renderer/components/performance";
import { metricsUiCases } from "../support/metrics-ui-contract";

// Only the host components need adapters. The cards and React rendering are real.
vi.mock("@freelensapp/extensions", async () => {
  const { Renderer } = await import("../support/metrics-ui-contract");
  return { Renderer };
});

it.each(metricsUiCases(PerformanceCharts))("%s", (_name, check) => check());
