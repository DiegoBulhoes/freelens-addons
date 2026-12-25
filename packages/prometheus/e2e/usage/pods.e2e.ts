import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Session } from "../../../../build/e2e/cdp";
import { designViolations } from "../../../../build/e2e/design";
import {
  clickSidebar,
  clickWhenShown,
  countOf,
  DEV_NODE,
  type ErrorLog,
  openWorkbench,
  textOf,
  waitFor,
} from "../../../../build/e2e/freelens";
import {
  activeChip,
  chooseInFilter,
  DRAWER,
  drawerTerms,
  filterSays,
  LISTS,
  NOTICE,
  openList,
  openRow,
  POD_CHART,
  POD_FILTER,
  PODS,
  pressChip,
  rowsOf,
  USAGE_GROUP,
} from "../support/lists";
import { drawerReads, METRIC_CHIPS, resetUsage, usageReads } from "../support/prometheus";
import { NETWORK_POD, NETWORK_POD_KEY, withHostNetworkRead } from "../support/usage-network";

// Figures are the dev cluster's, so only their shape is checked.

describe("the Usage pages", () => {
  let session: Session;
  let frame: number;
  let errors: ErrorLog;

  beforeAll(async () => {
    ({ session, frame, errors } = await openWorkbench());
    await resetUsage(session, frame);
    errors.drain();
  }, 180_000);

  afterAll(() => session?.close());

  const { untilCell } = usageReads(() => ({ session, frame }));
  const { factOf } = drawerReads(() => ({ session, frame }));
  const networkChart = `${DRAWER} [data-section="prometheus-usage-pod-network"]`;
  const openNetworkPod = () =>
    openRow(
      session,
      frame,
      LISTS.pods,
      NETWORK_POD_KEY,
      `Pod: ${NETWORK_POD}`,
      '[data-section="prometheus-usage-pod"]',
    );

  describe("Pods", () => {
    it("shows the seed Prometheus's CPU and memory, and its volume's share", async () => {
      await openList(session, frame, LISTS.pods);

      const key = "monitoring/prometheus-seed-0";

      expect(await untilCell(PODS, key, "CPU", /^\d/)).toMatch(/^\d+(\.\d+)?m?( · |$)/);
      expect(await untilCell(PODS, key, "Memory", /^\d/)).toMatch(
        /^\d+(\.\d+)? (B|KiB|MiB|GiB)( · |$)/,
      );
      expect(await untilCell(PODS, key, "Volumes", /^\d+%$/)).toMatch(/^\d+%$/);
      expect(await countOf(session, frame, NOTICE)).toBe(0);
    }, 180_000);

    it("charts the top pods by the measure its chips pick", async () => {
      await clickSidebar(session, frame, LISTS.pods.page, USAGE_GROUP);
      await waitFor(
        "the measure chips",
        async () => (await countOf(session, frame, METRIC_CHIPS)) || undefined,
      );

      expect(await activeChip(session, frame, METRIC_CHIPS)).toBe("CPU");

      for (const measure of ["Memory", "Net rx", "Net tx", "Disk I/O", "CPU"]) {
        await pressChip(session, frame, METRIC_CHIPS, measure);

        expect(await activeChip(session, frame, METRIC_CHIPS)).toBe(measure);
        expect(await textOf(session, frame, `${POD_CHART} .Prometheus-section__title`)).toMatch(
          new RegExp(`^Top \\d+ by ${measure.replace("/", "\\/")}$`),
        );
      }
    }, 90_000);

    it("charts and lists only the chosen pods, and the top ten again with none chosen", async () => {
      await openList(session, frame, LISTS.pods);

      const key = "monitoring/prometheus-seed-0";

      await untilCell(PODS, key, "CPU", /^\d/);

      try {
        await chooseInFilter(session, frame, POD_FILTER, key, `Pod: ${key}`);
        expect(await filterSays(session, frame, POD_FILTER)).toBe(`Pod: ${key}`);
        expect(await textOf(session, frame, `${POD_CHART} .Prometheus-section__title`)).toBe(
          "1 chosen by CPU",
        );
        expect(await countOf(session, frame, rowsOf(PODS))).toBe(1);
      } finally {
        await chooseInFilter(session, frame, POD_FILTER, "All pods").catch(() => undefined);
      }
      expect(await textOf(session, frame, `${POD_CHART} .Prometheus-section__title`)).toMatch(
        /^Top \d+ by CPU$/,
      );
      expect(await countOf(session, frame, rowsOf(PODS))).toBeGreaterThan(1);
    }, 120_000);

    it("shows pod network metrics, requests and limits, and opens its host Nodes list", async () => {
      await openList(session, frame, LISTS.pods);
      const rate = /^\d+(\.\d+)? (B|KiB|MiB|GiB)\/s$/;
      await untilCell(PODS, NETWORK_POD_KEY, "Net rx", rate);
      await untilCell(PODS, NETWORK_POD_KEY, "Net tx", rate);
      await untilCell(PODS, NETWORK_POD_KEY, "CPU", /^\d/);
      await untilCell(PODS, NETWORK_POD_KEY, "Memory", /^\d/);
      await openNetworkPod();

      expect(await drawerTerms(session, frame)).toEqual(
        expect.arrayContaining([
          "Namespace",
          "Node",
          "CPU",
          "Memory",
          "Network",
          "Disk I/O",
          "Host list",
        ]),
      );
      expect(await factOf("CPU")).toMatch(/^\d+(\.\d+)?m? · req 1m · lim 10m$/);
      expect(await factOf("Memory")).toMatch(
        /^\d+(\.\d+)? (B|KiB|MiB|GiB) · req 1 MiB · lim 8 MiB$/,
      );
      expect(await factOf("Network")).toMatch(/^rx \d+.* · tx \d/);
      expect(await countOf(session, frame, networkChart)).toBe(1);
      expect(await designViolations(session, frame, "Prometheus")).toEqual([]);

      await clickWhenShown(session, frame, `${DRAWER} .Prometheus-link`, DEV_NODE);

      const landed = await waitFor("the host's Nodes list", async () => {
        const at = await session.evaluate<string>("location.pathname + location.search", frame);

        return at.startsWith("/nodes") ? at : undefined;
      });

      expect(decodeURIComponent(landed)).toContain(`search=${DEV_NODE}`);
    }, 180_000);

    it("omits node-wide counters from the pod table and drawer for a host-network read", async () => {
      await clickSidebar(session, frame, LISTS.nodes.page, USAGE_GROUP);
      await withHostNetworkRead(session, frame, async () => {
        await openList(session, frame, LISTS.pods);
        await untilCell(PODS, NETWORK_POD_KEY, "Net rx", /^host network$/);
        await untilCell(PODS, NETWORK_POD_KEY, "Net tx", /^host network$/);
        await openNetworkPod();

        expect(await factOf("Network")).toMatch(/^Host network: its counters are the node's/);
        expect(
          await countOf(session, frame, `${DRAWER} [data-section="prometheus-usage-pod-cpu"]`),
        ).toBe(1);
        expect(await countOf(session, frame, networkChart)).toBe(0);
      });
    }, 180_000);
  });

  it("renders all of that without logging an error", () => {
    const logged = errors.drain();

    for (const error of logged) console.log(`  ${error.source}: ${error.text.slice(0, 200)}`);

    expect(logged).toEqual([]);
  });
});
