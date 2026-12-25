import type { Session } from "./cdp";
import { waitFor } from "./freelens";
import { captureMetrics, chooseMetricsOption, openMetricsMenu } from "./metrics";

export async function checkMetricHover(
  session: Session,
  frame: number,
  addon: "cnpg" | "mongodb" | "redis",
  database: string,
) {
  const filter = await openMetricsMenu(session, frame, "Database");
  await chooseMetricsOption(session, frame, filter, database, "database");
  const period = await openMetricsMenu(session, frame, "Time range");
  await chooseMetricsOption(session, frame, period, "15 min");

  const cardFor = (metric: string) => {
    const selector = `[data-section="${addon}-performance"] [data-metric="${metric}"]`;
    return `[...document.querySelectorAll(${JSON.stringify(selector)})].find((node) =>
      /[0-9]/.test(node.querySelector('[data-legend="request"]')?.textContent ?? "") &&
      Number(node.querySelector("[data-samples]")?.dataset.samples) > 1)`;
  };
  const legend = (metric: string) =>
    session.evaluate<string[]>(
      `[...(${cardFor(metric)})?.querySelectorAll(".legend .LegendBadge") ?? []].map((badge) => badge.textContent.trim())`,
      frame,
    );
  // The host draws on a canvas, so its pixels are the only trace of what it drew.
  const pixels = (metric: string) =>
    session.evaluate<{ colour: number; sum: number }>(
      `(() => {
        const canvas = (${cardFor(metric)}).querySelector("canvas");
        const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
        const wanted = ${JSON.stringify(metric === "CPU usage" ? [0, 167, 160] : [201, 61, 206])};
        let colour = 0, sum = 0;
        for (let i = 0; i < data.length; i += 4) {
          sum = (sum * 31 + data[i] + data[i + 1] + data[i + 2] + data[i + 3]) % 1000000007;
          if (data[i + 3] > 200 && wanted.every((value, k) => Math.abs(data[i + k] - value) < 12)) colour++;
        }
        return { colour, sum };
      })()`,
      frame,
    );
  const point = (x: number, y: number) =>
    session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });

  const hover = async (metric: string, suffix = "") => {
    await waitFor(
      `${metric} line in the host's colour`,
      async () => (await pixels(metric)).colour > 0,
    );
    await point(5, 5);
    const target = await session.evaluate<{ x: number; y: number }>(
      `(() => {
        const canvas = (${cardFor(metric)}).querySelector("canvas");
        canvas.scrollIntoView({ block: "center" });
        const rect = canvas.getBoundingClientRect();
        return { x: rect.right - 40, y: rect.top + rect.height / 2 };
      })()`,
      frame,
    );
    const origin = await session.evaluate<string>("location.origin", frame);
    const iframe = await session.evaluate<{ x: number; y: number }>(
      `(() => {
        const frame = [...document.querySelectorAll("iframe")].find((frame) =>
          new URL(frame.src, location.href).origin === ${JSON.stringify(origin)} &&
          frame.getBoundingClientRect().width > 0);
        if (!frame) throw new Error("Cluster frame is outside the renderer");
        const rect = frame.getBoundingClientRect();
        return { x: rect.left + frame.clientLeft, y: rect.top + frame.clientTop };
      })()`,
    );
    const { sum } = await pixels(metric);

    await point(target.x + iframe.x, target.y + iframe.y);
    await waitFor(`the ${metric} tooltip`, async () => (await pixels(metric)).sum !== sum);
    await captureMetrics(
      session,
      `${addon}-${metric === "CPU usage" ? "cpu" : "memory"}-hover${suffix}`,
    );
    await point(5, 5);
  };

  const showFullScale = async (metric: string) => {
    const expanded = await session.evaluate<boolean>(
      `(() => {
        const card = ${cardFor(metric)};
        const limit = card?.querySelector('[data-legend="limit"]')?.textContent ?? "";
        if (!limit.includes("above chart")) return false;
        const scale = [...document.querySelectorAll('[data-section="${addon}-performance"] button')]
          .find((button) => button.textContent.trim() === "Show full resource scale");
        if (!scale) return false;
        scale.click();
        return true;
      })()`,
      frame,
    );

    if (!expanded) return;
    await waitFor("request and limit across the full resource scale", async () => {
      const shown = await legend(metric);

      return (
        shown.some((label) => label.startsWith("Request")) &&
        shown.some((label) => label.startsWith("Limit"))
      );
    });
    await hover(metric, "-full-scale");
  };

  await waitFor(
    "a CPU chart with samples and a request",
    () => session.evaluate<boolean>(`Boolean(${cardFor("CPU usage")})`, frame),
    // Without Prometheus, the local samples a chart needs come 30 seconds apart.
    120_000,
  );
  await hover("CPU usage");

  if (addon === "mongodb") {
    await showFullScale("CPU usage");
    await hover("Memory working set");
    await showFullScale("Memory working set");
  }
  if (addon === "redis") {
    await waitFor("Redis renders no limit", async () => {
      const limit = await session.evaluate<string>(
        `(${cardFor("CPU usage")})?.querySelector('[data-legend="limit"]')?.textContent ?? ""`,
        frame,
      );

      return (
        limit.includes("Not set") &&
        !(await legend("CPU usage")).some((label) => label.startsWith("Limit"))
      );
    });
  }
}
