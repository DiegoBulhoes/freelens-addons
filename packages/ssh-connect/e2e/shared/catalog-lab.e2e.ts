import { access, readdir, readFile, writeFile } from "node:fs/promises";
import { get } from "node:https";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  assertDevCluster,
  clickSidebar,
  clusterFrame,
  connect,
  selectNamespace,
  waitFor,
} from "../../../../build/e2e/freelens";
import { captureMetrics } from "../../../../build/e2e/metrics";

const live = process.env.SSH_CONNECT_REAL_LAB === "1";
const namespace = process.env.SSH_LAB_NAMESPACE ?? "";
const label = "lab reader · ssh-lab";

async function watchThroughGateway(path: string) {
  const directory = (await readdir(tmpdir())).filter((name) =>
    /^freelens-ssh-(?!connect-)/u.test(name),
  );
  expect(directory).toHaveLength(1);
  const kubeconfig = JSON.parse(
    await readFile(join(tmpdir(), directory[0] ?? "", "config"), "utf8"),
  );
  const cluster = kubeconfig.clusters[0].cluster;
  return new Promise<{ closed: Promise<void> }>((resolve, reject) => {
    const request = get(
      new URL(path, cluster.server),
      {
        ca: Buffer.from(cluster["certificate-authority-data"], "base64"),
        headers: { authorization: `Bearer ${kubeconfig.users[0].user.token}` },
        agent: false,
        signal: AbortSignal.timeout(45_000),
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          reject(new Error(`Expected a watch response, got ${response.statusCode}`));
          return;
        }
        const closed = new Promise<void>((finish) => response.once("close", finish));
        response.once("error", reject);
        response.once("data", () => resolve({ closed }));
        response.resume();
      },
    );
    request.once("error", reject);
  });
}

