import { observable, runInAction } from "mobx";
import { expect, it, vi } from "vitest";
import { OFFLINE_CONTEXT } from "../src/common/profiles";
import { openOfflineClusters } from "../src/renderer/offline-clusters";

const disconnected = vi.fn();
const cluster = (id: string, kubeconfigContext: string) => ({
  getId: () => id,
  disconnect: async () => disconnected(id),
  spec: { kubeconfigContext },
});

function setup(path = "/catalog") {
  const run = vi.fn();
  const entities = observable.map<string, unknown>({}, { deep: false });
  entities.set("ssh-connection-1", { onRun: run });
  let beforeRun: (event: unknown) => void = () => undefined;
  let onMenu: (entity: unknown, context: unknown) => void = () => undefined;
  const stopRun = vi.fn();
  const off = vi.fn();
  const navigate = vi.fn();
  const options = {
    registry: {
      entities,
      getById: (id: string) => entities.get(id),
      addOnBeforeRun: (hook: typeof beforeRun) => {
        beforeRun = hook;
        return stopRun;
      },
    },
    clusters: {
      on: (_event: string, handler: typeof onMenu) => {
        onMenu = handler;
      },
      off,
    },
    navigate,
    path: () => path,
  };
  const disposers = openOfflineClusters(
    options as unknown as Parameters<typeof openOfflineClusters>[0],
  );
  return {
    run,
    entities,
    navigate,
    stopRun,
    off,
    dispose: () => {
      for (const stop of disposers) stop();
    },
    click: (target: unknown) => {
      const preventDefault = vi.fn();
      beforeRun({ target, preventDefault });
      return preventDefault;
    },
    menu: (entity: unknown) => {
      const host = vi.fn();
      const menuItems = [{ title: "Connect", onClick: host }];
      onMenu(entity, { menuItems });
      menuItems[0]?.onClick();
      return host;
    },
  };
}

it("runs the connection when an offline cluster is opened, from a click or its menu", () => {
  const at = setup();
  const offline = cluster("ssh-connect-1", OFFLINE_CONTEXT);
  expect(at.click(offline)).toHaveBeenCalledOnce();
  expect(at.run).toHaveBeenCalledTimes(1);
  expect(at.menu(offline)).not.toHaveBeenCalled();
  expect(at.run).toHaveBeenCalledTimes(2);
  at.dispose();
});

it("leaves every other cluster to Freelens", () => {
  const at = setup();
  const other = cluster("other", "production");
  expect(at.click(other)).not.toHaveBeenCalled();
  expect(at.menu(other)).toHaveBeenCalledOnce();
  expect(at.run).not.toHaveBeenCalled();
  at.dispose();
});

it("leaves the page of a cluster whose connection is lost, and only that one", () => {
  const at = setup("/cluster/ssh-connect-1");
  const list = (id: string, context: string) =>
    runInAction(() => at.entities.set(id, cluster(id, context)));
  list("ssh-connect-1", "ssh-connect");
  list("ssh-connect-2", OFFLINE_CONTEXT);
  expect(at.navigate).not.toHaveBeenCalled();
  list("ssh-connect-1", OFFLINE_CONTEXT);
  expect(at.navigate).toHaveBeenCalledExactlyOnceWith("/catalog");
  expect(disconnected).toHaveBeenCalledExactlyOnceWith("ssh-connect-1");
  at.dispose();
  expect(at.stopRun).toHaveBeenCalledOnce();
  expect(at.off).toHaveBeenCalledOnce();
});
