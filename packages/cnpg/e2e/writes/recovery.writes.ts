import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Session } from "../../../../build/e2e/cdp";
import { clickSidebar, openWorkbench, waitFor } from "../../../../build/e2e/freelens";
import { execIn, restore, untilCluster } from "../../../../build/e2e/writes";
import { BARMAN_PLUGIN, RESTORE_CHECK } from "../../src/renderer/api/backups/backups";
import { cnpgWrites, NS, PODS } from "../support/cnpg";

let session: Session;
let frame: number;

beforeAll(async () => {
  ({ session, frame } = await openWorkbench());
});
afterAll(() => session?.close());

const { cluster, get, healthy, patch, putBack, js } = cnpgWrites(() => ({
  session,
  frame,
}));

const create = (kind: string, body: object) =>
  restore(session, frame, "POST", `${NS}/${kind}`, body, "application/json");

const remove = (kind: string, name: string) =>
  restore(session, frame, "DELETE", `${NS}/${kind}/${name}`);

const psql = (pod: string, sql: string) =>
  execIn(session, frame, "databases", pod, "postgres", [
    "psql",
    "-XAt",
    "-v",
    "ON_ERROR_STOP=1",
    "-d",
    "app",
    "-c",
    sql,
  ]);

const primary = (name: string, timeout: number) =>
  untilCluster<string>(
    `${name} primary ready`,
    async () => (await healthy(name)) && (await cluster(name))?.status?.currentPrimary,
    timeout,
  );

