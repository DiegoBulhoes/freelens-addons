import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Session } from "../../../../build/e2e/cdp";
import { designViolations } from "../../../../build/e2e/design";
import {
  clickSidebar,
  clickWhenShown,
  clusterItems,
  countOf,
  type ErrorLog,
  openWorkbench,
  textOf,
  waitFor,
} from "../../../../build/e2e/freelens";

// Read-only: each drawer is opened, read against the API and closed.

const APPLICATIONS = "/apis/argoproj.io/v1alpha1/namespaces/argocd/applications";
const DETAILS = ".Drawer .ArgoCDApplicationDetails";

interface ApplicationObject {
  metadata: { name: string };
  spec: {
    project?: string;
    source?: { ref?: string; repoURL?: string };
    sources?: { ref?: string; repoURL?: string }[];
  };
  status?: {
    sync?: { status?: string };
    health?: { status?: string };
    conditions?: { type?: string }[];
    resources?: unknown[];
    history?: {
      revision?: string;
      revisions?: string[];
      initiatedBy?: { automated?: boolean; username?: string };
    }[];
    summary?: { images?: string[] };
    operationState?: {
      phase?: string;
      message?: string;
      operation?: {
        initiatedBy?: { automated?: boolean; username?: string };
        sync?: {
          prune?: boolean;
          syncStrategy?: { hook?: { force?: boolean }; apply?: { force?: boolean } };
        };
      };
    };
  };
}

// podinfo has two sources, bad-revision a ComparisonError, guestbook neither.
const OPENED = ["podinfo", "bad-revision", "guestbook"];

