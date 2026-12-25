import { afterEach, expect, it, vi } from "vitest";
import { Application } from "../../src/renderer/api/applications/application";
import {
  listApplications,
  refreshApplication,
  resumeAutoSync,
  rollbackApplication,
  syncApplication,
  terminateSync,
} from "../../src/renderer/api/writes/actions";
import { AUTO_SYNC_BEFORE_ROLLBACK } from "../../src/renderer/api/writes/patches";
import { application, variantOf } from "../support/fixtures";

const api = { get: vi.fn(), patch: vi.fn(), list: vi.fn() };
vi.spyOn(Application, "getApi").mockReturnValue(api as never);
afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

it("sends normal and hard refreshes and termination to the selected application", async () => {
  const app = application("guestbook");
  const descriptor = { name: app.getName(), namespace: app.getNs() };
  await refreshApplication(app);
  await refreshApplication(app, "hard");
  await terminateSync(app);
  expect(api.patch.mock.calls).toEqual([
    [
      descriptor,
      { metadata: { annotations: { "argocd.argoproj.io/refresh": "normal" } } },
      "merge",
    ],
    [descriptor, { metadata: { annotations: { "argocd.argoproj.io/refresh": "hard" } } }, "merge"],
    [descriptor, { status: { operationState: { phase: "Terminating" } } }, "merge"],
  ]);
});

it("reads the current version before syncing and sends it with the requested options", async () => {
  const app = application("guestbook");
  api.get.mockResolvedValueOnce(app);
  await syncApplication(app, { prune: true, force: true });
  expect(api.get).toHaveBeenCalledWith({ name: app.getName(), namespace: app.getNs() });
  expect(api.patch).toHaveBeenCalledWith(
    { name: app.getName(), namespace: app.getNs() },
    {
      metadata: { resourceVersion: app.getResourceVersion() },
      operation: {
        sync: { prune: true, syncStrategy: { hook: { force: true } } },
        initiatedBy: { username: "freelens" },
      },
    },
    "merge",
  );
});

it("rolls back the selected deploy and reports that auto-sync was disabled", async () => {
  const app = application("guestbook");
  api.get.mockResolvedValueOnce(app);
  expect(await rollbackApplication(app, 21)).toBe(true);
  expect(api.patch).toHaveBeenCalledWith(
    { name: app.getName(), namespace: app.getNs() },
    expect.objectContaining({
      metadata: expect.objectContaining({ resourceVersion: app.getResourceVersion() }),
      spec: { syncPolicy: { automated: null } },
      operation: expect.objectContaining({
        info: [{ name: "Reason", value: "Rollback to deploy #21" }],
      }),
    }),
    "merge",
  );
});

it("restores the saved auto-sync with the current version", async () => {
  const app = application("guestbook");
  const current = variantOf("guestbook", (data) => {
    data.metadata.annotations = { [AUTO_SYNC_BEFORE_ROLLBACK]: JSON.stringify({ selfHeal: true }) };
    (data.spec.syncPolicy as Record<string, unknown>).automated = null;
  });
  api.get.mockResolvedValueOnce(current);
  await resumeAutoSync(app);
  expect(api.patch).toHaveBeenCalledWith(
    { name: app.getName(), namespace: app.getNs() },
    {
      metadata: {
        annotations: { [AUTO_SYNC_BEFORE_ROLLBACK]: null },
        resourceVersion: current.getResourceVersion(),
      },
      spec: { syncPolicy: { automated: { selfHeal: true } } },
    },
    "merge",
  );
});

it("does not write when a fresh read rejects or the deploy cannot be found", async () => {
  const app = application("guestbook");
  const denied = new Error("read denied");
  api.get.mockRejectedValueOnce(denied).mockResolvedValueOnce(app);
  await expect(syncApplication(app, { prune: false })).rejects.toBe(denied);
  await expect(rollbackApplication(app, 999)).rejects.toThrow("Deploy #999");
  expect(api.patch).not.toHaveBeenCalled();
});

it("propagates a rejected write", async () => {
  const denied = new Error("patch denied");
  api.patch.mockRejectedValueOnce(denied);
  await expect(refreshApplication(application("guestbook"))).rejects.toBe(denied);
});

it("returns listed applications and falls back on errors or an empty response", async () => {
  const app = application("guestbook");
  api.list
    .mockResolvedValueOnce([app])
    .mockRejectedValueOnce(new Error("forbidden"))
    .mockResolvedValueOnce(undefined);
  expect(await listApplications()).toEqual([app]);
  expect(api.list.mock.calls[0]?.[0].reqInit.signal).toBeInstanceOf(AbortSignal);
  expect(await listApplications()).toEqual([]);
  expect(await listApplications()).toEqual([]);
});

it("aborts a list that takes too long", async () => {
  vi.useFakeTimers();
  api.list.mockReturnValueOnce(new Promise(() => {}));
  const result = listApplications();
  const signal = api.list.mock.calls[0]?.[0].reqInit.signal as AbortSignal;
  await vi.advanceTimersByTimeAsync(5000);
  expect(await result).toEqual([]);
  expect(signal.aborted).toBe(true);
});
