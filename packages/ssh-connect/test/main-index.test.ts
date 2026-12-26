import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { channels } from "../src/common/profiles";
import { createGateway } from "../src/main/gateway";
import SshConnectExtension from "../src/main/index";
import { startSsh } from "../src/main/remote";

const boundary = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const added = vi.fn();
  const removed = vi.fn();
  const disconnected = vi.fn();
  return { handlers, added, removed, disconnected, folder: "" };
});

vi.mock("@freelensapp/extensions", () => ({
  Common: {
    logger: { error: vi.fn() },
    Catalog: {
      CatalogCategory: class {},
      CatalogEntity: class {
        metadata: unknown;
        spec: unknown;
        status: unknown;
        constructor(data: Record<string, unknown>) {
          Object.assign(this, data);
        }
      },
      categoryVersion: (name: string, entityClass: unknown) => ({ name, entityClass }),
      KubernetesCluster: class {
        disconnect = async () => boundary.disconnected();
        constructor(public data: unknown) {}
      },
    },
  },
  Main: {
    Catalog: { catalogCategories: { add: () => () => undefined } },
    LensExtension: class {
      name = "ssh-connect-test";
      getExtensionFileFolder = async () => boundary.folder;
      addCatalogSource = boundary.added;
      removeCatalogSource = boundary.removed;
    },
    // The extension subclasses the public IPC class.
    // biome-ignore lint/complexity/noStaticOnlyClass: the double must be subclassable.
    Ipc: class {
      static createInstance() {
        return {
          handle: (channel: string, handler: (...args: unknown[]) => unknown) => {
            boundary.handlers.set(channel, handler);
          },
        };
      }
    },
  },
}));
vi.mock("../src/main/remote", async (original) => ({
  ...(await original<typeof import("../src/main/remote")>()),
  startSsh: vi.fn(),
}));
vi.mock("../src/main/gateway", () => ({ createGateway: vi.fn() }));

class TestExtension extends SshConnectExtension {
  activateForTest() {
    this.onActivate();
  }
  deactivateForTest() {
    this.onDeactivate();
  }
}

/** The sources of clusters; the list of saved connections has its own. */
const clusterSources = () => boundary.added.mock.calls.filter(([id]) => id !== "connections");
const removedClusters = () =>
  boundary.removed.mock.calls.map(([id]) => id).filter((id) => id !== "connections");

const profile = { destination: "test-host", kubeconfig: "/configs/test" };
const context = "development";
let extension: TestExtension | undefined;

function childProcess() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  });
  vi.mocked(startSsh).mockReturnValueOnce(child as unknown as ReturnType<typeof startSsh>);
  return child;
}

function invoke(channel: string, ...args: unknown[]) {
  const handler = boundary.handlers.get(channel);
  if (!handler) throw new Error(`Missing handler: ${channel}`);
  return handler({ sender: "test" }, ...args);
}

afterEach(() => {
  extension?.deactivateForTest();
  extension = undefined;
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  boundary.handlers.clear();
});

it("registers IPC handlers, forwards requests, and removes the connected catalog source", async () => {
  vi.stubEnv("FREELENS_SSH_CONNECT_CATALOG_PROBE", "0");
  extension = new TestExtension({} as ConstructorParameters<typeof TestExtension>[0]);
  const before = process.listeners("exit");
  extension.activateForTest();
  expect([...boundary.handlers.keys()].sort()).toEqual(Object.values(channels).sort());
  expect(process.listeners("exit")).toHaveLength(before.length + 1);

  const list = childProcess();
  const contexts = invoke(channels.contexts, profile);
  list.stdout.write('["development","staging"]');
  list.emit("close", 0);
  await expect(contexts).resolves.toEqual(["development", "staging"]);

  const child = childProcess();
  vi.mocked(createGateway).mockResolvedValue({ path: "/test/config", context });
  const result = invoke(channels.connect, profile, context);
  expect(invoke(channels.status, profile, context)).toEqual({ phase: "connecting" });
  child.stdout.write("ready\n");
  await expect(result).resolves.toEqual({ phase: "connected", message: undefined });
  const call = clusterSources()[0];
  if (!call) throw new Error("Expected a catalog source");
  const [sourceId, entities] = call;
  expect(sourceId).toEqual(expect.any(String));
  expect(entities).toHaveLength(1);
  expect(entities[0].data).toEqual({
    metadata: {
      uid: `ssh-connect-${sourceId}`,
      name: "development · test-host",
      source: "ssh-connect-test",
      labels: {},
    },
    spec: { kubeconfigPath: "/test/config", kubeconfigContext: context },
    status: { phase: "disconnected" },
  });
  expect(invoke(channels.status, profile, context)).toEqual({
    phase: "connected",
    message: undefined,
  });
  invoke(channels.disconnect, profile, context);
  expect(boundary.removed).toHaveBeenCalledWith(sourceId);
  expect(invoke(channels.status, profile, context)).toEqual({ phase: "disconnected" });
  child.emit("close", 0);
  extension.deactivateForTest();
  expect(process.listeners("exit")).toEqual(before);
});

