import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createGateway } from "../src/main/gateway";

let directory: string;
let socketPath: string;
let controller: AbortController;
let upstream: ReturnType<typeof createServer> | undefined;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "ssh-gateway-test-"));
  socketPath = join(directory, "api");
  controller = new AbortController();
});

afterEach(async () => {
  controller.abort();
  try {
    await stopUpstream();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

async function startUpstream(probeStatus: number, stream?: (response: ServerResponse) => void) {
  const received: Array<{
    method: string | undefined;
    url: string | undefined;
    headers: IncomingHttpHeaders;
    body: string;
  }> = [];
  const server = createServer(async (incoming, response) => {
    if (incoming.url === "/api") {
      response.writeHead(probeStatus).end();
      return;
    }

    if (stream) {
      stream(response);
      return;
    }

    let body = "";
    incoming.setEncoding("utf8");
    for await (const chunk of incoming) body += chunk;

    received.push({ method: incoming.method, url: incoming.url, headers: incoming.headers, body });
    response
      .writeHead(201, {
        connection: "close, x-upstream-only",
        "x-upstream-only": "discarded",
        "set-cookie": "upstream=discarded",
        "content-type": "application/json",
      })
      .end('{"kind":"ConfigMap"}');
  });
  upstream = server;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, resolve);
  });
  return received;
}

async function stopUpstream() {
  if (!upstream?.listening) return;
  const server = upstream;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    server.closeAllConnections();
  });
}

async function openGateway() {
  const gateway = await createGateway(directory, socketPath, controller.signal);
  const config = JSON.parse(await readFile(gateway.path, "utf8"));
  const cluster = config.clusters[0].cluster;
  return {
    ...gateway,
    config,
    ca: Buffer.from(cluster["certificate-authority-data"], "base64"),
    server: new URL(cluster.server),
    token: config.users[0].user.token as string,
  };
}

function send(
  gateway: Awaited<ReturnType<typeof openGateway>>,
  path: string,
  headers: IncomingHttpHeaders = {},
  body = "",
  onData?: (chunk: string) => void,
) {
  return new Promise<{ status: number | undefined; headers: IncomingHttpHeaders; body: string }>(
    (resolve, reject) => {
      const incoming = request(
        gateway.server,
        {
          path,
          headers,
          method: body ? "POST" : "GET",
          ca: gateway.ca,
          agent: false,
        },
        (response) => {
          let data = "";
          response.setEncoding("utf8");
          response.on("data", (chunk) => {
            data += chunk;
            onData?.(chunk);
          });
          response.once("error", reject);
          response.once("end", () => {
            resolve({ status: response.statusCode, headers: response.headers, body: data });
          });
        },
      );
      incoming.once("error", reject);
      incoming.end(body);
    },
  );
}

it("authenticates locally and forwards the Kubernetes request over the Unix socket", async () => {
  const received = await startUpstream(200);
  const gateway = await openGateway();
  expect(gateway.server.hostname).toBe("127.0.0.1");
  expect(gateway.config["current-context"]).toBe(gateway.context);
  expect(gateway.config.contexts).toEqual([
    { name: gateway.context, context: { cluster: gateway.context, user: gateway.context } },
  ]);
  expect((await stat(gateway.path)).mode & 0o777).toBe(0o600);
  await expect(stat(join(directory, "key"))).rejects.toMatchObject({ code: "ENOENT" });

  const path = "/api/v1/namespaces/test/configmaps?dryRun=All";
  const auth = { authorization: `Bearer ${gateway.token}` };
  const wrongToken = gateway.token[0] === "a" ? "b" : "a";
  expect((await send(gateway, path)).status).toBe(401);
  expect(
    (await send(gateway, path, { authorization: `Bearer ${wrongToken}${gateway.token.slice(1)}` }))
      .status,
  ).toBe(401);
  expect((await send(gateway, "//example.invalid/api", auth)).status).toBe(400);
  expect(received).toEqual([]);

  const body = '{"kind":"ConfigMap","metadata":{"name":"example"}}';
  const reply = await send(
    gateway,
    path,
    {
      ...auth,
      connection: "close, X-Local-Only",
      "x-local-only": "discarded",
      cookie: "local=discarded",
      "impersonate-user": "discarded",
      "x-remote-user": "discarded",
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body)),
    },
    body,
  );

  expect(received).toEqual([{ method: "POST", url: path, body, headers: expect.any(Object) }]);
  expect(received[0]?.headers).toMatchObject({ "content-type": "application/json" });
  for (const header of [
    "authorization",
    "cookie",
    "impersonate-user",
    "x-local-only",
    "x-remote-user",
  ]) {
    expect(received[0]?.headers[header]).toBeUndefined();
  }
  expect(reply).toMatchObject({
    status: 201,
    body: '{"kind":"ConfigMap"}',
    headers: { "content-type": "application/json" },
  });
  expect(reply.headers["x-upstream-only"]).toBeUndefined();
  expect(reply.headers["set-cookie"]).toBeUndefined();
});

it("opens on a forbidden discovery response, reports socket loss and closes on abort", async () => {
  await startUpstream(403);
  const gateway = await openGateway();
  const auth = { authorization: `Bearer ${gateway.token}` };

  await stopUpstream();
  expect((await send(gateway, "/api/v1", auth)).status).toBe(502);

  controller.abort();
  await expect(send(gateway, "/api/v1", auth)).rejects.toMatchObject({ code: "ECONNREFUSED" });
});

it("rejects a failed discovery response before creating certificate files", async () => {
  await startUpstream(401);
  await expect(openGateway()).rejects.toThrow("SSH socket forwarding could not reach");
  await expect(stat(join(directory, "certificate"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("rejects a missing forwarding socket", async () => {
  await expect(openGateway()).rejects.toThrow("SSH socket forwarding could not reach");
});

it("preserves the abort reason before creating a local gateway", async () => {
  const reason = new Error("Connection cancelled");
  controller.abort(reason);
  await expect(openGateway()).rejects.toBe(reason);
});

it("does not create a kubeconfig when certificate generation fails", async () => {
  await startUpstream(200);
  await mkdir(join(directory, "certificate"));

  await expect(openGateway()).rejects.toThrow("Could not create the local TLS certificate");
  await expect(stat(join(directory, "config"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("preserves an existing kubeconfig when creating the gateway fails", async () => {
  await startUpstream(200);
  const configPath = join(directory, "config");
  await writeFile(configPath, "previous configuration", { mode: 0o600 });

  await expect(openGateway()).rejects.toMatchObject({ code: "EEXIST" });
  expect(await readFile(configPath, "utf8")).toBe("previous configuration");
  await expect(stat(join(directory, "key"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("ends a streamed response when the upstream socket closes after sending data", async () => {
  let stream: ServerResponse | undefined;
  await startUpstream(200, (response) => {
    stream = response;
    response.writeHead(200, { "content-type": "application/json" });
    response.write('{"type":"ADDED"}\n');
  });
  const gateway = await openGateway();
  const received: string[] = [];

  await expect(
    send(
      gateway,
      "/api/v1/pods?watch=true",
      { authorization: `Bearer ${gateway.token}` },
      "",
      (chunk) => {
        received.push(chunk);
        stream?.destroy();
      },
    ),
  ).rejects.toMatchObject({ code: "ECONNRESET" });
  expect(received.join("")).toBe('{"type":"ADDED"}\n');
});
