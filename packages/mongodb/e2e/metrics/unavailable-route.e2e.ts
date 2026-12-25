import { expect, it } from "vitest";
import { clickSidebar, openWorkbench, waitFor } from "../../../../build/e2e/freelens";
import { chooseMetricsOption, openMetricsMenu } from "../../../../build/e2e/metrics";

it("keeps the database selector available on a missing database link and lets the user recover", async () => {
  const { session, frame } = await openWorkbench();
  try {
    await clickSidebar(session, frame, "mongodb-metrics", "mongodb");
    await waitFor("metrics route with selectable databases", () =>
      session.evaluate<boolean>(
        `location.pathname.endsWith("/metrics") &&
          Boolean(document.querySelector('input[name="metrics-database"]')?.value)`,
        frame,
      ),
    );
    const database = await session.evaluate<string>(
      `document.querySelector('input[name="metrics-database"]').value.split("/").at(-1)`,
      frame,
    );
    await session.evaluate(
      `(() => {
        const url = new URL(location.href);
        url.searchParams.set("namespace", "metrics-unavailable");
        url.searchParams.set("name", "missing");
        globalThis.FreelensExtensionApi.Renderer.Navigation.navigate(url.pathname + url.search);
      })()`,
      frame,
    );
    await waitFor("missing database without a metrics panel", () =>
      session.evaluate<boolean>(
        `[...document.querySelectorAll('[role="status"]')].some((node) =>
           node.textContent.trim() === "Resource unavailable in the selected namespace.") &&
         !document.querySelector('[data-section="mongodb-performance"]')`,
        frame,
      ),
    );
    const control = await openMetricsMenu(session, frame, "Database");
    await chooseMetricsOption(session, frame, control, database, "database");
    await waitFor("recovered metrics panel", () =>
      session.evaluate<boolean>(
        `Boolean(document.querySelector('[data-section="mongodb-performance"] input[name="metrics-instance"]'))`,
        frame,
      ),
    );
    expect(
      await session.evaluate<string>(
        `document.querySelector('input[name="metrics-database"]').value.split("/").at(-1)`,
        frame,
      ),
    ).toBe(database);
  } finally {
    session.close();
  }
}, 90_000);
