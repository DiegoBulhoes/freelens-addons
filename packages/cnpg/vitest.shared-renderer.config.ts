import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

const root = resolve(__dirname, "../..");

export default defineConfig({
  root,
  resolve: {
    alias: [
      { find: /^react(?=\/|$)/, replacement: resolve(__dirname, "node_modules/react") },
      { find: "mobx-react", replacement: resolve(__dirname, "node_modules/mobx-react") },
      {
        find: "@freelensapp/extensions",
        replacement: resolve(root, "build/test/freelens-host.ts"),
      },
    ],
  },
  esbuild: { jsx: "automatic" },
  test: {
    environment: "jsdom",
    include: ["build/test/*.test.ts"],
    coverage: {
      provider: "v8",
      include: [
        "build/renderer/api/performance/metric-format.ts",
        "build/renderer/components/{metric-*,prepare-chart-series}.{ts,tsx}",
      ],
      reporter: ["text", "lcovonly"],
      reportsDirectory: "packages/cnpg/coverage/shared-renderer",
    },
  },
});
