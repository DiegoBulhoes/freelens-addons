// @vitest-environment jsdom
import { it, vi } from "vitest";
import { metricsUiCases } from "../../../cnpg/test/support/metrics-ui-contract";
import { PerformanceCharts } from "../../src/renderer/components/performance";

// Only the host components need adapters. The cards and React rendering are real.
vi.mock("@freelensapp/extensions", async () => {
  const { Renderer } = await import("../../../cnpg/test/support/metrics-ui-contract");
  return { Renderer };
});

it.each(metricsUiCases(PerformanceCharts))("%s", (_name, check) => check());
