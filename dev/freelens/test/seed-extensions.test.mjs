import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../seed-extensions.mjs", import.meta.url));
let home;
let extensions;
let state;
let marker;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "freelens-seed-test-"));
  extensions = join(home, "extensions");
  state = join(home, "lens-extensions.json");
  marker = join(home, "seeded-extensions-v2.json");
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function run() {
  return spawnSync(process.execPath, [script], {
    env: { ...process.env, FREELENS_USER_DATA: home, EXTENSIONS_DIR: extensions },
    encoding: "utf8",
  });
}

function manifest(directory, content) {
  const path = join(extensions, directory);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "package.json"), content);
}
const read = (path) => JSON.parse(readFileSync(path, "utf8"));

test("empty and malformed extension directories leave the user's state alone", () => {
  assert.equal(run().status, 0);
  assert.equal(existsSync(state), false);
  manifest("broken", "{");
  manifest("unnamed", "{}");
  mkdirSync(join(extensions, "no-manifest"));
  writeFileSync(join(extensions, "notes"), "ignored");
  const result = run();
  assert.equal(result.status, 0);
  assert.match(result.stderr, /skipping broken/);
  assert.equal(existsSync(marker), false);
});

test("enables a newly discovered extension and preserves a subsequent user opt-out", () => {
  manifest("database", JSON.stringify({ name: "@test/database" }));
  assert.equal(run().status, 0);
  const stored = read(state);
  assert.deepEqual(stored.extensions, [["@test/database", { name: "@test/database", enabled: true }]]);
  assert.equal(stored.__internal__.migrations.version, "1.0.0");
  stored.extensions[0][1].enabled = false;
  writeFileSync(state, JSON.stringify(stored));
  manifest("monitoring", JSON.stringify({ name: "@test/monitoring" }));
  assert.equal(run().status, 0);
  assert.deepEqual(read(state).extensions.map(([, entry]) => entry.enabled), [false, true]);
  assert.deepEqual(read(marker), ["@test/database", "@test/monitoring"]);
});

test("does not overwrite malformed host state or mark the extension seeded", () => {
  manifest("database", JSON.stringify({ name: "@test/database" }));
  writeFileSync(state, "{");
  assert.equal(run().status, 0);
  assert.equal(readFileSync(state, "utf8"), "{");
  assert.equal(existsSync(marker), false);
});

test("can finish marking an extension after a marker write failed", () => {
  manifest("database", JSON.stringify({ name: "@test/database" }));
  mkdirSync(marker);
  assert.notEqual(run().status, 0);
  assert.deepEqual(read(state).extensions, [["@test/database", { enabled: true, name: "@test/database" }]]);
  rmSync(marker, { recursive: true });
  assert.equal(run().status, 0);
  assert.deepEqual(read(marker), ["@test/database"]);
  assert.equal(read(state).extensions.length, 1);
});

test("repairs a corrupt seed marker and enables an entry discovered earlier by Freelens", () => {
  manifest("database", JSON.stringify({ name: "@test/database" }));
  writeFileSync(marker, "{");
  writeFileSync(state, JSON.stringify({
    extensions: [["@test/database", { enabled: false, custom: "kept" }]],
  }));
  assert.equal(run().status, 0);
  assert.deepEqual(read(state).extensions, [
    ["@test/database", { enabled: true, custom: "kept", name: "@test/database" }],
  ]);
  assert.deepEqual(read(marker), ["@test/database"]);
});

test("recovers a host state and marker with missing lists", () => {
  manifest("database", JSON.stringify({ name: "@test/database" }));
  writeFileSync(marker, "{}");
  writeFileSync(state, JSON.stringify({ otherSetting: true }));
  assert.equal(run().status, 0);
  assert.equal(read(state).otherSetting, true);
  assert.equal(read(state).extensions[0][0], "@test/database");
  assert.deepEqual(read(marker), ["@test/database"]);
});
