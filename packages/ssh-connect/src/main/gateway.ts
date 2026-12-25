import { execFile } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { type IncomingHttpHeaders, request } from "node:http";
import { createServer } from "node:https";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const excluded = [
  "authorization",
  "connection",
  "cookie",
  "host",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "set-cookie",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];

function forwarded(headers: IncomingHttpHeaders): IncomingHttpHeaders {
  const hopByHop = new Set([
    ...excluded,
    ...(headers.connection ?? "")
      .toLowerCase()
      .split(",")
      .map((part) => part.trim()),
  ]);
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([key]) =>
        !hopByHop.has(key) && !key.startsWith("impersonate-") && !key.startsWith("x-remote-"),
    ),
  );
}

export async function createGateway(directory: string, socketPath: string, signal: AbortSignal) {
  const forwardedApi = await new Promise<boolean>((resolve) => {
    const probe = request({ socketPath, path: "/api", signal, agent: false }, (response) => {
      response.resume();
      resolve(response.statusCode === 200 || response.statusCode === 403);
    });
    probe.once("error", () => resolve(false));
    probe.setTimeout(5_000, () => probe.destroy());
    probe.end();
  });
  signal.throwIfAborted();
  if (!forwardedApi) {
    throw new Error("SSH socket forwarding could not reach the remote Kubernetes proxy.");
  }

  const certPath = join(directory, "certificate");
  const keyPath = join(directory, "key");
  try {
    await exec(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "365",
        "-subj",
        "/CN=127.0.0.1",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
        "-keyout",
        keyPath,
        "-out",
        certPath,
      ],
      { timeout: 10_000, signal, windowsHide: true },
    );
  } catch {
    throw new Error("Could not create the local TLS certificate. Check that OpenSSL is installed.");
  }
  const [cert, key] = await Promise.all([readFile(certPath), readFile(keyPath)]);
  await rm(keyPath);
  signal.throwIfAborted();
  const token = randomBytes(32).toString("base64url");
  const expected = Buffer.from(`Bearer ${token}`);
  const server = createServer({ cert, key }, (incoming, response) => {
    const provided = Buffer.from(incoming.headers.authorization ?? "");
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      response.writeHead(401).end();
      return;
    }
    if (!incoming.url?.startsWith("/") || incoming.url.startsWith("//")) {
      response.writeHead(400).end();
      return;
    }
    const upstream = request(
      {
        socketPath,
        path: incoming.url,
        method: incoming.method,
        headers: forwarded(incoming.headers),
        agent: false,
      },
      (reply) => {
        response.writeHead(reply.statusCode ?? 502, forwarded(reply.headers));
        reply.on("error", () => response.destroy());
        reply.pipe(response);
      },
    );
    upstream.on("error", () => {
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end();
    });
    incoming.on("error", () => upstream.destroy());
    response.on("close", () => upstream.destroy());
    incoming.pipe(upstream);
  });
  const close = () => {
    server.close();
    server.closeAllConnections();
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ host: "127.0.0.1", port: 0, signal }, resolve);
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Could not open the local HTTPS listener.");
    const name = "ssh-connect";
    const path = join(directory, "config");
    await writeFile(
      path,
      JSON.stringify({
        apiVersion: "v1",
        kind: "Config",
        clusters: [
          {
            name,
            cluster: {
              server: `https://127.0.0.1:${address.port}`,
              "certificate-authority-data": cert.toString("base64"),
            },
          },
        ],
        contexts: [{ name, context: { cluster: name, user: name } }],
        "current-context": name,
        users: [{ name, user: { token } }],
      }),
      { mode: 0o600, flag: "wx" },
    );
    signal.throwIfAborted();
    return { path, context: name };
  } catch (error) {
    close();
    throw error;
  }
}
