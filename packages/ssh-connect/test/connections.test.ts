import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { Connections } from "../src/main/connections";
import { createGateway } from "../src/main/gateway";
import { startSsh } from "../src/main/remote";

vi.mock("../src/main/remote", async (original) => ({
  ...(await original<typeof import("../src/main/remote")>()),
  startSsh: vi.fn(),
}));
vi.mock("../src/main/gateway", () => ({ createGateway: vi.fn() }));

const profile = { destination: "test-host", kubeconfig: "/configs/test" };
const context = "development";
const remove = vi.fn();
const register = vi.fn(() => remove);
let connections = new Connections(register);

function processDouble() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stderr: new PassThrough(),
    stdout: new PassThrough(),
    kill: vi.fn(),
  });
  vi.mocked(startSsh).mockReturnValueOnce(child as unknown as ReturnType<typeof startSsh>);
  return child;
}

function gatewayDirectory(): string {
  const call = vi.mocked(createGateway).mock.calls[0];
  if (!call) throw new Error("Expected the session to create a gateway");
  return call[0];
}

afterEach(() => {
  connections.dispose();
  vi.resetAllMocks();
  connections = new Connections(register);
});

it("lists contexts from a successful SSH command", async () => {
  const child = processDouble();
  const result = connections.contexts(profile);
  child.stdout.write('["development",');
  child.stdout.write('"staging"]');
  child.emit("close", 0);
  await expect(result).resolves.toEqual(["development", "staging"]);
});

it.each(["invalid JSON", "{}"])("rejects an invalid context list (%s)", async (reply) => {
  const child = processDouble();
  const result = connections.contexts(profile);
  child.stdout.write(reply);
  child.emit("close", 0);
  await expect(result).rejects.toThrow("did not return a context list");
});

it.each(["ready", "ready-forbidden"])(
  "registers one session and cleans it up (%s)",
  async (reply) => {
    const child = processDouble();
    vi.mocked(createGateway).mockResolvedValue({ path: "/test/config", context });
    const result = connections.connect(profile, context);
    await expect(connections.connect(profile, context)).resolves.toEqual({ phase: "connecting" });
    child.stdout.write(`${reply}\n`);
    const status = await result;
    expect(status.phase).toBe("connected");
    if (reply === "ready-forbidden") expect(status.message).toContain("403");
    else expect(status.message).toBeUndefined();
    expect(register).toHaveBeenCalledOnce();
    expect(connections.status(profile, context)).toEqual(status);
    const directory = gatewayDirectory();
    expect(existsSync(directory)).toBe(true);
    connections.disconnect(profile, context);
    child.emit("close", 0);
    expect(remove).toHaveBeenCalledOnce();
    expect(existsSync(directory)).toBe(false);
    expect(connections.status(profile, context)).toEqual({ phase: "disconnected" });
  },
);

it("cleans up a failed catalog registration and clears failure on disconnect", async () => {
  const child = processDouble();
  vi.mocked(createGateway).mockResolvedValue({ path: "/test/config", context });
  register.mockImplementationOnce(() => {
    throw new Error("catalog unavailable");
  });
  const result = connections.connect(profile, context);
  child.stdout.write("ready\n");
  await expect(result).resolves.toMatchObject({
    phase: "failed",
    message: expect.stringContaining("catalog"),
  });
  child.emit("close", 0);
  const directory = gatewayDirectory();
  expect(existsSync(directory)).toBe(false);
  expect(remove).not.toHaveBeenCalled();
  connections.disconnect(profile, context);
  expect(connections.status(profile, context)).toEqual({ phase: "disconnected" });
});

it("rejects operations after disposal without starting OpenSSH", async () => {
  connections.dispose();
  await expect(connections.contexts(profile)).rejects.toThrow();
  await expect(connections.connect(profile, context)).rejects.toThrow();
  expect(startSsh).not.toHaveBeenCalled();
});

