import { afterAll, beforeAll, expect, it } from "vitest";
import type { Session } from "../../../../build/e2e/cdp";
import { designViolations, dialogColourViolations } from "../../../../build/e2e/design";
import { collectErrors, connect, type ErrorLog, waitFor } from "../../../../build/e2e/freelens";
import { captureMetrics } from "../../../../build/e2e/metrics";

const GROUP = "E2E group";
const FIELD = ".ClusterGroups-dialog input";
const FORM = '[data-testid="cluster-groups-form"]';
const NAME = `${FORM} input[placeholder="Production"]`;
const SEARCH = ".SearchInput input";

let session: Session;
let errors: ErrorLog;

async function openCatalog(): Promise<void> {
  await waitFor("the extension API", () =>
    session.evaluate<boolean>("Boolean(globalThis.FreelensExtensionApi?.Renderer?.Navigation)"),
  );
  await session.evaluate(
    `globalThis.FreelensExtensionApi.Renderer.Navigation.navigate("/catalog/entity.k8slens.dev/KubernetesCluster")`,
  );
  await waitFor("the Group column", () =>
    session.evaluate<boolean>(
      `Boolean(document.querySelector('[data-testid="cluster-group-title"]')) &&
       document.querySelectorAll(".TableRow").length > 0`,
    ),
  );
}

/** The first cluster's cell under the Group title. */
const cell = () =>
  session.evaluate<string>(
    `(() => {
      const title = document.querySelector('[data-testid="cluster-group-title"]');
      const index = [...title.parentElement.children].indexOf(title);
      return document.querySelector(".TableRow")?.children[index]?.textContent ?? "no row";
    })()`,
  );

const click = (what: string, selector: string, text?: string) =>
  waitFor(what, () =>
    session.evaluate<boolean>(
      `(() => {
        const text = ${JSON.stringify(text ?? null)};
        const found = [...document.querySelectorAll(${JSON.stringify(selector)})]
          .find((node) => text === null || node.textContent.trim().endsWith(text));
        found?.click();
        return Boolean(found);
      })()`,
    ),
  );

async function openDialog(): Promise<void> {
  await click("the cluster's menu", '[data-testid^="icon-for-menu-actions-for-catalog-for-"]');
  await click("Set group", "li.MenuItem", "Set group");
  await waitFor("the group's field", () =>
    session.evaluate<boolean>(`Boolean(document.querySelector(${JSON.stringify(FIELD)}))`),
  );
}

async function save(name: string): Promise<void> {
  await type(FIELD, name);
  await click("Save", ".ConfirmDialog button", "Save");
  await waitFor(`the group "${name}" in the row`, async () => (await cell()) === name);
}

const type = (selector: string, text: string) =>
  session.evaluate(
    `(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(text)});
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`,
  );

beforeAll(async () => {
  session = await connect();
  errors = collectErrors(session);
  await openCatalog();
  if (await cell()) {
    await openDialog();
    await save("");
  }
  errors.drain();
}, 120_000);

afterAll(async () => {
  try {
    if (await cell()) {
      await openDialog();
      await save("");
    }
  } finally {
    session.close();
  }
}, 60_000);

it("puts a cluster in a group from its menu", async () => {
  expect(await cell()).toBe("");
  await openDialog();
  await waitFor("the cursor in the field", () =>
    session.evaluate<boolean>(`document.activeElement?.matches(${JSON.stringify(FIELD)})`),
  );
  expect(await dialogColourViolations(session, undefined, "ClusterGroups")).toEqual([]);
  await captureMetrics(session, "cluster-groups-dialog");
  await save(GROUP);
  await captureMetrics(session, "cluster-groups-catalog");
});

it("finds a cluster by its group", async () => {
  const shown = (count: number) =>
    waitFor(`${count} clusters`, () =>
      session.evaluate<boolean>(`document.querySelectorAll(".TableRow").length === ${count}`),
    );
  const all = await session.evaluate<number>(`document.querySelectorAll(".TableRow").length`);
  await type(SEARCH, GROUP);
  await shown(1);
  await type(SEARCH, "no such group");
  await shown(0);
  await type(SEARCH, "");
  await shown(all);
});

