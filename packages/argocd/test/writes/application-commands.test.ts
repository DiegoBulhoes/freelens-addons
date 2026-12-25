import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  getApplicationPods,
  openPodLogs,
  openWorkloadLogs,
} from "../../src/renderer/api/shared/workloads";
import {
  listApplications,
  refreshApplication,
  resumeAutoSync,
  rollbackApplication,
  terminateSync,
} from "../../src/renderer/api/writes/actions";
import { confirmWrite, notifyDone } from "../../src/renderer/components/confirm";
import {
  confirmAndRefresh,
  confirmAndRollback,
  confirmAndTerminate,
  copyAndReport,
  openLogsAndReport,
} from "../../src/renderer/menus/application-commands";
import { application, applications, pods } from "../support/fixtures";

const ui = vi.hoisted(() => ({
  version: vi.fn(),
  notifications: { checkedError: vi.fn(), error: vi.fn(), ok: vi.fn() },
}));
vi.mock("@freelensapp/extensions", async (original) => {
  const host = await original<typeof import("../support/freelens-host")>();
  return {
    ...host,
    Renderer: {
      ...host.Renderer,
      Component: { Notifications: ui.notifications },
      Util: { getAppVersion: ui.version },
    },
  };
});
vi.mock("../../src/renderer/api/shared/workloads", () => ({
  getApplicationPods: vi.fn(),
  openPodLogs: vi.fn(),
  openWorkloadLogs: vi.fn(),
}));
vi.mock("../../src/renderer/api/writes/actions", () => ({
  listApplications: vi.fn(),
  refreshApplication: vi.fn(),
  resumeAutoSync: vi.fn(),
  rollbackApplication: vi.fn(),
  terminateSync: vi.fn(),
}));
vi.mock("../../src/renderer/components/confirm", () => ({
  confirmWrite: vi.fn(),
  notifyDone: vi.fn(),
}));
beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.unstubAllGlobals());

function dialog() {
  const call = vi.mocked(confirmWrite).mock.calls.at(-1);
  if (!call) throw new Error("Expected a confirmation dialog");
  return call[0];
}

it.each(["normal", "hard"] as const)(
  "requests %s refresh only after confirmation",
  async (mode) => {
    const app = application("guestbook");
    confirmAndRefresh(app, mode);
    expect(dialog().destructive).toBe(false);
    expect(refreshApplication).not.toHaveBeenCalled();
    await dialog().ok();
    expect(refreshApplication).toHaveBeenCalledWith(app, mode);
    expect(notifyDone).toHaveBeenCalledWith(
      expect.stringContaining(mode === "hard" ? "Hard refresh requested" : "Refresh requested"),
    );
  },
);

it.each([true, false])(
  "offers to restore auto-sync only if rollback disabled it (%s)",
  async (turnedOff) => {
    const app = application("guestbook");
    vi.mocked(listApplications).mockResolvedValue(applications());
    vi.mocked(rollbackApplication).mockResolvedValue(turnedOff);
    await confirmAndRollback(app, 3, "test-revision");
    expect(dialog().destructive).toBe(true);
    expect(rollbackApplication).not.toHaveBeenCalled();
    await dialog().ok();
    expect(rollbackApplication).toHaveBeenCalledWith(app, 3);
    const undo = vi.mocked(notifyDone).mock.calls[0]?.[1];
    if (turnedOff) {
      expect(undo?.label).toBe("Resume auto-sync");
      await undo?.run();
      expect(resumeAutoSync).toHaveBeenCalledWith(app);
    } else {
      expect(undo).toBeUndefined();
      expect(resumeAutoSync).not.toHaveBeenCalled();
    }
  },
);

it("reports a denied termination without announcing success", async () => {
  const app = application("guestbook");
  const denied = new Error("Forbidden");
  vi.mocked(terminateSync).mockRejectedValue(denied);
  confirmAndTerminate(app);
  expect(dialog().label).toBe("Terminate");
  expect(dialog().destructive).toBe(true);
  await dialog().ok();
  expect(ui.notifications.checkedError).toHaveBeenCalledWith(
    denied,
    "Could not terminate the sync on guestbook",
  );
  expect(notifyDone).not.toHaveBeenCalled();
});

it("falls back to pod logs on Freelens 2.0 and identifies a pod with no readable containers", async () => {
  ui.version.mockReturnValue("2.0.0");
  const first = pods()[0];
  if (!first) throw new Error("Expected a fixture pod");
  vi.mocked(getApplicationPods).mockResolvedValue({
    pods: [first],
    listing: { requestedNamespaces: ["demo"], unreadableCount: 0 },
  });
  vi.mocked(openPodLogs).mockReturnValue("no-pods");
  await openLogsAndReport(application("guestbook"));
  expect(openPodLogs).toHaveBeenCalledWith(first);
  expect(openWorkloadLogs).not.toHaveBeenCalled();
  expect(ui.notifications.error).toHaveBeenCalledWith(expect.stringContaining(first.getName()));
});

it("confirms the chosen workload before opening its aggregated logs in 2.1", async () => {
  ui.version.mockReturnValue("2.1.0");
  await openLogsAndReport(application("podinfo"));
  expect(dialog().label).toBe("Open logs");
  expect(openWorkloadLogs).not.toHaveBeenCalled();
  await dialog().ok();
  expect(openWorkloadLogs).toHaveBeenCalledWith(expect.objectContaining({ namespace: "podinfo" }));
  expect(openPodLogs).not.toHaveBeenCalled();
});

it("confirms a successful copy and reports a clipboard rejection", async () => {
  const writeText = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("denied"));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await copyAndReport("Command", "kubectl version");
  expect(writeText).toHaveBeenCalledWith("kubectl version");
  expect(ui.notifications.ok).toHaveBeenCalledWith("Command copied.");
  await copyAndReport("Command", "kubectl version");
  expect(ui.notifications.checkedError).toHaveBeenCalledWith(
    expect.any(Error),
    "Could not copy the command",
  );
});
