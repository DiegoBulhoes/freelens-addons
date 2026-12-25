import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Session } from "../../../../build/e2e/cdp";
import { designViolations } from "../../../../build/e2e/design";
import {
  clickWhenShown,
  type ErrorLog,
  hoverForTooltip,
  openWorkbench,
  waitFor,
} from "../../../../build/e2e/freelens";
import {
  closeDrawer as closeDrawerOf,
  drawerOpen,
  openRow as openRowOf,
} from "../support/cert-manager";
import { DRAWER, drawerIcon } from "../support/lists";

// [page, list section, drawer section, facts it must hold, title-bar icons]
const LISTS: [page: string, list: string, section: string, facts: string[], icons: string[]][] = [
  [
    "cert-manager-certificates",
    "cert-manager-certificates",
    "cert-manager-certificate",
    ["Namespace", "Issuer", "Names", "Secret", "Lifetime", "Renew now"],
    ["autorenew"],
  ],
  [
    "cert-manager-issuers",
    "cert-manager-issuers",
    "cert-manager-issuer",
    ["Kind", "Type", "State"],
    [],
  ],
  [
    "cert-manager-unmanaged",
    "served",
    "cert-manager-served",
    ["Namespace", "Hosts", "Secret", "Certificate", "Host list"],
    [],
  ],
  [
    "cert-manager-unmanaged",
    "secrets",
    "cert-manager-secret",
    [
      "Namespace",
      "Type",
      "Created",
      "Served by",
      "Gateway listeners",
      "cert-manager annotations",
      "Host list",
    ],
    [],
  ],
];

