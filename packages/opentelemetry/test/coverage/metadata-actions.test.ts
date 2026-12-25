import { afterEach, expect, it, vi } from "vitest";
import { OPERATOR_SELECTOR } from "../../src/renderer/api/coverage/operator";
import { METADATA_ONLY } from "../../src/renderer/api/coverage/reference-names";
import {
  listConfigMapNames,
  listOperatorDeployments,
  listSecretNames,
} from "../../src/renderer/api/writes/actions";
import namespaces from "../fixtures/namespaces.json";

afterEach(() => vi.unstubAllGlobals());

it.each([
  ["secrets", listSecretNames],
  ["configmaps", listConfigMapNames],
] as const)(
  "keeps a readable %s namespace distinct from a denied one and retries on the next read",
  async (resource, list) => {
    const namespace = namespaces.items[0]?.metadata.name;
    if (!namespace) throw new Error("Expected a namespace in the export");
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ items: [] }))
      .mockResolvedValueOnce(new Response(null, { status: 403, statusText: "Forbidden" }))
      .mockResolvedValueOnce(Response.json({ items: [] }));
    vi.stubGlobal("fetch", fetch);

    const first = await list([namespace, "restricted"]);
    expect(first).toEqual(
      new Map<string, Set<string> | { error: string }>([
        [namespace, new Set()],
        ["restricted", { error: "403 Forbidden" }],
      ]),
    );
    expect(fetch).toHaveBeenCalledWith(`/api-kube/api/v1/namespaces/${namespace}/${resource}`, {
      headers: { Accept: METADATA_ONLY },
      signal: expect.any(AbortSignal),
    });
    const recovered = await list(["restricted"]);
    expect(recovered.get("restricted")).toEqual(new Set());
  },
);

it("distinguishes refused operator discovery from successful discovery of an empty list", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503, statusText: "Unavailable" }))
    .mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal("fetch", fetch);

  await expect(listOperatorDeployments()).rejects.toThrow("503 Unavailable");
  await expect(listOperatorDeployments()).resolves.toEqual([]);
  expect(fetch).toHaveBeenLastCalledWith(
    `/api-kube/apis/apps/v1/deployments?labelSelector=${encodeURIComponent(OPERATOR_SELECTOR)}`,
    { signal: expect.any(AbortSignal) },
  );
});
