import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { remoteError, sshArguments, startSsh } from "../src/main/remote";

const profile = { destination: "lab", kubeconfig: "/etc/kube/kube config", useAgent: false };

it("uses strict host verification and public-key authentication for context discovery", () => {
  const args = sshArguments(profile);
  const separator = args.indexOf("--");
  expect(args.slice(0, separator)).toEqual(
    expect.arrayContaining([
      "BatchMode=yes",
      "StrictHostKeyChecking=yes",
      "UpdateHostKeys=no",
      "PreferredAuthentications=publickey",
      "ControlMaster=no",
      "PermitLocalCommand=no",
      "ForwardAgent=no",
      "IdentityAgent=none",
      "ExitOnForwardFailure=yes",
    ]),
  );
  expect(args.slice(0, separator)).not.toContain("-L");
  expect(args.slice(separator + 1, -1)).toEqual(["lab"]);
  expect(args.at(-1)).toMatch(/'contexts' '\/etc\/kube\/kube config' '' ''$/);
});

it("passes the selected identity, context, and Unix socket to a proxy session", () => {
  const identityFile = "/home/user/Keys/lab key";
  const args = sshArguments({ ...profile, identityFile, useAgent: true }, "operator's context", {
    local: "/tmp/ssh-local/api",
    remoteDirectory: "/tmp/ssh-remote",
  });
  expect(args).not.toContain("IdentityAgent=none");
  expect(args).toContain("ForwardAgent=no");
  expect(args).toContain("IdentitiesOnly=yes");
  const identity = args.indexOf("-i");
  expect(args[identity + 1]).toBe(identityFile);
  const socket = args.indexOf("-L");
  expect(args[socket + 1]).toBe("/tmp/ssh-local/api:/tmp/ssh-remote/api");
  expect(args).toContain("StreamLocalBindMask=0177");
  expect(args.at(-1)).toContain(
    "'proxy' '/etc/kube/kube config' 'operator'\\''s context' '/tmp/ssh-remote'",
  );
});

it("reports missing identity files and directories before starting SSH", async () => {
  const directory = await mkdtemp(join(tmpdir(), "ssh-identity-test-"));
  try {
    for (const identityFile of [directory, join(directory, "missing")]) {
      expect(() => startSsh({ ...profile, identityFile })).toThrow(
        "The selected local SSH identity is unavailable or unreadable.",
      );
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each([
  ["dependency", "", "The SSH host needs python3 and kubectl."],
  ["kubeconfig", "", "The remote kubeconfig or selected context could not be read."],
  ["tls", "", "The remote context must use HTTPS with certificate verification enabled."],
  ["authentication", "", "The Kubernetes API rejected the remote credentials (HTTP 401)."],
  ["api", "", "The remote proxy could not reach or verify the Kubernetes API."],
  ["proxy", "", "The remote Kubernetes proxy could not start or stopped."],
  ["", "Host key verification failed.", "SSH host identity could not be verified"],
  ["", "Permission denied (publickey).", "SSH public-key authentication failed."],
  ["", "bash: python3: command not found", "The SSH host needs python3 and kubectl."],
  ["", "ssh: connect to host lab.internal port 22: Connection timed out", "did not answer"],
  ["", "ssh: connect to host lab.internal port 22: No route to host", "did not answer"],
  ["", "ssh: Could not resolve hostname lab.internal: Name or service not known", "did not answer"],
  ["", "Timeout, server lab.internal not responding.", "did not answer"],
  [
    "constructor",
    "Private endpoint details",
    "OpenSSH could not start or maintain the connection.",
  ],
])("reports a safe diagnostic for %j (%j)", (code, stderr, message) => {
  const diagnostic = remoteError(code, stderr);
  expect(diagnostic).toContain(message);
  if (stderr) expect(diagnostic).not.toContain(stderr);
});
