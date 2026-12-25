import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type Colour, readColour } from "../common/colours";
import { type Groups, readChanges, readSaved, type Saved, withSaved } from "../common/groups";

// A file, not localStorage: Freelens serves its window from a new port, so a new origin, on every start.
export function groupStore(folder: () => Promise<string>) {
  let last: Promise<unknown> = Promise.resolve();
  const path = async () => join(await folder(), "groups.json");

  async function load(): Promise<Saved> {
    const text = await readFile(await path(), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "{}";
      throw new Error("The saved groups could not be read.");
    });
    return readSaved(text);
  }

  async function write(changes: Groups, colour?: Colour): Promise<Saved> {
    const saved = withSaved(await load(), changes, colour);
    const target = await path();
    try {
      await writeFile(`${target}.tmp`, JSON.stringify(saved, null, 2), { mode: 0o600 });
      await rename(`${target}.tmp`, target);
    } catch {
      throw new Error("The groups could not be saved.");
    }
    return saved;
  }

  return {
    load,
    /** One at a time: each write starts from what the one before it saved. */
    async set(value: unknown, chosen?: unknown): Promise<Saved> {
      const changes = readChanges(value);
      const colour = readColour(chosen);
      const next = last.then(() => write(changes, colour));
      last = next.catch(() => undefined);
      return next;
    },
  };
}
