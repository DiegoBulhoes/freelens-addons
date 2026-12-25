import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ConnectionStatus,
  catalogName,
  readContext,
  readName,
  readProfile,
  type SshProfile,
} from "../common/profiles";
import { createGateway } from "./gateway";
import { remoteError, startSsh } from "./remote";

export function sessionId(
  profile: Pick<SshProfile, "destination" | "kubeconfig">,
  context: string,
): string {
  return createHash("sha256")
    .update(JSON.stringify([profile.destination, profile.kubeconfig, context]))
    .digest("hex");
}

function runSsh(
  signal: AbortSignal,
  ...args: Parameters<typeof startSsh>
): { output: Promise<string>; closed: Promise<string> } {
  const child = startSsh(...args);
  let stdout = "";
  let stderr = "";
  let resolveOutput: (value: string) => void;
  let rejectOutput: (error: Error) => void;
  const output = new Promise<string>((resolve, reject) => {
    resolveOutput = resolve;
    rejectOutput = reject;
  });
  function stop() {
    child.stdin.end();
    const deadline = setTimeout(() => child.kill("SIGKILL"), 3_000);
    deadline.unref();
    child.once("close", () => clearTimeout(deadline));
  }
  signal.addEventListener("abort", stop, { once: true });
  const timer = setTimeout(() => {
    rejectOutput(new Error("The SSH operation timed out."));
    stop();
  }, 45_000);
  timer.unref();
  child.stdin.on("error", () => {});
  child.stdout.setEncoding("utf8").on("data", (part: string) => {
    if (stdout.length + part.length > 65_536) {
      rejectOutput(new Error("The SSH host returned an invalid response."));
      stop();
      return;
    }
    stdout += part;
    if (args[2] && /^(ready|ready-forbidden)\r?\n/u.test(stdout)) {
      clearTimeout(timer);
      resolveOutput(stdout.trim());
    }
  });
  child.stderr.setEncoding("utf8").on("data", (part: string) => {
    stderr = (stderr + part).slice(-8192);
  });
  const closed = new Promise<string>((resolve) => {
    child.once("error", () => rejectOutput(new Error("Could not start OpenSSH.")));
    child.once("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      const message = remoteError(stdout.trim(), stderr);
      if (code === 0 && !args[2]) resolveOutput(stdout);
      else rejectOutput(new Error(message));
      resolve(message);
    });
  });
  return { output, closed };
}

interface Session {
  controller: AbortController;
  status: ConnectionStatus;
  remove?: () => void;
  directory: string;
  name: string;
  config?: { path: string; context: string };
}

type Register = (session: {
  id: string;
  name: string;
  path: string;
  context: string;
}) => () => void;

export class Connections {
  private sessions = new Map<string, Session>();
  private failures = new Map<string, ConnectionStatus>();
  private readonly lifetime = new AbortController();

  constructor(
    private readonly register: Register,
    private readonly changed: () => void = () => {},
  ) {}

  async contexts(value: unknown): Promise<string[]> {
    this.lifetime.signal.throwIfAborted();
    const { output } = runSsh(this.lifetime.signal, readProfile(value));
    const response = await output;
    this.lifetime.signal.throwIfAborted();
    let contexts: unknown;
    try {
      contexts = JSON.parse(response);
    } catch {
      throw new Error("The SSH host did not return a context list.");
    }
    if (!Array.isArray(contexts)) throw new Error("The SSH host did not return a context list.");
    return contexts.map(readContext);
  }

  status(value: unknown, selected: unknown): ConnectionStatus {
    const id = sessionId(readProfile(value), readContext(selected));
    return this.sessions.get(id)?.status ?? this.failures.get(id) ?? { phase: "disconnected" };
  }

  async connect(value: unknown, selected: unknown, title?: unknown): Promise<ConnectionStatus> {
    this.lifetime.signal.throwIfAborted();
    const profile = readProfile(value);
    const context = readContext(selected);
    const id = sessionId(profile, context);
    const name = catalogName(context, profile.destination, readName(title));
    const active = this.sessions.get(id);
    if (active) {
      this.rename(id, active, name);
      return this.status(profile, context);
    }
    const session: Session = {
      controller: new AbortController(),
      status: { phase: "connecting" },
      directory: mkdtempSync(join(tmpdir(), "freelens-ssh-")),
      name,
    };
    this.failures.delete(id);
    this.sessions.set(id, session);
    this.changed();
    const { signal } = session.controller;
    const local = join(session.directory, "socket");
    try {
      const ssh = runSsh(signal, profile, context, {
        local,
        remoteDirectory: `/tmp/freelens-ssh-${randomBytes(16).toString("hex")}`,
      });
      const ready = await ssh.output;
      void ssh.closed.then((message) => {
        if (this.sessions.get(id) === session)
          this.finish(id, session, { phase: "failed", message });
      });
      signal.throwIfAborted();
      session.config = await createGateway(session.directory, local, signal);
      signal.throwIfAborted();
      this.publish(id, session);
      session.status = {
        phase: "connected",
        message:
          ready === "ready-forbidden"
            ? "The API denied discovery (HTTP 403). The remote context's permissions still apply."
            : undefined,
      };
      this.changed();
      return session.status;
    } catch (error) {
      if (this.sessions.get(id) === session) {
        this.finish(id, session, {
          phase: "failed",
          message: error instanceof Error ? error.message : "Could not connect to the cluster.",
        });
      }
      return this.status(profile, context);
    }
  }

  disconnect(value: unknown, selected: unknown): void {
    const id = sessionId(readProfile(value), readContext(selected));
    const session = this.sessions.get(id);
    if (session) this.finish(id, session);
    this.failures.delete(id);
    this.changed();
  }

  dispose(): void {
    this.lifetime.abort();
    for (const [id, session] of this.sessions) this.finish(id, session);
    this.failures.clear();
  }

  private publish(id: string, session: Session): void {
    if (!session.config) return;
    try {
      session.remove = this.register({ id, name: session.name, ...session.config });
    } catch {
      throw new Error("Freelens could not register the connected cluster in its catalog.");
    }
  }

  private rename(id: string, session: Session, name: string): void {
    if (session.name === name) return;
    session.name = name;
    if (!session.remove) return;
    try {
      session.remove();
      session.remove = undefined;
      this.publish(id, session);
    } catch (error) {
      this.finish(id, session, { phase: "failed", message: (error as Error).message });
    }
  }

  private finish(id: string, session: Session, failure?: ConnectionStatus): void {
    this.sessions.delete(id);
    session.controller.abort();
    if (failure) this.failures.set(id, failure);
    try {
      session.remove?.();
    } catch {
      console.warn("[ssh-connect] Could not remove a catalog entry during cleanup.");
    }
    try {
      rmSync(session.directory, { recursive: true, force: true });
    } catch {
      console.warn("[ssh-connect] Could not remove temporary session files after closing access.");
    }
    this.changed();
  }
}
