import { afterEach, describe, expect, it, vi } from "vitest";
import {
  gatewayReferencesFor,
  indexGatewayReferences,
  listGatewayReferences,
} from "../../src/renderer/api/unmanaged/gateway-references";

const secret = (namespace: string, name = "shared-tls") => ({
  getNs: () => namespace,
  getName: () => name,
});

describe("matching Gateway listener references to TLS Secret metadata", () => {
  it("finds both listeners on one Gateway and a listener in another namespace", () => {
    const references = indexGatewayReferences([
      {
        metadata: { namespace: "tls", name: "public", generation: 2 },
        spec: {
          listeners: [
            { name: "https", tls: { certificateRefs: [{ name: "shared-tls" }] } },
            {
              name: "alternate",
              tls: { certificateRefs: [{ name: "shared-tls", group: "", kind: "Secret" }] },
            },
          ],
        },
        status: {
          listeners: [
            {
              name: "alternate",
              conditions: [{ type: "ResolvedRefs", status: "False", observedGeneration: 2 }],
            },
            {
              name: "https",
              conditions: [{ type: "ResolvedRefs", status: "True", observedGeneration: 2 }],
            },
          ],
        },
      },
      {
        metadata: { namespace: "edge", name: "private", generation: 1 },
        spec: {
          listeners: [
            {
              name: "external",
              tls: { certificateRefs: [{ name: "shared-tls", namespace: "tls" }] },
            },
            { name: "local", tls: { certificateRefs: [{ name: "shared-tls" }] } },
          ],
        },
      },
    ]);
    const listing = { state: "ready" as const, references };

    expect(gatewayReferencesFor(listing, secret("tls"))).toEqual([
      { gateway: "tls/public", listener: "https", resolution: "Resolved refs" },
      { gateway: "tls/public", listener: "alternate", resolution: "Unresolved refs" },
      { gateway: "edge/private", listener: "external", resolution: "Resolution unknown" },
    ]);
    expect(gatewayReferencesFor(listing, secret("edge"))).toEqual([
      { gateway: "edge/private", listener: "local", resolution: "Resolution unknown" },
    ]);
    expect(gatewayReferencesFor(listing, secret("other"))).toEqual([]);
  });

  it("ignores other kinds and groups, deduplicates refs, and discards stale status", () => {
    const references = indexGatewayReferences([
      { metadata: { namespace: "tls", name: "empty", generation: 1 } },
      {
        metadata: { namespace: "tls", name: "public", generation: 3 },
        spec: {
          listeners: [
            { name: "http" },
            {
              name: "https",
              tls: {
                certificateRefs: [
                  { name: "shared-tls" },
                  { name: "shared-tls", namespace: "tls" },
                  { name: "other-group", group: "example.com", kind: "Secret" },
                  { name: "other-kind", kind: "ConfigMap" },
                ],
              },
            },
          ],
        },
        status: {
          listeners: [
            {
              name: "https",
              conditions: [
                { type: "Accepted", status: "True", observedGeneration: 3 },
                { type: "ResolvedRefs", status: "True", observedGeneration: 2 },
              ],
            },
          ],
        },
      },
    ]);

    expect([...references]).toEqual([
      [
        "tls/shared-tls",
        [{ gateway: "tls/public", listener: "https", resolution: "Resolution unknown" }],
      ],
    ]);
  });
});

describe("listing Gateways independently of the Ingress inventory", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("tries v1beta1 when v1 is unavailable and uses a cluster-wide list", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ items: [] }));
    vi.stubGlobal("fetch", fetch);

    expect(await listGatewayReferences()).toEqual({ state: "ready", references: new Map() });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "/api-kube/apis/gateway.networking.k8s.io/v1/gateways",
      "/api-kube/apis/gateway.networking.k8s.io/v1beta1/gateways",
    ]);
  });

  it.each([
    [404, "unavailable"],
    [401, "forbidden"],
    [403, "forbidden"],
    [500, "failed"],
  ] as const)("reports HTTP %s without throwing", async (status, state) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status })));

    const listing = await listGatewayReferences();

    expect(listing).toEqual({ state });
    expect(gatewayReferencesFor(listing, secret("tls"))).toEqual([]);
  });

  it("reports a failed body read", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("invalid JSON")));

    expect(await listGatewayReferences()).toEqual({ state: "failed" });
  });
});
