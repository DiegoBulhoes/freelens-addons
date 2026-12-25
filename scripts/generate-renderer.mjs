import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const prefixes = {
  argocd: "ArgoCD",
  "cert-manager": "CertManager",
  cnpg: "CNPG",
  mongodb: "MongoDB",
  opentelemetry: "OpenTelemetry",
  prometheus: "Prometheus",
  redis: "Redis",
  trivy: "Trivy",
};
export function generateRenderer(root) {
  const modules = JSON.parse(readFileSync(resolve(root, "build/renderer/modules.json"), "utf8"));

  for (const { source, destination, addons } of modules) {
    if (!/^build\/(?:metrics|renderer)\/(?:[a-z-]+\/)*[a-z-]+\.tsx?$/.test(source) ||
        !/^(?:[a-z-]+\/)+[a-z-]+\.tsx?$/.test(destination)) {
      throw new Error(`Invalid renderer module: ${source} -> ${destination}`);
    }
    const template = readFileSync(resolve(root, source), "utf8");
    for (const addon of addons) {
      if (!Object.hasOwn(prefixes, addon)) throw new Error(`Unknown extension: ${addon}`);
      const file = resolve(root, "packages", addon, "src/renderer", destination.replace(/\.tsx?$/, ".generated$&"));
      const content = template.replaceAll("__ADDON_PREFIX__", prefixes[addon]).replaceAll("__ADDON_ID__", addon);
      try {
        if (readFileSync(file, "utf8") === content) continue;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      // Workspace commands can start several package builds concurrently.
      const temporary = file + "." + randomUUID();
      writeFileSync(temporary, content, { flag: "wx" });
      renameSync(temporary, file);
    }
  }
}

const script = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === script) {
  generateRenderer(resolve(dirname(script), ".."));
}
