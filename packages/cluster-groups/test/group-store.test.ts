import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { groupStore } from "../src/main/group-store";

let folder: string;
let store: ReturnType<typeof groupStore>;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "cluster-groups-"));
  store = groupStore(async () => folder);
});

afterEach(() => rm(folder, { recursive: true, force: true }));

it("starts empty and reads back what an earlier start saved", async () => {
  await expect(store.load()).resolves.toHaveProperty("groups", {});
  await expect(store.set({ a: " Prod " })).resolves.toHaveProperty("groups", { a: "Prod" });
  await expect(groupStore(async () => folder).load()).resolves.toMatchObject({
    groups: { a: "Prod" },
  });
  expect(await readdir(folder)).toEqual(["groups.json"]);
  expect((await stat(join(folder, "groups.json"))).mode & 0o777).toBe(0o600);
});

it("keeps every one of several saves made at once", async () => {
  await Promise.all(["a", "b", "c"].map((uid) => store.set({ [uid]: "Prod" })));
  expect(JSON.parse(await readFile(join(folder, "groups.json"), "utf8")).groups).toEqual({
    a: "Prod",
    b: "Prod",
    c: "Prod",
  });
});

it("joins a group typed in another case, and lets its only cluster change the case", async () => {
  await store.set({ a: "Prod" });
  await expect(store.set({ b: "prod" })).resolves.toMatchObject({
    groups: { a: "Prod", b: "Prod" },
  });
  await store.set({ b: "" });
  await expect(store.set({ a: "PROD" })).resolves.toHaveProperty("groups", { a: "PROD" });
});

it("saves the colour chosen for a group and refuses one it does not know", async () => {
  await store.set({ a: "Prod" }, "red");
  await expect(store.load()).resolves.toEqual({ groups: { a: "Prod" }, colours: { prod: "red" } });
  await expect(store.set({ a: "Prod" }, "#fff")).rejects.toThrow("not one of the list");
});

it("refuses a cluster without an id and a name it cannot use", async () => {
  await expect(store.set({ "": "Prod" })).rejects.toThrow("no id");
  await expect(store.set({ a: 3 })).rejects.toThrow("must be text");
  await expect(store.load()).resolves.toHaveProperty("groups", {});
});

it("reports a file it cannot read or replace, and saves again once it can", async () => {
  await mkdir(join(folder, "groups.json", "child"), { recursive: true });
  await expect(store.load()).rejects.toThrow("could not be read");
  await rm(join(folder, "groups.json"), { recursive: true });
  await mkdir(join(folder, "groups.json.tmp"));
  await expect(store.set({ a: "Prod" })).rejects.toThrow("could not be saved");
  await rm(join(folder, "groups.json.tmp"), { recursive: true });
  await expect(store.set({ a: "Prod" })).resolves.toHaveProperty("groups", { a: "Prod" });
});
