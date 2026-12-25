import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Application } from "../../src/renderer/api/applications/application";
import { ImageUpdater } from "../../src/renderer/api/image-updater/image-updater";
import { CONTROLLER_SELECTOR } from "../../src/renderer/api/image-updater/image-updater-controller";
import { recentUpdates } from "../../src/renderer/api/image-updater/image-updates";
import {
  findController,
  openControllerLogs,
} from "../../src/renderer/api/writes/image-updater-actions";
import { locateImages } from "../../src/renderer/api/writes/image-updater-patches";
import { confirmWrite, notifyDone } from "../../src/renderer/components/confirm";
import {
  confirmCheckNow,
  confirmDelete,
  confirmEditImage,
  confirmUndo,
} from "../../src/renderer/image-updater/dialogs";
import { applications, imageUpdater } from "../support/fixtures";
import { applyPatch } from "../support/json-patch";

const host = vi.hoisted(() => ({
  notifications: { error: vi.fn(), checkedError: vi.fn() },
  deploymentApi: { list: vi.fn(), restart: vi.fn() },
  podsApi: { list: vi.fn() },
}));

vi.mock("@freelensapp/extensions", async (original) => {
  const actual = await original<typeof import("../support/freelens-host")>();

  return {
    ...actual,
    Renderer: {
      ...actual.Renderer,
      Component: { Notifications: host.notifications },
      K8sApi: {
        ...actual.Renderer.K8sApi,
        deploymentApi: host.deploymentApi,
        podsApi: host.podsApi,
      },
    },
  };
});
vi.mock("../../src/renderer/components/confirm", () => ({
  confirmWrite: vi.fn(),
  notifyDone: vi.fn(),
}));

const appPatch = vi.fn();
const ruleApi = { patch: vi.fn(), delete: vi.fn() };

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(Application, "getApi").mockReturnValue({ patch: appPatch } as never);
  vi.spyOn(ImageUpdater, "getApi").mockReturnValue(ruleApi as never);
});

afterEach(() => vi.restoreAllMocks());

function confirmation() {
  const request = vi.mocked(confirmWrite).mock.lastCall?.[0];

  if (!request) throw new Error("Expected a confirmation request");

  return request;
}

it("guards the saved rule and reverses the edit with a second guarded patch", async () => {
  const rule = imageUpdater("podinfo-patches");
  const [location] = locateImages(rule, "podinfo");
  if (!location) throw new Error("Expected a podinfo image in the fixture");

  confirmEditImage(rule, location);
  expect(confirmation().label).toBe("Save");
  expect(ruleApi.patch).not.toHaveBeenCalled();

  await confirmation().ok();
  const [descriptor, patch, format] = ruleApi.patch.mock.lastCall ?? [];
  expect(descriptor).toEqual({ name: "podinfo-patches", namespace: rule.getNs() });
  expect(format).toBe("json");
  expect(patch[0]).toMatchObject({
    op: "test",
    path: "/spec/applicationRefs/0/images/0/imageName",
    value: location.image.imageName,
  });

  const undo = vi.mocked(notifyDone).mock.lastCall?.[1];
  if (!undo) throw new Error("Expected an Undo action for the saved rule");
  await undo.run();
  const before = rule.toPlainObject();
  expect(applyPatch(applyPatch(before, patch), ruleApi.patch.mock.lastCall?.[1])).toEqual(before);
});

it("reports a denied edit without offering an undo", async () => {
  const rule = imageUpdater("podinfo-patches");
  const [location] = locateImages(rule, "podinfo");
  if (!location) throw new Error("Expected a podinfo image in the fixture");
  ruleApi.patch.mockRejectedValueOnce(new Error("Forbidden"));

  confirmEditImage(rule, location);
  await confirmation().ok();

  expect(host.notifications.error).toHaveBeenCalledWith(
    expect.stringContaining("Could not save podinfo"),
  );
  expect(notifyDone).not.toHaveBeenCalled();
});

