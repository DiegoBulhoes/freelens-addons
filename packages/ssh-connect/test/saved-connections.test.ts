import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { savedConnections } from "../src/main/saved-connections";

const entry = { destination: "lab", kubeconfig: "/etc/kube/config", context: "development" };
let folder: string;
let store: ReturnType<typeof savedConnections>;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "ssh-connect-store-"));
  store = savedConnections(async () => folder);
});

afterEach(() => rm(folder, { recursive: true, force: true }));

it("starts empty and reads back what an earlier start saved, without authentication", async () => {
  await expect(store.load()).resolves.toEqual([]);
  await store.save([{ ...entry, name: "Lab", identityFile: "~/key", useAgent: true }]);
  await expect(savedConnections(async () => folder).load()).resolves.toEqual([
    { ...entry, name: "Lab" },
  ]);
  expect(await readdir(folder)).toEqual(["connections.json"]);
  expect((await stat(join(folder, "connections.json"))).mode & 0o777).toBe(0o600);
});

it("recovers from a damaged file", async () => {
  await writeFile(join(folder, "connections.json"), "{");
  await expect(store.load()).resolves.toEqual([]);
});

it("reports a file it cannot read or replace", async () => {
  await mkdir(join(folder, "connections.json", "child"), { recursive: true });
  await expect(store.load()).rejects.toThrow("could not be read");
  await expect(store.save([entry])).rejects.toThrow("could not be saved");
});
