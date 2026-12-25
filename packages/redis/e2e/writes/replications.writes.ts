import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";

import type { Session } from "../../../../build/e2e/cdp";
import {
  clickMenuItem,
  clickWhenShown,
  openWorkbench,
  typeInto,
  waitFor,
} from "../../../../build/e2e/freelens";
import {
  assertPodReplacement,
  clickUndo,
  confirmDialog,
  notificationMatching,
  putBackWith,
  restore,
  startTime,
  untilCluster,
} from "../../../../build/e2e/writes";
import {
  DRAWER,
  GROUP,
  PODS,
  ready,
  readySince,
  redisWrites,
  requireCacheSentinels,
  role,
  uid,
} from "../support/redis";

describe("Redis writes, checked in the cluster", () => {
  let session: Session;
  let frame: number;
  const putBack = putBackWith(onTestFinished);

  beforeAll(async () => {
    ({ session, frame } = await openWorkbench());
  }, 180_000);

  afterAll(() => session?.close());

  const { get, js, openRow, pod, podsOf, resize, toolbar } = redisWrites(() => ({
    session,
    frame,
  }));

  // Settled once every pod is ready and labelled, with one master: a restarted replica is labelled master until relinked.
  const settled = async () => {
    const pods = await podsOf("cache");
    const replication = await get(`${GROUP}/redisreplications/cache`);
    const masters = pods.filter((each) => role(each) === "master");
    const master = masters[0];

    return (
      pods.length === replication?.spec?.clusterSize &&
      pods.every((each) => ready(each) && role(each)) &&
      masters.length === 1 &&
      master !== undefined &&
      replication?.status?.masterNode === master.metadata.name
    );
  };

  it("fails cache over: another pod becomes master, in its label and the status", async () => {
    await requireCacheSentinels(session, frame);
    await untilCluster("cache to settle", settled);
    const before = (await get(`${GROUP}/redisreplications/cache`))?.status?.masterNode;

    await openRow("replications", "cache", "Replication");
    await toolbar("swap_horiz");
    await confirmDialog(session, frame, "Fail over", "cache");
    await notificationMatching(session, frame, /Failover of cache started/);

    const after = await untilCluster("a new master", async () => {
      const master = (await get(`${GROUP}/redisreplications/cache`))?.status?.masterNode;
      return master && master !== before && role(await pod(master)) === "master" ? master : false;
    });

    expect(after).not.toBe(before);
    await untilCluster("cache to settle", settled);
  });

  it("scales cache to 4, and Undo puts it back to 3", async () => {
    // Two cluster waits of up to five minutes each, past hookTimeout.
    putBack(async () => {
      await resize("redisreplications/cache", 3);
      // The operator may have started a fourth pod before the undo; its volume stays behind.
      await untilCluster(
        "cache back to three pods",
        async () => (await podsOf("cache")).length === 3,
      );
      await restore(
        session,
        frame,
        "DELETE",
        "/api/v1/namespaces/redis/persistentvolumeclaims/cache-cache-3",
      );
      await untilCluster("cache to settle", settled);
    }, 11 * 60_000);
    await openRow("replications", "cache", "Replication");
    await toolbar("unfold_more");
    await waitFor("the size field", async () =>
      (await js<number>(
        `document.querySelectorAll('.ConfirmDialog input[aria-label="Pods"]').length`,
      )) > 0
        ? true
        : undefined,
    );
    await typeInto(session, frame, '.ConfirmDialog input[aria-label="Pods"]', "4");
    await confirmDialog(session, frame, "Scale");
    await notificationMatching(session, frame, /cache scaled to 4/);
    await clickUndo(session, frame, /cache scaled to 4/);

    expect((await get(`${GROUP}/redisreplications/cache`))?.spec?.clusterSize).toBe(3);
  });

  it("restarts one replica of cache: a new pod, and the set settles", async () => {
    const replica = (await podsOf("cache")).find((each) => role(each) === "slave");
    const name: string = replica?.metadata.name;
    const before = uid(replica);

    expect(before, `${name} must have a uid before the restart`).toBeTruthy();

    await openRow("replications", "cache", "Replication");
    await js(
      `[...document.querySelectorAll('${DRAWER} [data-section="redis-nodes"] .Redis-row')].find((row) => row.querySelector("b")?.textContent === ${JSON.stringify(name)}).querySelector(".Redis-row__actions i.Icon").click()`,
    );
    await clickMenuItem(session, frame, "Restart");
    await confirmDialog(session, frame, "Restart", name);
    await notificationMatching(session, frame, new RegExp(`Restart of ${name} requested`));

    // A new uid, not a later start time: the two clocks need not agree.
    await untilCluster(`${name} back`, async () => {
      const now = await pod(name);
      return uid(now) !== undefined && uid(now) !== before && ready(now);
    });
    await untilCluster("cache to settle", settled);
  });

  it.each(["individual", "batch"] as const)(
    "leaves cache's master intact when its Sentinel has no ready pods (%s)",
    async (mode) => {
      await untilCluster("cache to settle", settled);
      const master = (await get(`${GROUP}/redisreplications/cache`))?.status?.masterNode as string;
      const before = uid(await pod(master));

      expect(before).toBeTruthy();
      expect(
        (await get(`${GROUP}/redissentinels/cache-sentinel`))?.spec?.redisSentinelConfig
          ?.redisReplicationName,
      ).toBe("cache");

      let sentinelReads = 0;
      let masterDeletes = 0;
      let interceptionError: unknown;
      const stop = session.on<{ requestId: string; request: { url: string; method: string } }>(
        "Fetch.requestPaused",
        ({ requestId, request }) => {
          const url = new URL(request.url);
          const selector = url.searchParams.get("labelSelector");
          const sentinel =
            request.method === "GET" &&
            url.pathname === `/api-kube${PODS}` &&
            selector === "app in (cache-sentinel-sentinel)";
          const deletesMaster =
            request.method === "DELETE" && url.pathname === `/api-kube${PODS}/${master}`;

          if (sentinel) sentinelReads += 1;
          if (deletesMaster) masterDeletes += 1;

          const reply = sentinel
            ? { apiVersion: "v1", kind: "PodList", metadata: {}, items: [] }
            : {
                apiVersion: "v1",
                kind: "Status",
                status: "Failure",
                code: 403,
                message: "Test blocked deletion of the master",
              };

          void (
            sentinel || deletesMaster
              ? session.send("Fetch.fulfillRequest", {
                  requestId,
                  responseCode: sentinel ? 200 : 403,
                  responseHeaders: [{ name: "Content-Type", value: "application/json" }],
                  body: Buffer.from(JSON.stringify(reply)).toString("base64"),
                })
              : session.send("Fetch.continueRequest", { requestId })
          ).catch((error: unknown) => {
            interceptionError = error;
          });
        },
      );

      putBack(async () => {
        try {
          await session.send("Fetch.disable");
        } finally {
          stop();
        }
      });
      await session.send("Fetch.enable", { patterns: [{ urlPattern: `*/api-kube${PODS}*` }] });

      await js(
        `document.querySelectorAll('[class*="notification"]').forEach((notice) => notice.setAttribute("data-before-sentinel-check", ""))`,
      );
      await openRow("replications", "cache", "Replication");
      if (mode === "individual") {
        await js(
          `[...document.querySelectorAll('${DRAWER} [data-section="redis-nodes"] .Redis-row')].find((row) => row.querySelector("b")?.textContent === ${JSON.stringify(master)}).querySelector(".Redis-row__actions i.Icon").click()`,
        );
        await clickMenuItem(session, frame, "Restart");
        await confirmDialog(session, frame, "Restart", master);
      } else {
        await clickWhenShown(
          session,
          frame,
          `${DRAWER} [data-section="redis-nodes"] button`,
          "Restart all",
        );
        await confirmDialog(session, frame, "Restart 3", "cache");
      }

      const reason = await waitFor(
        "the Sentinel refusal for this restart",
        async () =>
          (
            await js<string[]>(
              `[...document.querySelectorAll('[class*="notification"]:not([data-before-sentinel-check])')].map((notice) => notice.textContent)`,
            )
          ).find((notice) =>
            notice.includes(
              "No ready pod of sentinel cache-sentinel to check its replicas. The master was not restarted.",
            ),
          ),
        mode === "batch" ? 12 * 60_000 : 60_000,
      );
      expect(interceptionError).toBeUndefined();
      expect(sentinelReads).toBeGreaterThan(0);
      expect(masterDeletes).toBe(0);
      const after = uid(await pod(master));

      expect(after).toBe(before);
      expect((await get(`${GROUP}/redisreplications/cache`))?.status?.masterNode).toBe(master);

      console.info(`Redis ${mode}: ${master}, UID before ${before}, UID after ${after}. ${reason}`);
      const screenshotDir = process.env.E2E_SCREENSHOT_DIR;

      if (screenshotDir) {
        const { data } = await session.send<{ data: string }>("Page.captureScreenshot");

        await mkdir(screenshotDir, { recursive: true });
        await writeFile(
          join(screenshotDir, `redis-sentinel-${mode}.png`),
          Buffer.from(data, "base64"),
        );
      }
    },
  );

  it.each([
    ["replica promoted", /is now master, not the replica confirmed/],
    ["target absent", /has no pod to restart/],
    ["pod list forbidden", /Redis restart revalidation denied/],
  ] as const)(
    "refuses a confirmed restart when the fresh read reports %s",
    async (scenario, reason) => {
      await untilCluster("cache to settle", settled);
      const before = await podsOf("cache");
      const replica = before.find((each) => role(each) === "slave");
      if (!replica) throw new Error("Missing a cache replica in the seed");
      const name: string = replica.metadata.name;
      expect(uid(replica)).toBeTruthy();

      await openRow("replications", "cache", "Replication");
      await js(
        `[...document.querySelectorAll('${DRAWER} [data-section="redis-nodes"] .Redis-row')].find((row) => row.querySelector("b")?.textContent === ${JSON.stringify(name)}).querySelector(".Redis-row__actions i.Icon").click()`,
      );
      await clickMenuItem(session, frame, "Restart");
      await waitFor("the restart confirmation", async () =>
        (await js<string>('document.querySelector(".ConfirmDialog")?.textContent ?? ""')).includes(
          name,
        ),
      );

      let freshReads = 0;
      const deletes: string[] = [];
      const errors: unknown[] = [];
      const stop = session.on<{ requestId: string; request: { url: string; method: string } }>(
        "Fetch.requestPaused",
        ({ requestId, request }) => {
          const url = new URL(request.url);
          const path = `/api-kube${PODS}`;
          const reply = (responseCode: number, body: unknown) =>
            session.send("Fetch.fulfillRequest", {
              requestId,
              responseCode,
              responseHeaders: [{ name: "Content-Type", value: "application/json" }],
              body: Buffer.from(JSON.stringify(body)).toString("base64"),
            });
          const respond = async () => {
            if (request.method === "DELETE" && url.pathname.startsWith(`${path}/`)) {
              deletes.push(url.pathname);
              await reply(403, { kind: "Status", code: 403, message: "Test blocked pod deletion" });
            } else if (
              request.method === "GET" &&
              url.pathname === path &&
              url.searchParams.get("labelSelector") === "app in (cache)"
            ) {
              freshReads += 1;
              if (scenario === "pod list forbidden") {
                await reply(403, {
                  apiVersion: "v1",
                  kind: "Status",
                  status: "Failure",
                  code: 403,
                  reason: "Forbidden",
                  message: "Redis restart revalidation denied",
                });
                return;
              }
              const items = structuredClone(before);
              const target = items.find((each) => each.metadata.name === name);
              if (!target) throw new Error(`Missing original pod ${name}`);
              if (scenario === "replica promoted") target.metadata.labels["redis-role"] = "master";
              const listed =
                scenario === "target absent" ? items.filter((each) => each !== target) : items;
              await reply(200, { apiVersion: "v1", kind: "PodList", metadata: {}, items: listed });
            } else {
              await session.send("Fetch.continueRequest", { requestId });
            }
          };
          void respond().catch((error) => errors.push(error));
        },
      );

      try {
        await session.send("Fetch.enable", { patterns: [{ urlPattern: `*/api-kube${PODS}*` }] });
        await confirmDialog(session, frame, "Restart", name);
        await notificationMatching(session, frame, reason);
      } finally {
        try {
          await session.send("Fetch.disable");
        } finally {
          stop();
        }
      }

      expect(errors).toEqual([]);
      expect(freshReads).toBeGreaterThan(0);
      expect(deletes).toEqual([]);
      const identities = (items: typeof before) =>
        items.map((each) => [each.metadata.name, uid(each), role(each)]).sort();
      expect(identities(await podsOf("cache"))).toEqual(identities(before));
    },
  );

  it("restarts every pod of cache, one at a time, with the master last", async () => {
    await requireCacheSentinels(session, frame);
    await untilCluster("cache to settle", settled);
    const pods = await podsOf("cache");
    const master: string = pods.find((each) => role(each) === "master")?.metadata.name;
    const before: Record<string, string | undefined> = Object.fromEntries(
      pods.map((each) => [each.metadata.name, uid(each)]),
    );
    expect(Object.keys(before)).toHaveLength(3);
    for (const [name, was] of Object.entries(before)) {
      expect(was, `${name} UID before restart`).toBeTruthy();
    }

    await openRow("replications", "cache", "Replication");
    await clickWhenShown(
      session,
      frame,
      `${DRAWER} [data-section="redis-nodes"] button`,
      "Restart all",
    );
    await confirmDialog(session, frame, "Restart 3", "cache");
    expect(
      await notificationMatching(session, frame, /Restarting cache, one pod at a time/),
    ).toContain(`, then ${master}.`);
    await notificationMatching(session, frame, /Every pod of cache was restarted/, 15 * 60_000);

    const after = await podsOf("cache");
    const started: Record<string, number> = Object.fromEntries(
      after.map((each) => [each.metadata.name, startTime(each)]),
    );

    for (const [name, was] of Object.entries(before)) {
      assertPodReplacement(after, name, was);
    }
    // Start times compared with each other only, all from the one API server.
    expect(Math.max(...Object.values(started))).toBe(started[master]);

    // One at a time: each pod started only once the one before it was Ready again.
    const order = [...after].sort((a, b) => startTime(a) - startTime(b));

    for (let at = 1; at < order.length; at += 1) {
      expect(startTime(order[at]), order[at]?.metadata.name).toBeGreaterThanOrEqual(
        readySince(order[at - 1]),
      );
    }
    await untilCluster("cache to settle", settled);
  });
});