async function cleanRecovery(source: string) {
  const target = `${source}-restore`;
  const backup = `${source}-backup`;
  const resources = [
    ["clusters", target],
    ["backups", backup],
    ["clusters", source],
  ] as const;
  await Promise.all(resources.map(([kind, name]) => remove(kind, name)));
  for (const [kind, name] of resources) {
    await untilCluster(
      `${name} removed`,
      async () => !(await get(`${NS}/${kind}/${name}`)),
      90_000,
    );
  }

  const pod = ((await get(`${PODS}?labelSelector=app%3Drustfs`))?.items ?? []).find(
    (item: { status?: { phase?: string } }) => item.status?.phase === "Running",
  )?.metadata?.name;
  if (!pod) throw new Error("RustFS pod unavailable during archive cleanup");
  const s3 = (method: string, path: string) =>
    execIn(session, frame, "databases", pod, "rustfs", [
      "sh",
      "-ec",
      'curl --fail --silent --show-error --max-time 10 --aws-sigv4 aws:amz:us-east-1:s3 --user "$RUSTFS_ACCESS_KEY:$RUSTFS_SECRET_KEY" -X "$1" --cacert /tls/ca.crt "https://localhost:9000/backups$2"',
      "s3",
      method,
      path,
    ]);
  for (let page = 0; page < 10; page++) {
    const xml = await s3("GET", `?list-type=2&prefix=${source}%2F&max-keys=30&encoding-type=url`);
    const keys = [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((match) =>
      decodeURIComponent(match[1] ?? ""),
    );
    if (!keys.length) break;
    for (const key of keys) {
      if (!key.startsWith(`${source}/`)) throw new Error("Unexpected archive key prefix");
      await s3("DELETE", `/${key.split("/").map(encodeURIComponent).join("/")}`);
    }
    if (page === 9) throw new Error(`Archive cleanup exceeded its page limit for ${source}`);
  }

  const selector = (name: string) => encodeURIComponent(`cnpg.io/cluster=${name}`);
  for (const name of [source, target]) {
    await untilCluster(
      `dependents of ${name} removed`,
      async () => {
        const remaining = await Promise.all(
          ["pods", "persistentvolumeclaims"].map((kind) =>
            get(`/api/v1/namespaces/databases/${kind}?labelSelector=${selector(name)}`),
          ),
        );
        return remaining.every((list) => Array.isArray(list?.items) && list.items.length === 0);
      },
      60_000,
    );
  }
}

it("restores a specific Barman backup and reads the committed value through SQL", async () => {
  const expected = randomUUID();
  const source = `recovery-${expected.slice(0, 8)}`;
  const target = `${source}-restore`;
  const backup = `${source}-backup`;
  const metadata = (name: string) => ({ name, namespace: "databases" });
  const plugin = { name: BARMAN_PLUGIN, parameters: { barmanObjectName: "backups" } };
  const spec = { instances: 1, storage: { size: "1Gi" } };

  putBack(() => cleanRecovery(source), 300_000);

  await create("clusters", {
    apiVersion: "postgresql.cnpg.io/v1",
    kind: "Cluster",
    metadata: metadata(source),
    spec: { ...spec, plugins: [{ ...plugin, isWALArchiver: true }] },
  });
  const sourcePod = await primary(source, 180_000);
  await psql(sourcePod, "create table recovery_probe (value text not null)");
  await psql(sourcePod, `insert into recovery_probe values ('${expected}')`);

  await create("backups", {
    apiVersion: "postgresql.cnpg.io/v1",
    kind: "Backup",
    metadata: metadata(backup),
    spec: {
      cluster: { name: source },
      method: "plugin",
      pluginConfiguration: { name: BARMAN_PLUGIN },
    },
  });
  const path = `${NS}/backups/${backup}`;
  const completed = await untilCluster(
    `backup ${backup} terminal status`,
    async () => {
      const current = await get(path);
      return ["completed", "failed"].includes(current?.status?.phase) ? current : undefined;
    },
    180_000,
  );
  expect(completed.status.phase, completed.status.error).toBe("completed");
  const backupID = completed.status.backupId;
  const uid = completed.metadata.uid;
  expect(backupID).toMatch(/^\d{8}T\d{6}$/);
  expect(uid).toBeTruthy();

  const record = async (outcome: "passed" | "failed") => {
    console.info(`databases/${backup} (Barman ${backupID}): restore ${outcome}`);
    await patch(`backups/${backup}`, {
      metadata: {
        uid,
        annotations: {
          [RESTORE_CHECK]: `${uid}/${backupID}/${outcome}/${new Date().toISOString()}`,
        },
      },
    });
  };

  try {
    await create("clusters", {
      apiVersion: "postgresql.cnpg.io/v1",
      kind: "Cluster",
      metadata: metadata(target),
      spec: {
        ...spec,
        bootstrap: { recovery: { source, recoveryTarget: { backupID, targetImmediate: true } } },
        externalClusters: [
          {
            name: source,
            plugin: { ...plugin, parameters: { ...plugin.parameters, serverName: source } },
          },
        ],
      },
    });
    const targetPod = await primary(target, 300_000);
    expect((await psql(targetPod, "select value from recovery_probe")).trim()).toBe(expected);
    expect((await psql(sourcePod, "select value from recovery_probe")).trim()).toBe(expected);
  } catch (error) {
    try {
      await record("failed");
    } catch (recordError) {
      throw new AggregateError(
        [error, recordError],
        `Recovery and result recording failed for ${backup}`,
      );
    }
    throw error;
  }

  await record("passed");
  expect((await get(path))?.metadata?.annotations?.[RESTORE_CHECK]).toContain(
    `${uid}/${backupID}/passed/`,
  );
  await clickSidebar(session, frame, "cnpg-overview", "cnpg");
  await clickSidebar(session, frame, "cnpg-clusters", "cnpg");
  await waitFor(`${source} row`, () =>
    js<boolean>(`(() => {
    const cell = [...document.querySelectorAll('[data-section="cnpg-clusters"] tbody td.CNPG-table__shrink')]
      .find((item) => item.firstChild?.textContent?.trim() === ${JSON.stringify(source)});
    cell?.click();
    return Boolean(cell);
  })()`),
  );
  await waitFor(`SQL restore evidence for ${backup}`, async () =>
    (
      await js<string>(
        'document.querySelector("[data-section=cnpg-restore-check]")?.textContent ?? ""',
      )
    ).includes("SQL restore check passed"),
  );
});
