import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import type { Session } from "../../../../build/e2e/cdp";
import {
  clickSidebar,
  clickWhenShown,
  openWorkbench,
  waitFor,
} from "../../../../build/e2e/freelens";
import { chooseMetricsOption, openMetricsMenu } from "../../../../build/e2e/metrics";
import { clusterObject, execIn, restore, untilCluster } from "../../../../build/e2e/writes";

const SECTION = '[data-section="mongodb-monitoring"]';
const CARDS = '[data-section="mongodb-cards"] button.MongoDB-card';
const CHART = '[data-section="mongodb-performance"]';
const name = `perf-${randomUUID().slice(0, 8)}`;
const namespace = "mongodb";
const base = `/apis/mongodbcommunity.mongodb.com/v1/namespaces/${namespace}/mongodbcommunity`;
const core = `/api/v1/namespaces/${namespace}`;
let session: Session;
let frame: number;
let created = false;

beforeAll(async () => {
  ({ session, frame } = await openWorkbench());
  const password = `${name}-password`;
  const user = "freelens-monitor";
  const metadata = { name, namespace };
  const source = await clusterObject(session, frame, `${base}/catalog-rs`);
  if (!source) throw new Error("catalog-rs is missing from the dev seed");
  const spec = structuredClone(source.spec);
  spec.members = 2;
  delete spec.memberConfig;
  spec.additionalMongodConfig = { "setParameter.enableTestCommands": true };
  spec.users = [
    {
      name: user,
      db: "admin",
      passwordSecretRef: { name: password },
      roles: [
        { name: "clusterMonitor", db: "admin" },
        { name: "read", db: "local" },
      ],
      scramCredentialsSecretName: `${name}-scram`,
    },
    {
      name: "freelens-test-driver",
      db: "admin",
      passwordSecretRef: { name: password },
      roles: [{ name: "root", db: "admin" }],
      scramCredentialsSecretName: `${name}-test-driver-scram`,
    },
  ];
  delete spec.statefulSet.spec.template.spec.containers[0].env;
  spec.statefulSet.spec.template.spec.containers[0].env = [
    { name: "FREELENS_MONGO_MONITOR_USER", value: user },
    {
      name: "FREELENS_MONGO_MONITOR_PASSWORD",
      valueFrom: { secretKeyRef: { name: password, key: "password" } },
    },
  ];

  created = true;
  await restore(
    session,
    frame,
    "POST",
    `${core}/secrets`,
    {
      apiVersion: "v1",
      kind: "Secret",
      metadata: { name: password, namespace },
      stringData: { password: randomUUID() },
    },
    "application/json",
  );
  await restore(
    session,
    frame,
    "POST",
    base,
    {
      apiVersion: "mongodbcommunity.mongodb.com/v1",
      kind: "MongoDBCommunity",
      metadata,
      spec,
    },
    "application/json",
  );
  await untilCluster(
    `${name} ready`,
    async () =>
      (await clusterObject(session, frame, `${base}/${name}`))?.status?.phase === "Running",
    240_000,
  );
}, 300_000);

afterAll(async () => {
  try {
    if (!created) return;
    await restore(session, frame, "DELETE", `${base}/${name}`);
    await untilCluster(
      `${name} operator workloads removed`,
      async () =>
        !(await clusterObject(session, frame, `${core}/pods/${name}-0`)) &&
        !(await clusterObject(session, frame, `${core}/pods/${name}-1`)) &&
        !(await clusterObject(
          session,
          frame,
          `/apis/apps/v1/namespaces/${namespace}/statefulsets/${name}`,
        )),
      100_000,
    );
    for (const ordinal of [0, 1]) {
      for (const volume of [`data-volume-${name}-${ordinal}`, `logs-volume-${name}-${ordinal}`]) {
        await restore(session, frame, "DELETE", `${core}/persistentvolumeclaims/${volume}`);
      }
    }
    for (const secret of [
      `${name}-password`,
      `${name}-scram`,
      `${name}-test-driver-scram`,
      `${name}-admin-freelens-monitor`,
      `${name}-admin-freelens-test-driver`,
    ]) {
      await restore(session, frame, "DELETE", `${core}/secrets/${secret}`);
    }
  } finally {
    session?.close();
  }
}, 180_000);

