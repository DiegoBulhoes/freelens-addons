import type { Session } from "./cdp";
import { clickSidebar, waitFor } from "./freelens";
import { captureMetrics, chooseMetricsOption, openMetricsMenu } from "./metrics";

export async function checkHistoryRecovery(
  session: Session,
  frame: number,
  addon: "cnpg" | "mongodb" | "redis",
  database: string,
  pod: string,
) {
  const panel = `[data-section="${addon}-performance"]`;
  let stage: "initial" | "offline" | "timeout" | "recovered" | "denied" = "initial";
  const stalled: { requestId: string; body: string }[] = [];
  let interceptorError: unknown;
  const stop = session.on<{
    requestId: string;
    request: { method: string; url: string; postData?: string };
  }>("Fetch.requestPaused", ({ requestId, request }) => {
    const url = new URL(request.url);
    const query = request.postData ?? "";
    if (
      request.method !== "POST" ||
      !url.pathname.endsWith("/metrics") ||
      !query.includes("addon_metric") ||
      !query.includes(database)
    ) {
      void session.send("Fetch.continueRequest", { requestId }).catch(() => undefined);
      return;
    }

    const end = Number(url.searchParams.get("end")) || Math.floor(Date.now() / 30_000) * 30;
    const bytes = stage === "recovered" ? 6_291_456 : stage === "timeout" ? 9_437_184 : 3_145_728;
    const responseCode = stage === "offline" ? 503 : stage === "denied" ? 403 : 200;
    const body =
      responseCode === 200
        ? {
            status: "success",
            data: {
              resultType: "matrix",
              result: [
                {
                  metric: { pod, container: "history-probe", addon_metric: "mem" },
                  values: [
                    [end - 30, String(bytes)],
                    [end, String(bytes)],
                  ],
                },
              ],
            },
          }
        : { status: "error", error: stage === "denied" ? "forbidden" : "unavailable" };
    const data = Buffer.from(JSON.stringify(body)).toString("base64");
    if (stage === "timeout") {
      stalled.push({ requestId, body: data });
      return;
    }
    void session
      .send("Fetch.fulfillRequest", {
        requestId,
        responseCode,
        responseHeaders: [{ name: "Content-Type", value: "application/json" }],
        body: data,
      })
      .catch((error: unknown) => {
        interceptorError = error;
      });
  });

  try {
    await session.send("Fetch.enable", { patterns: [{ urlPattern: "*/metrics*" }] });
    await clickSidebar(session, frame, `${addon}-overview`, addon);
    await session.evaluate(
      `(() => {
        const original = window.setInterval;
        window.restoreHistoryTestInterval = () => { window.setInterval = original };
        window.setInterval = (callback, delay, ...args) =>
          original(callback, delay === 60_000 ? 1_000 : delay, ...args);
      })()`,
      frame,
    );
    await clickSidebar(session, frame, `${addon}-metrics`, addon);
    const databaseControl = await openMetricsMenu(session, frame, "Database");
    await chooseMetricsOption(session, frame, databaseControl, database, "database");
    const instanceControl = await openMetricsMenu(session, frame, "Instance");
    await chooseMetricsOption(session, frame, instanceControl, "All instances");

    const awaitState = (state: string, usage?: string) =>
      waitFor(
        `${addon} Prometheus ${state}`,
        async () => {
          if (interceptorError) throw interceptorError;
          return session.evaluate<boolean>(
            `(() => {
            const panel = document.querySelector('${panel}');
            const status = panel?.querySelector("[data-prometheus-history]");
            const line = [...(panel?.querySelectorAll("[data-target]") ?? [])]
              .find(node => node.dataset.target.endsWith("history-probe"));
            if (status?.getAttribute("data-prometheus-history") !== ${JSON.stringify(state)}) return false;
            if (${JSON.stringify(state)} === "unavailable" && !status.textContent.includes("Showing stale history. Last successful query:")) return false;
            return ${JSON.stringify(usage ?? "")}
              ? Boolean(line?.querySelector('[data-legend="usage"]')
                ?.textContent.endsWith(${JSON.stringify(usage ?? "")}))
              : !line;
          })()`,
            frame,
          );
        },
        25_000,
      );

    await awaitState("ready", "3 MiB");
    stage = "offline";
    await awaitState("unavailable", "3 MiB");
    await captureMetrics(session, `${addon}-prometheus-history-stale`);
    stage = "timeout";
    await awaitState("timeout", "3 MiB");
    await captureMetrics(session, `${addon}-prometheus-history-timeout`);
    const [late] = stalled;
    if (!late || stalled.length !== 1) throw new Error("Expected one stalled Prometheus request");
    stage = "offline";
    await session.send("Fetch.fulfillRequest", {
      ...late,
      responseCode: 200,
      responseHeaders: [{ name: "Content-Type", value: "application/json" }],
    });
    await awaitState("unavailable", "3 MiB");
    stage = "recovered";
    await awaitState("ready", "6 MiB");
    await captureMetrics(session, `${addon}-prometheus-history-recovered`);
    stage = "denied";
    await awaitState("denied");
    await captureMetrics(session, `${addon}-prometheus-history-denied`);
    console.log(
      `${addon}: retained 3 MiB through 503 and timeout (one request pending), ignored late 9 MiB, recovered to 6 MiB, cleared history on 403.`,
    );
    return await session.evaluate<string>(
      `document.querySelector('${panel} [data-prometheus-history]')?.textContent ?? ""`,
      frame,
    );
  } finally {
    await clickSidebar(session, frame, `${addon}-overview`, addon).catch(() => undefined);
    await session.evaluate("window.restoreHistoryTestInterval?.()", frame).catch(() => undefined);
    await session.send("Fetch.disable").finally(stop);
  }
}
