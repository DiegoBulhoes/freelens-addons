import { expect, it } from "vitest";
import { openWorkbench, waitFor } from "../../../../build/e2e/freelens";
import { checkHistoryRecovery } from "../../../../build/e2e/history-recovery";
import { checkMetricHover } from "../../../../build/e2e/metric-hover";
import { openMetrics, openUnavailableMetrics } from "../../../../build/e2e/metrics";

it("opens Metrics from the sidebar and switches from measured to unavailable", async () => {
  const { session, frame } = await openWorkbench();
  try {
    await openMetrics(session, frame, "cnpg");
    await checkMetricHover(session, frame, "cnpg", "orders-db");
    for (const metric of ["Sessions: active", "WAL generated"]) {
      await waitFor(`${metric} read from the exporter`, () =>
        session.evaluate<boolean>(
          `/[0-9]/.test(document.querySelector(
            'section[data-metric="${metric}"] [data-legend="usage"]'
          )?.textContent ?? "")`,
          frame,
        ),
      );
    }
    await openUnavailableMetrics(session, frame, "cnpg", "reports-db", "pods are stopped");
    expect(
      await session.evaluate<string>(
        `document.querySelector('[data-section="cnpg-performance"] [role="status"]')?.textContent ?? ""`,
        frame,
      ),
    ).toContain("pods are stopped");
  } finally {
    session.close();
  }
}, 150_000);

it("keeps Prometheus history on a transient failure and clears it on denial", async () => {
  const { session, frame } = await openWorkbench();
  try {
    const message = await checkHistoryRecovery(session, frame, "cnpg", "orders-db", "orders-db-1");
    expect(message).toContain("Prometheus history access denied");
  } finally {
    session.close();
  }
}, 130_000);
