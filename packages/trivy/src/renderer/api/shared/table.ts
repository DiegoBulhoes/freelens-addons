export * from "./table.generated";

// Zero is a count, shown muted; a dash is kept for a count nobody knows.
export function countCell(count: number | undefined): { text: string; muted: boolean } {
  if (count === undefined) return { text: "—", muted: true };

  return { text: String(count), muted: count === 0 };
}
