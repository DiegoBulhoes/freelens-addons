import type { Session } from "./cdp";
import { clickSidebar, waitFor } from "./freelens";
import { captureMetrics } from "./metrics";

/** The overview puts what needs attention above the table, and a row opens that database's metrics. */
export async function checkOverviewTable(
  session: Session,
  frame: number,
  addon: "cnpg" | "mongodb" | "redis",
  database: string,
  column: string,
) {
  await clickSidebar(session, frame, `${addon}-overview`, addon);
  await waitFor(
    `${database} with its ${column} read`,
    () =>
      session.evaluate<boolean>(
        `(() => {
          const table = document.querySelector('[data-section="${addon}-monitoring"] table');
          const column = [...(table?.tHead.rows[0].cells ?? [])].findIndex((cell) => cell.textContent === ${JSON.stringify(column)});
          const row = [...(table?.tBodies[0].rows ?? [])].find((row) => row.querySelector("button")?.textContent === ${JSON.stringify(database)});
          return /\\d/.test(row?.cells[column]?.textContent ?? "");
        })()`,
        frame,
      ),
    60_000,
  );
  const sections = await session.evaluate<string[]>(
    `[...document.querySelectorAll('[data-section^="${addon}-"]')].map((node) => node.dataset.section)
      .filter((name) => /-(cards|attention|monitoring)$/.test(name))`,
    frame,
  );
  await captureMetrics(session, `${addon}-overview`);
  await session.evaluate(
    `document.querySelector('[data-section="${addon}-monitoring"]').scrollIntoView({ block: "start" })`,
    frame,
  );
  await captureMetrics(session, `${addon}-overview-table`);
  await session.evaluate(
    `[...document.querySelectorAll('[data-section="${addon}-monitoring"] tbody tr')]
      .find((row) => row.querySelector("button").textContent === ${JSON.stringify(database)}).click()`,
    frame,
  );
  await waitFor(`the metrics of ${database}`, () =>
    session.evaluate<boolean>(
      `document.querySelector('input[name="metrics-database"]')?.value.endsWith(${JSON.stringify(`/${database}`)}) === true`,
      frame,
    ),
  );

  return sections;
}
