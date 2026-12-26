// Writes each shared file of build/renderer/modules.json into the extensions that use it.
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
const sourcePath = /^build\/(?:metrics|renderer)\/(?:[a-z-]+\/)*[a-z-]+\.tsx?$/;
const destinationPath = /^(?:[a-z-]+\/)+[a-z-]+\.tsx?$/;

function checkPaths({ source, destination }) {
  if (!sourcePath.test(source) || !destinationPath.test(destination)) {
    throw new Error(`Invalid renderer module: ${source} -> ${destination}`);
  }
}

function render(template, addon) {
  if (!Object.hasOwn(prefixes, addon)) throw new Error(`Unknown extension: ${addon}`);
  return template.replaceAll("__ADDON_PREFIX__", prefixes[addon]).replaceAll("__ADDON_ID__", addon);
}

function readIfPresent(file) {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

function writeIfChanged(file, content) {
  if (readIfPresent(file) === content) return;
  // Workspace commands can start several package builds concurrently.
  const temporary = `${file}.${randomUUID()}`;
  writeFileSync(temporary, content, { flag: "wx" });
  renameSync(temporary, file);
}

export function generateRenderer(root) {
  const modules = JSON.parse(readFileSync(resolve(root, "build/renderer/modules.json"), "utf8"));
  for (const module of modules) {
    checkPaths(module);
    const template = readFileSync(resolve(root, module.source), "utf8");
    const generated = module.destination.replace(/\.tsx?$/, ".generated$&");
    for (const addon of module.addons) {
      const content = render(template, addon);
      writeIfChanged(resolve(root, "packages", addon, "src/renderer", generated), content);
    }
  }
}

const script = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === script) {
  generateRenderer(resolve(dirname(script), "../.."));
}