describe("opening a row of each cert-manager list", () => {
  let session: Session;
  let frame: number;
  let errors: ErrorLog;

  beforeAll(async () => {
    ({ session, frame, errors } = await openWorkbench());
    errors.drain();
  }, 180_000);

  afterAll(() => session?.close());

  const openRow = (page: string, list: string, section: string, predicate?: string) =>
    openRowOf(session, frame, page, list, section, predicate);

  const closeDrawer = (section: string) => closeDrawerOf(session, frame, section);

  it.each(LISTS)(
    "opens %s's %s rows in a drawer, with its facts and its actions in the title bar",
    async (page, list, section, facts, icons) => {
      await openRow(page, list, section);

      const terms = await session.evaluate<string[]>(
        `[...document.querySelectorAll('${DRAWER} [data-section="${section}"] .CertManager-facts dt')].map((each) => each.textContent)`,
        frame,
      );

      expect(terms).toEqual(expect.arrayContaining(facts));

      for (const icon of icons) {
        const present = drawerIcon(icon);

        expect(await session.evaluate<boolean>(`Boolean(${present})`, frame), icon).toBe(true);
        await session.evaluate(`${present}.setAttribute("data-hovered", "")`, frame);
        expect(await hoverForTooltip(session, frame, `${DRAWER} [data-hovered]`), icon).toMatch(
          /\w/,
        );
        await session.evaluate(
          `(() => {
            const icon = document.querySelector('${DRAWER} [data-hovered]');
            for (const type of ["pointerleave", "pointerout", "mouseleave", "mouseout"]) icon?.dispatchEvent(new MouseEvent(type, { bubbles: true }));
            icon?.removeAttribute("data-hovered");
          })()`,
          frame,
        );
        await new Promise((resolve) => setTimeout(resolve, 600));
      }

      const buttons = await session.evaluate<string[]>(
        `[...document.querySelectorAll('${DRAWER} .CertManager button')].filter((each) => !each.title).map((each) => each.textContent.trim())`,
        frame,
      );

      expect(buttons, "buttons in the drawer without a tooltip").toEqual([]);
      expect(await designViolations(session, frame, "CertManager")).toEqual([]);
      await closeDrawer(section);
    },
    90_000,
  );

  it.each([
    [
      "cert-manager-certificates",
      "cert-manager-certificates",
      "cert-manager-certificate",
      "each.querySelector('.CertManager-status')?.textContent.includes('Not ready')",
    ],
    [
      "cert-manager-certificates",
      "cert-manager-certificates",
      "cert-manager-certificate",
      "each.querySelector('.CertManager-status')?.textContent.includes('Renewal failing')",
    ],
    [
      "cert-manager-issuers",
      "cert-manager-issuers",
      "cert-manager-issuer",
      "each.dataset.state === 'failed'",
    ],
    [
      "cert-manager-unmanaged",
      "served",
      "cert-manager-served",
      "each.dataset.state === 'unmanaged'",
    ],
  ])(
    "draws a failing row of %s in a drawer that keeps the standard",
    async (page, list, section, predicate) => {
      await openRow(page, list, section, predicate);

      expect(await designViolations(session, frame, "CertManager")).toEqual([]);
      await closeDrawer(section);
    },
    90_000,
  );

  const exactCell = (name: string) =>
    `[...each.querySelectorAll("td")].some((cell) => cell.textContent.trim() === ${JSON.stringify(name)})`;

  const facts = async (section: string) => {
    const entries = await session.evaluate<[string, string][]>(
      `[...document.querySelectorAll('${DRAWER} [data-section="${section}"] .CertManager-facts dt')]
        .map((term) => [term.textContent.trim(), term.nextElementSibling.textContent.trim()])`,
      frame,
    );

    return new Map(entries);
  };

  it("describes a missing TLS Secret without linking to it", async () => {
    const section = "cert-manager-served";
    await openRow("cert-manager-unmanaged", "served", section, exactCell("missing-secret"));
    try {
      const shown = await waitFor("the missing Secret verdict", async () => {
        const current = await facts(section);
        return current.get("Secret") === "nowhere-tls (does not exist)" ? current : undefined;
      });
      expect(shown.get("Hosts")).toBe("missing.demo.test");
      expect(shown.get("Certificate")).toBe("None writes this Secret");
      expect(
        await session.evaluate<boolean>(
          `[...document.querySelectorAll('${DRAWER} [data-section="${section}"] button')].some((link) => link.textContent.trim() === "nowhere-tls")`,
          frame,
        ),
      ).toBe(false);
    } finally {
      await closeDrawer(section);
    }
  }, 90_000);

  it("follows the managed Ingress's certificate link to the matching certificate drawer", async () => {
    const section = "cert-manager-served";
    await openRow("cert-manager-unmanaged", "served", section, exactCell("managed"));
    expect((await facts(section)).get("Certificate")).toBe("managed-tls");

    await clickWhenShown(
      session,
      frame,
      `${DRAWER} [data-section="${section}"] button[title="Opens managed-tls in the certificates page"]`,
      "managed-tls",
    );
    await drawerOpen(session, frame, "cert-manager-certificate");
    try {
      const shown = await facts("cert-manager-certificate");
      expect(shown.get("Namespace")).toBe("demo");
      expect(shown.get("Secret")).toBe("managed-tls");
      expect(
        await session.evaluate<string | null>(
          "new URLSearchParams(location.search).get('name')",
          frame,
        ),
      ).toBe("managed-tls");
    } finally {
      await closeDrawer("cert-manager-certificate");
    }
  }, 90_000);

  it("links a manually managed Secret back to its exact Ingress in the host list", async () => {
    const section = "cert-manager-secret";
    await openRow("cert-manager-unmanaged", "secrets", section, exactCell("hand-made-tls"));
    const shown = await facts(section);
    expect(shown.get("Namespace")).toBe("demo");
    expect(shown.get("Type")).toBe("kubernetes.io/tls");
    expect(shown.get("Served by")).toBe("unmanaged");
    expect(shown.get("cert-manager annotations")).toBe("None");

    await clickWhenShown(
      session,
      frame,
      `${DRAWER} [data-section="${section}"] button`,
      "unmanaged",
    );
    await waitFor("the host Ingress list filtered to unmanaged", async () =>
      (await session.evaluate<boolean>(
        `location.pathname.endsWith("/ingresses") && new URLSearchParams(location.search).get("search") === "unmanaged" && !document.querySelector('${DRAWER} [data-section="${section}"]')`,
        frame,
      ))
        ? true
        : undefined,
    );
  }, 90_000);

  it("opens every drawer without logging an error", () => {
    const logged = errors.drain();

    for (const error of logged) console.log(`  ${error.source}: ${error.text.slice(0, 200)}`);

    expect(logged).toEqual([]);
  });
});
