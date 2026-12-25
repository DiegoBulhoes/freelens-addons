import { beforeEach, expect, it, vi } from "vitest";
import {
  deletePooler,
  destroyInstance,
  patchCluster,
  patchPooler,
  patchSchedule,
  restartInstance,
  restartReplicas,
} from "../../src/renderer/api/writes/actions";
import { hibernationPatch } from "../../src/renderer/api/writes/operations";
import {
  confirmDestroyInstance,
  confirmHibernate,
  confirmReload,
  confirmRestart,
  confirmRestartInstance,
  confirmRestartReplicas,
  confirmWake,
} from "../../src/renderer/clusters/dialogs";
import { confirmWrite, notifyDone } from "../../src/renderer/components/confirm";
import {
  confirmDeletePooler,
  confirmPause,
  confirmSuspend,
} from "../../src/renderer/pages/row-dialogs";
import { clusterNamed, poolerNamed, scheduleNamed } from "../support/fixtures";

const notifications = vi.hoisted(() => ({
  error: vi.fn(),
  checkedError: vi.fn(),
  info: vi.fn(),
  ok: vi.fn(),
}));
vi.mock("@freelensapp/extensions", async (original) => {
  const host = await original<typeof import("../support/freelens-host")>();
  return { ...host, Renderer: { ...host.Renderer, Component: { Notifications: notifications } } };
});
vi.mock("../../src/renderer/components/confirm", () => ({
  confirmWrite: vi.fn(),
  notifyDone: vi.fn(),
}));
vi.mock("../../src/renderer/api/writes/actions", () => ({
  deletePooler: vi.fn(),
  destroyInstance: vi.fn(),
  patchCluster: vi.fn(),
  patchPooler: vi.fn(),
  patchSchedule: vi.fn(),
  restartInstance: vi.fn(),
  restartReplicas: vi.fn(),
}));

beforeEach(() => vi.resetAllMocks());

function dialog() {
  const call = vi.mocked(confirmWrite).mock.calls[0];
  if (!call) throw new Error("Expected a confirmation dialog");
  return call[0];
}

it.each([
  ["orders-db", confirmHibernate, true],
  ["reports-db", confirmWake, false],
] as const)(
  "%s changes hibernation only on confirmation and provides the reverse action",
  async (name, open, on) => {
    const cluster = clusterNamed(name);
    open(cluster);
    expect(patchCluster).not.toHaveBeenCalled();
    expect(dialog().destructive).toBe(on);
    expect(dialog().typed?.()).toBe(on ? name : undefined);
    await dialog().ok();
    expect(patchCluster).toHaveBeenCalledWith(cluster, hibernationPatch(on));
    const undo = vi.mocked(notifyDone).mock.calls[0]?.[1];
    if (!undo) throw new Error("Expected a reverse action");
    await undo.run();
    expect(patchCluster).toHaveBeenLastCalledWith(cluster, hibernationPatch(!on));
  },
);

it.each([
  ["restart", confirmRestart, true],
  ["reload", confirmReload, false],
] as const)(
  "reports failure to %s without a success notification",
  async (verb, open, destructive) => {
    const cluster = clusterNamed("orders-db");
    const denied = new Error("Forbidden");
    vi.mocked(patchCluster).mockRejectedValueOnce(denied);
    open(cluster);
    expect(dialog().destructive).toBe(destructive);
    expect(dialog().typed?.()).toBe(destructive ? "orders-db" : undefined);
    await dialog().ok();
    expect(notifications.checkedError).toHaveBeenCalledWith(denied, `Could not ${verb} orders-db`);
    expect(notifyDone).not.toHaveBeenCalled();
  },
);

it("refuses to wake a running cluster before offering confirmation", () => {
  confirmWake(clusterNamed("orders-db"));
  expect(notifications.error).toHaveBeenCalledWith(expect.stringContaining("not hibernated"));
  expect(confirmWrite).not.toHaveBeenCalled();
  expect(patchCluster).not.toHaveBeenCalled();
});

it("confirms the replica batch, reports each Ready pod and leaves the primary out", async () => {
  const cluster = clusterNamed("orders-db");
  confirmRestartReplicas(cluster);
  expect(dialog().typed?.()).toBe("orders-db");
  expect(dialog().detail).toContain("primary orders-db-2 is left alone");
  vi.mocked(restartReplicas).mockImplementationOnce(async (_cluster, replicas, ready) => {
    for (const replica of replicas) ready(replica);
  });
  await dialog().ok();
  expect(restartReplicas).toHaveBeenCalledWith(
    cluster,
    ["orders-db-1", "orders-db-3"],
    expect.any(Function),
  );
  expect(notifications.ok.mock.calls).toEqual([
    ["orders-db-1 is back and Ready."],
    ["orders-db-3 is back and Ready."],
  ]);
  expect(notifyDone).toHaveBeenCalledWith("Restarted every replica of orders-db.");
});

