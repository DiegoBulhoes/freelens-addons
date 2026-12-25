import { expect, it } from "vitest";
import { databaseMetrics } from "../../../../build/e2e/drawer-metrics";
import { leaveNothingBehind, openWorkbench } from "../../../../build/e2e/freelens";

it("shows Metrics in the drawer and opens the selected database from both menus", async () => {
  const { session, frame } = await openWorkbench();
  const metrics = databaseMetrics(session, frame, "cnpg", ".CNPGObjectDrawer");
  try {
    await metrics.checkListMenu({
      list: "clusters",
      name: "reports-db",
      key: "databases/reports-db",
    });
    await metrics.checkDrawer({
      list: "clusters",
      name: "analytics-db",
      key: "databases/analytics-db",
    });
    await metrics.checkDrawer(
      { list: "clusters", name: "orders-db", key: "databases/orders-db" },
      "Postgres up",
    );
    expect(
      await session.evaluate<string>(
        `document.querySelector('input[name="metrics-database"]')?.value`,
        frame,
      ),
    ).toBe("databases/orders-db");
  } finally {
    await leaveNothingBehind(session, frame, "cnpg-overview", "cnpg").finally(() =>
      session.close(),
    );
  }
}, 180_000);
