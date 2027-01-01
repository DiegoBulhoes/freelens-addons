import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Session } from "../../../../build/e2e/cdp";
import { clickWhenShown, openWorkbench, pressChip, waitFor } from "../../../../build/e2e/freelens";
import {
  assertPodReplacement,
  confirmDialog,
  execIn,
  notificationMatching,
  untilCluster,
} from "../../../../build/e2e/writes";
import { cnpgWrites, DRAWER, PODS } from "../support/cnpg";

// orders-db-3 keeps its replay paused, the seed's lag: nothing here restarts or promotes it, and
// the last test checks it is still paused and streaming. Restarts use inventory-db and billing-db.
describe("CloudNativePG writes, checked in the cluster", () => {
  let session: Session;
  let frame: number;

  beforeAll(async () => {
    ({ session, frame } = await openWorkbench());
  }, 180_000);

  afterAll(() => session?.close());

  const { js, get, cluster, podsOf, healthy, icon, openCluster, instanceMenu, putBack, patch } =
    cnpgWrites(() => ({ session, frame }));

  const postmasterStart = async (pod: string) =>
    (
      await session.evaluate<string>(
        `fetch("/api-kube${PODS}/${pod}:9187/proxy/metrics").then((response) => response.text())`,
        frame,
      )
    ).match(/^cnpg_pg_postmaster_start_time\S*\s+(\S+)/m)?.[1];

  const psql = (pod: string, database: string, sql: string) =>
    execIn(session, frame, "databases", pod, "postgres", [
      "psql",
      "-At",
      "-d",
      database,
      "-c",
      sql,
    ]);

  const streaming = async (replica: string) =>
    (
      await psql(
        "orders-db-2",
        "postgres",
        `select count(*) from pg_stat_replication where application_name = '${replica}' and state = 'streaming'`,
      )
    ).trim() === "1";

  // A paused replica cannot follow a switchover: resumed, it joins the new timeline, then lags again.
  const pauseAgainBehind = async () => {
    await psql("orders-db-3", "postgres", "select pg_wal_replay_resume()");
    await untilCluster("orders-db-3 streaming", () => streaming("orders-db-3"), 10 * 60_000);
    await psql("orders-db-3", "postgres", "select pg_wal_replay_pause()");
    await psql(
      "orders-db-2",
      "app",
      "insert into orders select m + g, now(), g * 1.5 from (select coalesce(max(id), 0) m from orders) t, generate_series(1, 20000) g",
    );
  };

  const switchBack = async () => {
    await untilCluster("orders-db healthy", () => healthy("orders-db"), 10 * 60_000);
    await patch("clusters/orders-db/status", {
      status: {
        targetPrimary: "orders-db-2",
        phase: "Switchover in progress",
        phaseReason: "Switching over to orders-db-2",
      },
    });
    await untilCluster(
      "orders-db-2 primary again",
      async () =>
        (await cluster("orders-db"))?.status?.currentPrimary === "orders-db-2" &&
        healthy("orders-db"),
      10 * 60_000,
    );
  };

  it("switches orders-db over to orders-db-1, and back to orders-db-2", async () => {
    await untilCluster("orders-db healthy", () => healthy("orders-db"), 10 * 60_000);

    putBack(async () => {
      if ((await cluster("orders-db"))?.status?.currentPrimary !== "orders-db-2") {
        await switchBack();
      }
      // A switchover drops orders-sub's logical slot; the seed creates it again, and so must we.
      await psql(
        "orders-db-2",
        "app",
        "select pg_create_logical_replication_slot('orders_sub', 'pgoutput') where not exists (select from pg_replication_slots where slot_name = 'orders_sub')",
      );
      await pauseAgainBehind();
    }, 25 * 60_000);
    await openCluster("orders-db");
    await icon("swap_horiz");
    await waitFor("the replica choice", async () =>
      (await js<number>(`document.querySelectorAll(".ConfirmDialog .CNPG-filter").length`)) > 0
        ? true
        : undefined,
    );
    await pressChip(session, frame, ".ConfirmDialog .CNPG-filter", "orders-db-1");
    await confirmDialog(session, frame, "Switch over", "orders-db");
    await notificationMatching(session, frame, /Switchover of orders-db to orders-db-1 started/);

    await untilCluster(
      "orders-db-1 primary",
      async () =>
        (await cluster("orders-db"))?.status?.currentPrimary === "orders-db-1" &&
        healthy("orders-db"),
      10 * 60_000,
    );
  });

  it.each(["forbidden", "transient 404", "missing UID", "UID changed"] as const)(
    "handles %s during a replica restart batch",
    async (scenario) => {
      const name = "orders-db";
      await untilCluster("orders-db healthy", () => healthy(name), 10 * 60_000);
      const current = await cluster(name);
      if (!current) throw new Error(`Missing seeded cluster ${name}`);
      const replicas: string[] = current.status.instanceNames.filter(
        (pod: string) =>
          pod !== current.status.currentPrimary && pod !== current.status.targetPrimary,
      );
      expect(replicas).toHaveLength(2);

      // After a switchover CNPG can report healthy while a demoted pod is still starting.
      const snapshots = await untilCluster("both replicas ready", async () => {
        const pods = await Promise.all(
          replicas.map(async (pod) => [pod, await get(`${PODS}/${pod}`)] as const),
        );
        return (
          pods.every(([, snapshot]) =>
            snapshot?.status.conditions?.some(
              (condition: { type: string; status: string }) =>
                condition.type === "Ready" && condition.status === "True",
            ),
          ) && new Map(pods)
        );
      });
      for (const [pod, snapshot] of snapshots) {
        expect(snapshot?.metadata.uid, `${pod} original UID`).toBeTruthy();
      }

      const observedUid = randomUUID();
      const uidGuard = scenario === "missing UID" || scenario === "UID changed";
      const trace: string[] = [];
      const errors: unknown[] = [];
      const deleted = new Set<string>();
      const reply = (requestId: string, responseCode: number, body: unknown) =>
        session.send("Fetch.fulfillRequest", {
          requestId,
          responseCode,
          responseHeaders: [{ name: "Content-Type", value: "application/json" }],
          body: Buffer.from(JSON.stringify(body)).toString("base64"),
        });
      const unsubscribe = session.on<{
        requestId: string;
        request: { method: string; url: string; postData?: string };
      }>("Fetch.requestPaused", ({ requestId, request }) => {
        const path = new URL(request.url).pathname;
        const pod = replicas.find((pod) => path === `/api-kube${PODS}/${pod}`);
        const respond = async () => {
          if (uidGuard && pod && request.method === "DELETE") {
            const body = JSON.parse(request.postData || "{}");
            trace.push(`DELETE ${pod} ${body.preconditions?.uid ?? "without UID"}`);
            if (
              scenario === "UID changed" &&
              pod === replicas[0] &&
              body.preconditions?.uid === observedUid
            ) {
              await session.send("Fetch.continueRequest", { requestId });
            } else {
              await reply(requestId, 400, {
                kind: "Status",
                code: 400,
                message: "Unexpected test DELETE",
              });
            }
          } else if (uidGuard && pod && pod === replicas[0] && request.method === "GET") {
            const snapshot = structuredClone(snapshots.get(pod));
            if (!snapshot) throw new Error(`Missing original pod ${pod}`);
            if (scenario === "UID changed") snapshot.metadata.uid = observedUid;
            else delete snapshot.metadata.uid;
            trace.push(`GET ${pod} ${scenario}`);
            await reply(requestId, 200, snapshot);
          } else if (pod && request.method === "DELETE") {
            deleted.add(pod);
            trace.push(`DELETE ${pod}`);
            await reply(requestId, 200, { apiVersion: "v1", kind: "Status", status: "Success" });
          } else if (pod && request.method === "GET" && deleted.has(pod)) {
            const code = scenario === "forbidden" ? 403 : 404;

            if (pod === replicas[0] && (code === 403 || !trace.includes(`GET ${pod} ${code}`))) {
              trace.push(`GET ${pod} ${code}`);
              const reason = code === 403 ? "Forbidden" : "NotFound";
              await reply(requestId, code, {
                apiVersion: "v1",
                kind: "Status",
                status: "Failure",
                reason,
                message: `${reason}: simulated replacement read for ${pod}`,
                code,
              });
            } else {
              const snapshot = snapshots.get(pod);
              if (!snapshot) throw new Error(`Missing original pod ${pod}`);
              const replacement = structuredClone(snapshot);
              replacement.metadata.uid += "-simulated-replacement";
              const unready = `GET ${pod} replacement unready`;
              if (pod === replicas[0] && !trace.includes(unready)) {
                const ready = replacement.status.conditions.find(
                  (condition: { type: string }) => condition.type === "Ready",
                );
                ready.status = "False";
                trace.push(unready);
              } else {
                trace.push(`GET ${pod} replacement`);
              }
              await reply(requestId, 200, replacement);
            }
          } else {
            await session.send("Fetch.continueRequest", { requestId });
          }
        };
        void respond().catch((error) => errors.push(error));
      });

      try {
        await openCluster(name);
        await session.send("Fetch.enable", {
          patterns: replicas.map((pod) => ({ urlPattern: `*/api-kube${PODS}/${pod}*` })),
        });
        await clickWhenShown(
          session,
          frame,
          `${DRAWER} [data-section="cnpg-instances"] button`,
          "Restart replicas",
        );
        await confirmDialog(session, frame, "Restart 2", name);
        const expectedNotification = {
          forbidden:
            /Could not observe the replacement of orders-db-\d+: Forbidden: simulated replacement read/,
          "transient 404": /Restarted every replica of orders-db/,
          "missing UID": /the pod UID could not be read/,
          "UID changed": /the pod changed before deletion/,
        };
        const notification = await notificationMatching(
          session,
          frame,
          expectedNotification[scenario],
          30_000,
        );
        if (scenario === "forbidden")
          expect(notification).toContain(`replacement of ${replicas[0]}:`);
        console.log(notification);

        if (process.env.E2E_SCREENSHOT_DIR) {
          const { data } = await session.send<{ data: string }>("Page.captureScreenshot", {
            format: "png",
          });
          const directory = process.env.E2E_SCREENSHOT_DIR;
          await mkdir(directory, { recursive: true });
          const filename = {
            forbidden: "cnpg-19-403.png",
            "transient 404": "cnpg-19-404.png",
            "missing UID": "cnpg-43-missing-uid.png",
            "UID changed": "cnpg-43-uid-conflict.png",
          };
          await writeFile(join(directory, filename[scenario]), Buffer.from(data, "base64"));
        }
      } finally {
        await session.send("Fetch.disable");
        unsubscribe();
        console.log(scenario, trace);
      }

      expect(errors).toEqual([]);
      const [first, next] = replicas;
      const expectedTrace = {
        forbidden: [`DELETE ${first}`, `GET ${first} 403`],
        "transient 404": [
          `DELETE ${first}`,
          `GET ${first} 404`,
          `GET ${first} replacement unready`,
          `GET ${first} replacement`,
          `DELETE ${next}`,
          `GET ${next} replacement`,
        ],
        "missing UID": [`GET ${first} missing UID`],
        "UID changed": [`GET ${first} UID changed`, `DELETE ${first} ${observedUid}`],
      };
      expect(trace).toEqual(expectedTrace[scenario]);
      for (const [pod, snapshot] of snapshots) {
        const uid = (await get(`${PODS}/${pod}`))?.metadata.uid;
        expect(uid, `${pod} real UID after the simulated batch`).toBe(snapshot?.metadata.uid);
        console.log(`${pod} real UID preserved: ${uid}`);
      }
    },
  );

  it("restarts the replicas of billing-db and leaves its primary alone", async () => {
    await untilCluster("billing-db healthy", () => healthy("billing-db"), 10 * 60_000);
    const billing = await cluster("billing-db");
    const primary: string = billing?.status?.currentPrimary;
    const expected: string[] = billing?.status?.instanceNames ?? [];
    const pods = await podsOf("billing-db");
    const primaryUid = pods.find((each) => each.metadata.name === primary)?.metadata.uid;
    const replicas = expected
      .filter((name) => name !== primary)
      .map((name) => ({
        name,
        uid: pods.find((each) => each.metadata.name === name)?.metadata.uid,
      }));

    expect(primaryUid, "primary UID before restart").toBeTruthy();
    expect(expected).toContain(primary);
    expect(expected).toHaveLength(billing?.spec?.instances);
    expect(replicas.length).toBeGreaterThan(0);
    for (const { name, uid } of replicas) expect(uid, `${name} UID before restart`).toBeTruthy();

    await openCluster("billing-db");
    await clickWhenShown(
      session,
      frame,
      `${DRAWER} [data-section="cnpg-instances"] button`,
      "Restart replicas",
    );
    await confirmDialog(session, frame, `Restart ${replicas.length}`, "billing-db");
    await notificationMatching(
      session,
      frame,
      /Restarted every replica of billing-db/,
      15 * 60_000,
    );

    const after = await podsOf("billing-db");
    for (const { name, uid } of replicas) assertPodReplacement(after, name, uid);
    expect(after.find((each) => each.metadata.name === primary)?.metadata.uid).toBe(primaryUid);
    expect((await cluster("billing-db"))?.status?.currentPrimary).toBe(primary);
  });

  it("restarts the replica orders-db-1 from its menu: a new pod", async () => {
    const before = (await get(`${PODS}/orders-db-1`))?.metadata?.uid;

    expect(before, "orders-db-1 UID before restart").toBeTruthy();
    await openCluster("orders-db");
    await instanceMenu("orders-db-1", "Restart");
    await confirmDialog(session, frame, "Restart", "orders-db-1");
    await notificationMatching(session, frame, /Restart of orders-db-1 requested/);

    await untilCluster(
      "orders-db-1 recreated",
      async () => {
        const pod = await get(`${PODS}/orders-db-1`);
        assertPodReplacement(pod ? [pod] : [], "orders-db-1", before);

        return healthy("orders-db");
      },
      10 * 60_000,
    );
  });

  it("restarts the primary inventory-db-1 in place: same pod, a new postmaster", async () => {
    await untilCluster("inventory-db healthy", () => healthy("inventory-db"), 10 * 60_000);
    const uid = (await get(`${PODS}/inventory-db-1`))?.metadata?.uid;
    const started = await postmasterStart("inventory-db-1");

    await openCluster("inventory-db");
    await instanceMenu("inventory-db-1", "Restart");
    await confirmDialog(session, frame, "Restart", "inventory-db-1");
    await notificationMatching(session, frame, /Restart of inventory-db-1 requested/);

    await untilCluster(
      "a new postmaster",
      async () => {
        const now = await postmasterStart("inventory-db-1").catch(() => undefined);
        return now !== undefined && now !== started && healthy("inventory-db");
      },
      10 * 60_000,
    );
    expect((await get(`${PODS}/inventory-db-1`))?.metadata?.uid).toBe(uid);
  });

  it("left orders-sub's logical slot on the primary, as seeded", async () => {
    const primary: string = (await cluster("orders-db"))?.status?.currentPrimary;
    const slots = await execIn(session, frame, "databases", primary, "postgres", [
      "psql",
      "-At",
      "-c",
      "select count(*) from pg_replication_slots where slot_name = 'orders_sub'",
    ]);

    expect(primary).toBe("orders-db-2");
    expect(slots.trim()).toBe("1");
  });

  it("left orders-db-3 with its replay paused and streaming, as seeded", async () => {
    const status = await get(`${PODS}/https:orders-db-3:8000/proxy/pg/status`);

    if (!status?.replayPaused) {
      await execIn(session, frame, "databases", "orders-db-3", "postgres", [
        "psql",
        "-At",
        "-c",
        "select pg_wal_replay_pause()",
      ]);
    }

    expect(status?.replayPaused).toBe(true);
    expect(await streaming("orders-db-3")).toBe(true);
  });
});
