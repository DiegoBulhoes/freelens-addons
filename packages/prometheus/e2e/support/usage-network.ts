import { expect } from "vitest";
import type { Session } from "../../../../build/e2e/cdp";

export const NETWORK_POD = "usage-network-sample";
export const NETWORK_POD_KEY = `monitoring/${NETWORK_POD}`;

interface PodList {
  kind: string;
  items: {
    metadata: { namespace: string; name: string };
    spec: { hostNetwork?: boolean };
  }[];
}

interface PausedResponse {
  requestId: string;
  request: { method: string; url: string };
  responseStatusCode?: number;
}

// Change one field in the renderer's read of the real PodList. The seed never joins the host network.
export async function withHostNetworkRead(
  session: Session,
  frame: number,
  check: () => Promise<void>,
) {
  let simulated = false;
  let interceptionError: unknown;

  async function reply({ requestId, request, responseStatusCode }: PausedResponse) {
    const url = new URL(request.url);
    if (
      request.method === "GET" &&
      responseStatusCode === 200 &&
      !url.searchParams.has("watch") &&
      /^\/api-kube\/api\/v1\/(namespaces\/monitoring\/)?pods$/.test(url.pathname)
    ) {
      const { body, base64Encoded } = await session.send<{ body: string; base64Encoded: boolean }>(
        "Fetch.getResponseBody",
        { requestId },
      );
      const list = JSON.parse(base64Encoded ? Buffer.from(body, "base64").toString("utf8") : body);
      const pod =
        list.kind === "PodList"
          ? (list as PodList).items.find(
              ({ metadata }) =>
                metadata.namespace === "monitoring" && metadata.name === NETWORK_POD,
            )
          : undefined;
      if (pod) {
        expect(pod.spec.hostNetwork).not.toBe(true);
        pod.spec.hostNetwork = true;
        await session.send("Fetch.fulfillRequest", {
          requestId,
          responseCode: 200,
          responseHeaders: [{ name: "Content-Type", value: "application/json" }],
          body: Buffer.from(JSON.stringify(list)).toString("base64"),
        });
        simulated = true;
        return;
      }
    }
    await session.send("Fetch.continueRequest", { requestId });
  }

  const stop = session.on<PausedResponse>("Fetch.requestPaused", (event) => {
    void reply(event).catch(async (error: unknown) => {
      interceptionError = error;
      await session
        .send("Fetch.continueRequest", { requestId: event.requestId })
        .catch(() => undefined);
    });
  });

  try {
    await session.send("Fetch.enable", {
      patterns: [
        { urlPattern: "*/api-kube/api/v1/pods*", requestStage: "Response" },
        { urlPattern: "*/api-kube/api/v1/namespaces/monitoring/pods*", requestStage: "Response" },
      ],
    });
    await check();
    expect(interceptionError).toBeUndefined();
    expect(simulated, "the renderer read the modified PodList").toBe(true);
  } finally {
    try {
      await session.send("Fetch.disable");
    } finally {
      stop();
    }
    await session.evaluate(
      "globalThis.FreelensExtensionApi.Renderer.K8sApi.podsStore.loadAll().then(() => undefined)",
      frame,
    );
  }
}
