import { expect, it } from "vitest";
import { issueWeight as mongoWeight } from "../../../mongodb/src/renderer/components/performance-options";
import { issueWeight as redisWeight } from "../../../redis/src/renderer/components/performance-options";
import { issueWeight as postgresWeight } from "../../src/renderer/components/performance-options";

const issues = [{ category: "storage" }, { category: "memory" }, { category: "storage" }];

it.each([
  ["Postgres", postgresWeight, 2],
  ["MongoDB", mongoWeight, 2],
  ["Redis", redisWeight, 1],
] as const)("%s counts the selected monitoring category", (_name, weight, expected) => {
  expect(weight(issues, "storage")).toBe(expected);
  expect(weight(issues, "memory")).toBe(1);
  expect(weight(issues, "archive")).toBe(0);
  expect(weight([], "storage")).toBe(0);
});
