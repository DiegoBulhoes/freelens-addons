import { expect, it } from "vitest";
import { openWorkbench } from "../../../../build/e2e/freelens";
import { checkHistoryRecovery } from "../../../../build/e2e/history-recovery";
import { checkMetricHover } from "../../../../build/e2e/metric-hover";
import { openMetrics, openUnavailableMetrics } from "../../../../build/e2e/metrics";

it("opens Metrics from the sidebar and switches from measured to unavailable", async () => {
  const { session, frame } = await openWorkbench();
  try {
    await openMetrics(session, frame, "cnpg");
    await checkMetricHover(session, frame, "cnpg", "orders-db");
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