it("refuses undo for an update with no previous tag", () => {
  const rule = imageUpdater("podinfo-patches");
  const [update] = recentUpdates([rule]);
  if (!update) throw new Error("Expected a recent update in the fixture");

  confirmUndo(rule, { ...update, from: undefined }, applications());

  expect(host.notifications.error).toHaveBeenCalledWith(
    expect.stringContaining("which tag it replaced"),
  );
  expect(confirmWrite).not.toHaveBeenCalled();
  expect(appPatch).not.toHaveBeenCalled();
  expect(ruleApi.patch).not.toHaveBeenCalled();
});

it("updates the Application before pinning the rule and restores them in the same order", async () => {
  const rule = imageUpdater("podinfo-patches");
  const [update] = recentUpdates([rule]);
  if (!update) throw new Error("Expected a recent update in the fixture");
  const apps = applications();
  const target = apps.find((app) => app.getName() === "image-updates");
  if (!target) throw new Error("Expected the image-updates Application in the fixture");

  confirmUndo(rule, update, apps);
  expect(confirmation().destructive).toBe(true);
  expect(appPatch).not.toHaveBeenCalled();

  await confirmation().ok();

  expect(appPatch).toHaveBeenCalledWith(
    { name: target.getName(), namespace: target.getNs() },
    expect.arrayContaining([
      expect.objectContaining({ op: "replace", value: expect.stringContaining(":6.13.0") }),
    ]),
    "json",
  );
  expect(ruleApi.patch).toHaveBeenCalledWith(
    { name: rule.getName(), namespace: rule.getNs() },
    expect.arrayContaining([
      expect.objectContaining({ value: expect.objectContaining({ allowTags: "^6\\.13\\.0$" }) }),
    ]),
    "json",
  );
  expect(appPatch.mock.invocationCallOrder[0]).toBeLessThan(
    ruleApi.patch.mock.invocationCallOrder[0] ?? 0,
  );

  const undo = vi.mocked(notifyDone).mock.lastCall?.[1];
  if (!undo) throw new Error("Expected an Undo action for the pinned update");

  await undo.run();

  expect(appPatch).toHaveBeenCalledTimes(2);
  expect(ruleApi.patch).toHaveBeenCalledTimes(2);
  expect(appPatch.mock.invocationCallOrder[1]).toBeLessThan(
    ruleApi.patch.mock.invocationCallOrder[1] ?? 0,
  );
  const before = target.toPlainObject();
  expect(
    applyPatch(applyPatch(before, appPatch.mock.calls[0]?.[1]), appPatch.mock.calls[1]?.[1]),
  ).toEqual(before);
});

it("rechecks whether the Application still uses the updated tag at confirmation", async () => {
  const rule = imageUpdater("podinfo-patches");
  const [update] = recentUpdates([rule]);
  if (!update) throw new Error("Expected a recent update in the fixture");
  const apps = applications();
  const target = apps.find((app) => app.getName() === "image-updates");
  if (!target?.spec.source?.kustomize) throw new Error("Expected the fixture's Kustomize source");

  confirmUndo(rule, update, apps);
  const request = confirmation();
  target.spec.source.kustomize.images = ["ghcr.io/stefanprodan/podinfo:7.0.0"];
  await request.ok();

  expect(host.notifications.error).toHaveBeenCalledWith(
    expect.stringContaining("Nothing undone. No Application still carries 6.14.1"),
  );
  expect(appPatch).not.toHaveBeenCalled();
  expect(ruleApi.patch).not.toHaveBeenCalled();
  expect(notifyDone).not.toHaveBeenCalled();
});

it("leaves the rule alone when restoring the Application fails", async () => {
  const rule = imageUpdater("podinfo-patches");
  const [update] = recentUpdates([rule]);
  if (!update) throw new Error("Expected a recent update in the fixture");
  const denied = new Error("Application changed");
  appPatch.mockRejectedValueOnce(denied);

  confirmUndo(rule, update, applications());
  await confirmation().ok();

  expect(ruleApi.patch).not.toHaveBeenCalled();
  expect(notifyDone).not.toHaveBeenCalled();
  expect(host.notifications.checkedError).toHaveBeenCalledWith(denied, "Could not undo podinfo");
});

