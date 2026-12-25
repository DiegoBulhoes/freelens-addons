export * from "./table.generated";

/** The first few of a list a cell names, and how many it leaves out. */
export function firstFew<Item>(items: Item[], max: number): { shown: Item[]; more: number } {
  return { shown: items.slice(0, max), more: Math.max(0, items.length - max) };
}
