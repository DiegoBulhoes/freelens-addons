import { KubeObject } from "@freelensapp/kube-object";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MongoDBCommunity } from "../../src/renderer/api/shared/kinds";
import { readAgentOf, restartMember, runRestartAll } from "../../src/renderer/api/writes/actions";
import { healthOf, named, pods, pvcs, replicaSets } from "../support/fixtures";

const host = vi.hoisted(() => ({
  podsApi: { list: vi.fn(), delete: vi.fn(), get: vi.fn() },
  pvcApi: { list: vi.fn() },
}));
vi.mock("@freelensapp/extensions", async (original) => {
  const mod = await original<typeof import("../support/freelens-host")>();
  return { ...mod, Renderer: { K8sApi: { ...mod.Renderer.K8sApi, ...host } } };
});

const catalog = () => named(replicaSets(), "catalog-rs");
const member = "catalog-rs-0";
const read = vi.fn();

class AgentSocket {
  onmessage?: (event: { data: ArrayBuffer }) => void;
  onerror?: () => void;
  onclose?: () => void;

  constructor(address: string) {
    const url = new URL(address);
    const pod = url.pathname.split("/").at(-2) ?? "";
    queueMicrotask(() => {
      try {
        const stdout = new TextEncoder().encode(JSON.stringify(healthOf(pod)));
        const frame = new Uint8Array(stdout.length + 1);
        frame[0] = 1;
        frame.set(stdout, 1);
        this.onmessage?.({ data: frame.buffer });
        this.onclose?.();
      } catch {
        this.onerror?.();
      }
    });
  }
}

beforeEach(() => {
  vi.resetAllMocks();
  read.mockResolvedValue(catalog());
  host.podsApi.list.mockResolvedValue(pods());
  host.pvcApi.list.mockResolvedValue(pvcs());
  vi.spyOn(MongoDBCommunity, "getApi").mockReturnValue({ get: read } as unknown as ReturnType<
    typeof MongoDBCommunity.getApi
  >);
  vi.stubGlobal("location", { origin: "https://local.test" });
  vi.stubGlobal("WebSocket", AgentSocket);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("deletes the requested member after reading the current set, pods and PVCs", async () => {
  const rs = catalog();
  const scope = { namespace: rs.getNs() };
  await restartMember(rs, member);
  expect(read).toHaveBeenCalledWith({ ...scope, name: rs.getName() });
  expect(host.podsApi.list).toHaveBeenCalledWith(scope, { labelSelector: "app=catalog-rs-svc" });
  expect(host.pvcApi.list).toHaveBeenCalledWith(scope, { labelSelector: "app=catalog-rs-svc" });
  expect(host.podsApi.delete).toHaveBeenCalledExactlyOnceWith({ ...scope, name: member });
});

it("refuses a member restart when another pod disappeared after confirmation", async () => {
  host.podsApi.list.mockResolvedValue(pods().filter((pod) => pod.getName() !== "catalog-rs-1"));
  await expect(restartMember(catalog(), member)).rejects.toThrow("short of a majority");
  expect(host.podsApi.delete).not.toHaveBeenCalled();
});

it("stops when the current replica set is missing", async () => {
  read.mockResolvedValue(undefined);
  await expect(restartMember(catalog(), member)).rejects.toThrow("could not be read again");
  expect(host.podsApi.list).not.toHaveBeenCalled();
  expect(host.podsApi.delete).not.toHaveBeenCalled();
});

it("propagates a pod-list refusal and avoids deletion", async () => {
  const denied = new Error("Forbidden");
  host.podsApi.list.mockRejectedValue(denied);
  await expect(restartMember(catalog(), member)).rejects.toBe(denied);
  expect(host.podsApi.delete).not.toHaveBeenCalled();
});

it("reports a failed agent socket and clears the wait timer", async () => {
  vi.useFakeTimers();
  await expect(readAgentOf("databases", "missing")).rejects.toThrow("Could not exec into missing");
  expect(vi.getTimerCount()).toBe(0);
});

it("closes an agent socket that never responds", async () => {
  vi.useFakeTimers();
  const close = vi.fn();
  vi.stubGlobal(
    "WebSocket",
    class {
      close = close;
    },
  );
  const rejected = expect(readAgentOf("databases", member)).rejects.toThrow(
    "did not answer within 10s",
  );
  await vi.advanceTimersByTimeAsync(10_000);
  await rejected;
  expect(close).toHaveBeenCalledOnce();
});

it("waits for a replacement and retries a failed observation before reporting the restart", async () => {
  vi.useFakeTimers();
  const secondary = "catalog-rs-1";
  const fixture = named(pods(), secondary);
  const replacement = new KubeObject({
    ...fixture,
    metadata: { ...fixture.metadata, uid: "replacement" },
  } as never);
  host.podsApi.get
    .mockRejectedValueOnce(new Error("API unavailable"))
    .mockResolvedValueOnce(fixture)
    .mockResolvedValueOnce(replacement);
  const progress = vi.fn();
  const result = runRestartAll(catalog(), [{ member: secondary, primary: false }], progress);

  await vi.advanceTimersByTimeAsync(6_010);
  expect(host.podsApi.delete).toHaveBeenCalledExactlyOnceWith({
    name: secondary,
    namespace: catalog().getNs(),
  });
  expect(progress).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(3_000);
  expect(host.podsApi.get).toHaveBeenCalledTimes(3);
  expect(progress).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(3_000);
  await result;
  expect(progress).toHaveBeenCalledExactlyOnceWith(`restart ${secondary}`);
});

it("stops the sequence on timeout and allows a later retry", async () => {
  vi.useFakeTimers();
  const secondary = "catalog-rs-1";
  const steps = [
    { member: secondary, primary: false },
    { member, primary: true },
  ];
  host.podsApi.get.mockResolvedValue(named(pods(), secondary));
  const progress = vi.fn();
  const rejected = expect(runRestartAll(catalog(), steps, progress)).rejects.toThrow(
    `${secondary} coming back Ready did not happen within 10 minutes`,
  );

  await vi.advanceTimersByTimeAsync(606_000);
  await rejected;
  expect(host.podsApi.delete).toHaveBeenCalledTimes(1);
  expect(progress).not.toHaveBeenCalled();

  host.podsApi.list.mockResolvedValue([]);
  await expect(runRestartAll(catalog(), steps, progress)).rejects.toThrow(
    `${secondary} has no pod`,
  );
  expect(host.podsApi.delete).toHaveBeenCalledTimes(1);
});
