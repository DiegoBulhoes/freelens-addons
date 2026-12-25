import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const context = "ssh-connect-catalog-probe";

export function createProbeConfig() {
  const directory = fs.mkdtempSync(join(tmpdir(), "freelens-ssh-connect-"));
  const path = join(directory, "config");
  const dispose = () => fs.rmSync(directory, { recursive: true, force: true });

  try {
    const config = {
      apiVersion: "v1",
      kind: "Config",
      clusters: [{ name: context, cluster: { server: "https://127.0.0.1:1" } }],
      contexts: [{ name: context, context: { cluster: context, user: context } }],
      "current-context": context,
      users: [{ name: context, user: {} }],
    };

    fs.writeFileSync(path, JSON.stringify(config), { flag: "wx", mode: 0o600 });
  } catch (error) {
    dispose();
    throw error;
  }

  return { path, context, dispose };
}
