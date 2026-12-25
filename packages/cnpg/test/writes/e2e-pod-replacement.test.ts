import { expect, it } from "vitest";

import { assertPodReplacement } from "../../../../build/e2e/writes";
import { pods, variantOf } from "../support/fixtures";

const name = "orders-db-1";
const pod = pods().find((each) => each.getName() === name);

if (!pod) throw new Error(`Missing fixture pod ${name}`);

const previousUid = pod.metadata.uid;
const replaced = variantOf(pod, (raw) => {
  raw.metadata.uid = "00000000-0000-0000-0000-000000000001";
});

it("rejects an absent replica or a replacement without a UID", () => {
  const missingUid = variantOf(replaced, (raw) => {
    delete raw.metadata.uid;
  });

  expect(() => assertPodReplacement([], name, previousUid)).toThrow(/no replacement pod/);
  expect(() => assertPodReplacement([missingUid], name, previousUid)).toThrow(/no replacement pod/);
});

it("rejects the same pod and a replacement that is not Ready", () => {
  const starting = variantOf(replaced, (raw) => {
    const ready = raw.status.conditions.find(
      (condition: { type: string }) => condition.type === "Ready",
    );
    ready.status = "False";
  });

  expect(() => assertPodReplacement([pod], name, previousUid)).toThrow(/previous UID/);
  expect(() => assertPodReplacement([starting], name, previousUid)).toThrow(/not Ready/);
});

it("accepts the expected replica with a new UID and Ready condition", () => {
  expect(() => assertPodReplacement([replaced], name, previousUid)).not.toThrow();
});