it.runIf(live)(
  "opens a read-only kubeconfig through real SSH in the Freelens catalog",
  async () => {
    const ip = process.env.SSH_LAB_K3S_IP;
    if (!ip || !namespace.startsWith("ssh-lab-")) throw new Error("Expected a disposable SSH lab");
    const direct = await new Promise<boolean>((resolve) => {
      const socket = createConnection({ host: ip, port: Number(process.env.SSH_LAB_K3S_PORT) });
      socket.setTimeout(2_000);
      socket.once("connect", () => {
        socket.destroy();
        resolve(true);
      });
      socket.once("timeout", () => {
        socket.destroy();
        resolve(false);
      });
      socket.once("error", () => resolve(false));
    });
    expect(direct).toBe(false);

    const session = await connect();
    const navigate = (path: string) =>
      session.evaluate(
        `globalThis.FreelensExtensionApi.Renderer.Navigation.navigate(${JSON.stringify(path)})`,
      );
    const activateMenu = (text: string, selector: string) =>
      waitFor(text, () =>
        session.evaluate<boolean>(
          `(() => {
          const label = ${JSON.stringify(text)};
          const item = [...document.querySelectorAll(${JSON.stringify(selector)})].find(
            (node) => node.textContent.trim() === label && node.getBoundingClientRect().width
          );
          if (!item || item.disabled) return false;
          item.click();
          return true;
        })()`,
        ),
      );
    const action = (text: string) => activateMenu(text, "[data-testid=ssh-connect-form] button");
    const field = async (label: string, value: string) => {
      expect(
        await session.evaluate<boolean>(
          `(() => {
        const input = [...document.querySelectorAll(".SSHConnect input[aria-labelledby]")].find(
          (node) => document.getElementById(node.getAttribute("aria-labelledby"))?.textContent.trim() === ${JSON.stringify(label)}
        );
        if (!input) return false;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return true;
      })()`,
        ),
      ).toBe(true);
    };
    const openChoice = async (name: string) => {
      const opened = await session.evaluate<boolean>(`(() => {
      const label = [...document.querySelectorAll(".SSHConnect label")]
        .find((node) => node.textContent === ${JSON.stringify(name)});
      label?.control?.focus();
      label?.control?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      return Boolean(label?.control);
    })()`);
      expect(opened).toBe(true);
    };
    const savedRow = (name: string) => `[...document.querySelectorAll(".SSHConnect-row")]
      .find((row) => row.querySelector(".SSHConnect-row__name b")?.textContent === ${JSON.stringify(name)})`;
    const status = (phase: string, name = label) =>
      waitFor(
        `${name} ${phase}`,
        () =>
          session.evaluate<boolean>(
            `${savedRow(name)}?.querySelector(".SSHConnect-status").textContent.toLowerCase() === ${JSON.stringify(phase)}`,
          ),
        45_000,
      );
    const rowAction = (text: string, name = label) =>
      waitFor(`${text} on ${name}`, () =>
        session.evaluate<boolean>(`(() => {
          const button = [...(${savedRow(name)}?.querySelectorAll("button") ?? [])]
            .find((node) => [node.textContent, node.ariaLabel].includes(${JSON.stringify(text)}));
          if (!button || button.disabled) return false;
          button.click();
          return true;
        })()`),
      );
    const preferences = async () => {
      await navigate("/preferences");
      await activateMenu("@freelens-addons/ssh-connect", "a,button,[role=tab]");
      await waitFor("SSH Connect preferences", () =>
        session.evaluate<boolean>(`Boolean(document.querySelector(".SSHConnect"))`),
      );
    };
    const catalog = async () => {
      await navigate("/catalog");
      await waitFor("Clusters catalog", () =>
        session.evaluate<boolean>(`(() => {
        const tab = document.querySelector('[data-testid="entity.k8slens.dev/KubernetesCluster-tab"]');
        if (!tab) return false;
        if (tab.className.includes("selected")) return true;
        tab.click();
        return false;
      })()`),
      );
    };
    const rows = (click = false, name = label) =>
      session.evaluate<number>(`(() => {
      const matches = [...document.querySelectorAll('[class*="TableRow"]')]
        .filter((row) => row.textContent.includes(${JSON.stringify(name)}) &&
          !row.textContent.includes(${JSON.stringify(`${name}-local`)}));
      if (${click} && matches.length === 1) matches[0].click();
      return matches.length;
    })()`);

    const clusterIs = (phase: string, name = label) =>
      waitFor(`${name} ${phase} in Clusters`, () =>
        session.evaluate<boolean>(`(() => {
          const row = [...document.querySelectorAll('[class*="TableRow"]')]
            .find((node) => node.textContent.includes(${JSON.stringify(name)}));
          return [...(row?.querySelectorAll('[class*="TableCell"]') ?? [])]
            .some((cell) => cell.textContent.trim() === ${JSON.stringify(phase)});
        })()`),
      );

    try {
      await waitFor("Freelens extension API", () =>
        session.evaluate<boolean>("Boolean(globalThis.FreelensExtensionApi?.Renderer?.Navigation)"),
      );
      await preferences();
      await field("SSH server", "ssh-lab");
      await field("Remote kubeconfig", "/lab/kube config.yaml");
      await action("List contexts");
      await waitFor("remote contexts in the selector", () =>
        session.evaluate<boolean>(
          `[...document.querySelectorAll(".SSHConnect [class*='single-value']")]
          .some((node) => node.textContent === "lab alternate")`,
        ),
      );
      await openChoice("Kubernetes context");
      await activateMenu("lab reader", '[role="option"]');
      await action("Connect");
      await status("connected");
      await captureMetrics(session, "ssh-connect-preferences");

      await catalog();
      await waitFor("one SSH cluster row", async () => (await rows(true)) === 1);
      const frame = await clusterFrame(session);
      await assertDevCluster(session, frame);
      const canary = await session.evaluate<string[]>(
        `fetch(${JSON.stringify(`/api-kube/api/v1/namespaces/${namespace}/pods`)})
          .then((response) => response.json()).then((list) => list.items.map((pod) => pod.metadata.name))`,
        frame,
      );
      expect(canary).toEqual(["ssh-lab-canary"]);
      await captureMetrics(session, "ssh-connect-open-cluster");

      for (const [path, expected] of [
        [
          `/api/v1/namespaces/${namespace}/pods?watch=true&sendInitialEvents=true&resourceVersionMatch=NotOlderThan`,
          "ssh-lab-canary",
        ],
        [
          `/api/v1/namespaces/${namespace}/pods/ssh-lab-canary/log?follow=true&tailLines=1`,
          "ssh-lab-canary",
        ],
      ] as const) {
        const payload = await session.evaluate<string>(
          `(async () => {
        const response = await fetch(${JSON.stringify(`/api-kube${path}`)}, { signal: AbortSignal.timeout(10000) });
        if (!response.ok) return String(response.status);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let payload = "";
        try {
          while (payload.length < 16_384) {
            const { done, value } = await reader.read();
            if (done) return payload;
            payload += decoder.decode(value, { stream: true });
            if (payload.includes("ssh-lab-canary")) return payload;
          }
          return payload;
        } finally {
          await reader.cancel();
        }
      })()`,
          frame,
        );
        expect(payload).toContain(expected);
      }

      await clickSidebar(session, frame, "pods", "workloads");
      await selectNamespace(session, frame, namespace);
      await waitFor("the canary pod in Freelens", () =>
        session.evaluate<boolean>(`document.body.innerText.includes("ssh-lab-canary")`, frame),
      );
      await captureMetrics(session, "ssh-connect-pods");

      await preferences();
      await status("connected");
      await rowAction("Disconnect");
      await status("disconnected");
      await catalog();
      await clusterIs("disconnected");
      expect(await rows()).toBe(1);
      await captureMetrics(session, "ssh-connect-offline");
      await preferences();
      await rowAction("Edit");
      await field("Identity file", "/home/dev/.ssh/identity");
      await action("Connect");
      await status("connected");
      await catalog();
      await waitFor("one catalog entry after reconnecting", async () => (await rows()) === 1);

      const connectionRow = (selector = "") =>
        `[...document.querySelectorAll(".TableRow")].find((row) => row.textContent.includes(${JSON.stringify(label)}))${selector}`;
      const connectionState = (state: string) =>
        waitFor(`the connection ${state} in the catalog`, () =>
          session.evaluate<boolean>(
            `${connectionRow('?.querySelector(".SSHConnect-status")?.textContent')} === ${JSON.stringify(state)}`,
          ),
        );
      const connectionList = "/catalog/ssh-connect.freelens-addons/SSHConnection";
      await navigate(connectionList);
      await connectionState("Connected");
      expect(
        await session.evaluate<string>(
          `getComputedStyle(${connectionRow('.querySelector(".SSHConnect-status")')}, "::before").backgroundColor`,
        ),
      ).not.toBe("rgba(0, 0, 0, 0)");
      const contextCell = () =>
        session.evaluate<string>(
          `${connectionRow('.querySelector(".SSHConnect-hidden")')}.innerText`,
        );
      const eye = (action: string) =>
        session.evaluate(`${connectionRow(`.querySelector('[aria-label="${action}"]')`)}.click()`);
      expect(await contextCell()).not.toContain("lab reader");
      await captureMetrics(session, "ssh-connect-category");
      await eye("Show the context");
      await waitFor("the context", async () => (await contextCell()).includes("lab reader"));
      await captureMetrics(session, "ssh-connect-category-context");
      expect(await session.evaluate<string>("location.pathname")).toBe(connectionList);
      await eye("Hide the context");
      await waitFor(
        "the context hidden",
        async () => !(await contextCell()).includes("lab reader"),
      );
      await session.evaluate(
        `${connectionRow(`.querySelector('[data-testid^="icon-for-menu-actions-for-catalog-for-"]')`)}.click()`,
      );
      await activateMenu("Disconnect", "li.MenuItem");
      await connectionState("Disconnected");
      await session.evaluate(`${connectionRow('.querySelector(".TableCell")')}.click()`);
      await waitFor(
        "the cluster opened from its connection",
        () => session.evaluate<boolean>(`location.pathname.startsWith("/cluster/ssh-connect-")`),
        45_000,
      );
      await assertDevCluster(session, await clusterFrame(session));

      const path = `/api/v1/namespaces/${namespace}/pods?watch=true&sendInitialEvents=true&resourceVersionMatch=NotOlderThan`;
      const watch = await watchThroughGateway(path);
      await writeFile("/lab-control/restart", "restart\n");
      expect(
        await Promise.race([
          watch.closed.then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20_000).unref()),
        ]),
      ).toBe(true);
      await waitFor("the restarted lab bastion", async () => {
        await access("/lab-control/restarted");
        return true;
      });
      await waitFor("the page of the lost cluster left", () =>
        session.evaluate<boolean>(`location.pathname.startsWith("/catalog")`),
      );
      await preferences();
      await status("failed");
      await catalog();
      await clusterIs("disconnected");
      expect(await rows(true)).toBe(1);
      await waitFor(
        "the cluster reconnected from Clusters",
        () => session.evaluate<boolean>(`location.pathname.startsWith("/cluster/ssh-connect-")`),
        45_000,
      );
      await assertDevCluster(session, await clusterFrame(session));
      await catalog();
      await clusterIs("connected");

      await preferences();
      await activateMenu("Add connection", ".SSHConnect button");
      await field("SSH server", "ssh-lab-local");
      await field("Remote kubeconfig", "/lab/kube config.yaml");
      await action("List contexts");
      await waitFor("loopback contexts in the selector", () =>
        session.evaluate<boolean>(
          `[...document.querySelectorAll(".SSHConnect [class*='single-value']")]
            .some((node) => node.textContent === "lab alternate")`,
        ),
      );
      const loopback = "Loopback lab";
      await field("Name in the catalog", loopback);
      await action("Connect");
      await status("connected", loopback);
      await catalog();
      await waitFor("the loopback API cluster", async () => (await rows(true, loopback)) === 1);
      const loopbackFrame = await clusterFrame(session);
      await assertDevCluster(session, loopbackFrame);
      await clickSidebar(session, loopbackFrame, "pods", "workloads");
      await selectNamespace(session, loopbackFrame, namespace);
      await waitFor("the canary through the loopback API", () =>
        session.evaluate<boolean>(
          `document.body.innerText.includes("ssh-lab-canary") && document.body.innerText.includes(${JSON.stringify(loopback)})`,
          loopbackFrame,
        ),
      );
      await captureMetrics(session, "ssh-connect-loopback-pods");
    } catch (error) {
      await captureMetrics(session, "ssh-connect-lab-failure").catch(() => undefined);
      throw error;
    } finally {
      session.close();
    }
  },
  210_000,
);
