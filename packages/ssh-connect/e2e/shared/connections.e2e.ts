import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { get } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Connections } from "../../src/main/connections";
import { sshArguments } from "../../src/main/remote";

vi.mock("../../src/main/ssh-executable", () => ({
  get sshExecutable() {
    return join(directory, "ssh");
  },
}));

const context = "test context ' with spaces";
const kubeconfig = "/synthetic/kube config ' with spaces";
const profile = { destination: "vm-a", kubeconfig, useAgent: false };
const second = { ...profile, destination: "vm-b" };

const fakeSsh = `
const { createServer } = require("node:http");
const { writeFileSync } = require("node:fs");
const args = process.argv.slice(2);
const destination = args[args.indexOf("--") + 1];
const forward = args.indexOf("-L");
if (destination === "unknown") {
  console.error("Host key verification failed.");
  process.exit(255);
}
if (destination === "changed") {
  console.error("WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!");
  process.exit(255);
}
if (destination === "key") {
  console.error("Permission denied (publickey).");
  process.exit(255);
}
if (destination === "unreadable" || destination === "insecure" || destination === "unauthorized") {
  console.log({ unreadable: "kubeconfig", insecure: "tls", unauthorized: "authentication" }[destination]);
  process.exit(1);
}
if (forward < 0) {
  console.log(JSON.stringify([${JSON.stringify(context)}]));
  process.exit(0);
}
if (destination === "no-forward") {
  console.log("ready");
  process.stdin.resume();
  process.stdin.on("end", () => process.exit(0));
  return;
}
const local = args[forward + 1].split(":")[0];
const server = createServer((request, response) => {
  if (request.headers.authorization || request.headers["impersonate-user"]) {
    response.writeHead(500).end();
  } else if (request.url.includes("secrets")) {
    response.writeHead(403).end();
  } else if (request.url.includes("watch=true")) {
    response.writeHead(200).write(destination);
  } else {
    response.writeHead(200).end(destination);
  }
});
server.listen(local, () => {
  writeFileSync(process.env.TEST_SSH_DIR + "/" + destination, String(process.pid));
  console.log("ready");
});
process.stdin.resume();
process.stdin.on("end", () => process.exit(0));
`;

let directory: string;
let connections: Connections;
let registered: Map<string, { name: string; path: string }>;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "ssh-test-"));
  writeFileSync(join(directory, "ssh"), `#!/usr/bin/env node\n${fakeSsh}`, { mode: 0o700 });
  vi.stubEnv("TEST_SSH_DIR", directory);
  registered = new Map();
  connections = new Connections(({ id, name, path }) => {
    expect(registered.has(id)).toBe(false);
    registered.set(id, { name, path });
    return () => registered.delete(id);
  });
});

afterEach(() => {
  connections.dispose();
  vi.unstubAllEnvs();
  rmSync(directory, { force: true, recursive: true });
});

function endpoint(destination: string) {
  const entry = [...registered.values()].find(({ name }) => name.endsWith(destination));
  if (!entry) throw new Error("No session registered");
  const config = JSON.parse(readFileSync(entry.path, "utf8"));
  const cluster = config.clusters[0].cluster;
  return {
    path: entry.path,
    server: cluster.server as string,
    ca: Buffer.from(cluster["certificate-authority-data"], "base64"),
    token: config.users[0].user.token as string,
  };
}

async function fetchLocal(
  session: ReturnType<typeof endpoint>,
  path: string,
  token?: string,
  ca: Buffer | undefined = session.ca,
) {
  return new Promise<{ status?: number; body: string }>((resolve, reject) => {
    get(
      session.server + path,
      {
        ca,
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          "impersonate-user": "invalid",
        },
        agent: false,
      },
      (reply) => {
        let body = "";
        reply.setEncoding("utf8").on("data", (part: string) => {
          body += part;
        });
        reply.on("end", () => resolve({ status: reply.statusCode, body }));
        reply.on("error", reject);
      },
    ).on("error", reject);
  });
}

