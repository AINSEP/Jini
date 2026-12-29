/** Preserve unique names and qualify repeated names in source order, before any table sorting. */
export function distinctRowNames<Row>({ rows, nameOf }: {
  rows: readonly Row[];
  nameOf: (row: Row) => string;
}): (row: Row) => string {
  const names = new Map(rows.map(row => [row, nameOf(row)] as const));
  const counts = new Map<string, number>();
  for (const name of names.values()) {
    const key = spokenNameKey(name);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const used = new Set(counts.keys());
  const nextNumbers = new Map<string, number>();
  for (const [row, name] of names) {
    const key = spokenNameKey(name);
    if (counts.get(key) === 1) continue;
    let number = nextNumbers.get(key) ?? 1;
    let qualified = `${name} (${number})`;
    // A title can already contain a suffix that we would otherwise allocate.
    while (used.has(spokenNameKey(qualified))) {
      number += 1;
      qualified = `${name} (${number})`;
    }
    used.add(spokenNameKey(qualified));
    nextNumbers.set(key, number + 1);
    names.set(row, qualified);
  }

  return row => names.get(row) ?? nameOf(row);
}

function spokenNameKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}
