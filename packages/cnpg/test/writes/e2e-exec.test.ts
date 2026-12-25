import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

import { execIn } from "../../../../build/e2e/writes";

class ExecSocket {
  static current: ExecSocket;
  onmessage?: (event: { data: ArrayBufferLike }) => void;
  onclose?: (event: { wasClean: boolean; code: number; reason: string }) => void;

  constructor() {
    ExecSocket.current = this;
  }

  frame(channel: number, text: string) {
    this.onmessage?.({ data: Uint8Array.of(channel, ...new TextEncoder().encode(text)).buffer });
  }

  close(code = 1000, reason = "") {
    this.onclose?.({ wasClean: code === 1000, code, reason });
  }
}

function exec() {
  return execIn(
    {
      evaluate: async <T>(expression: string) =>
        runInNewContext(expression, {
          WebSocket: ExecSocket,
          location: { origin: "http://localhost" },
          TextDecoder,
          setTimeout,
          clearTimeout,
        }) as Promise<T>,
    },
    1,
    "databases",
    "orders-db-1",
    "postgres",
    ["psql"],
  );
}

it("returns stdout for a successful command", async () => {
  const result = exec();

  ExecSocket.current.frame(1, "SELECT 1\n");
  ExecSocket.current.frame(3, JSON.stringify({ status: "Success" }));
  ExecSocket.current.close();

  await expect(result).resolves.toBe("SELECT 1\n");
});

it("rejects a nonzero command with Kubernetes status and stderr", async () => {
  const result = exec();

  ExecSocket.current.frame(2, "relation does not exist");
  ExecSocket.current.frame(
    3,
    JSON.stringify({
      status: "Failure",
      reason: "NonZeroExitCode",
      details: { causes: [{ reason: "ExitCode", message: "1" }] },
    }),
  );
  ExecSocket.current.close();

  await expect(result).rejects.toThrow(/orders-db-1: exit code 1 .*relation does not exist/);
});

it("rejects an interrupted stream instead of returning partial stdout", async () => {
  const result = exec();

  ExecSocket.current.frame(1, "partial");
  ExecSocket.current.close(1006, "connection interrupted");

  await expect(result).rejects.toThrow(/orders-db-1: WebSocket closed .*connection interrupted/);
});

it("rejects a clean close without a command status", async () => {
  const result = exec();

  ExecSocket.current.close();

  await expect(result).rejects.toThrow(/without completing the stream/);
});
