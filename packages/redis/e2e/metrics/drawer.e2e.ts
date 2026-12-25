import { expect, it } from "vitest";
import { databaseMetrics } from "../../../../build/e2e/drawer-metrics";
import { leaveNothingBehind, openWorkbench } from "../../../../build/e2e/freelens";

it("shows Metrics in the drawer and opens the selected database from both menus", async () => {
  const { session, frame } = await openWorkbench();
  const metrics = databaseMetrics(session, frame, "redis", ".RedisObjectDrawer");
  try {
    await metrics.checkListMenu({
      list: "clusters",
      name: "shards",
      key: "RedisCluster/redis/shards",
    });
    await metrics.checkListMenu({
      list: "standalones",
      name: "legacy-store",
      key: "Redis/redis/legacy-store",
    });
    await metrics.checkDrawer(
      { list: "replications", name: "cache", key: "RedisReplication/redis/cache" },
      "Connected clients",
    );
    expect(
      await session.evaluate<string>(
        `document.querySelector('input[name="metrics-database"]')?.value`,
        frame,
      ),
    ).toBe("RedisReplication/redis/cache");
  } finally {
    await leaveNothingBehind(session, frame, "redis-overview", "redis").finally(() =>
      session.close(),
    );
  }
}, 180_000);
