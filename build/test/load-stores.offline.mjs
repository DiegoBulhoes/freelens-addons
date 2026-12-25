import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { listTargets, Session } from "../e2e/cdp.ts";

function dependency(name) {
  const dir = readdirSync("node_modules/.pnpm").find((entry) => entry.startsWith(name + "@"));
  if (!dir) throw new Error(`Missing installed dependency ${name}`);
  return createRequire(resolve("node_modules/.pnpm", dir, "resolve.cjs")).resolve(name);
}

async function connect() {
  for (let attempt = 0; attempt < 40; attempt++) {
    const targets = await listTargets(9222).catch(() => []);
    for (const target of targets.filter(({ type }) => type === "page")) {
      const session = await Session.open(target.webSocketDebuggerUrl);
      if (await session.evaluate("Boolean(globalThis.FreelensExtensionApi?.Renderer.K8sApi.KubeObjectStore)").catch(() => false)) {
        return session;
      }
      session.close();
    }
    await new Promise((ready) => setTimeout(ready, 500));
  }
  throw new Error("Offline Freelens renderer did not expose KubeObjectStore");
}

const source = "build/renderer/hooks/load-stores.ts";
const browserTest = readFileSync("build/test/load-stores.browser.js", "utf8");
const { build } = await import(pathToFileURL(dependency("esbuild")));
const cnpg = createRequire(resolve("packages/cnpg/package.json"));
const extensions = createRequire(cnpg.resolve("@freelensapp/extensions/package.json"));
const select = createRequire(extensions.resolve("react-select"));
const { outputFiles } = await build({
  stdin: {
    contents: `import {createRoot} from "react-dom/client"; import {flushSync} from "react-dom"; import {useLoadedStore} from "./${source}";\n${browserTest}\nglobalThis.loadStoresResult = exerciseLoadStores(useLoadedStore, createRoot, flushSync);`,
    resolveDir: process.cwd(),
    sourcefile: "build/test/load-stores.entry.js",
  },
  bundle: true,
  define: { "process.env.NODE_ENV": "\"production\"" },
  format: "iife",
  sourcemap: "external",
  write: false,
  outfile: "load-stores-offline.js",
  plugins: [{
    name: "renderer-dependencies",
    setup(plugin) {
      plugin.onResolve({ filter: /^react$/ }, () => ({ path: "react", namespace: "host" }));
      plugin.onResolve({ filter: /^react-dom(\/client)?$/ }, ({path}) => ({path: select.resolve(path)}));
      plugin.onLoad({ filter: /^react$/, namespace: "host" }, () => ({
        contents: "module.exports = globalThis.FreelensExtensionApi.React;",
      }));
      plugin.onResolve({ filter: /^\.\.\/api\/shared\/store-state$/ }, () => ({
        path: resolve("packages/mongodb/src/renderer/api/shared/store-state.ts"),
      }));
    },
  }],
});
const code = outputFiles.find(({ path }) => path.endsWith(".js")).text;
const sourceMap = JSON.parse(outputFiles.find(({ path }) => path.endsWith(".map")).text);
const label = pathToFileURL(resolve("load-stores-offline.js")).href;
const session = await connect();
let script;
try {
  await session.send("Debugger.enable");
  await session.send("Profiler.enable");
  await session.send("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  await session.evaluate(`${code}\n//# sourceURL=${label}`);
  console.log(await session.evaluate("globalThis.loadStoresResult"));
  const { result } = await session.send("Profiler.takePreciseCoverage");
  script = result.find(({ url }) => url === label);
  if (!script) throw new Error("V8 did not report the executed hook bundle");
  const { scriptSource } = await session.send("Debugger.getScriptSource", { scriptId: script.scriptId });
  if (scriptSource !== `${code}\n//# sourceURL=${label}`) throw new Error("Unexpected CDP source");
} finally {
  session.close();
}
const index = sourceMap.sources.indexOf(source);
if (index < 0 || sourceMap.sourcesContent[index] !== readFileSync(source, "utf8")) {
  throw new Error("Hook source map does not match the canonical source");
}
const require = createRequire(import.meta.url);
const { convert } = await import(pathToFileURL(dependency("ast-v8-to-istanbul")));
const { parseAstAsync } = await import(pathToFileURL(createRequire(dependency("rollup")).resolve("rollup/parseAst")));
const coverage = await convert({ ast: parseAstAsync(code), code, wrapperLength: 0, coverage: script, sourceMap });
const counts = Object.entries(coverage).find(([file]) => resolve(file) === resolve(source))?.[1];
if (!counts || !Object.values(counts.s).some((hits) => hits > 0)) throw new Error("No hits on original hook");
const { createCoverageMap } = require(dependency("istanbul-lib-coverage"));
const { createContext } = require(dependency("istanbul-lib-report"));
const reports = require(dependency("istanbul-reports"));
const map = createCoverageMap({});
map.addFileCoverage(counts);
reports.create("lcovonly", { projectRoot: process.cwd() }).execute(createContext({
  dir: dirname(resolve(process.env.HOOK_LCOV ?? "packages/cnpg/coverage/offline-store/lcov.info")),
  coverageMap: map,
}));