const js = <T>(source: string) => session.evaluate<T>(source, frame);
const text = (selector: string) =>
  js<string>(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ""`);
const overview = () => clickSidebar(session, frame, "mongodb-overview", "mongodb");

async function chart(cluster: string, target = "") {
  await waitFor(`${cluster} performance link`, () =>
    js<boolean>(`(() => {
    const row = [...document.querySelectorAll('${SECTION} tbody tr')].find(item => item.cells[0].textContent.trim().split(" · ")[0].trim() === ${JSON.stringify(cluster)});
    const link = ${Boolean(target)} ? row?.querySelector('[data-target="${target}"]') : row?.querySelector("button");
    link?.click();
    return Boolean(link);
  })()`),
  );
  await waitFor(
    `${cluster} charts`,
    async () =>
      (await text(".MongoDB-page__headline")) === "Metrics" &&
      (await text(CHART)).includes(` / ${cluster}`),
  );
}

it("filters attention cards and compares the healthy set's local sample with mongosh", async () => {
  onTestFinished(overview);
  await overview();
  await waitFor("the tested replica set's primary and the affected card", async () => {
    const cards = await text(SECTION);
    return cards.includes(`${name}-`) && cards.includes("reporting-rs");
  });
  await clickWhenShown(session, frame, CARDS, "Members ready");
  expect(await text(SECTION)).toContain("reporting-rs");
  expect(await text(SECTION)).not.toContain(name);
  await clickWhenShown(session, frame, `${SECTION} button`, "Clear filter");
  await chart(name);
  expect(await text(".MongoDB-page")).toContain("mongodb");
  const metric = `${CHART} [data-metric="Oplog size"]`;
  const value = await waitFor(
    "a MongoDB oplog size sample",
    async () =>
      js<{ pod: string; value: number } | undefined>(`(() => {
    const line = document.querySelector(${JSON.stringify(`${metric} [data-target]`)});
    const [, amount, unit] = /([\\d.,]+) (B|KiB|MiB)$/.exec(line?.querySelector('[data-legend="usage"]')?.textContent ?? "") ?? [];
    const scale = { B: 1024 ** 2, KiB: 1024, MiB: 1 }[unit];
    return amount ? {pod: line.dataset.target, value: parseFloat(amount.replaceAll(",", "")) / scale} : undefined;
  })()`),
    100_000,
  );
  const live = await execIn(session, frame, "mongodb", value.pod, "mongod", [
    "env",
    "HOME=/tmp",
    "mongosh",
    "--norc",
    "--quiet",
    "mongodb://127.0.0.1/?directConnection=true",
    "--eval",
    'db.getSiblingDB("admin").auth(process.env.FREELENS_MONGO_MONITOR_USER,process.env.FREELENS_MONGO_MONITOR_PASSWORD); print(db.getReplicationInfo().usedMB);',
  ]);
  expect(Number(live.trim())).toBeCloseTo(value.value, 1);
  expect(await text(CHART)).toContain("updated");
  const range = await openMetricsMenu(session, frame, "Time range");
  await chooseMetricsOption(session, frame, range, "1 h");
  await waitFor("one-hour range with the local sample still visible", () =>
    js<boolean>(`document.querySelector('${CHART} input[name="metrics-time-range"]')?.value === "60" &&
      Boolean(document.querySelector('${CHART} [data-metric="Oplog size"] [data-target]'))`),
  );
}, 130_000);

it("shows access denied when the Kubernetes API refuses pod exec", async () => {
  const path = "/api-kube/apis/authorization.k8s.io/v1/selfsubjectaccessreviews";
  const stop = session.on<{ requestId: string; request: { postData?: string } }>(
    "Fetch.requestPaused",
    ({ requestId, request }) => {
      const intended = request.postData?.includes('"subresource":"exec"');
      const response = intended
        ? session.send("Fetch.fulfillRequest", {
            requestId,
            responseCode: 201,
            responseHeaders: [{ name: "Content-Type", value: "application/json" }],
            body: Buffer.from(JSON.stringify({ status: { allowed: false } })).toString("base64"),
          })
        : session.send("Fetch.continueRequest", { requestId });
      void response.catch(() => undefined);
    },
  );
  onTestFinished(async () => {
    await session.send("Fetch.disable");
    stop();
    await overview();
  });
  await session.send("Fetch.enable", { patterns: [{ urlPattern: `*${path}` }] });
  await overview();
  await chart(name);
  await waitFor(
    "the pod exec refusal",
    async () => (await text(`${CHART} [data-metric="Connections open"]`)).includes("Access denied"),
    50_000,
  );
  expect(await text(`${CHART} [data-metric="Connections open"]`)).toContain("Access denied");
});

it("filters a delayed secondary and opens its live apply-lag series", async () => {
  const mongo = (pod: string, source: string) =>
    execIn(session, frame, namespace, pod, "mongod", [
      "env",
      "HOME=/tmp",
      "mongosh",
      "--norc",
      "--quiet",
      "mongodb://127.0.0.1/?directConnection=true",
      "--eval",
      `const admin = db.getSiblingDB("admin");
       admin.auth("freelens-test-driver", process.env.FREELENS_MONGO_MONITOR_PASSWORD);
       ${source}`,
    ]);
  const pods = [`${name}-0`, `${name}-1`];
  const primary = await untilCluster(
    "the disposable replica set primary",
    async () => {
      for (const pod of pods) {
        if ((await mongo(pod, "print(admin.hello().isWritablePrimary)")).trim() === "true")
          return pod;
      }
      return undefined;
    },
    60_000,
  );
  const replica = pods.find((pod) => pod !== primary);
  if (!replica) throw new Error("Expected a second member");

  await mongo(
    replica,
    'const result = admin.runCommand({configureFailPoint: "rsSyncApplyStop", mode: "alwaysOn"}); if (result.ok !== 1) throw new Error(result.errmsg);',
  );
  onTestFinished(async () => {
    await mongo(
      replica,
      'const result = admin.runCommand({configureFailPoint: "rsSyncApplyStop", mode: "off"}); if (result.ok !== 1) throw new Error(result.errmsg);',
    );
  });
  const lag = async () =>
    Number(
      (
        await mongo(
          replica,
          `
    const members = rs.status().members;
    const primary = members.find(member => member.stateStr === "PRIMARY");
    const secondary = members.find(member => member.self && member.stateStr === "SECONDARY");
    print(primary && secondary ? (primary.optimeDate - secondary.optimeDate) / 1000 : -1);
  `,
        )
      ).trim(),
    );
  await untilCluster(
    "at least 30 seconds of real apply lag",
    async () => {
      await mongo(
        primary,
        'db.getSiblingDB("performance_test").probe.insertOne({at: new Date()}, {writeConcern: {w: 1}})',
      );
      return (await lag()) >= 30;
    },
    90_000,
  );

  onTestFinished(overview);
  await overview();
  await clickWhenShown(session, frame, CARDS, "Lagging replicas");
  await chart(name, replica);
  expect(await js<string>("new URLSearchParams(location.search).get('target')")).toBe(replica);
  await waitFor(
    "the selected secondary",
    async () =>
      (await js<string>(
        `document.querySelector('${CHART} input[name=metrics-instance]')?.value`,
      )) === replica,
  );
  const displayed = await waitFor(
    "the secondary's measured apply lag",
    () =>
      js<number | undefined>(`(() => {
      const metric = document.querySelector('${CHART} [data-metric="Replication apply lag"]');
      const [, amount, unit] = /([\\d.,]+) (s|min)$/.exec(metric?.querySelector('[data-legend="usage"]')?.textContent ?? "") ?? [];
      const value = parseFloat(amount) * (unit === "min" ? 60 : 1);
      return value >= 30 ? value : undefined;
    })()`),
    60_000,
  );
  // The lag only grows while the replica is stopped, and the page samples it every 30s.
  expect(displayed).toBeLessThanOrEqual((await lag()) + 1);
}, 240_000);
