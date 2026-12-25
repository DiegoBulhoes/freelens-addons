import { beforeEach, expect, it, vi } from "vitest";
import { nodesOf } from "../../src/renderer/api/objects/nodes";
import { failover, runRestartAll } from "../../src/renderer/api/writes/actions";
import { confirmWrite, notifyDone } from "../../src/renderer/components/confirm";
import { confirmFailover, confirmRestartAll } from "../../src/renderer/objects/dialogs";
import { named, pods, pvcs } from "../support/fixtures";

const notifications = vi.hoisted(() => ({
  error: vi.fn(),
  checkedError: vi.fn(),
  info: vi.fn(),
  ok: vi.fn(),
}));
vi.mock("@freelensapp/extensions", async (original) => {
  const mod = await original<typeof import("../support/freelens-host")>();
  return { ...mod, Renderer: { ...mod.Renderer, Component: { Notifications: notifications } } };
});
vi.mock("../../src/renderer/api/writes/actions", () => ({
  failover: vi.fn(),
  patchObject: vi.fn(),
  restartNode: vi.fn(),
  runRestartAll: vi.fn(),
}));
vi.mock("../../src/renderer/components/confirm", () => ({
  confirmWrite: vi.fn(),
  notifyDone: vi.fn(),
}));

beforeEach(() => vi.resetAllMocks());

function dialog() {
  const call = vi.mocked(confirmWrite).mock.calls[0];
  if (!call) throw new Error("Expected a confirmation dialog");
  return call[0];
}

it("blocks a bulk restart when the pod data could not be read", () => {
  const cache = named("cache");
  confirmRestartAll(cache, nodesOf(cache, pods(), pvcs()), "pods list forbidden");
  expect(notifications.error).toHaveBeenCalledWith(expect.stringContaining("pods list forbidden"));
  expect(confirmWrite).not.toHaveBeenCalled();
  expect(runRestartAll).not.toHaveBeenCalled();
});

it("reports a failover error after confirmation without announcing success", async () => {
  const cache = named("cache");
  const sentinel = named("cache-sentinel");
  const sentinelNodes = nodesOf(sentinel, pods(), pvcs());
  const denied = new Error("NOGOODSLAVE No suitable replica");
  vi.mocked(failover).mockRejectedValueOnce(denied);
  confirmFailover(cache, nodesOf(cache, pods(), pvcs()), sentinel, sentinelNodes);
  expect(dialog().typed?.()).toBe("cache");
  expect(failover).not.toHaveBeenCalled();
  await dialog().ok();
  expect(failover).toHaveBeenCalledExactlyOnceWith(sentinel, sentinelNodes);
  expect(notifications.checkedError).toHaveBeenCalledWith(denied, "Could not fail cache over");
  expect(notifyDone).not.toHaveBeenCalled();
});
