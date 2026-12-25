import { join } from "node:path";

export const sshExecutable =
  process.platform === "win32"
    ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "OpenSSH", "ssh.exe")
    : "/usr/bin/ssh";
