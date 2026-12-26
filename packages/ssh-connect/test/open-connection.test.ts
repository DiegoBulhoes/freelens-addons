import { expect, it, vi } from "vitest";
import type { ConnectionStatus } from "../src/common/profiles";
import { openConnection } from "../src/renderer/open-connection";

async function run(phase: ConnectionStatus["phase"], answer: ConnectionStatus) {
  const calls: string[] = [];
  const connect = vi.fn(async () => {
    calls.push("connect");
    return answer;
  });
  await openConnection({
    phase,
    connecting: () => calls.push("connecting"),
    connect,
    listed: async () => calls.push("listed"),
    open: () => calls.push("open"),
    fail: (message) => calls.push(message),
  });
  return calls;
}

it("connects only when needed and opens the cluster once the catalog lists it", async () => {
  await expect(run("connected", { phase: "failed" })).resolves.toEqual(["listed", "open"]);
  for (const phase of ["disconnected", "failed"] as const) {
    await expect(run(phase, { phase: "connected" })).resolves.toEqual([
      "connecting",
      "connect",
      "listed",
      "open",
    ]);
  }
});

it("tells why it could not connect, and leaves an attempt in progress alone", async () => {
  await expect(run("disconnected", { phase: "failed", message: "No key" })).resolves.toEqual([
    "connecting",
    "connect",
    "No key",
  ]);
  await expect(run("connecting", { phase: "connected" })).resolves.toEqual([]);
  await expect(run("disconnected", { phase: "connecting" })).resolves.toEqual([
    "connecting",
    "connect",
  ]);
});
