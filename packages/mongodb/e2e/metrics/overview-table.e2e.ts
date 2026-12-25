import { expect, it } from "vitest";
import { openWorkbench } from "../../../../build/e2e/freelens";
import { checkOverviewTable } from "../../../../build/e2e/overview-table";

it("shows attention before the table, and a row opens its metrics", async () => {
  const { session, frame } = await openWorkbench();
  try {
    expect(await checkOverviewTable(session, frame, "mongodb", "ledger-rs", "Disk")).toEqual([
      "mongodb-cards",
      "mongodb-attention",
      "mongodb-monitoring",
    ]);
  } finally {
    session.close();
  }
}, 120_000);
