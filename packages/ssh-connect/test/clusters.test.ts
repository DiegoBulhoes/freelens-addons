import { existsSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OFFLINE_CONTEXT, type SavedProfile } from "../src/common/profiles";
import { Clusters } from "../src/main/clusters";
import { sessionId } from "../src/main/connections";

const entry: SavedProfile = {
  destination: "test-host",
  kubeconfig: "/configs/test",
  context: "development",
  name: "Testing",
};
const id = sessionId(entry, entry.context);
const session = { id, name: "Testing", path: "/session/config", context: "ssh-connect" };

let listed: Map<string, { name: string; path: string; context: string; uid: string }>;
let disconnected: string[];
let clusters: Clusters;

beforeEach(() => {
  listed = new Map();
  disconnected = [];
  clusters = new Clusters("test", (sourceId, { metadata, spec }) => {
    expect(listed.has(sourceId)).toBe(false);
    listed.set(sourceId, {
      uid: metadata.uid,
      name: metadata.name,
      path: spec.kubeconfigPath,
      context: spec.kubeconfigContext,
    });
    return {
      remove: () => listed.delete(sourceId),
      disconnect: () => disconnected.push(metadata.uid),
    };
  });
});
afterEach(() => clusters.dispose());

const shown = () => [...listed.values()].map(({ name, context }) => [name, context]);

it("lists a saved connection without a session, with a kubeconfig that reaches nothing", () => {
  clusters.show([entry]);
  clusters.show([entry]);
  expect(shown()).toEqual([["Testing", OFFLINE_CONTEXT]]);
  const path = [...listed.values()][0]?.path ?? "";
  expect(readFileSync(path, "utf8")).toContain("https://127.0.0.1:1");
  expect(readFileSync(path, "utf8")).not.toContain("development");
  clusters.dispose();
  expect(listed.size).toBe(0);
  expect(existsSync(path)).toBe(false);
});

it("keeps one cluster with the same id when its session opens and is lost", () => {
  clusters.show([entry]);
  const uid = [...listed.values()][0]?.uid;
  const close = clusters.open(session);
  clusters.show([entry]);
  expect(shown()).toEqual([["Testing", "ssh-connect"]]);
  expect(disconnected).toEqual([]);

  close();
  clusters.show([entry]);
  expect(shown()).toEqual([["Testing", OFFLINE_CONTEXT]]);
  expect([...listed.values()][0]?.uid).toBe(uid);
  expect(disconnected).toEqual([uid]);
  clusters.show([entry]);
  expect(disconnected).toEqual([uid]);
});

it("does not end an open cluster when its connection is renamed", () => {
  clusters.open(session)();
  clusters.open({ ...session, name: "Renamed" });
  clusters.show([{ ...entry, name: "Renamed" }]);
  expect(shown()).toEqual([["Renamed", "ssh-connect"]]);
  expect(disconnected).toEqual([]);
});

it("follows the saved connections: a new name, and none once removed", () => {
  clusters.show([entry]);
  clusters.show([{ ...entry, name: "Renamed" }]);
  expect(shown()).toEqual([["Renamed", OFFLINE_CONTEXT]]);
  clusters.show([]);
  expect(shown()).toEqual([]);
});
