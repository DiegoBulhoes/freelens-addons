import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Cluster } from "../../src/renderer/api/shared/kinds";
import { destroyInstance, promote, restartInstance } from "../../src/renderer/api/writes/actions";
import { clusterNamed } from "../support/fixtures";

const host = vi.hoisted(() => ({
  podsApi: { get: vi.fn(), delete: vi.fn() },
  jobApi: { list: vi.fn(), delete: vi.fn() },
  pvcApi: { list: vi.fn(), delete: vi.fn() },
}));

vi.mock("@freelensapp/extensions", async (original) => {
  const mod = await original<typeof import("../support/freelens-host")>();
  return { ...mod, Renderer: { K8sApi: { ...mod.Renderer.K8sApi, ...host } } };
});

const read = vi.fn();
const statusPatch = vi.fn();
const namespace = "databases";
const replica = "orders-db-1";
const primary = "orders-db-2";
const descriptor = { name: "orders-db", namespace };
const clusterUrl = "/apis/postgresql.cnpg.io/v1/namespaces/databases/clusters/orders-db";

beforeEach(() => {
  vi.resetAllMocks();
  read.mockResolvedValue(clusterNamed("orders-db"));
  vi.spyOn(Cluster, "getApi").mockReturnValue({
    get: read,
    formatUrlForNotListing: () => clusterUrl,
    request: { patch: statusPatch },
  } as unknown as ReturnType<typeof Cluster.getApi>);
});
afterEach(() => vi.restoreAllMocks());

it("refuses a restart when the confirmed replica has since become primary", async () => {
  const shown = clusterNamed("orders-db");
  const fresh = clusterNamed("orders-db");
  fresh.status = { ...fresh.status, currentPrimary: replica, targetPrimary: replica };
  read.mockResolvedValue(fresh);
  await expect(restartInstance(shown, replica)).rejects.toThrow("became the primary");
  expect(read).toHaveBeenCalledWith(descriptor);
  expect(host.podsApi.get).not.toHaveBeenCalled();
  expect(host.podsApi.delete).not.toHaveBeenCalled();
  expect(statusPatch).not.toHaveBeenCalled();
});

it("refuses to promote when the cluster disappeared after confirmation", async () => {
  read.mockResolvedValue(undefined);
  await expect(promote(clusterNamed("orders-db"), replica)).rejects.toThrow(
    "could not be read again",
  );
  expect(statusPatch).not.toHaveBeenCalled();
});

it("restarts the current primary via the status subresource", async () => {
  await restartInstance(clusterNamed("orders-db"), primary);
  expect(statusPatch).toHaveBeenCalledWith(
    `${clusterUrl}/status`,
    {
      data: {
        status: {
          phase: "Primary instance is being restarted in-place",
          phaseReason: "Requested by the user",
        },
      },
    },
    { headers: { "content-type": "application/merge-patch+json" } },
  );
  expect(host.podsApi.delete).not.toHaveBeenCalled();
});

it.each([{ code: 409 }, { error: { code: 409 } }])(
  "reports a pod replacement race with status %j and sends its UID precondition",
  async (conflict) => {
    host.podsApi.get.mockResolvedValue({ metadata: { uid: "read-uid" } });
    host.podsApi.delete.mockRejectedValue(conflict);
    await expect(restartInstance(clusterNamed("orders-db"), replica)).rejects.toMatchObject({
      message: expect.stringContaining("pod changed before deletion"),
      cause: conflict,
    });
    expect(host.podsApi.delete).toHaveBeenCalledExactlyOnceWith({
      name: replica,
      namespace,
      deleteOptions: { preconditions: { uid: "read-uid" } },
    });
  },
);

it("refuses deletion when the pod could not be identified", async () => {
  host.podsApi.get.mockResolvedValue(undefined);
  await expect(restartInstance(clusterNamed("orders-db"), replica)).rejects.toThrow(
    "UID could not be read",
  );
  expect(host.podsApi.delete).not.toHaveBeenCalled();
});

it("destroys only the selected replica and its resources, tolerating an already deleted pod", async () => {
  const order: string[] = [];
  host.podsApi.delete.mockImplementation(async () => {
    order.push("pod");
    throw { error: { code: 404 } };
  });
  host.jobApi.list.mockResolvedValue([{ getName: () => "replica-job" }]);
  host.pvcApi.list.mockResolvedValue([{ getName: () => "replica-volume" }]);
  host.jobApi.delete.mockImplementation(async () => {
    order.push("job");
  });
  host.pvcApi.delete.mockImplementation(async () => {
    order.push("volume");
  });

  await destroyInstance(clusterNamed("orders-db"), replica);

  const selector = { labelSelector: `cnpg.io/instanceName=${replica}` };
  expect(host.podsApi.delete).toHaveBeenCalledWith({ name: replica, namespace });
  expect(host.jobApi.list).toHaveBeenCalledWith({ namespace }, selector);
  expect(host.pvcApi.list).toHaveBeenCalledWith({ namespace }, selector);
  expect(host.jobApi.delete).toHaveBeenCalledWith({
    name: "replica-job",
    namespace,
    propagationPolicy: "Background",
  });
  expect(host.pvcApi.delete).toHaveBeenCalledWith({ name: "replica-volume", namespace });
  expect(order).toEqual(["pod", "job", "volume"]);
});

it("keeps volumes when deleting a replica job is denied", async () => {
  host.podsApi.delete.mockResolvedValue(undefined);
  host.jobApi.list.mockResolvedValue([{ getName: () => "replica-job" }]);
  host.jobApi.delete.mockRejectedValue(new Error("Forbidden"));
  await expect(destroyInstance(clusterNamed("orders-db"), replica)).rejects.toThrow(
    "Could not delete the job replica-job",
  );
  expect(host.pvcApi.list).not.toHaveBeenCalled();
  expect(host.pvcApi.delete).not.toHaveBeenCalled();
});

it("preserves an unrelated API failure when restarting a replica", async () => {
  const denied = { error: { code: 403 } };
  host.podsApi.get.mockResolvedValue({ metadata: { uid: "read-uid" } });
  host.podsApi.delete.mockRejectedValue(denied);

  await expect(restartInstance(clusterNamed("orders-db"), replica)).rejects.toBe(denied);
  expect(host.podsApi.delete).toHaveBeenCalledExactlyOnceWith({
    name: replica,
    namespace,
    deleteOptions: { preconditions: { uid: "read-uid" } },
  });
  expect(statusPatch).not.toHaveBeenCalled();
});