it("requires the rule name and closes the drawer only after a successful deletion", async () => {
  const rule = imageUpdater("retired");
  const onDeleted = vi.fn();
  const denied = new Error("Forbidden");
  ruleApi.delete.mockRejectedValueOnce(denied);

  confirmDelete(rule, onDeleted);
  expect(confirmation().typed?.()).toBe("retired");
  expect(ruleApi.delete).not.toHaveBeenCalled();
  await confirmation().ok();
  expect(host.notifications.checkedError).toHaveBeenCalledWith(denied, "Could not delete retired");
  expect(onDeleted).not.toHaveBeenCalled();

  confirmDelete(rule, onDeleted);
  await confirmation().ok();
  expect(ruleApi.delete).toHaveBeenLastCalledWith({ name: "retired", namespace: rule.getNs() });
  expect(onDeleted).toHaveBeenCalledOnce();
  expect(notifyDone).toHaveBeenCalledWith("Deleted the rule retired.");
});

it("does not ask for confirmation when restarting is refused", () => {
  confirmCheckNow("The controller cannot be listed.");

  expect(confirmWrite).not.toHaveBeenCalled();
  expect(host.deploymentApi.list).not.toHaveBeenCalled();
  expect(host.notifications.error).toHaveBeenCalledWith(
    "Not restarted. The controller cannot be listed.",
  );
});

it("uses the labeled Deployment in its own namespace after confirmation", async () => {
  host.deploymentApi.list.mockResolvedValue([
    { getName: () => "custom-updater", getNs: () => "tools" },
  ]);

  confirmCheckNow(undefined);
  expect(confirmation().label).toBe("Restart");
  expect(host.deploymentApi.list).not.toHaveBeenCalled();
  await confirmation().ok();

  expect(host.deploymentApi.list).toHaveBeenCalledWith(
    { reqInit: { signal: expect.any(AbortSignal) } },
    { labelSelector: CONTROLLER_SELECTOR },
  );
  expect(host.deploymentApi.restart).toHaveBeenCalledWith({
    name: "custom-updater",
    namespace: "tools",
  });
  expect(notifyDone).toHaveBeenCalledWith(
    "Restarted tools/custom-updater. It checks every rule as it starts.",
  );
  expect(ruleApi.patch).not.toHaveBeenCalled();
  expect(appPatch).not.toHaveBeenCalled();
});

it("reports a missing Deployment and a listing error without restarting anything", async () => {
  const denied = new Error("Forbidden");
  host.deploymentApi.list.mockResolvedValueOnce(undefined).mockRejectedValueOnce(denied);

  confirmCheckNow(undefined);
  await confirmation().ok();
  expect(host.notifications.error).toHaveBeenCalledWith(
    expect.stringContaining("Could not find the controller"),
  );

  confirmCheckNow(undefined);
  await confirmation().ok();
  expect(host.notifications.checkedError).toHaveBeenCalledWith(
    denied,
    "Could not restart the controller",
  );
  expect(host.deploymentApi.restart).not.toHaveBeenCalled();
  expect(notifyDone).not.toHaveBeenCalled();
});

it("falls back to the manifest's Deployment reference if discovery fails", async () => {
  host.deploymentApi.list.mockRejectedValueOnce(new Error("Forbidden"));

  await expect(findController("argocd")).resolves.toEqual({
    name: "argocd-image-updater-controller",
    namespace: "argocd",
  });
});

it("distinguishes a denied controller pod lookup from an empty result on retry", async () => {
  host.podsApi.list.mockRejectedValueOnce(new Error("Forbidden")).mockResolvedValueOnce(null);

  await expect(openControllerLogs()).rejects.toThrow("Forbidden");
  await expect(openControllerLogs()).resolves.toBe("no-pods");
  expect(host.podsApi.list).toHaveBeenCalledTimes(2);
  expect(host.podsApi.list).toHaveBeenLastCalledWith(
    { reqInit: { signal: expect.any(AbortSignal) } },
    { labelSelector: CONTROLLER_SELECTOR },
  );
});
