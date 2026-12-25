import { expect, it } from "vitest";
import { openWorkbench } from "../../../../build/e2e/freelens";
import { checkOverviewTable } from "../../../../build/e2e/overview-table";

it("shows attention before the table, and a row opens its metrics", async () => {
  const { session, frame } = await openWorkbench();
  try {
    expect(await checkOverviewTable(session, frame, "redis", "cache", "Disk")).toEqual([
      "redis-cards",
      "redis-attention",
      "redis-monitoring",
    ]);
  } finally {
    session.close();
  }
}, 120_000);
