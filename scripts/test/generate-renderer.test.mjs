import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { generateRenderer } from "../generate-renderer.mjs";

const source = "build/renderer/components/example.tsx";
const destination = "components/example.tsx";
const addons = ["cnpg", "redis"];
let root;
function put(relative, contents) {
  const path = join(root, relative);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
}
function manifest(modules) {
  put("build/renderer/modules.json", JSON.stringify(modules));
}
function generated(addon) {
  return join(root, "packages", addon, "src/renderer/components/example.generated.tsx");
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "freelens-renderer-test-"));
  for (const addon of addons) mkdirSync(dirname(generated(addon)), { recursive: true });
  manifest([{ source, destination, addons }]);
  put(source, 'export const label = "__ADDON_PREFIX__ (__ADDON_ID__)";\n');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("renders each addon's names in its local src and leaves identical output alone", () => {
  generateRenderer(root);
  const pg = generated("cnpg");
  const redis = generated("redis");
  assert.equal(readFileSync(pg, "utf8"), 'export const label = "CNPG (cnpg)";\n');
  assert.equal(readFileSync(redis, "utf8"), 'export const label = "Redis (redis)";\n');
  const inode = statSync(pg).ino;
  generateRenderer(root);
  assert.equal(statSync(pg).ino, inode);
  put(source, "export const changed = true;\n");
  generateRenderer(root);
  assert.equal(readFileSync(pg, "utf8"), "export const changed = true;\n");
  assert.equal(readFileSync(redis, "utf8"), readFileSync(pg, "utf8"));
  assert.deepEqual(readdirSync(dirname(pg)), ["example.generated.tsx"]);
});

test("rejects an unknown addon before writing its component", () => {
  manifest([{ source, destination, addons: ["missing-addon"] }]);
  assert.throws(() => generateRenderer(root), /Unknown extension: missing-addon/);
  assert.deepEqual(readdirSync(dirname(generated("cnpg"))), []);
});

test("rejects unsupported manifest file types", () => {
  for (const module of [
    { source: "build/renderer/components/example.json", destination, addons },
    { source, destination: "components/example.css", addons },
  ]) {
    manifest([module]);
    assert.throws(() => generateRenderer(root), /Invalid renderer module/);
  }
});
