import { expect, it } from "vitest";
import { colourNames, colourOf, freeColour, readColour } from "../src/common/colours";

it("uses the chosen colour, or always the same one for a name", () => {
  expect(colourOf({ prod: "red" }, "Prod")).toBe("red");
  expect(colourOf({}, "Prod")).toBe(colourOf({}, "PROD"));
  const automatic = ["Prod", "Staging", "Dev", "Lab", "Client"].map((name) => colourOf({}, name));
  expect(automatic.every((each) => colourNames.includes(each))).toBe(true);
  expect(new Set(automatic).size).toBeGreaterThan(1);
});

it("starts a new group in a colour no other has, while there is one", () => {
  expect(freeColour({ a: "blue", b: "teal" }, ["A", "B"])).toBe("green");
  const all = Object.fromEntries(colourNames.map((each) => [each, each]));
  expect(freeColour(all, colourNames)).toBe("blue");
});

it("takes no colour, and refuses one out of the list", () => {
  expect(readColour(undefined)).toBeUndefined();
  expect(readColour("pink")).toBe("pink");
  expect(() => readColour("toString")).toThrow("not one of the list");
});
