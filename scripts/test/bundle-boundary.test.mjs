import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { pathToFileURL } from "node:url";
import { firstPartyOnly } from "../../build/vite/first-party-only.ts";

import { globalExternals, MAIN_GLOBALS, RENDERER_GLOBALS } from "../../build/vite/global-externals.ts";

const fromBuild = createRequire(new URL("../../build/package.json", import.meta.url));
const { build } = await import(pathToFileURL(fromBuild.resolve("vite")));
let root;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "freelens-bundle-"));
  await mkdir(join(root, "src"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function bundle(entry, globals = RENDERER_GLOBALS) {
  await writeFile(join(root, "src/index.js"), entry);
  return build({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [globalExternals(globals), firstPartyOnly()],
    build: {
      lib: { entry: join(root, "src/index.js"), formats: ["es"], fileName: () => "index.js" },
      write: false,
      minify: false,
      sourcemap: true,
    },
  });
}

test("allows a local module and the source map of its entry point", async () => {
  await writeFile(join(root, "src/value.js"), "export const value = 17;");
  const [result] = await bundle('export { value } from "./value.js";');
  assert.deepEqual(result.output.map((item) => item.fileName).sort(), ["index.js", "index.js.map"]);
  assert.match(result.output.find((item) => item.type === "chunk").code, /17/);
});

test("rejects a resolved module outside the extension source directory", async () => {
  await writeFile(join(root, "external.js"), "export const value = 17;");
  await assert.rejects(bundle('export { value } from "../external.js";'), /outside src\/.*external\.js/);
});

test("bundles the renderer with the host API and host React bindings", async () => {
  const [result] = await bundle(
    'export { Renderer } from "@freelensapp/extensions"; export { default as react } from "react";',
  );
  const chunk = result.output.find((item) => item.type === "chunk");
  assert.deepEqual(chunk.imports, []);
  assert.match(chunk.code, /globalThis.FreelensExtensionApi/);
  assert.match(chunk.code, /\.React\b/);
  assert.ok(Object.keys(chunk.modules).every((id) => !id.includes("/node_modules/")));
});

test("explains an unavailable host subpath at build time", async () => {
  await assert.rejects(bundle('export * from "react/private";'), /not provided by Freelens/);
});

test("rejects renderer-only dependencies when building the main process", async () => {
  await assert.rejects(
    bundle('export { default } from "react";', MAIN_GLOBALS),
    /provided to the renderer only/,
  );
});
