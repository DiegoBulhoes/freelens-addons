import { afterEach, expect, it, vi } from "vitest";
import { queryPods } from "../../src/renderer/api/instances/query-pods";
import {
  listRejectionEvents,
  readAlerting,
  readAllocatorJobs,
  readPrometheus,
} from "../../src/renderer/api/shared/actions";
import { events, pods, poolsBody, prometheuses, targetsBody } from "../support/fixtures";

afterEach(() => vi.unstubAllGlobals());

it("avoids proxy calls when a shard is missing", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const missing = ["No ready pod for shard 1", "No ready pod for shard 2"];

  await expect(readPrometheus("seed", [], missing, false)).resolves.toEqual({
    source: "seed",
    error: missing.join("; "),
  });
  await expect(readAlerting("seed", [], missing)).resolves.toEqual({
    source: "seed",
    error: missing.join("; "),
  });
  expect(fetch).not.toHaveBeenCalled();
});

it("reports a denied shard and reads targets again after access returns", async () => {
  const pod = prometheuses().flatMap(
    (instance) => queryPods(instance, "Prometheus", pods()).pods,
  )[0];
  if (!pod) throw new Error("Expected a ready Prometheus pod in the export");
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ message: "pods/proxy forbidden" }, { status: 403 }))
    .mockResolvedValueOnce(Response.json(poolsBody()))
    .mockResolvedValueOnce(Response.json(targetsBody()))
    .mockResolvedValueOnce(Response.json(poolsBody()));
  vi.stubGlobal("fetch", fetch);

  await expect(readPrometheus("seed", [pod], [], false)).resolves.toMatchObject({
    error: expect.stringContaining("pods/proxy forbidden"),
  });
  const recovered = await readPrometheus("seed", [pod], [], false);
  expect(recovered.error).toBeUndefined();
  expect(recovered.targets?.length).toBeGreaterThan(0);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    `/api-kube${pod.proxy}/api/v1/targets?state=active`,
    `/api-kube${pod.proxy}/api/v1/scrape_pools`,
    `/api-kube${pod.proxy}/api/v1/targets?state=active`,
    `/api-kube${pod.proxy}/api/v1/scrape_pools`,
  ]);
});

it.each([
  ["upstream unavailable\n", 502, "upstream unavailable"],
  ["null", 403, "403 Forbidden"],
  ["", 503, "503 Unavailable"],
])("preserves useful proxy errors for response %j", async (body, status, error) => {
  const statusText = status === 403 ? "Forbidden" : "Unavailable";
  vi.stubGlobal("fetch", async () => new Response(body, { status, statusText }));

  await expect(readAllocatorJobs("collector", "monitoring", "collector")).resolves.toEqual({
    source: "collector",
    error,
  });
});

it("retains rejection events from readable namespaces and clears a refusal on retry", async () => {
  const items = events();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ items }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ items }))
    .mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal("fetch", fetch);
  const namespaces = ["monitoring", "restricted"];

  const partial = await listRejectionEvents(namespaces);
  expect(partial.refused).toEqual(["restricted"]);
  expect(partial.rejections.size).toBeGreaterThan(0);
  expect(fetch).toHaveBeenCalledWith(
    expect.stringContaining("/namespaces/restricted/events?fieldSelector=reason%3D"),
    { signal: expect.any(AbortSignal) },
  );
  await expect(listRejectionEvents(namespaces)).resolves.toEqual({
    refused: [],
    rejections: partial.rejections,
  });
});
