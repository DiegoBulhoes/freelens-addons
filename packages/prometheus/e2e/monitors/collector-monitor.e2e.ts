import { expect, it } from "vitest";

import type { Session } from "../../../../build/e2e/cdp";
import { clickWhenShown, countOf, drawerTitle, waitFor } from "../../../../build/e2e/freelens";
import {
  DRAWER as COLLECTOR_DRAWER,
  openCollector,
} from "../../../opentelemetry/e2e/support/lists";
import { useWorkbench as registerWorkbench } from "../../../opentelemetry/e2e/support/opentelemetry";
import { DRAWER, MONITORS, rowNamed, SEARCH } from "../support/lists";
import { drawerReads, MONITOR } from "../support/prometheus";

let session: Session;
let frame: number;

registerWorkbench((opened) => ({ session, frame } = opened), true);

const { factOf } = drawerReads(() => ({ session, frame }));

it("opens the scraper Collector's ServiceMonitor from the filtered Monitors list", async () => {
  await openCollector(session, frame, "otel-collectors/scraper");
  await clickWhenShown(
    session,
    frame,
    `${COLLECTOR_DRAWER} .OpenTelemetry-link`,
    "scraper in the Prometheus Monitors list",
  );

  await waitFor(
    "the Monitors search for scraper",
    () =>
      session.evaluate<boolean>(
        `location.pathname === "/extension/freelens-addons--prometheus/monitors" &&
        new URLSearchParams(location.search).get("name") === "scraper" &&
        document.querySelector(${JSON.stringify(SEARCH)})?.value === "scraper"`,
        frame,
      ),
    30_000,
  );

  await waitFor(
    "the prom-apps/otel-self ServiceMonitor in the search results",
    () =>
      session.evaluate<boolean>(
        `(() => {
        const row = ${rowNamed(MONITORS, "prom-apps/otel-self", "ServiceMonitor")};
        row?.click();
        return Boolean(row);
      })()`,
        frame,
      ),
    30_000,
  );

  await waitFor(
    "the otel-self ServiceMonitor drawer",
    async () =>
      (await drawerTitle(session, frame, DRAWER)) === "ServiceMonitor: otel-self" &&
      (await countOf(session, frame, `${DRAWER} ${MONITOR}`)) > 0,
    30_000,
  );

  expect(await factOf("Namespace")).toBe("prom-apps");
}, 120_000);
