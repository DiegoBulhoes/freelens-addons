import { keyOf } from "../shared/namespace-scope";
import type { ObjectLike } from "../shared/types";

interface CertificateRef {
  group?: string;
  kind?: string;
  name: string;
  namespace?: string;
}

interface Gateway {
  metadata: { namespace: string; name: string; generation: number };
  spec?: { listeners?: { name: string; tls?: { certificateRefs?: CertificateRef[] } }[] };
  status?: {
    listeners?: {
      name: string;
      conditions?: { type: string; status: string; observedGeneration?: number }[];
    }[];
  };
}

export interface GatewayReference {
  gateway: string;
  listener: string;
  resolution: "Resolved refs" | "Unresolved refs" | "Resolution unknown";
}

type ReferenceIndex = Map<string, GatewayReference[]>;

export type GatewayListing =
  | { state: "loading" | "unavailable" | "forbidden" | "failed" }
  | { state: "ready"; references: ReferenceIndex };

export function indexGatewayReferences(gateways: Gateway[]): ReferenceIndex {
  const references: ReferenceIndex = new Map();

  for (const gateway of gateways) {
    const { namespace, name, generation } = gateway.metadata;

    for (const listener of gateway.spec?.listeners ?? []) {
      const status = gateway.status?.listeners?.find((entry) => entry.name === listener.name);
      const condition = status?.conditions?.find(
        (entry) => entry.type === "ResolvedRefs" && entry.observedGeneration === generation,
      );
      const resolution =
        condition?.status === "True"
          ? "Resolved refs"
          : condition?.status === "False"
            ? "Unresolved refs"
            : "Resolution unknown";
      const secretKeys = new Set(
        (listener.tls?.certificateRefs ?? [])
          .filter((ref) => (ref.group ?? "") === "" && (ref.kind ?? "Secret") === "Secret")
          .map((ref) => `${ref.namespace ?? namespace}/${ref.name}`),
      );

      for (const key of secretKeys) {
        const matches = references.get(key) ?? [];

        matches.push({ gateway: `${namespace}/${name}`, listener: listener.name, resolution });
        references.set(key, matches);
      }
    }
  }

  return references;
}

export function gatewayReferencesFor(
  listing: GatewayListing,
  secret: Pick<ObjectLike, "getNs" | "getName">,
): GatewayReference[] {
  return listing.state === "ready" ? (listing.references.get(keyOf(secret)) ?? []) : [];
}

export async function listGatewayReferences(): Promise<GatewayListing> {
  try {
    const signal = AbortSignal.timeout(10_000);
    const list = (version: string) =>
      fetch(`/api-kube/apis/gateway.networking.k8s.io/${version}/gateways`, { signal });

    let response = await list("v1");

    if (response.status === 404) response = await list("v1beta1");
    if (response.status === 404) return { state: "unavailable" };
    if (response.status === 401 || response.status === 403) return { state: "forbidden" };
    if (!response.ok) return { state: "failed" };

    const { items } = (await response.json()) as { items: Gateway[] };

    return { state: "ready", references: indexGatewayReferences(items) };
  } catch {
    return { state: "failed" };
  }
}
