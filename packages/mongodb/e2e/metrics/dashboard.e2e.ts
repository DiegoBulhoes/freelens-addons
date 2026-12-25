import { expect, it } from "vitest";
import { openWorkbench } from "../../../../build/e2e/freelens";
import { checkHistoryRecovery } from "../../../../build/e2e/history-recovery";
import { checkMetricHover } from "../../../../build/e2e/metric-hover";
import { openMetrics, openUnavailableMetrics } from "../../../../build/e2e/metrics";

it("opens Metrics from the sidebar and switches from measured to unavailable", async () => {
  const { session, frame } = await openWorkbench();
  try {
    await openMetrics(session, frame, "mongodb");
    await checkMetricHover(session, frame, "mongodb", "ledger-rs");
    await openUnavailableMetrics(session, frame, "mongodb", "reporting-rs", "reporting-password");
    expect(
      await session.evaluate<string>(
        `document.querySelector('[data-section="mongodb-performance"] [role="status"]')?.textContent ?? ""`,
        frame,
      ),
    ).toContain("reporting-password");
  } finally {
    session.close();
  }
}, 150_000);

it("keeps Prometheus history on a transient failure and clears it on denial", async () => {
  const { session, frame } = await openWorkbench();
  try {
    const message = await checkHistoryRecovery(
      session,
      frame,
      "mongodb",
      "ledger-rs",
      "ledger-rs-0",
    );
    expect(message).toContain("Prometheus history access denied");
  } finally {
    session.close();
  }
}, 130_000);
