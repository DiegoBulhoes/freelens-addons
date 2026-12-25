import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import type { Session } from "../../../../build/e2e/cdp";
import {
  clickSidebar,
  clickWhenShown,
  openWorkbench,
  proxyFetch,
  waitFor,
} from "../../../../build/e2e/freelens";
import { chooseMetricsOption, openMetricsMenu } from "../../../../build/e2e/metrics";
import { execIn, restore, untilCluster } from "../../../../build/e2e/writes";
import { metricsPath } from "../../src/renderer/api/clusters/metrics";
import { cnpgWrites, NS } from "../support/cnpg";

const MONITOR = '[data-section="cnpg-monitoring"]';
const CARDS = '[data-section="cnpg-cards"] button.CNPG-card';
const CHART = '[data-section="cnpg-performance"]';
let session: Session;
let frame: number;
beforeAll(async () => {
  ({ session, frame } = await openWorkbench());
});
afterAll(() => session?.close());

const { js, cluster, get, putBack } = cnpgWrites(() => ({ session, frame }));
const text = (selector: string) =>
  js<string>(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ""`);
const overview = () => clickSidebar(session, frame, "cnpg-overview", "cnpg");

async function button(clusterName: string, target = "") {
  await waitFor(`${clusterName} ${target}`, () =>
    js<boolean>(`(() => {
    const row = [...document.querySelectorAll('${MONITOR} tbody tr')].find(item => item.cells[0].textContent.trim().split(" · ")[0].trim() === ${JSON.stringify(clusterName)});
    const link = ${Boolean(target)} ? row?.querySelector('[data-target="${target}"]') : row?.querySelector("button");
    link?.click();
    return Boolean(link);
  })()`),
  );
  await waitFor(
    `${clusterName} graphs`,
    async () =>
      (await text(".CNPG-page__headline")) === "Metrics" &&
      (await text(CHART)).includes(` / ${clusterName}`),
  );
}

it("filters an archiving failure independently of readiness and compares WAL disk usage with the exporter", async () => {
  onTestFinished(overview);
  await overview();
  await waitFor("healthy and affected clusters", async () => {
    const content = await text(MONITOR);
    return (
      content.includes("billing-db") && content.includes("orders-db") && content.includes("failing")
    );
  });
  await clickWhenShown(session, frame, CARDS, "WAL archiving failing");
  expect(await text(MONITOR)).toContain("billing-db");
  expect(await text(MONITOR)).toContain("2/2");
  expect(await text(MONITOR)).not.toContain("orders-db");
  await clickWhenShown(session, frame, `${MONITOR} button`, "Clear filter");
  await button("orders-db");
  const primary = (await cluster("orders-db"))?.status?.currentPrimary as string;
  expect(primary).toBeTruthy();
  const instance = await openMetricsMenu(session, frame, "Instance");
  await chooseMetricsOption(session, frame, instance, primary);
  const value = await waitFor("primary pg_wal sample in MiB", () =>
    js<number | undefined>(`(() => {
    const line = document.querySelector('${CHART} [data-metric="pg_wal on disk"] [data-target="${primary}"] [data-legend="usage"]');
    const [, amount, unit] = /([\\d.,]+) (MiB|GiB)$/.exec(line?.textContent ?? "") ?? [];
    return amount ? parseFloat(amount.replaceAll(",", "")) * (unit === "GiB" ? 1024 : 1) : undefined;
  })()`),
  );
  const { status, body } = await proxyFetch(
    session,
    frame,
    metricsPath(
      {
        getNs: () => "databases",
        getName: () => "orders-db",
        spec: { instances: 3 },
        metadata: {},
      },
      primary,
    ),
  );
  expect(status).toBe(200);
  const live =
    Number(/^cnpg_collector_pg_wal\{[^}]*value="size"[^}]*\}\s+(\S+)/m.exec(body)?.[1]) / 1024 ** 2;
  expect(live).toBeGreaterThan(0);
  expect(Math.abs(live - value)).toBeLessThanOrEqual(16);
  expect(await text(CHART)).toContain("updated");
}, 125_000);

it("opens the affected replica directly and shows a refusal from the exporter", async () => {
  const name = `perf-${randomUUID().slice(0, 8)}`;
  const resource = `${NS}/clusters/${name}`;
  putBack(async () => {
    await restore(session, frame, "DELETE", resource);
    await untilCluster(`${name} removed`, async () => !(await get(resource)), 90_000);
    await untilCluster(
      `${name} volumes removed`,
      async () => {
        const volumes = await get(
          `/api/v1/namespaces/databases/persistentvolumeclaims?labelSelector=cnpg.io%2Fcluster%3D${name}`,
        );
        return Array.isArray(volumes?.items) && volumes.items.length === 0;
      },
      90_000,
    );
  }, 200_000);
  await restore(
    session,
    frame,
    "POST",
    `${NS}/clusters`,
    {
      apiVersion: "postgresql.cnpg.io/v1",
      kind: "Cluster",
      metadata: { name, namespace: "databases" },
      spec: { instances: 2, storage: { size: "1Gi" } },
    },
    "application/json",
  );
  const members = await untilCluster(
    `${name} instances ready`,
    async () => {
      const status = (await cluster(name))?.status;
      if (status?.readyInstances !== 2) return undefined;
      const primary = status.currentPrimary as string;
      const replica = (status.instanceNames as string[] | undefined)?.find(
        (pod) => pod !== primary,
      );
      return primary && replica ? { primary, replica } : undefined;
    },
    240_000,
  );
  const sql = (pod: string, command: string) =>
    execIn(session, frame, "databases", pod, "postgres", [
      "psql",
      "-XAt",
      "-v",
      "ON_ERROR_STOP=1",
      "-c",
      command,
    ]);
  await sql(members.replica, "select pg_wal_replay_pause()");
  await sql(
    members.primary,
    "select pg_logical_emit_message(false, 'freelens-e2e', 'replay probe')",
  );
  await untilCluster(
    "replica replay paused",
    async () =>
      (await sql(members.replica, "select pg_get_wal_replay_pause_state()")).trim() === "paused",
    60_000,
  );

  const replayGap = async () =>
    Number(
      (
        await sql(
          members.primary,
          "select pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) from pg_stat_replication",
        )
      ).trim(),
    );
  await untilCluster(
    "a positive replay gap in PostgreSQL",
    async () => (await replayGap()) > 0,
    60_000,
  );

  await overview();
  await clickWhenShown(session, frame, CARDS, "Lagging replicas");
  await button(name, members.replica);
  expect(await js<string>("new URLSearchParams(location.search).get('target')")).toBe(
    members.replica,
  );
  await waitFor(
    "the selected CNPG replica",
    async () =>
      (await js<string>(
        `document.querySelector('${CHART} input[name=metrics-instance]')?.value`,
      )) === members.replica,
  );
  await waitFor(
    "the replica's positive replay gap from live CNPG instance status",
    () =>
      js<boolean>(`parseFloat(document.querySelector('${CHART} [data-metric="WAL not replayed"] [data-legend="usage"]')
      ?.textContent.replace(/^Now /, "")) > 0`),
    65_000,
  );

  await overview();
  const stop = session.on<{ requestId: string }>("Fetch.requestPaused", ({ requestId }) => {
    void session
      .send("Fetch.fulfillRequest", { requestId, responseCode: 403 })
      .catch(() => undefined);
  });
  onTestFinished(async () => {
    await session.send("Fetch.disable");
    stop();
    await overview();
  });
  await session.send("Fetch.enable", {
    patterns: [{ urlPattern: "*/api-kube/*:9187/proxy/metrics" }],
  });
  await waitFor("paused replica in monitoring", async () =>
    (await text(MONITOR)).includes(`${members.replica}:`),
  );
  await clickWhenShown(session, frame, CARDS, "Lagging replicas");
  await button(name, members.replica);
  expect(await js<string>("new URLSearchParams(location.search).get('target')")).toBe(
    members.replica,
  );
  await waitFor("a refused exporter sample", async () =>
    (await text(`${CHART} [data-metric="pg_wal on disk"]`)).includes("Access denied"),
  );
}, 560_000);

it("plots history before the page opens and switches all three ranges using a Prometheus response double", async () => {
  const primary = (await cluster("orders-db"))?.status?.currentPrimary;
  if (typeof primary !== "string") throw new Error("The seed primary is missing");
  await overview();
  const stop = session.on<{
    requestId: string;
    request: { method: string; url: string; postData?: string };
  }>("Fetch.requestPaused", ({ requestId, request }) => {
    const url = new URL(request.url);
    const query = request.postData ?? "";
    if (
      request.method !== "POST" ||
      !url.pathname.endsWith("/metrics") ||
      !query.includes("addon_metric") ||
      !query.includes(primary)
    ) {
      void session.send("Fetch.continueRequest", { requestId }).catch(() => undefined);
      return;
    }

    const end = Number(url.searchParams.get("end")) || Math.floor(Date.now() / 30_000) * 30;
    const values = Array.from({ length: 121 }, (_, index) => [end - 3600 + index * 30, "3145728"]);
    void session
      .send("Fetch.fulfillRequest", {
        requestId,
        responseCode: 200,
        responseHeaders: [{ name: "Content-Type", value: "application/json" }],
        body: Buffer.from(
          JSON.stringify({
            status: "success",
            data: {
              resultType: "matrix",
              result: [
                { metric: { pod: primary, container: "postgres", addon_metric: "mem" }, values },
              ],
            },
          }),
        ).toString("base64"),
      })
      .catch(() => undefined);
  });
  onTestFinished(async () => {
    await session.send("Fetch.disable");
    stop();
    await overview();
  });
  await session.send("Fetch.enable", { patterns: [{ urlPattern: "*/metrics*" }] });
  await button("orders-db");
  const instance = await openMetricsMenu(session, frame, "Instance");
  await chooseMetricsOption(session, frame, instance, primary);

  const points = () =>
    js<number>(`(() => {
    const series = [...document.querySelectorAll('${CHART} [data-metric="Memory working set"]')]
      .find(metric => metric.textContent.includes("Freelens Prometheus"));
    return Number(series?.querySelector("[data-samples]")?.dataset.samples ?? 0);
  })()`);
  await waitFor(
    "historical points shown before selecting a range",
    async () => (await points()) > 110,
  );
  const usage = await text(
    `${CHART} [data-metric="Memory working set"] [data-target="${primary} / postgres"] [data-legend="usage"]`,
  );
  expect(usage).toMatch(/ 3 MiB$/);
  for (const [range, lower, upper] of [
    [5, 9, 11],
    [15, 29, 31],
    [60, 119, 121],
  ] as const) {
    const timeRange = await openMetricsMenu(session, frame, "Time range");
    await chooseMetricsOption(session, frame, timeRange, range === 60 ? "1 h" : `${range} min`);
    await waitFor(
      `${range}-minute range uses its own points`,
      async () => {
        const count = await points();
        return count >= lower && count <= upper;
      },
      5000,
    );
  }
}, 110_000);
