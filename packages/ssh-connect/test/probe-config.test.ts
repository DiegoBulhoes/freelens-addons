import fs from "node:fs";
import { dirname } from "node:path";
import { expect, it, vi } from "vitest";
import { createProbeConfig } from "../src/main/probe-config";

it("creates a private, credential-free config and removes only its own directory", () => {
  const first = createProbeConfig();
  try {
    const second = createProbeConfig();
    try {
      const config = JSON.parse(fs.readFileSync(first.path, "utf8"));
      expect(config["current-context"]).toBe(first.context);
      expect(config.contexts).toEqual([
        { name: first.context, context: { cluster: first.context, user: first.context } },
      ]);
      expect(config.clusters).toEqual([
        { name: first.context, cluster: { server: "https://127.0.0.1:1" } },
      ]);
      expect(config.users).toEqual([{ name: first.context, user: {} }]);
      expect(fs.statSync(first.path).mode & 0o777).toBe(0o600);
      first.dispose();
      first.dispose();
      expect(fs.existsSync(first.path)).toBe(false);
      expect(fs.existsSync(second.path)).toBe(true);
    } finally {
      second.dispose();
    }
  } finally {
    first.dispose();
  }
});

it("removes the temporary directory if writing the probe config fails", () => {
  const error = new Error("write failed");
  const write = vi.spyOn(fs, "writeFileSync").mockImplementation(() => {
    throw error;
  });

  try {
    expect(() => createProbeConfig()).toThrow(error);
    const path = write.mock.calls[0]?.[0];
    expect(typeof path).toBe("string");
    expect(fs.existsSync(String(path))).toBe(false);
    expect(fs.existsSync(dirname(String(path)))).toBe(false);
  } finally {
    write.mockRestore();
  }
});