it("cleans up the probe and active connections on deactivation", async () => {
  vi.stubEnv("FREELENS_SSH_CONNECT_CATALOG_PROBE", "1");
  extension = new TestExtension({} as ConstructorParameters<typeof TestExtension>[0]);
  const before = process.listeners("exit");
  extension.activateForTest();
  expect(process.listeners("exit")).toHaveLength(before.length + 2);
  const probe = clusterSources()[0];
  if (!probe) throw new Error("Expected the probe source");
  expect(probe[0]).toBe("catalog-probe");
  const probePath = probe[1][0].data.spec.kubeconfigPath as string;
  expect(existsSync(probePath)).toBe(true);

  const child = childProcess();
  vi.mocked(createGateway).mockResolvedValue({ path: "/test/config", context });
  const connected = invoke(channels.connect, profile, context);
  child.stdout.write("ready\n");
  await connected;
  const sourceId = clusterSources()[1]?.[0];
  extension.deactivateForTest();
  expect(child.stdin.writableEnded).toBe(true);
  expect(removedClusters()).toEqual([sourceId, "catalog-probe"]);
  expect(existsSync(probePath)).toBe(false);
  expect(process.listeners("exit")).toEqual(before);
  child.emit("close", 0);
  extension.deactivateForTest();
  expect(removedClusters()).toHaveLength(2);
});

it("disposes active connections when its exit listener runs", async () => {
  vi.stubEnv("FREELENS_SSH_CONNECT_CATALOG_PROBE", "0");
  extension = new TestExtension({} as ConstructorParameters<typeof TestExtension>[0]);
  const before = process.rawListeners("exit");
  extension.activateForTest();
  const listener = process.rawListeners("exit").find((item) => !before.includes(item));
  expect(listener).toBeDefined();
  const child = childProcess();
  vi.mocked(createGateway).mockResolvedValue({ path: "/test/config", context });
  const connected = invoke(channels.connect, profile, context);
  child.stdout.write("ready\n");
  await connected;
  const sourceId = clusterSources()[0]?.[0];
  listener?.call(process, 0);
  expect(child.stdin.writableEnded).toBe(true);
  expect(boundary.removed).toHaveBeenCalledWith(sourceId);
  child.emit("close", 0);
});

it("keeps the saved connections for the next activation", async () => {
  boundary.folder = mkdtempSync(join(tmpdir(), "ssh-connect-main-"));
  const activate = () => {
    extension = new TestExtension({} as ConstructorParameters<typeof TestExtension>[0]);
    extension.activateForTest();
  };
  try {
    activate();
    await expect(invoke(channels.load)).resolves.toEqual([]);
    await invoke(channels.save, [{ ...profile, context, name: "Testing" }]);
    extension?.deactivateForTest();
    boundary.handlers.clear();
    activate();
    await expect(invoke(channels.load)).resolves.toEqual([
      { ...profile, context, name: "Testing" },
    ]);
  } finally {
    rmSync(boundary.folder, { recursive: true, force: true });
  }
});

it("lists the saved connections in the catalog with their state", async () => {
  boundary.folder = mkdtempSync(join(tmpdir(), "ssh-connect-main-"));
  try {
    extension = new TestExtension({} as ConstructorParameters<typeof TestExtension>[0]);
    extension.activateForTest();
    const items = boundary.added.mock.calls.find(([id]) => id === "connections")?.[1];
    const shown = () =>
      items.map((item: { metadata: { name: string }; status: { phase: string } }) => [
        item.metadata.name,
        item.status.phase,
      ]);
    await invoke(channels.save, [{ ...profile, context, name: "Testing" }]);
    expect(shown()).toEqual([["Testing", "disconnected"]]);
    expect(items[0].metadata.labels).toEqual({ server: profile.destination });

    const child = childProcess();
    vi.mocked(createGateway).mockResolvedValue({ path: "/test/config", context });
    const connected = invoke(channels.connect, profile, context, "Testing");
    expect(shown()).toEqual([["Testing", "connecting"]]);
    child.stdout.write("ready\n");
    await connected;
    expect(shown()).toEqual([["Testing", "connected"]]);
    expect(clusterSources()[0]?.[1][0].data.metadata.uid).toBe(items[0].spec.clusterId);

    child.emit("close", 255);
    await vi.waitFor(() => expect(shown()).toEqual([["Testing", "failed"]]));
    invoke(channels.disconnect, profile, context);
    expect(shown()).toEqual([["Testing", "disconnected"]]);
    await invoke(channels.save, []);
    expect(shown()).toEqual([]);
  } finally {
    rmSync(boundary.folder, { recursive: true, force: true });
  }
});
