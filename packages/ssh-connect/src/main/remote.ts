import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { SshProfile } from "../common/profiles";

import { sshExecutable } from "./ssh-executable";

const helper = `
import http.client, json, os, select, signal, socket, subprocess, sys, time

mode, config, context, directory = sys.argv[1:]
def fail(stage):
    print(stage, flush=True)
    sys.exit(1)

def stop(_signal, _frame):
    sys.exit(1)

signal.signal(signal.SIGHUP, stop)
signal.signal(signal.SIGTERM, stop)
base = ["kubectl", "--kubeconfig", config]
try:
    os.stat(config)
    with open(config, "rb") as stream:
        if not stream.read(1):
            fail("kubeconfig")
    if mode == "contexts":
        result = subprocess.check_output(base + ["config", "get-contexts", "-o", "name"],
                                         stdin=subprocess.DEVNULL, timeout=15)
        print(json.dumps(result.decode().splitlines()), flush=True)
        sys.exit(0)
    result = subprocess.check_output(base + ["--context", context, "config", "view", "--minify", "-o", "json"],
                                     stdin=subprocess.DEVNULL, timeout=15)
    cluster = json.loads(result)["clusters"][0]["cluster"]
except FileNotFoundError as error:
    fail("dependency" if error.filename == "kubectl" else "kubeconfig")
except (OSError, ValueError, KeyError, IndexError, subprocess.SubprocessError):
    fail("kubeconfig")

from urllib.parse import urlsplit
try:
    server = urlsplit(cluster["server"])
    if server.scheme != "https" or not server.hostname or server.username or server.password or cluster.get("insecure-skip-tls-verify"):
        fail("tls")
except (ValueError, KeyError):
    fail("tls")

path = directory + "/api"
class LocalProxy(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect(path)

proxy = None
created = False
try:
    os.mkdir(directory, 0o700)
    created = True
    proxy = subprocess.Popen(base + ["--context", context, "--insecure-skip-tls-verify=false",
                                     "proxy", "--unix-socket", path, "--disable-filter=true"],
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, start_new_session=True)
    deadline = time.monotonic() + 15
    while not os.path.exists(path):
        if proxy.poll() is not None or time.monotonic() >= deadline:
            fail("proxy")
        if select.select([sys.stdin], [], [], 0.05)[0]:
            sys.exit(0)

    check = LocalProxy("localhost", timeout=12)
    try:
        check.request("GET", "/api")
        status = check.getresponse().status
    except (OSError, http.client.HTTPException):
        fail("api")
    finally:
        check.close()
    if status == 401:
        fail("authentication")
    if status not in (200, 403):
        fail("api")
    print("ready-forbidden" if status == 403 else "ready", flush=True)
    while proxy.poll() is None:
        if select.select([sys.stdin], [], [], 1)[0]:
            sys.exit(0)
    fail("proxy")
except OSError:
    fail("proxy")
finally:
    if proxy:
        try:
            os.killpg(proxy.pid, signal.SIGTERM)
            proxy.wait(timeout=2)
        except ProcessLookupError:
            pass
        except subprocess.TimeoutExpired:
            pass
        try:
            os.killpg(proxy.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        proxy.wait()
    if created:
        try:
            os.unlink(path)
        except FileNotFoundError:
            pass
        os.rmdir(directory)
`;

function quote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

interface SocketForward {
  local: string;
  remoteDirectory: string;
}

export function sshArguments(
  profile: SshProfile,
  context?: string,
  socket?: SocketForward,
): string[] {
  return [
    "-T",
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    "UpdateHostKeys=no",
    "-o",
    "VerifyHostKeyDNS=no",
    "-o",
    "PreferredAuthentications=publickey",
    "-o",
    "ControlMaster=no",
    "-o",
    "ControlPath=none",
    "-o",
    "PermitLocalCommand=no",
    "-o",
    "ForwardAgent=no",
    "-o",
    "AddKeysToAgent=no",
    "-o",
    "ForwardX11=no",
    "-o",
    "ConnectTimeout=10",
    "-o",
    "ServerAliveInterval=5",
    "-o",
    "ServerAliveCountMax=2",
    "-o",
    "ExitOnForwardFailure=yes",
    ...(profile.useAgent ? [] : ["-o", "IdentityAgent=none"]),
    ...(profile.identityFile ? ["-o", "IdentitiesOnly=yes", "-i", profile.identityFile] : []),
    ...(socket
      ? ["-o", "StreamLocalBindMask=0177", "-L", `${socket.local}:${socket.remoteDirectory}/api`]
      : []),
    "--",
    profile.destination,
    [
      "python3",
      "-c",
      helper,
      socket ? "proxy" : "contexts",
      profile.kubeconfig,
      context ?? "",
      socket?.remoteDirectory ?? "",
    ]
      .map(quote)
      .join(" "),
  ];
}

export function startSsh(profile: SshProfile, context?: string, socket?: SocketForward) {
  if (profile.identityFile) {
    const path = profile.identityFile.startsWith("~/")
      ? join(homedir(), profile.identityFile.slice(2))
      : resolve(profile.identityFile);
    try {
      if (!statSync(path).isFile()) throw new Error();
      accessSync(path, constants.R_OK);
    } catch {
      throw new Error("The selected local SSH identity is unavailable or unreadable.");
    }
    profile = { ...profile, identityFile: path };
  }
  return spawn(sshExecutable, sshArguments(profile, context, socket), { windowsHide: true });
}

const messages = {
  dependency: "The SSH host needs python3 and kubectl.",
  kubeconfig: "The remote kubeconfig or selected context could not be read.",
  tls: "The remote context must use HTTPS with certificate verification enabled.",
  authentication: "The Kubernetes API rejected the remote credentials (HTTP 401).",
  api: "The remote proxy could not reach or verify the Kubernetes API. Check routing and TLS on the SSH host.",
  proxy: "The remote Kubernetes proxy could not start or stopped.",
};

export function remoteError(code: string, stderr: string): string {
  if (Object.hasOwn(messages, code)) return messages[code as keyof typeof messages];
  if (
    /host key verification failed|host identification has changed|no .* host key is known/i.test(
      stderr,
    )
  ) {
    return "SSH host identity could not be verified against known_hosts.";
  }
  if (/permission denied \(publickey|identity file .* not accessible/i.test(stderr)) {
    return "SSH public-key authentication failed. Check the configured identity and its permissions.";
  }
  if (/python3.*not found/i.test(stderr)) return messages.dependency;
  if (
    /timed out|no route to host|connection refused|could not resolve|unreachable|host is down|not responding/i.test(
      stderr,
    )
  ) {
    return "The SSH server did not answer. Check that it is on and reachable from this machine.";
  }
  return "OpenSSH could not start or maintain the connection.";
}