it.each([
  ["orders-db-2", "Writes stop"],
  ["orders-db-1", "same volume"],
])("explains the restart impact for %s and sends the exact instance", async (name, impact) => {
  const cluster = clusterNamed("orders-db");
  confirmRestartInstance(cluster, name);
  expect(dialog().typed?.()).toBe(name);
  expect(dialog().detail).toContain(impact);
  expect(restartInstance).not.toHaveBeenCalled();
  await dialog().ok();
  expect(restartInstance).toHaveBeenCalledWith(cluster, name);
  expect(notifyDone).toHaveBeenCalledWith(`Restart of ${name} requested.`);
});

it.each([true, false])("confirms PgBouncer pause=%s and offers an inverse patch", async (pause) => {
  const pooler = poolerNamed("orders-rw");
  confirmPause(pooler, pause);
  expect(dialog().destructive).toBe(pause);
  expect(dialog().label).toBe(pause ? "Pause" : "Start");
  expect(patchPooler).not.toHaveBeenCalled();
  await dialog().ok();
  expect(patchPooler).toHaveBeenCalledWith(pooler, { spec: { pgbouncer: { paused: pause } } });
  const undo = vi.mocked(notifyDone).mock.calls[0]?.[1];
  if (!undo) throw new Error("Expected a reverse action");
  await undo.run();
  expect(patchPooler).toHaveBeenLastCalledWith(pooler, { spec: { pgbouncer: { paused: !pause } } });
});

it.each([true, false])(
  "confirms schedule suspend=%s and offers an inverse patch",
  async (suspend) => {
    const schedule = scheduleNamed("orders-weekly");
    confirmSuspend(schedule, suspend);
    expect(dialog().destructive).toBe(suspend);
    expect(dialog().label).toBe(suspend ? "Suspend" : "Start");
    expect(patchSchedule).not.toHaveBeenCalled();
    await dialog().ok();
    expect(patchSchedule).toHaveBeenCalledWith(schedule, { spec: { suspend } });
    const undo = vi.mocked(notifyDone).mock.calls[0]?.[1];
    if (!undo) throw new Error("Expected a reverse action");
    await undo.run();
    expect(patchSchedule).toHaveBeenLastCalledWith(schedule, { spec: { suspend: !suspend } });
  },
);

it("asks for the pooler name before deletion and reports a rejected delete", async () => {
  const pooler = poolerNamed("orders-rw");
  confirmDeletePooler(pooler);
  expect(dialog().typed?.()).toBe("orders-rw");
  expect(dialog().detail).toContain("Connections through it drop");
  expect(deletePooler).not.toHaveBeenCalled();
  const denied = new Error("Forbidden");
  vi.mocked(deletePooler).mockRejectedValueOnce(denied);
  await dialog().ok();
  expect(deletePooler).toHaveBeenCalledWith(pooler);
  expect(notifications.checkedError).toHaveBeenCalledWith(denied, "Could not delete orders-rw");
  expect(notifyDone).not.toHaveBeenCalled();
});

it("refuses to destroy the primary before showing a confirmation", () => {
  confirmDestroyInstance(clusterNamed("orders-db"), "orders-db-2");
  expect(notifications.error).toHaveBeenCalledWith(expect.stringContaining("primary"));
  expect(confirmWrite).not.toHaveBeenCalled();
  expect(destroyInstance).not.toHaveBeenCalled();
});

it.each([true, false])(
  "reports the outcome of a confirmed replica destroy (success=%s)",
  async (success) => {
    const cluster = clusterNamed("orders-db");
    const replica = "orders-db-1";
    const denied = new Error("Forbidden");
    if (!success) vi.mocked(destroyInstance).mockRejectedValueOnce(denied);
    confirmDestroyInstance(cluster, replica);
    expect(dialog().typed?.()).toBe(replica);
    expect(dialog().detail).toContain("Its data is gone");
    expect(destroyInstance).not.toHaveBeenCalled();
    await dialog().ok();
    expect(destroyInstance).toHaveBeenCalledExactlyOnceWith(cluster, replica);
    if (success) {
      expect(notifyDone).toHaveBeenCalledWith(
        `Destroyed ${replica}. The operator will create a replacement.`,
      );
      expect(notifications.checkedError).not.toHaveBeenCalled();
    } else {
      expect(notifications.checkedError).toHaveBeenCalledWith(
        denied,
        `Could not destroy ${replica}`,
      );
      expect(notifyDone).not.toHaveBeenCalled();
    }
  },
);