it("enforces strict SSH host verification and passes paths and contexts as shell literals", () => {
  const args = sshArguments({ ...profile, identityFile: "/synthetic/private key" }, context);
  expect(args).toEqual(
    expect.arrayContaining([
      "StrictHostKeyChecking=yes",
      "VerifyHostKeyDNS=no",
      "UpdateHostKeys=no",
      "BatchMode=yes",
      "IdentityAgent=none",
      "IdentitiesOnly=yes",
      "ControlPath=none",
      "/synthetic/private key",
    ]),
  );
  expect(args.at(-1)).toContain("'/synthetic/kube config '\\'' with spaces'");
  expect(args.at(-1)).toContain("'test context '\\'' with spaces'");
});

it("authorizes each HTTPS session, preserves resource denials and closes a watch on disconnect", async () => {
  expect(await connections.contexts(profile)).toEqual([context]);
  expect(await connections.connect(profile, context)).toMatchObject({ phase: "connected" });
  expect(await connections.connect(profile, context)).toMatchObject({ phase: "connected" });
  expect(await connections.connect(second, context)).toMatchObject({ phase: "connected" });
  expect(registered.size).toBe(2);
  const a = endpoint("vm-a");
  const b = endpoint("vm-b");
  expect(statSync(a.path).mode & 0o777).toBe(0o600);
  expect(a.server).not.toBe(b.server);
  expect(a.token).not.toBe(b.token);
  await expect(fetchLocal(a, "/api", a.token, Buffer.alloc(0))).rejects.toThrow(/certificate/iu);
  await expect(fetchLocal(a, "/api")).resolves.toMatchObject({ status: 401 });
  await expect(fetchLocal(a, "/api", b.token)).resolves.toMatchObject({ status: 401 });
  await expect(fetchLocal(a, "/api", a.token)).resolves.toEqual({ status: 200, body: "vm-a" });
  await expect(fetchLocal(a, "/api/v1/secrets", a.token)).resolves.toMatchObject({ status: 403 });
  await new Promise<void>((resolve, reject) => {
    get(
      `${a.server}/api/v1/pods?watch=true`,
      {
        ca: a.ca,
        headers: { authorization: `Bearer ${a.token}` },
        agent: false,
      },
      (reply) => {
        reply.on("error", () => {});
        reply.on("close", resolve);
        reply.once("data", () => connections.disconnect(profile, context));
      },
    ).on("error", reject);
  });
  expect(connections.status(profile, context).phase).toBe("disconnected");
  expect(existsSync(a.path)).toBe(false);
  await expect(fetchLocal(a, "/api", a.token)).rejects.toThrow(/ECONNREFUSED/u);
  await expect(fetchLocal(b, "/api", b.token)).resolves.toEqual({ status: 200, body: "vm-b" });
  connections.dispose();
  expect(registered.size).toBe(0);
  expect(existsSync(b.path)).toBe(false);
}, 15_000);

it.each([
  ["no-forward", /socket forwarding/u],
  ["unknown", /host identity/u],
  ["changed", /host identity/u],
  ["key", /public-key authentication/u],
  ["unreadable", /remote kubeconfig/u],
  ["insecure", /certificate verification/u],
  ["unauthorized", /HTTP 401/u],
])("reports a sanitized error for %s", async (destination, message) => {
  expect(await connections.connect({ ...profile, destination }, context)).toEqual({
    phase: "failed",
    message: expect.stringMatching(message),
  });
  expect(registered.size).toBe(0);
});

it("refuses an explicitly selected identity that is unavailable", async () => {
  const missing = { ...profile, identityFile: join(directory, "missing key") };
  await expect(connections.contexts(missing)).rejects.toThrow(/identity is unavailable/u);
  expect(await connections.connect(missing, context)).toMatchObject({
    phase: "failed",
    message: expect.stringMatching(/identity is unavailable/u),
  });
  expect(registered.size).toBe(0);
});

it("removes a lost session and reconnects with a fresh local credential and the same catalog ID", async () => {
  await connections.connect(profile, context);
  const [id] = registered.keys();
  const old = endpoint("vm-a");
  process.kill(Number(readFileSync(join(directory, profile.destination), "utf8")), "SIGTERM");
  await vi.waitFor(() => expect(connections.status(profile, context).phase).toBe("failed"));
  expect(registered.size).toBe(0);
  expect(existsSync(old.path)).toBe(false);
  expect(await connections.connect(profile, context)).toMatchObject({ phase: "connected" });
  expect([...registered.keys()]).toEqual([id]);
  expect(endpoint("vm-a").token).not.toBe(old.token);
}, 15_000);
