export * from "./table.generated";

/** The first `limit` rows drawn, after search and sort ran over every row. */
export function limitRows<Row>(
  rows: Row[],
  limit: number | undefined,
): { drawn: Row[]; note?: string } {
  if (limit === undefined || rows.length <= limit) return { drawn: rows };

  return {
    drawn: rows.slice(0, limit),
    note: `Showing ${limit} of ${rows.length}. Search, sort or filter to reach the others.`,
  };
}