describe("the Application drawer, read against the cluster", () => {
  let session: Session;
  let frame: number;
  let errors: ErrorLog;
  let applications: ApplicationObject[];

  beforeAll(async () => {
    ({ session, frame, errors } = await openWorkbench());
    errors.drain();
    applications = await clusterItems<ApplicationObject>(session, frame, APPLICATIONS);
  }, 180_000);

  afterAll(() => session?.close());

  const open = async (name: string) => {
    await clickSidebar(session, frame, "argocd-applications", "argocd");
    await waitFor("the Applications", async () =>
      (await countOf(session, frame, ".ArgoCDApplications .TableRow")) > 1 ? true : undefined,
    );

    const clicked = await session.evaluate<boolean>(
      `(() => {
        const row = [...document.querySelectorAll(".ArgoCDApplications .TableRow")]
          .find((each) => [...each.querySelectorAll(".TableCell")].some((cell) => cell.textContent.trim() === ${JSON.stringify(name)}));
        row?.click();
        return Boolean(row);
      })()`,
      frame,
    );

    expect(clicked, `no row named ${name}`).toBe(true);
    await waitFor(`${name}'s drawer`, async () =>
      (await countOf(session, frame, DETAILS)) > 0 ? true : undefined,
    );
  };

  const close = async () => {
    await session.evaluate(
      `[...document.querySelectorAll(".Drawer .drawer-title i.Icon")].find((each) => each.textContent.trim() === "close")?.click()`,
      frame,
    );
    await waitFor("the drawer to close", async () =>
      (await countOf(session, frame, DETAILS)) === 0 ? true : undefined,
    );
  };

  /** Each DrawerItem as [name, value], in order. */
  const items = () =>
    session.evaluate<[string, string][]>(
      `[...document.querySelectorAll(${JSON.stringify(`${DETAILS} .DrawerItem`)})].map((each) => [
        each.querySelector('.name')?.textContent.trim() ?? '',
        each.querySelector('.value')?.textContent.trim() ?? '',
      ])`,
      frame,
    );

  const titles = () =>
    session.evaluate<string[]>(
      `[...document.querySelectorAll(${JSON.stringify(`${DETAILS} .DrawerTitle`)})].map((each) => each.textContent.trim())`,
      frame,
    );

  it.each(OPENED)(
    "draws %s's drawer from what the cluster says of it, to the standard",
    async (name) => {
      const object = applications.find((each) => each.metadata.name === name);

      expect(object, `the seed has no Application ${name}`).toBeDefined();
      if (!object) return;

      await open(name);

      try {
        const drawerItems = await items();
        const facts = new Map(drawerItems);
        const sections = await titles();
        const sources = object.spec.sources?.length
          ? object.spec.sources
          : object.spec.source
            ? [object.spec.source]
            : [];
        const images = object.status?.summary?.images ?? [];
        const conditions = object.status?.conditions ?? [];
        const resources = object.status?.resources?.length ?? 0;
        const history = object.status?.history?.length ?? 0;

        expect(facts.get("Sync")).toContain(object.status?.sync?.status ?? "Unknown");
        expect(facts.get("Health")).toContain(object.status?.health?.status ?? "Unknown");
        expect(facts.get("Project")).toBe(object.spec.project ?? "default");
        expect(sections).toContain(`Sources (${sources.length})`);
        sources.forEach((source, index) => {
          const label = source.ref ? `$${source.ref}` : `Source ${index + 1}`;
          expect(facts.get(label)).toContain(source.repoURL ?? "");
        });
        expect(sections.includes("Images")).toBe(images.length > 0);
        expect(drawerItems.filter(([name]) => name === "").map(([, value]) => value)).toEqual(
          images,
        );

        expect(sections.includes("Conditions"), "Conditions").toBe(conditions.length > 0);
        for (const condition of conditions) expect([...facts.keys()]).toContain(condition.type);

        if (resources > 0) expect(sections).toContain(`Managed resources (${resources})`);
        else expect(facts.get("Managed resources")).toBe("none reported yet");

        expect(sections.includes("Deploy history"), "Deploy history").toBe(history > 0);
        expect(sections.includes("Last sync"), "Last sync").toBe(
          object.status?.operationState !== undefined,
        );
        const operation = object.status?.operationState;
        if (operation) {
          const initiatedBy = operation.operation?.initiatedBy;
          const sync = operation.operation?.sync;
          expect(facts.get("Result")).toBe(operation.phase ?? "—");
          expect(facts.get("Message")).toBe(operation.message?.trim() || undefined);
          expect(facts.get("Initiated by")).toBe(
            initiatedBy?.automated ? "automated" : (initiatedBy?.username ?? "unknown"),
          );
          expect(facts.get("Prune")).toBe(
            sync?.prune === undefined ? undefined : String(sync.prune),
          );
          expect(facts.get("Force")).toBe(
            sync?.syncStrategy?.hook?.force || sync?.syncStrategy?.apply?.force
              ? "true"
              : undefined,
          );
        }

        // A comparison error is a finding: a banner, not a muted line.
        expect(await countOf(session, frame, `${DETAILS} .ArgoCD-banner`), "banner").toBe(
          conditions.some((each) => each.type === "ComparisonError") ? 1 : 0,
        );
        expect(
          await countOf(session, frame, `${DETAILS} [data-section="application-commands"]`),
        ).toBe(1);
        expect(await designViolations(session, frame, "ArgoCD")).toEqual([]);
      } finally {
        await close();
      }
    },
    90_000,
  );

  it("shows the latest podinfo deploys first with each source revision and initiator", async () => {
    const history = applications.find((each) => each.metadata.name === "podinfo")?.status?.history;
    expect(history?.length).toBeGreaterThan(0);

    await open("podinfo");
    try {
      const actual = await session.evaluate<[string, string][]>(
        `[...document.querySelectorAll(${JSON.stringify(`${DETAILS} .TableRow`)})]
          .filter((row) => row.querySelector("code"))
          .map((row) => [...row.querySelectorAll(".TableCell")].slice(1).map((cell) => cell.textContent.trim()))`,
        frame,
      );
      const expected = [...(history ?? [])]
        .reverse()
        .slice(0, 10)
        .map((entry) => {
          const revisions = entry.revisions ?? (entry.revision ? [entry.revision] : []);
          return [
            revisions
              .map((value) => (/^[0-9a-f]{40}$/.test(value) ? value.slice(0, 7) : value))
              .join(", ") || "—",
            entry.initiatedBy?.automated ? "automated" : (entry.initiatedBy?.username ?? "—"),
          ];
        });

      expect(actual).toEqual(expected);
    } finally {
      await close();
    }
  }, 90_000);

  it("follows the Managed by and Managed resources links between child and parent", async () => {
    await open("example.kustomize-guestbook");
    try {
      await clickWhenShown(
        session,
        frame,
        `${DETAILS} button[title="Opens the Application that manages it"]`,
        "apps",
      );
      const waitForCommands = (name: string) =>
        waitFor(`${name}'s Application commands`, async () =>
          (
            await textOf(session, frame, `${DETAILS} [data-section="application-commands"]`)
          ).includes(`kubectl -n argocd get application ${name} -o yaml`)
            ? true
            : undefined,
        );

      await waitForCommands("apps");
      await clickWhenShown(session, frame, `${DETAILS} .TableRow`, "example.kustomize-guestbook");
      await waitForCommands("example.kustomize-guestbook");
    } finally {
      await close();
    }
  }, 90_000);

  it("opens every drawer without logging an error", () => {
    const logged = errors.drain();

    for (const error of logged) console.log(`  ${error.source}: ${error.text.slice(0, 200)}`);

    expect(logged).toEqual([]);
  });
});
