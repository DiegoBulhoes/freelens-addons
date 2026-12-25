import { expect, it } from "vitest";
import { databaseMetrics } from "../../../../build/e2e/drawer-metrics";
import { leaveNothingBehind, openWorkbench } from "../../../../build/e2e/freelens";

it("shows Metrics in the drawer and opens the selected database from both menus", async () => {
  const { session, frame } = await openWorkbench();
  const metrics = databaseMetrics(session, frame, "mongodb", ".MongoDBObjectDrawer");
  try {
    await metrics.checkListMenu({
      list: "clusters",
      name: "reporting-rs",
      key: "mongodb/reporting-rs",
    });
    await metrics.checkDrawer(
      { list: "clusters", name: "ledger-rs", key: "mongodb/ledger-rs" },
      "Connections open",
    );
    expect(
      await session.evaluate<string>(
        `document.querySelector('input[name="metrics-database"]')?.value`,
        frame,
      ),
    ).toBe("mongodb/ledger-rs");
  } finally {
    await leaveNothingBehind(session, frame, "mongodb-overview", "mongodb").finally(() =>
      session.close(),
    );
  }
}, 180_000);
