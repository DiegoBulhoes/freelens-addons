import { expect, it } from "vitest";
import { openWorkbench } from "../../../../build/e2e/freelens";
import { checkOverviewTable } from "../../../../build/e2e/overview-table";

it("shows attention before the table, and a row opens its metrics", async () => {
  const { session, frame } = await openWorkbench();
  try {
    expect(await checkOverviewTable(session, frame, "cnpg", "orders-db", "Disk")).toEqual([
      "cnpg-cards",
      "cnpg-attention",
      "cnpg-monitoring",
    ]);
  } finally {
    session.close();
  }
}, 120_000);
