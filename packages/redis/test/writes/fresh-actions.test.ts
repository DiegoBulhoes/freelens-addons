import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nodesOf } from "../../src/renderer/api/objects/nodes";
import { RedisReplication, RedisSentinel } from "../../src/renderer/api/shared/kinds";
import { freshPlan, openPodLog, restartNode } from "../../src/renderer/api/writes/actions";
import { named, pods, pvcs } from "../support/fixtures";

const host = vi.hoisted(() => ({
  podsApi: { list: vi.fn(), get: vi.fn(), delete: vi.fn() },
  pvcApi: { list: vi.fn() },
  logTabStore: { createPodTab: vi.fn() },
}));
vi.mock("@freelensapp/extensions", async (original) => {
  const mod = await original<typeof import("../support/freelens-host")>();
  return {
    ...mod,
    Renderer: {
      K8sApi: { ...mod.Renderer.K8sApi, podsApi: host.podsApi, pvcApi: host.pvcApi },
      Component: { logTabStore: host.logTabStore },
    },
  };
});

const read = vi.fn();
const sentinels = vi.fn();
const scope = { namespace: "redis" };

beforeEach(() => {
  vi.resetAllMocks();
  read.mockResolvedValue(named("cache"));
  sentinels.mockResolvedValue([]);
  host.podsApi.list.mockResolvedValue(pods());
  host.pvcApi.list.mockResolvedValue(pvcs());
  vi.spyOn(RedisReplication, "getApi").mockReturnValue({ get: read } as unknown as ReturnType<
    typeof RedisReplication.getApi
  >);
  vi.spyOn(RedisSentinel, "getApi").mockReturnValue({ list: sentinels } as unknown as ReturnType<
    typeof RedisSentinel.getApi
  >);
});
afterEach(() => vi.restoreAllMocks());

it("rebuilds the restart plan from freshly listed resources, including an absent PVC list", async () => {
  host.pvcApi.list.mockResolvedValue(null);
  await expect(freshPlan(named("cache"))).resolves.toEqual([
    { node: "cache-1", last: false },
    { node: "cache-2", last: false },
    { node: "cache-0", last: true },
  ]);
  expect(read).toHaveBeenCalledWith({ ...scope, name: "cache" });
  expect(host.podsApi.list).toHaveBeenCalledWith(scope, { labelSelector: "app in (cache)" });
  expect(host.pvcApi.list).toHaveBeenCalledWith(scope, { labelSelector: "app in (cache)" });
});

it("refuses to restart a node confirmed as replica when the fresh pods show it is master", async () => {
  await expect(restartNode(named("cache"), "cache-0", "replica")).rejects.toThrow("is now master");
  expect(host.podsApi.delete).not.toHaveBeenCalled();
  expect(sentinels).not.toHaveBeenCalled();
});

it("stops before listing pods if the replication disappeared", async () => {
  read.mockResolvedValue(null);
  await expect(restartNode(named("cache"), "cache-0", "master")).rejects.toThrow(
    "could not be read again",
  );
  expect(host.podsApi.list).not.toHaveBeenCalled();
  expect(host.podsApi.delete).not.toHaveBeenCalled();
});

it("restarts the current master after freshly checking for sentinels", async () => {
  await restartNode(named("cache"), "cache-0", "master");
  expect(sentinels).toHaveBeenCalledWith(scope);
  expect(host.podsApi.delete).toHaveBeenCalledExactlyOnceWith({ ...scope, name: "cache-0" });
});

it("propagates a rejected replica delete without reading sentinels", async () => {
  const denied = new Error("Forbidden");
  host.podsApi.delete.mockRejectedValue(denied);
  await expect(restartNode(named("cache"), "cache-1", "replica")).rejects.toBe(denied);
  expect(host.podsApi.delete).toHaveBeenCalledExactlyOnceWith({ ...scope, name: "cache-1" });
  expect(sentinels).not.toHaveBeenCalled();
});

it.each([true, false])(
  "opens the pod log only when a container exists (present=%s)",
  async (present) => {
    const cache = named("cache");
    const node = nodesOf(cache, pods(), pvcs()).find((row) => row.name === "cache-0");
    if (!node) throw new Error("Expected the fixture master");
    const container = { name: "fallback-container" };
    const pod = { getContainers: () => (present ? [container] : []) };
    host.podsApi.get.mockResolvedValue(pod);
    await expect(openPodLog(cache, node)).resolves.toBe(present);
    expect(host.podsApi.get).toHaveBeenCalledWith({ ...scope, name: node.name });
    if (present)
      expect(host.logTabStore.createPodTab).toHaveBeenCalledWith({
        selectedPod: pod,
        selectedContainer: container,
      });
    else expect(host.logTabStore.createPodTab).not.toHaveBeenCalled();
  },
);

it("keeps the master running when Sentinel is unavailable and permits a fresh retry", async () => {
  const cache = named("cache");
  sentinels.mockResolvedValue([named("cache-sentinel")]);
  host.podsApi.list.mockResolvedValueOnce(pods()).mockResolvedValueOnce(null);

  await expect(restartNode(cache, "cache-0", "master")).rejects.toThrow(
    "No ready pod of sentinel cache-sentinel",
  );
  expect(host.podsApi.delete).not.toHaveBeenCalled();

  sentinels.mockResolvedValue([]);
  await restartNode(cache, "cache-0", "master");
  expect(sentinels).toHaveBeenCalledTimes(2);
  expect(host.podsApi.delete).toHaveBeenCalledExactlyOnceWith({ ...scope, name: "cache-0" });
});
