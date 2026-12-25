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
import {
  clusterObject,
  execIn,
  type KubeObject,
  putBackWith,
  restore,
  untilCluster,
} from "../../../../build/e2e/writes";
import { parseInfo } from "../../src/renderer/api/performance/info";
import { GROUP, PODS, ready } from "../support/redis";

const MONITOR = '[data-section="redis-monitoring"]';
const CARDS = '[data-section="redis-cards"] button.Redis-card';
const CHART = '[data-section="redis-performance"]';
const GROUP_NAME = "redis.redis.opstreelabs.in/v1beta2";
let session: Session;
let frame: number;
beforeAll(async () => {
  ({ session, frame } = await openWorkbench());
});
afterAll(() => session?.close());

const js = <T>(source: string) => session.evaluate<T>(source, frame);
const text = (selector: string) =>
  js<string>(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ""`);
const overview = () => clickSidebar(session, frame, "redis-overview", "redis");
const get = (path: string) => clusterObject(session, frame, path);
const putBack = putBackWith(onTestFinished);

async function link(name: string, target = "") {
  await waitFor(`${name} ${target}`, () =>
    js<boolean>(`(() => {
    const row = [...document.querySelectorAll('${MONITOR} tbody tr')].find(item => item.cells[0].textContent.trim().split(" · ")[0].trim() === ${JSON.stringify(name)});
    const link = ${Boolean(target)} ? row?.querySelector('[data-target="${target}"]') : row?.querySelector("button");
    link?.click();
    return Boolean(link);
  })()`),
  );
}

async function disposable(kind: "Redis" | "RedisReplication", size?: number) {
  const name = `perf-${randomUUID().slice(0, 8)}`;
  const resource = kind === "Redis" ? "redis" : "redisreplications";
  const path = `${GROUP}/${resource}/${name}`;
  putBack(async () => {
    await restore(session, frame, "DELETE", path);
    await untilCluster(`${name} removed`, async () => !(await get(path)), 90_000);
    await untilCluster(
      `${name} pods removed`,
      async () => ((await get(`${PODS}?labelSelector=app%3D${name}`))?.items ?? []).length === 0,
      90_000,
    );
  }, 190_000);
  await restore(
    session,
    frame,
    "POST",
    `${GROUP}/${resource}`,
    {
      apiVersion: GROUP_NAME,
      kind,
      metadata: { name, namespace: "redis" },
      spec: {
        ...(size ? { clusterSize: size } : {}),
        kubernetesConfig: {
          image: "quay.io/opstree/redis:v8.2.9",
          imagePullPolicy: "IfNotPresent",
          resources: { requests: { cpu: "20m", memory: "32Mi" } },
        },
        podSecurityContext: { runAsUser: 1000, fsGroup: 1000 },
      },
    },
    "application/json",
  );
  const pods = await untilCluster<KubeObject[]>(
    `${name} ready pods`,
    async () => {
      const items = ((await get(`${PODS}?labelSelector=app%3D${name}`))?.items ??
        []) as KubeObject[];
      return items.length === (size ?? 1) && items.every(ready) ? items : undefined;
    },
    240_000,
  );
  return { name, pods };
}

const cli = (pod: KubeObject, ...args: string[]) =>
  execIn(session, frame, "redis", pod.metadata.name, pod.spec.containers[0].name, [
    "redis-cli",
    "--raw",
    ...args,
  ]);

async function metricValue(metric: string) {
  return waitFor(
    metric,
    () =>
      js<number | undefined>(`(() => {
    const entry = document.querySelector(${JSON.stringify(`${CHART} [data-metric="${metric}"]`)});
    const display = entry?.querySelector('[data-legend="usage"]')?.textContent.replace(/^(Usage|Now)\\s+/, "") ?? "";
    if (display === "OK") return 1;
    const [, amount, unit] = /^([\\d.,]+) (B|KiB|MiB|GiB)$/.exec(display) ?? [];
    const scale = { B: 1024 ** 2, KiB: 1024, MiB: 1, GiB: 1 / 1024 }[unit];
    return amount ? parseFloat(amount.replaceAll(",", "")) / scale : undefined;
  })()`),
    75_000,
  );
}

it("filters a disconnected replica and opens its own performance series", async () => {
  const { name, pods } = await disposable("RedisReplication", 2);
  putBack(overview);
  const replica = await untilCluster<KubeObject>(
    "a replica with an active primary link",
    async () => {
      for (const pod of pods) {
        const info = parseInfo(await cli(pod, "INFO", "replication"));
        if (info.role === "slave" && info.master_link_status === "up") return pod;
      }
      return undefined;
    },
    180_000,
  );

  expect((await cli(replica, "REPLICAOF", "127.0.0.1", "1")).trim()).toBe("OK");
  await untilCluster(
    "replica link down",
    async () => parseInfo(await cli(replica, "INFO", "replication")).master_link_status === "down",
  );
  await overview();
  await clickWhenShown(session, frame, CARDS, "Replica disconnected or lagging");
  await link(name, replica.metadata.name);
  await waitFor(
    "instance selection",
    async () =>
      (await js<string>(
        `document.querySelector('${CHART} input[name=metrics-instance]')?.value`,
      )) === replica.metadata.name,
  );
  await waitFor("the separate replica metrics", async () => {
    const content = await text(CHART);
    return (
      content.includes("Replication offset difference") &&
      content.includes("Time since replica acknowledgement")
    );
  });
  expect(await text(CHART)).toContain(replica.metadata.name);
});

it("matches Redis INFO and kubelet while filtering memory pressure and showing AOF off", async () => {
  const {
    name,
    pods: [pod],
  } = await disposable("Redis");
  if (!pod) throw new Error("Standalone pod is missing");
  putBack(overview);
  const initial = parseInfo(await cli(pod, "INFO", "memory"));
  const maximum = Math.ceil(Number(initial.used_memory) * 1.1);
  expect(maximum).toBeGreaterThan(0);
  expect((await cli(pod, "CONFIG", "SET", "maxmemory", String(maximum))).trim()).toBe("OK");
  expect((await cli(pod, "CONFIG", "SET", "appendonly", "no")).trim()).toBe("OK");
  await overview();
  await clickWhenShown(session, frame, CARDS, "Memory pressure");
  await link(name, pod.metadata.name);
  expect(await metricValue("Maxmemory")).toBeCloseTo(maximum / 1024 ** 2, 2);
  expect(await text(`${CHART} [data-metric="AOF write"]`)).toContain("Disabled");
  expect(await text(CHART)).not.toContain("Replication offset difference");
  expect(await text(CHART)).toContain("updated");
  const range = await openMetricsMenu(session, frame, "Time range");
  await chooseMetricsOption(session, frame, range, "1 h");
  await waitFor("one-hour range with the local sample still visible", () =>
    js<boolean>(`document.querySelector('${CHART} input[name="metrics-time-range"]')?.value === "60" &&
      Boolean(document.querySelector('${CHART} [data-metric="Maxmemory"] [data-target]'))`),
  );
  const { status, body } = await proxyFetch(
    session,
    frame,
    `/api/v1/nodes/${pod.spec.nodeName}/proxy/stats/summary`,
  );
  expect(status).toBe(200);
  const stats = (JSON.parse(body) as { pods: KubeObject[] }).pods.find(
    (entry) => entry.podRef.namespace === "redis" && entry.podRef.name === pod.metadata.name,
  );
  const expected =
    stats?.containers?.find((entry: KubeObject) => entry.name === pod.spec.containers[0].name)
      ?.memory?.workingSetBytes /
    1024 ** 2;
  expect(expected).toBeGreaterThan(0);
  expect(Math.abs((await metricValue("Memory working set")) - expected)).toBeLessThan(8);
});

it("matches live Sentinel quorum and Redis Cluster slot ownership", async () => {
  putBack(overview);
  const seededPod = async (name: string) => {
    const pod = await get(`${PODS}/${name}`);
    if (!pod || !ready(pod)) throw new Error(`Seed pod ${name} is not ready`);
    return pod;
  };
  const authenticated = (pod: KubeObject, ...args: string[]) =>
    execIn(session, frame, "redis", pod.metadata.name, pod.spec.containers[0].name, [
      "sh",
      "-ec",
      'exec redis-cli --raw --no-auth-warning -a "$REDIS_PASSWORD" "$@"',
      "redis-cli",
      ...args,
    ]);
  const sentinel = await seededPod("cache-sentinel-sentinel-0");
  const shard = await seededPod("shards-leader-0");
  const groups = (await authenticated(sentinel, "-p", "26379", "SENTINEL", "MASTERS"))
    .trim()
    .split(/\r?\n/);
  const group = groups[groups.indexOf("name") + 1];
  if (!groups.includes("name") || !group) throw new Error("Sentinel has no monitored group");
  expect(await authenticated(sentinel, "-p", "26379", "SENTINEL", "CKQUORUM", group)).toMatch(
    /^OK\b/,
  );
  const owners = (await authenticated(shard, "CLUSTER", "NODES"))
    .trim()
    .split(/\r?\n/)
    .map((line) => line.split(/\s+/))
    .filter(([, , flags, , , , , , slot]) => flags?.split(",").includes("master") && slot);
  expect(owners).toHaveLength(3);

  await overview();
  await waitFor(
    "live quorum and shard owners in the overview",
    () =>
      js<boolean>(`(() => {
      const topology = (name) => [...document.querySelectorAll('${MONITOR} tbody tr')]
        .filter(row => row.querySelector("button")?.textContent === name)
        .flatMap(row => [...row.querySelectorAll("[title]")].map(item => item.title)).join();
      const cluster = topology("shards");
      return topology("cache-sentinel").includes("cache-sentinel-sentinel-0 quorum: OK") &&
        ${JSON.stringify(owners.map(([id, , , , , , , , ...slots]) => `Shard ${id?.slice(0, 8)} (slots ${slots.join(", ")})`))}.every(label => cluster.includes(label));
    })()`),
    110_000,
  );
  await link("cache-sentinel");
  expect(await metricValue("Sentinel quorum")).toBe(1);
}, 150_000);
