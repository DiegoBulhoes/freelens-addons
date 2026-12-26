import { expect, it } from "vitest";
import {
  colourNames,
  colourOf,
  completeColours,
  freeColour,
  readColour,
} from "../src/common/colours";

it("finds a group's colour whatever the case, also for a name every object has", () => {
  expect(colourOf({ prod: "red" }, "Prod")).toBe("red");
  expect(colourOf({}, "constructor")).toBe("blue");
  expect(completeColours({}, ["constructor"])).toEqual({ constructor: "blue" });
});

it("gives groups without a colour different ones, keeping those chosen", () => {
  const names = colourNames.map((_each, index) => `Group ${index}`);
  const colours = completeColours({ "group 3": "blue", gone: "red", "group 4": "?" }, names);
  expect(colours["group 3"]).toBe("blue");
  expect(new Set(Object.values(colours)).size).toBe(colourNames.length);
  expect(Object.keys(colours).sort()).toEqual(names.map((name) => name.toLowerCase()));
});

it("starts a new group in the colour the fewest have", () => {
  expect(freeColour({ a: "blue", b: "teal" })).toBe("green");
  const all = Object.fromEntries(colourNames.map((each) => [each, each]));
  expect(freeColour(all)).toBe("blue");
  expect(freeColour({ ...all, more: "blue" })).toBe("teal");
});

it("takes no colour, and refuses one out of the list", () => {
  expect(readColour(undefined)).toBeUndefined();
  expect(readColour("pink")).toBe("pink");
  expect(() => readColour("toString")).toThrow("not one of the list");
});
