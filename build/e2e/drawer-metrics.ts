import type { Session } from "./cdp";
import { clickMenuItem, clickSidebar, shownDrawer, waitFor } from "./freelens";
import { captureMetrics } from "./metrics";

interface Resource {
  list: string;
  name: string;
  key: string;
}

export function databaseMetrics(
  session: Session,
  frame: number,
  addon: "cnpg" | "mongodb" | "redis",
  drawer: string,
) {
  const selectDatabase = async (resource: Resource) =>
    waitFor(`Metrics for ${resource.key}`, () =>
      session.evaluate<boolean>(
        `(() => {
          const title = document.querySelector('h1[class$="page__headline"]');
          const selected = document.querySelector('input[name="metrics-database"]');
          return title?.textContent.trim() === "Metrics" &&
            selected?.value === ${JSON.stringify(resource.key)} &&
            !(${shownDrawer(drawer)});
        })()`,
        frame,
      ),
    );

  const openRow = async (resource: Resource, menu: boolean) => {
    await clickSidebar(session, frame, `${addon}-${resource.list}`, addon);
    await waitFor(`${resource.name} in ${resource.list}`, () =>
      session.evaluate<boolean>(
        `(() => {
          const rows = document.querySelectorAll(${JSON.stringify(`[data-section="${addon}-${resource.list}"] tbody tr`)});
          const name = ${JSON.stringify(resource.name)};
          const row = [...rows].find((row) => [...row.cells].some((cell) =>
            cell.textContent.trim().split(" · ")[0] === name));
          const button = row?.querySelector('td[class$="table__actions"] i.Icon');
          if (!row || (${menu} && !button)) return false;
          (${menu} ? button : row).click();
          return true;
        })()`,
        frame,
      ),
    );
  };

  const captureUsage = async () => {
    if (!process.env.E2E_SCREENSHOT_DIR) return;

    for (const [metric, filename] of [
      ["CPU usage", "cpu"],
      ["Memory working set", "memory"],
    ] as const) {
      const selector = `[data-section="${addon}-performance"] [data-metric="${metric}"]`;
      const ready = await waitFor(
        `a measured ${metric} card with allocations`,
        () =>
          session.evaluate<boolean>(
            `(() => {
              const cards = document.querySelectorAll(${JSON.stringify(selector)});
              const card = [...cards].find((card) =>
                /[0-9]/.test(card.querySelector('[data-legend="usage"]')?.textContent ?? "") &&
                /[0-9]/.test(card.querySelector('[data-legend="request"]')?.textContent ?? "") &&
                card.querySelector('[data-legend="limit"]'));
              if (!card) return false;
              card.scrollIntoView({ block: "center" });
              return true;
            })()`,
            frame,
          ),
        25_000,
      ).catch(() => false);
      if (ready) await captureMetrics(session, `${addon}-${filename}-allocation`);
    }
  };

  return {
    async checkListMenu(resource: Resource) {
      await openRow(resource, true);
      await clickMenuItem(session, frame, "View metrics");
      await selectDatabase(resource);
    },
    async checkDrawer(resource: Resource, evidence?: string) {
      await openRow(resource, false);
      const section = `[data-section="${addon}-drawer-metrics"]`;
      await waitFor(
        `${resource.name} drawer metrics`,
        () =>
          session.evaluate<boolean>(
            `(() => {
              const panel = document.querySelector(${JSON.stringify(section)});
              if (panel?.querySelector("h3")?.textContent !== "Metrics") return false;
              const evidence = ${JSON.stringify(evidence ?? "")};
              return evidence
                ? [...panel.querySelectorAll("dt")].some((label) =>
                    label.textContent.startsWith(evidence) &&
                    /\\d/.test(label.nextElementSibling.textContent))
                : panel.textContent.includes("No metrics sample available.");
            })()`,
            frame,
          ),
        45_000,
      );
      if (process.env.E2E_SCREENSHOT_DIR) {
        await waitFor("the drawer opening animation to finish", () =>
          session.evaluate<boolean>(
            `(() => {
              const panel = ${shownDrawer(drawer)};
              const box = panel?.getBoundingClientRect();
              return Boolean(box?.width && Math.abs(box.right - window.innerWidth) < 2);
            })()`,
            frame,
          ),
        );
        await captureMetrics(session, `${addon}-drawer-${resource.name}`);
      }
      await waitFor("the drawer's View metrics action", () =>
        session.evaluate<boolean>(
          `(() => {
            const button = [...(${shownDrawer(drawer)}?.querySelectorAll(".drawer-title i.Icon") ?? [])]
              .find((icon) => icon.textContent.trim() === "bar_chart");
            if (!button) return false;
            button.click();
            return true;
          })()`,
          frame,
        ),
      );
      await selectDatabase(resource);
      if (evidence) await captureUsage();
    },
  };
}
