import { expect, it } from "vitest";
import {
  groupChanges,
  groupItems,
  groupNames,
  MAX_NAME,
  matchingName,
  readChanges,
  readGroupName,
  readSaved,
  withChanges,
  withSaved,
} from "../src/common/groups";

it("trims a name and refuses one that is not text or is too long", () => {
  expect(readGroupName("  Client \n A ")).toBe("Client A");
  expect(readGroupName("Lab \ud83d")).toBe("Lab");
  expect(readGroupName("Lab 🚀")).toBe("Lab 🚀");
  expect(() => readGroupName(undefined)).toThrow("must be text");
  expect(readGroupName("a".repeat(MAX_NAME))).toHaveLength(MAX_NAME);
  expect(() => readGroupName("a".repeat(MAX_NAME + 1))).toThrow(`up to ${MAX_NAME}`);
});

it("reads what it can of a damaged file, and a first one with only the groups", () => {
  const none = { groups: {}, colours: {} };
  for (const text of ["{", "null", "[]", '"text"']) expect(readSaved(text)).toEqual(none);
  expect(readSaved('{"a":"Prod","b":3,"c":" "}')).toEqual({
    groups: { a: "Prod" },
    colours: { prod: "blue" },
  });
  expect(readSaved('{"groups":{"a":"Prod"},"colours":{"prod":"red","x":"?"}}')).toEqual({
    groups: { a: "Prod" },
    colours: { prod: "red" },
  });
});

it("keeps a colour with its group, whatever the case, until the group is gone", () => {
  const red = withSaved({ groups: { b: "Test" }, colours: { test: "blue" } }, { a: "Prod" }, "red");
  expect(red.colours).toEqual({ prod: "red", test: "blue" });
  expect(withSaved(red, { a: "PROD" }).colours).toEqual(red.colours);
  expect(withSaved(red, { a: "Live", b: "" }, "teal").colours).toEqual({ live: "teal" });
  expect(withSaved(red, { a: "" }, "teal").colours).toEqual({ test: "blue" });
});

it("moves clusters between groups and out of them, leaving the others", () => {
  const groups = { a: "Prod", b: "Test", c: "Prod" };
  expect(withChanges(groups, { a: "Test", c: "" })).toEqual({ a: "Test", b: "Test" });
  expect(groups).toEqual({ a: "Prod", b: "Test", c: "Prod" });
});

it("refuses changes that are not a group by cluster", () => {
  for (const value of [undefined, null, [], "a"])
    expect(() => readChanges(value)).toThrow("missing");
  expect(() => readChanges({ "": "Prod" })).toThrow("no id");
  expect(() => readChanges({ a: 3 })).toThrow("must be text");
  expect(readChanges({ a: " Prod ", b: "" })).toEqual({ a: "Prod", b: "" });
});

it("creates, renames and empties a group, keeping members the catalog does not list", () => {
  const groups = { a: "Prod", b: "Prod", away: "Prod", d: "Test" };
  const listed = ["a", "b", "c", "d"];
  expect(groupChanges(groups, undefined, "New", new Set(["c", "d"]), listed)).toEqual({
    c: "New",
    d: "New",
  });
  expect(groupChanges(groups, "Prod", "Live", new Set(["a", "c", "away"]), listed)).toEqual({
    a: "Live",
    b: "",
    c: "Live",
    away: "Live",
  });
  expect(groupChanges(groups, "Prod", "", new Set(), [])).toEqual({ a: "", b: "", away: "" });
});

it("lists each group once, in order, and finds one whatever the case", () => {
  const groups = { a: "Test", b: "Prod", c: "Test" };
  expect(groupNames(groups)).toEqual(["Prod", "Test"]);
  expect(matchingName(groups, "prod")).toBe("Prod");
  expect(matchingName(groups, "Lab")).toBe("Lab");
});

it("gives each group a catalog item that keeps its id as its clusters change", () => {
  const [item, ...others] = groupItems({
    groups: { a: "Client A" },
    colours: { "client a": "red" },
  });
  expect(others).toEqual([]);
  expect(item).toEqual({
    uid: "cluster-group-client%20a",
    name: "Client A",
    background: "#e05252",
  });
  expect(groupItems({ groups: { b: "client a" }, colours: {} })[0]?.uid).toBe(item?.uid);
});