it("narrows the list to a group", async () => {
  const pressed = () =>
    session.evaluate<string>(
      `document.querySelector('.ClusterGroups-bar [aria-pressed="true"]')?.textContent ?? "none"`,
    );
  await waitFor("the bar", async () => (await pressed()) === "All");
  await click("the group's chip", ".ClusterGroups-filter", `${GROUP}1`);
  await waitFor("the chip pressed", async () => (await pressed()) === `${GROUP}1`);
  expect(await cell()).toBe(GROUP);
});

it("lists the groups in the catalog's own menu and opens one from there", async () => {
  const path = (end: string) =>
    waitFor(end, () => session.evaluate<boolean>(`location.pathname.endsWith("${end}")`));
  const row = () =>
    session.evaluate<string>(`document.querySelector(".TableRow")?.textContent ?? "no row"`);
  await click("All", ".ClusterGroups-filter", "All");
  await click("Groups", '[role="treeitem"] *', "Groups");
  await path("/ClusterGroup");
  await waitFor("the group's row", async () => (await row()).includes(GROUP));
  await captureMetrics(session, "cluster-groups-category");
  await click("the group", ".TableRow .TableCell");
  await path("/KubernetesCluster");
  await waitFor("the list narrowed to the group", () =>
    session.evaluate<boolean>(
      `document.querySelector('.ClusterGroups-bar [aria-pressed="true"]')?.textContent === ${JSON.stringify(`${GROUP}1`)}`,
    ),
  );
});

it("renames, removes and creates a group on the management screen", async () => {
  const listed = (names: string[]) =>
    waitFor(`the groups ${names.join(", ") || "none"}`, () =>
      session.evaluate<boolean>(
        `JSON.stringify([...document.querySelectorAll(".ClusterGroups-row")].map((row) => row.dataset.group)) === ${JSON.stringify(JSON.stringify(names))}`,
      ),
    );
  await click("Manage groups", ".ClusterGroups-bar button", "Manage groups");
  await listed([GROUP]);
  expect(await designViolations(session, undefined, "ClusterGroups")).toEqual([]);

  await click("Edit", '.ClusterGroups-row [aria-label="Edit"]');
  await waitFor("the group's name", () =>
    session.evaluate<boolean>(
      `document.querySelector(${JSON.stringify(NAME)})?.value === ${JSON.stringify(GROUP)}`,
    ),
  );
  await captureMetrics(session, "cluster-groups-manage");
  await type(NAME, "Renamed");
  await click("the pink swatch", `${FORM} [aria-label="pink"]`);
  await click("Save", `${FORM} button`, "Save");
  await listed(["Renamed"]);
  expect(
    await session.evaluate<string>(
      `getComputedStyle(document.querySelector(".ClusterGroups-row .ClusterGroups-dot")).backgroundColor`,
    ),
  ).toBe("rgb(214, 92, 163)");

  await click("Remove", '.ClusterGroups-row [aria-label="Remove"]');
  await click("the confirmation", ".ConfirmDialog button", "Remove");
  await listed([]);

  await waitFor("the form of a new group", () =>
    session.evaluate<boolean>(`document.querySelector(${JSON.stringify(NAME)})?.value === ""`),
  );
  await type(NAME, GROUP);
  await click("Select all", `${FORM} .Checkbox input`);
  await click("Save", `${FORM} button`, "Save");
  await listed([GROUP]);
  await openCatalog();
  await waitFor("the group in the row", async () => (await cell()) === GROUP);
});

it("offers the groups in use, and keeps the group when the window reloads", async () => {
  await session.evaluate("globalThis.beforeReload = true; setTimeout(() => location.reload(), 0)");
  await waitFor("the reloaded window", () =>
    session.evaluate<boolean>("globalThis.beforeReload === undefined"),
  );
  await openCatalog();
  await waitFor("the group read again", async () => (await cell()) === GROUP);
  await openDialog();
  expect(await dialogColourViolations(session, undefined, "ClusterGroups")).toEqual([]);
  expect(
    await session.evaluate<string[]>(
      `[...document.querySelectorAll('.ClusterGroups-button[aria-pressed="true"]')].map((node) => node.textContent)`,
    ),
  ).toEqual([GROUP]);
  await save("");
});

it("logs no error in any of that", () => {
  expect(errors.drain()).toEqual([]);
});
