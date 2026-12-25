import { afterEach, expect, it, vi } from "vitest";
import type * as History from "../../../cnpg/src/renderer/api/performance/prometheus-history";

type HistoryApi = Pick<
  typeof History,
  "createHistoryReader" | "historyMessage" | "resolveHistory" | "watchHistory"
>;
type HistoryView = History.HistoryView;

export function testHistoryResilience(api: HistoryApi) {
  const { createHistoryReader, historyMessage, resolveHistory, watchHistory } = api;
  afterEach(() => vi.useRealTimers());
  const idle: HistoryView = { status: "idle", samples: [] };
  const response = {
    data: {
      result: [
        { metric: { pod: "db", addon_metric: "rx" }, values: [[3990, "0"]] as [number, string][] },
      ],
    },
  };

  it("keeps an authorized zero sample through a failure and clears it on explicit denial", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(response)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ status: "error", error: "forbidden" })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce(response);
    const read = createHistoryReader(request);
    const load = (previous: HistoryView) =>
      read("db", ["db"], [], 4_000_000).result.then((result) => resolveHistory(previous, result));

    const ready = await load(idle);
    expect(ready).toMatchObject({ status: "ready", samples: [{ readings: [{ value: 0 }] }] });
    const stale = await load(ready);
    expect(stale).toEqual({ ...ready, status: "unavailable" });
    expect(historyMessage(stale)).toContain("Showing stale history. Last successful query:");
    const denied = await load(stale);
    expect(denied).toEqual({ status: "denied", samples: [] });
    expect(await load(denied)).toMatchObject({ status: "empty", samples: [] });
    expect(await load(denied)).toEqual(ready);
  });

  it.each([
    ["ready", "Prometheus history is available"],
    ["empty", "Prometheus returned no history"],
    ["denied", "Prometheus history access denied"],
    ["loading", "Checking Prometheus history"],
    ["pending", "Waiting for the previous Prometheus query"],
    ["idle", "Earlier history is unavailable"],
    ["timeout", "Prometheus history query timed out"],
    ["unavailable", "Prometheus history is unavailable"],
  ] as const)(
    "describes %s without claiming stale samples that do not exist",
    (status, message) => {
      expect(historyMessage({ status, samples: [] })).toContain(message);
      expect(historyMessage({ status, samples: [] })).not.toContain("Showing stale history");
    },
  );

  it("deduplicates through timeout and multiple cycles, ignores old successes and resumes", async () => {
    vi.useFakeTimers();
    const slow = Promise.withResolvers<typeof response>();
    const transport = vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValue(response);
    const read = createHistoryReader(transport);
    const update = vi.fn();
    const old = watchHistory(() => read("db", ["db"], [], 4_000_000, "a"), update);
    await vi.advanceTimersByTimeAsync(120_001);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(update.mock.calls).toEqual([[{ status: "timeout" }]]);
    expect(await read("db", ["new-pod"], [], 4_000_000, "a").result).toEqual({ status: "pending" });

    const next = vi.fn();
    old();
    const stop = watchHistory(() => read("db", ["db"], [], 4_000_000, "b"), next);
    await vi.advanceTimersByTimeAsync(0);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ status: "ready" }));
    slow.resolve(response);
    await vi.advanceTimersByTimeAsync(0);
    expect(update).toHaveBeenCalledTimes(1);
    stop();

    const resumed = watchHistory(() => read("db", ["db"], [], 4_000_000, "a"), update);
    await vi.advanceTimersByTimeAsync(0);
    expect(transport).toHaveBeenCalledTimes(3);
    expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ status: "ready" }));
    resumed();
  });

  it("does not apply a late denial after the watched resource is unmounted", async () => {
    vi.useFakeTimers();
    const slow = Promise.withResolvers<typeof response>();
    const read = createHistoryReader(() => slow.promise);
    const update = vi.fn();
    const old = watchHistory(() => read("db", ["db"], [], 4_000_000, "a"), update);
    await vi.advanceTimersByTimeAsync(10_001);
    const changed = vi.fn();
    const stop = watchHistory(() => read("db", ["new-pod"], [], 4_000_000, "a"), changed);
    await vi.advanceTimersByTimeAsync(0);
    expect(changed).toHaveBeenCalledWith({ status: "pending" });
    old();
    stop();
    slow.reject({ status: 401 });
    await vi.advanceTimersByTimeAsync(0);
    expect(update.mock.calls).toEqual([[{ status: "timeout" }]]);
  });

  it("applies a late denial while the current resource remains mounted", async () => {
    vi.useFakeTimers();
    const slow = Promise.withResolvers<typeof response>();
    const read = createHistoryReader(() => slow.promise);
    const update = vi.fn();
    const stop = watchHistory(() => read("db", ["db"], [], 4_000_000), update);
    await vi.advanceTimersByTimeAsync(10_001);
    slow.reject({ statusCode: 403 });
    await vi.advanceTimersByTimeAsync(0);
    expect(update.mock.calls).toEqual([[{ status: "timeout" }], [{ status: "denied" }]]);
    stop();
  });

  it("distinguishes a successful empty query from a denied history request", () => {
    expect(historyMessage({ status: "empty", samples: [] })).toContain("no history");
    expect(historyMessage({ status: "denied", samples: [] })).toContain("access denied");
  });
}
