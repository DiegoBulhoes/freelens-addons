import type { ConnectionStatus } from "../common/profiles";

/** Opens the connection's cluster, connecting first; a failure is told once and opens nothing. */
export async function openConnection(options: {
  phase: ConnectionStatus["phase"];
  connecting: () => void;
  connect: () => Promise<ConnectionStatus>;
  listed: () => Promise<unknown>;
  open: () => void;
  fail: (message: string) => void;
}): Promise<void> {
  if (options.phase === "connecting") return;
  try {
    if (options.phase !== "connected") {
      options.connecting();
      const status = await options.connect();
      if (status.phase === "connecting") return;
      if (status.phase !== "connected") {
        throw new Error(status.message ?? "Could not connect to the cluster.");
      }
    }
    await options.listed();
    options.open();
  } catch (error) {
    options.fail(error instanceof Error ? error.message : "Could not connect to the cluster.");
  }
}
