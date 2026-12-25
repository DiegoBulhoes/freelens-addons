import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nodesOf } from "../../src/renderer/api/objects/nodes";
import { execIn, failover, replicasSentinelsMiss } from "../../src/renderer/api/writes/actions";
import { named, pods, pvcs, variantOf } from "../support/fixtures";

class TestSocket {
  static opened: TestSocket[] = [];
  binaryType = "";
  onmessage?: (event: { data: ArrayBuffer }) => void;
  onerror?: () => void;
  onclose?: () => void;
  close = vi.fn();

  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    TestSocket.opened.push(this);
  }

  receive(channel: number, text: string) {
    const bytes = new TextEncoder().encode(text);
    const frame = new Uint8Array(1 + bytes.length);
    frame[0] = channel;
    frame.set(bytes, 1);
    this.onmessage?.({ data: frame.buffer });
  }
}

function start() {
  const result = execIn("databases", "cache-0", "redis", ["redis-cli", "INFO", "stats"]);
  const socket = TestSocket.opened.at(-1);
  if (!socket) throw new Error("Expected an exec socket");
  return { result, socket };
}

beforeEach(() => {
  TestSocket.opened = [];
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", TestSocket);
  vi.stubGlobal("location", { origin: "https://local.test" });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("selects the container and command in order and collects stdout from multiple frames", async () => {
  const { result, socket } = start();
  const url = new URL(socket.url);
  expect(url.origin).toBe("wss://local.test");
  expect(url.pathname).toBe("/api-kube/api/v1/namespaces/databases/pods/cache-0/exec");
  expect(url.searchParams.get("container")).toBe("redis");
  expect(url.searchParams.getAll("command")).toEqual(["redis-cli", "INFO", "stats"]);
  expect(socket.protocols).toEqual(["v4.channel.k8s.io"]);
  expect(socket.binaryType).toBe("arraybuffer");
  socket.receive(1, "one");
  socket.receive(1, " two");
  socket.receive(3, JSON.stringify({ status: "Success" }));
  socket.onclose?.();
  await expect(result).resolves.toBe("one two");
  expect(vi.getTimerCount()).toBe(0);
});

it("preserves server stderr when the command fails", async () => {
  const { result, socket } = start();
  socket.receive(2, "Missing configuration\n");
  socket.receive(3, JSON.stringify({ status: "Failure", message: "exit status 1" }));
  socket.onclose?.();
  await expect(result).rejects.toThrow("Missing configuration");
  expect(vi.getTimerCount()).toBe(0);
});

it("reports the pod on a socket error and cancels its timeout", async () => {
  const { result, socket } = start();
  socket.onerror?.();
  await expect(result).rejects.toThrow("Could not run a command in cache-0");
  expect(vi.getTimerCount()).toBe(0);
});

it("closes the nonresponding socket after fifteen seconds", async () => {
  const { result, socket } = start();
  const rejected = expect(result).rejects.toThrow("cache-0 did not answer within 15s");
  await vi.advanceTimersByTimeAsync(14_999);
  expect(socket.close).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await rejected;
  expect(socket.close).toHaveBeenCalledOnce();
});

it("refuses failover before opening a socket when the sentinels are unavailable", async () => {
  await expect(failover(named("cache-sentinel"), [])).rejects.toThrow(
    "No ready pod of cache-sentinel",
  );
  expect(TestSocket.opened).toHaveLength(0);
});

it.each([
  ["OK\r\n", true],
  ["NOGOODSLAVE No suitable replica", false],
  ["OKAY", false],
  ["", false],
] as const)("checks the exact Redis failover acknowledgement %j", async (reply, accepted) => {
  const sentinel = named("cache-sentinel");
  const result = failover(sentinel, nodesOf(sentinel, pods(), pvcs()));
  const socket = TestSocket.opened[0];
  if (!socket) throw new Error("Expected a command in a ready sentinel pod");
  socket.receive(1, reply);
  socket.receive(3, JSON.stringify({ status: "Success" }));
  socket.onclose?.();
  if (accepted) await expect(result).resolves.toBe("OK");
  else await expect(result).rejects.toThrow(reply || "the sentinel did not answer OK");
});

it("keeps a replica missing from any ready Sentinel and lists its name only once", async () => {
  const cache = named("cache");
  const sentinel = named("cache-sentinel");
  const fixturePods = pods();
  const replicas = nodesOf(cache, fixturePods, pvcs()).filter((node) => node.role === "replica");
  const [missing, present] = replicas;
  if (!missing?.pod?.status?.podIP || !present?.pod?.status?.podIP) {
    throw new Error("The seed must contain two replicas with IPs");
  }
  const presentOnly = `${present.pod.status.podIP} slave
`;
  const allReplicas = `${presentOnly}${missing.pod.status.podIP} slave
`;
  const unrelated = variantOf(sentinel, {
    spec: {
      ...sentinel.spec,
      redisSentinelConfig: { ...sentinel.spec?.redisSentinelConfig, redisReplicationName: "other" },
    },
  });
  const asked: string[] = [];
  const outcome = replicasSentinelsMiss(
    cache,
    nodesOf(cache, fixturePods, pvcs()),
    async () => [unrelated, sentinel],
    async (namespace, each) => {
      expect(namespace).toBe("redis");
      asked.push(each.spec?.redisSentinelConfig?.redisReplicationName ?? "");
      return fixturePods;
    },
  );

  for (const [index, output] of [allReplicas, presentOnly, presentOnly].entries()) {
    await vi.advanceTimersByTimeAsync(0);
    const socket = TestSocket.opened[index];
    if (!socket) throw new Error(`Missing exec for Sentinel pod ${index + 1}`);
    socket.receive(1, output);
    socket.receive(3, JSON.stringify({ status: "Success" }));
    socket.onclose?.();
  }

  await expect(outcome).resolves.toEqual([missing.name]);
  expect(asked).toEqual(["cache"]);
  expect(new Set(TestSocket.opened.map((socket) => new URL(socket.url).pathname)).size).toBe(3);
  expect(vi.getTimerCount()).toBe(0);
});
