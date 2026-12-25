import { existsSync, readFileSync, statSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CatalogProbe } from "../../src/main/catalog-probe";

type Register = Parameters<CatalogProbe["activate"]>[1];
type Cluster = Parameters<Register>[1];

const extension = "@freelens-addons/ssh-connect";
let probe: CatalogProbe;

beforeEach(() => {
  probe = new CatalogProbe();
  vi.stubEnv("FREELENS_SSH_CONNECT_CATALOG_PROBE", "1");
});

afterEach(() => {
  try {
    probe.deactivate();
  } finally {
    vi.unstubAllEnvs();
  }
});

it("does not publish a catalog source unless explicitly enabled", () => {
  vi.stubEnv("FREELENS_SSH_CONNECT_CATALOG_PROBE", undefined);
  const register = vi.fn();
  probe.activate(extension, register);
  expect(register).not.toHaveBeenCalled();
});

it("publishes one disconnected cluster with a private config and replaces it on reactivation", () => {
  const registrations: Cluster[] = [];
  const removals: string[] = [];
  const register: Register = (id, cluster) => {
    expect(id).toBe("catalog-probe");
    registrations.push(cluster);
    return () => {
      removals.push(id);
    };
  };

  probe.activate(extension, register);
  probe.activate(extension, register);
  expect(registrations).toHaveLength(1);

  const [first] = registrations;
  if (!first) throw new Error("Missing catalog registration");
  expect(first.metadata).toMatchObject({
    uid: "freelens-addons-ssh-connect-catalog-probe",
    name: "SSH Connect catalog probe",
    source: extension,
  });
  expect(first.status.phase).toBe("disconnected");
  const { kubeconfigPath, kubeconfigContext } = first.spec;
  const config = JSON.parse(readFileSync(kubeconfigPath, "utf8"));
  expect(statSync(kubeconfigPath).mode & 0o777).toBe(0o600);
  expect(config["current-context"]).toBe(kubeconfigContext);
  expect(config.contexts).toEqual([
    { name: kubeconfigContext, context: { cluster: kubeconfigContext, user: kubeconfigContext } },
  ]);
  expect(config.clusters).toEqual([
    { name: kubeconfigContext, cluster: { server: "https://127.0.0.1:1" } },
  ]);
  expect(config.users).toEqual([{ name: kubeconfigContext, user: {} }]);

  probe.deactivate();
  probe.deactivate();
  expect(removals).toEqual(["catalog-probe"]);
  expect(existsSync(kubeconfigPath)).toBe(false);

  probe.activate(extension, register);
  expect(registrations).toHaveLength(2);
  const [, second] = registrations;
  if (!second) throw new Error("Missing catalog registration after reactivation");
  expect(second.metadata.uid).toBe(first.metadata.uid);
  expect(second.spec.kubeconfigPath).not.toBe(kubeconfigPath);
  expect(existsSync(second.spec.kubeconfigPath)).toBe(true);

  probe.deactivate();
  expect(removals).toEqual(["catalog-probe", "catalog-probe"]);
  expect(existsSync(second.spec.kubeconfigPath)).toBe(false);
});

it("cleans up the config when catalog registration fails and allows a retry", () => {
  const rejected = new Error("Catalog rejected the source");
  let configPath = "";
  expect(() =>
    probe.activate(extension, (_id, cluster) => {
      configPath = cluster.spec.kubeconfigPath;
      expect(existsSync(configPath)).toBe(true);
      throw rejected;
    }),
  ).toThrow(rejected);
  expect(existsSync(configPath)).toBe(false);

  probe.activate(extension, (_id, cluster) => {
    configPath = cluster.spec.kubeconfigPath;
    return () => {
      throw new Error("Catalog removal failed");
    };
  });
  expect(existsSync(configPath)).toBe(true);
  expect(() => probe.deactivate()).toThrow("Catalog removal failed");
  expect(existsSync(configPath)).toBe(false);
});
