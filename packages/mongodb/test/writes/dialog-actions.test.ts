import { isValidElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { membersOf } from "../../src/renderer/api/clusters/members";
import { agentsOf } from "../../src/renderer/api/clusters/rows";
import {
  deleteReplicaSet,
  execIn,
  openTerminal,
  patchReplicaSet,
  restartMember,
  switchPrimary,
} from "../../src/renderer/api/writes/actions";
import { confirmWrite, notifyDone } from "../../src/renderer/components/confirm";
import {
  confirmDelete,
  confirmRestartMember,
  confirmScale,
  confirmSwitch,
} from "../../src/renderer/replica-sets/dialogs";
import { openMongosh } from "../../src/renderer/replica-sets/members-section";
import { agents, named, pods, pvcs, replicaSets } from "../support/fixtures";

const notifications = vi.hoisted(() => ({ error: vi.fn(), checkedError: vi.fn() }));
vi.mock("@freelensapp/extensions", async (original) => {
  const host = await original<typeof import("../support/freelens-host")>();
  return { ...host, Renderer: { ...host.Renderer, Component: { Notifications: notifications } } };
});
vi.mock("../../src/renderer/api/writes/actions", () => ({
  deleteReplicaSet: vi.fn(),
  execIn: vi.fn(),
  openTerminal: vi.fn(),
  patchReplicaSet: vi.fn(),
  restartMember: vi.fn(),
  switchPrimary: vi.fn(),
}));
vi.mock("../../src/renderer/components/confirm", () => ({
  confirmWrite: vi.fn(),
  notifyDone: vi.fn(),
}));
beforeEach(() => vi.resetAllMocks());

function catalog() {
  const source = named(replicaSets(), "catalog-rs");
  const rs = {
    ...source,
    spec: { ...source.spec },
    getName: () => source.getName(),
    getNs: () => source.getNs(),
  };
  return { rs, members: membersOf(rs, pods(), pvcs(), agentsOf(rs, agents())) };
}
function dialog() {
  const call = vi.mocked(confirmWrite).mock.calls.at(-1);
  if (!call) throw new Error("Expected a confirmation dialog");
  return call[0];
}

it("undo restores the data-member count from before scaling, even after a watch updates the object", async () => {
  const { rs } = catalog();
  const previous = rs.spec.members;
  confirmScale(rs);
  const form = dialog().form;
  if (!isValidElement<{ onType(text: string): void }>(form))
    throw new Error("Expected a scale form");
  form.props.onType(String(previous + 1));
  expect(patchReplicaSet).not.toHaveBeenCalled();
  await dialog().ok();
  expect(patchReplicaSet).toHaveBeenCalledWith(
    rs,
    expect.objectContaining({ spec: expect.objectContaining({ members: previous + 1 }) }),
  );
  rs.spec.members = previous + 1;
  const undo = vi.mocked(notifyDone).mock.calls[0]?.[1];
  if (!undo) throw new Error("Expected the option to undo scaling");
  await undo.run();
  expect(patchReplicaSet).toHaveBeenLastCalledWith(
    rs,
    expect.objectContaining({ spec: expect.objectContaining({ members: previous }) }),
  );
});

it("rejects a nonexistent switchover member and confirms a ready secondary by name", async () => {
  const { rs, members } = catalog();
  confirmSwitch(rs, members, "missing");
  expect(confirmWrite).not.toHaveBeenCalled();
  expect(notifications.error).toHaveBeenCalled();
  confirmSwitch(rs, members, "catalog-rs-0");
  expect(dialog().typed?.()).toBe("catalog-rs");
  expect(switchPrimary).not.toHaveBeenCalled();
  await dialog().ok();
  expect(switchPrimary).toHaveBeenCalledWith(rs, "catalog-rs-0");
});

it("identifies a primary restart and reports a denied request", async () => {
  const { rs, members } = catalog();
  const primary = members.find((member) => member.role === "primary");
  if (!primary) throw new Error("Expected a fixture primary");
  confirmRestartMember(rs, members, primary.name);
  expect(dialog().typed?.()).toBe(primary.name);
  expect(dialog().detail).toContain("writes pause");
  const denied = new Error("Forbidden");
  vi.mocked(restartMember).mockRejectedValueOnce(denied);
  await dialog().ok();
  expect(notifications.checkedError).toHaveBeenCalledWith(
    denied,
    `Could not restart ${primary.name}`,
  );
  expect(notifyDone).not.toHaveBeenCalled();
});

it("requires the replica set name and keeps volumes when requesting deletion", async () => {
  const { rs } = catalog();
  confirmDelete(rs);
  expect(dialog().typed?.()).toBe("catalog-rs");
  expect(dialog().destructive).toBe(true);
  expect(dialog().detail).toContain("volumes are kept");
  expect(deleteReplicaSet).not.toHaveBeenCalled();
  await dialog().ok();
  expect(deleteReplicaSet).toHaveBeenCalledWith(rs);
  expect(notifyDone).toHaveBeenCalledWith("Deleted catalog-rs.");
});

it("reports that mongosh is unavailable when no member is ready", async () => {
  await openMongosh(catalog().rs, undefined, undefined);
  expect(notifications.error).toHaveBeenCalledWith("catalog-rs has no ready member to connect to.");
  expect(openTerminal).not.toHaveBeenCalled();
});

it.each([true, false])(
  "opens mongosh on the selected member and reports terminal errors (success=%s)",
  async (success) => {
    const { rs } = catalog();
    const member = "catalog-rs-0";
    const denied = new Error("Terminal unavailable");
    vi.mocked(execIn).mockResolvedValueOnce("");
    if (!success) vi.mocked(openTerminal).mockRejectedValueOnce(denied);
    await openMongosh(rs, member, undefined);
    expect(openTerminal).toHaveBeenCalledExactlyOnceWith(
      `mongosh ${member}`,
      expect.stringContaining(`kubectl exec -it -n ${rs.getNs()} ${member} -c mongod --`),
    );
    if (success) expect(notifications.checkedError).not.toHaveBeenCalled();
    else
      expect(notifications.checkedError).toHaveBeenCalledWith(
        denied,
        `Could not open a terminal on ${member}`,
      );
  },
);

it("asks before opening mongosh where it could get the database killed", async () => {
  const { rs } = catalog();
  vi.mocked(execIn).mockResolvedValueOnce('{"lowMemory":true}\n');
  await openMongosh(rs, "catalog-rs-0", undefined);
  expect(execIn).toHaveBeenCalledExactlyOnceWith(rs.getNs(), "catalog-rs-0", "mongod", [
    "sh",
    "-ec",
    expect.any(String),
  ]);
  expect(openTerminal).not.toHaveBeenCalled();
  expect(dialog().detail).toContain("kills the database");
  await dialog().ok();
  expect(openTerminal).toHaveBeenCalledOnce();
});

it("opens mongosh without asking when the free memory cannot be read", async () => {
  vi.mocked(execIn).mockRejectedValueOnce(new Error("Forbidden"));
  await openMongosh(catalog().rs, "catalog-rs-0", undefined);
  expect(confirmWrite).not.toHaveBeenCalled();
  expect(openTerminal).toHaveBeenCalledOnce();
});
