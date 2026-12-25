import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Session } from "./cdp";
import { clickSidebar, waitFor } from "./freelens";

export async function captureMetrics(session: Session, name: string) {
  const dir = process.env.E2E_SCREENSHOT_DIR;
  if (!dir) return;
  const { data } = await session.send<{ data: string }>("Page.captureScreenshot");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${name}.png`), Buffer.from(data, "base64"));
}

type MetricsFilter = "Database" | "Instance" | "Time range";

export async function openMetricsMenu(session: Session, frame: number, label: MetricsFilter) {
  const id = await session.evaluate<string>(
    `(() => {
      const label = [...document.querySelectorAll("label")].find(
        (node) => node.textContent === ${JSON.stringify(label)} && node.control?.role === "combobox",
      );
      const control = label?.control;
      if (!control) throw new Error("Missing Metrics filter");
      control.scrollIntoView({ block: "nearest" });
      control.focus();
      control.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      return control.id;
    })()`,
    frame,
  );
  await waitFor(`${label} options`, () =>
    session.evaluate<boolean>(
      `(() => {
        const control = document.getElementById(${JSON.stringify(id)});
        const menu = document.getElementById(control?.getAttribute("aria-controls") ?? "");
        return Boolean(menu?.querySelector('[role="option"]'));
      })()`,
      frame,
    ),
  );

  return id;
}

export async function chooseMetricsOption(
  session: Session,
  frame: number,
  controlId: string,
  label: string,
  match: "exact" | "database" = "exact",
) {
  await session.evaluate(
    `(() => {
      const control = document.getElementById(${JSON.stringify(controlId)});
      const menu = document.getElementById(control?.getAttribute("aria-controls") ?? "");
      const label = ${JSON.stringify(label)};
      const option = [...(menu?.querySelectorAll('[role="option"]') ?? [])].find((node) => {
        const text = node.textContent.trim();
        return ${match === "exact" ? "text === label" : 'text.split(" · ")[0].endsWith(" / " + label)'};
      });
      if (!option || option.getAttribute("aria-disabled") === "true") {
        throw new Error("Missing or disabled Metrics option: " + label);
      }
      option.click();
    })()`,
    frame,
  );
}

export async function openMetrics(session: Session, frame: number, addon: string) {
  await clickSidebar(session, frame, `${addon}-metrics`, addon);
  const chart = `[data-section="${addon}-performance"]`;
  await waitFor(
    `${addon} Metrics sidebar page with a measured series`,
    () =>
      session.evaluate<boolean>(
        `(() => {
          const chart = document.querySelector('${chart}');
          const plot = chart?.querySelector('[data-metric] [role="img"][data-samples]');
          const instance = chart?.querySelector('input[name="metrics-instance"]')?.value;
          return document.querySelector('h1[class$="page__headline"]')?.textContent.trim() === "Metrics" &&
            Boolean(chart?.querySelector("[data-prometheus-history]") &&
              chart.querySelectorAll('[role="combobox"]').length === 3 &&
              instance && instance !== "*" &&
              plot?.getAttribute("aria-label") && Number(plot.dataset.samples) > 0 &&
              plot.querySelector("canvas")?.getBoundingClientRect().width > 0);
        })()`,
        frame,
      ),
    90_000,
  );
  await session.evaluate(
    `document.querySelector('[data-testid^="link-for-sidebar-item-"][data-testid$="-${addon}-metrics"]')
      ?.scrollIntoView({ block: "center" })`,
    frame,
  );
  await captureMetrics(session, `${addon}-healthy`);
  for (const [label, name] of [
    ["Instance", "instance"],
    ["Time range", "time-range"],
  ] as const) {
    const id = await openMetricsMenu(session, frame, label);
    await captureMetrics(session, `${addon}-${name}-menu`);
    await session.evaluate(
      `document.getElementById(${JSON.stringify(id)})?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      )`,
      frame,
    );
  }
}

export async function openUnavailableMetrics(
  session: Session,
  frame: number,
  addon: string,
  resource: string,
  reason: string,
) {
  const chart = `[data-section="${addon}-performance"]`;
  const database = await openMetricsMenu(session, frame, "Database");
  await captureMetrics(session, `${addon}-database-menu`);
  await chooseMetricsOption(session, frame, database, resource, "database");
  await waitFor(`${resource} without measured samples`, () =>
    session.evaluate<boolean>(
      `(() => {
        const panel = document.querySelector('${chart}');
        const status = panel?.querySelector('[role="status"]')?.textContent ?? "";
        return status.includes("No samples available") && status.includes(${JSON.stringify(reason)}) &&
          !panel.querySelector("[data-metric] canvas") && !panel.querySelector("details[open]");
      })()`,
      frame,
    ),
  );
  await captureMetrics(session, `${addon}-${resource}`);
}
