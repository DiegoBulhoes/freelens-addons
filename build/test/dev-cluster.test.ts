import { runInThisContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertDevCluster, DEV_NODE } from "../e2e/freelens";

const page = {
  evaluate: async <Result>(expression: string): Promise<Result> => runInThisContext(expression),
};

const answers =
  (body: string, status = 200) =>
  async () =>
    new Response(body, { status });
const nodeList = (...names: string[]) =>
  answers(JSON.stringify({ items: names.map((name) => ({ metadata: { name } })) }));

async function refusal(): Promise<string> {
  const outcome = assertDevCluster(page, 1).then(
    () => "accepted",
    (error: Error) => error.message,
  );

  await vi.advanceTimersByTimeAsync(61_000);

  return outcome;
}

describe("the guard that keeps the suites on the dev cluster", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("accepts the dev k3s, also when its proxy answers late", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(nodeList(DEV_NODE)).mockImplementationOnce(answers("starting", 503)),
    );

    expect(await refusal()).toBe("accepted");
  });

  it.each([
    ["another cluster", ["prod-1"], "found: prod-1"],
    ["the dev node among others", [DEV_NODE, "prod-1"], `found: ${DEV_NODE}, prod-1`],
    ["a cluster without nodes", [], "found: none"],
  ])("refuses %s, naming its nodes", async (_, names, found) => {
    vi.stubGlobal("fetch", nodeList(...names));

    expect(await refusal()).toContain(found);
  });

  it.each([
    ["an HTTP error", answers("forbidden by policy", 403), "HTTP 403: forbidden by policy"],
    ["an answer with no list", answers('{"kind":"Status"}'), 'no node list in: {"kind":"Status"}'],
    ["a failed request", () => Promise.reject(new Error("proxy is down")), "proxy is down"],
  ])("refuses after %s, and says what went wrong", async (_, fetch, cause) => {
    vi.stubGlobal("fetch", fetch);

    const message = await refusal();

    expect(message).toMatch(/^refusing: cannot tell which cluster is open/);
    expect(message).toContain(cause);
  });
});
