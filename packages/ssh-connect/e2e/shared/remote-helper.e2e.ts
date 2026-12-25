import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { get } from "node:http";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { sshArguments } from "../../src/main/remote";

it.runIf(process.env.SSH_CONNECT_REAL_HELPER === "1")(
  "uses real kubectl with remote CA and exec authentication, rejects the wrong TLS identity, and cleans up",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "ssh-helper-"));
    const ca = join(directory, "api-ca.pem");
    const key = join(directory, "api-key.pem");
    const remoteDirectory = join(directory, "remote proxy");
    const config = join(directory, "kube config '");
    const plugin = join(directory, "exec auth");
    const name = "context with ' spaces";
    const remoteToken = "synthetic-remote-exec-token";
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=127.0.0.1",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
        "-keyout",
        key,
        "-out",
        ca,
      ],
      { stdio: "ignore" },
    );
    writeFileSync(
      plugin,
      `#!/bin/sh\nprintf '%s' '${JSON.stringify({
        apiVersion: "client.authentication.k8s.io/v1beta1",
        kind: "ExecCredential",
        status: { token: remoteToken },
      })}'\n`,
      { mode: 0o700 },
    );

    const api = createServer(
      { cert: readFileSync(ca), key: readFileSync(key) },
      (request, response) => {
        if (request.headers.authorization !== `Bearer ${remoteToken}`)
          response.writeHead(401).end();
        else response.writeHead(request.url?.includes("secrets") ? 403 : 200).end("{}");
      },
    );
    const children: ReturnType<typeof spawn>[] = [];
    try {
      await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
      const address = api.address();
      if (!address || typeof address === "string") throw new Error("Missing synthetic API");
      const { port } = address;
      function writeConfig(tlsName: string, insecure = false) {
        writeFileSync(
          config,
          JSON.stringify({
            apiVersion: "v1",
            kind: "Config",
            clusters: [
              {
                name,
                cluster: {
                  server: `https://127.0.0.1:${port}`,
                  ...(insecure
                    ? { "insecure-skip-tls-verify": true }
                    : { "certificate-authority": "api-ca.pem" }),
                  "tls-server-name": tlsName,
                },
              },
            ],
            contexts: [{ name, context: { cluster: name, user: name } }],
            "current-context": name,
            users: [
              {
                name,
                user: {
                  exec: {
                    apiVersion: "client.authentication.k8s.io/v1beta1",
                    command: plugin,
                    interactiveMode: "Never",
                  },
                },
              },
            ],
          }),
          { mode: 0o600 },
        );
      }
      const profile = { destination: "unused", kubeconfig: config, useAgent: false };
      function command(context?: string) {
        const args = sshArguments(
          profile,
          context,
          context
            ? {
                local: "/unused",
                remoteDirectory,
              }
            : undefined,
        );
        const remote = args.at(-1);
        if (!remote) throw new Error("Missing remote helper command");
        return remote;
      }
      function startProxy() {
        const child = spawn("sh", ["-c", command(name)]);
        children.push(child);
        const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
        const output = new Promise<string>((resolve, reject) => {
          let stdout = "";
          child.stdout.setEncoding("utf8").on("data", (part: string) => {
            stdout += part;
            if (stdout.includes("\n")) resolve(stdout.trim());
          });
          child.once("close", (code) => reject(new Error(`No helper status (exit ${code})`)));
        });
        return { child, closed, output };
      }
      writeConfig("127.0.0.1");
      expect(JSON.parse(execFileSync("sh", ["-c", command()], { encoding: "utf8" }))).toEqual([
        name,
      ]);
      const healthy = startProxy();
      expect(await healthy.output).toBe("ready");
      const denied = await new Promise<number | undefined>((resolve, reject) => {
        get({ socketPath: join(remoteDirectory, "api"), path: "/api/v1/secrets" }, (reply) => {
          reply.resume();
          resolve(reply.statusCode);
        }).on("error", reject);
      });
      expect(denied).toBe(403);
      healthy.child.stdin.end();
      await healthy.closed;
      expect(existsSync(remoteDirectory)).toBe(false);

      writeConfig("another-api.invalid");
      const invalid = startProxy();
      expect(await invalid.output).toBe("api");
      await invalid.closed;
      expect(existsSync(remoteDirectory)).toBe(false);

      writeConfig("127.0.0.1", true);
      const insecure = startProxy();
      expect(await insecure.output).toBe("tls");
      await insecure.closed;
      expect(existsSync(remoteDirectory)).toBe(false);
    } finally {
      for (const child of children) child.stdin?.end();
      api.close();
      api.closeAllConnections();
      rmSync(directory, { recursive: true, force: true });
    }
  },
  30_000,
);
