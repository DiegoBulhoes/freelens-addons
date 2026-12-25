import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readSavedProfiles, type SavedProfile } from "../common/profiles";

// A file, not localStorage: Freelens serves its window from a new port, so a new origin, on every start.
export function savedConnections(folder: () => Promise<string>) {
  const path = async () => join(await folder(), "connections.json");
  return {
    async load(): Promise<SavedProfile[]> {
      const text = await readFile(await path(), "utf8").catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return "[]";
        throw new Error("The saved connections could not be read.");
      });
      return readSavedProfiles(text);
    },
    async save(value: unknown): Promise<void> {
      const text = JSON.stringify(readSavedProfiles(JSON.stringify(value)), null, 2);
      const target = await path();
      try {
        await writeFile(`${target}.tmp`, text, { mode: 0o600 });
        await rename(`${target}.tmp`, target);
      } catch {
        throw new Error("The connections could not be saved.");
      }
    },
  };
}
