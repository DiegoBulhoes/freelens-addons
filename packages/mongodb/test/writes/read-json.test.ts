import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { READ_TIMEOUT_MS } from "../../src/renderer/api/shared/read-timeout";
import { listSecretNames, listWarningEvents } from "../../src/renderer/api/writes/actions";
import secretNames from "../fixtures/secret-names.json";

let stalledSignal: AbortSignal | null | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  stalledSignal = undefined;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (url.includes("/stalled/")) {
      stalledSignal = init.signal;

      return new Response(
        new ReadableStream({
          start(controller) {
            init.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
          },
        }),
      );
    }

    return Response.json(secretNames);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("times out a stalled Secret list body and preserves the completed namespace", async () => {
  const listing = listSecretNames(["completed", "stalled"]);

  await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
  expect(stalledSignal?.aborted).toBe(true);
  const [completed, stalled] = await listing;

  expect(completed).toMatchObject({ status: "fulfilled", value: secretNames });
  expect(stalled).toMatchObject({
    status: "rejected",
    reason: expect.objectContaining({ message: expect.stringMatching(/stalled.*No answer/) }),
  });
});

it("times out a stalled Event list body with the namespace in the error", async () => {
  const outcome = expect(listWarningEvents("stalled")).rejects.toThrow(/stalled.*No answer/);

  await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS);
  await outcome;
  expect(stalledSignal?.aborted).toBe(true);
});