it("disposes active sessions and removes their catalog entries and temporary files", async () => {
  const child = processDouble();
  vi.mocked(createGateway).mockResolvedValue({ path: "/test/config", context });
  const result = connections.connect(profile, context);
  child.stdout.write("ready\n");
  await expect(result).resolves.toMatchObject({ phase: "connected" });
  const directory = gatewayDirectory();
  expect(existsSync(directory)).toBe(true);

  connections.dispose();
  connections.dispose();
  expect(remove).toHaveBeenCalledOnce();
  expect(child.stdin.writableEnded).toBe(true);
  expect(existsSync(directory)).toBe(false);
  expect(connections.status(profile, context)).toEqual({ phase: "disconnected" });
  child.emit("close", 0);
  await expect(connections.connect(profile, context)).rejects.toThrow();
});

it("aborts a pending context request when disposed", async () => {
  const child = processDouble();
  const result = connections.contexts(profile);
  connections.dispose();
  expect(child.stdin.writableEnded).toBe(true);
  child.stdout.write('["development"]');
  child.emit("close", 0);
  await expect(result).rejects.toThrow();
});

it("closes the SSH process when its context list exceeds the response limit", async () => {
  const child = processDouble();
  const result = connections.contexts(profile);
  child.stdout.write("x".repeat(65_537));
  await expect(result).rejects.toThrow("invalid response");
  expect(child.stdin.writableEnded).toBe(true);
  child.emit("close", 1);
});

it("ends a stalled SSH command and terminates it after the grace period", async () => {
  vi.useFakeTimers();
  const child = processDouble();
  try {
    const result = expect(connections.contexts(profile)).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(45_000);
    await result;
    expect(child.stdin.writableEnded).toBe(true);
    expect(child.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  } finally {
    child.emit("close", 1);
    vi.useRealTimers();
  }
});

it("removes the closed session even when catalog removal throws", async () => {
  const child = processDouble();
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    vi.mocked(createGateway).mockResolvedValue({ path: "/test/config", context });
    remove.mockImplementationOnce(() => {
      throw new Error("already removed");
    });
    const result = connections.connect(profile, context);
    child.stdout.write("ready\n");
    await expect(result).resolves.toMatchObject({ phase: "connected" });
    child.emit("close", 1);
    await Promise.resolve();
    expect(connections.status(profile, context).phase).toBe("failed");
    expect(existsSync(gatewayDirectory())).toBe(false);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("catalog entry"));
  } finally {
    warning.mockRestore();
  }
});

async function connected(name?: string) {
  const child = processDouble();
  vi.mocked(createGateway).mockResolvedValue({ path: "/test/config", context });
  const result = connections.connect(profile, context, name);
  child.stdout.write("ready\n");
  await result;
  return child;
}

it("registers the chosen name and falls back to the context and destination", async () => {
  const child = await connected("Testing");
  expect(register).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Testing" }));
  await connections.connect(profile, context);
  expect(register).toHaveBeenLastCalledWith(
    expect.objectContaining({ name: "development · test-host" }),
  );
  child.emit("close", 0);
});

it("renames a connected session without opening SSH again", async () => {
  const child = await connected("Testing");
  await expect(connections.connect(profile, context, "Staging")).resolves.toMatchObject({
    phase: "connected",
  });
  expect(startSsh).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledOnce();
  expect(register).toHaveBeenCalledTimes(2);
  await connections.connect(profile, context, "Staging");
  expect(register).toHaveBeenCalledTimes(2);
  child.emit("close", 0);
});

it("closes the session when the renamed cluster cannot be registered", async () => {
  const child = await connected("Testing");
  register.mockImplementationOnce(() => {
    throw new Error("catalog unavailable");
  });
  await expect(connections.connect(profile, context, "Staging")).resolves.toMatchObject({
    phase: "failed",
    message: expect.stringContaining("catalog"),
  });
  expect(child.stdin.writableEnded).toBe(true);
  expect(existsSync(gatewayDirectory())).toBe(false);
  child.emit("close", 0);
});
