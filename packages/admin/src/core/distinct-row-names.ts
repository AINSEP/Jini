/**
 * @file The name each row of an admin list puts on its buttons. A button read on its own ("Trash",
 * "Actions for …") must say which row it acts on, so rows that share a title are numbered.
 */

/**
 * Maps each row id to a name no other row in `rows` has: the row's own name when it is unique,
 * otherwise the name with a number in list order, such as `Home (2)`. A number that would repeat
 * another row's real name is skipped.
 *
 * @param required.rows - Every row currently listed, in the order the list holds them.
 * @param required.id - A row's stable id.
 * @param required.name - What the row is called on screen.
 * @complexity O(n) expected time and space.
 */
export function distinctRowNames<Row>(
  { rows, id, name }: { rows: readonly Row[]; id: (row: Row) => string; name: (row: Row) => string },
  _optional: Record<string, never> = {},
): ReadonlyMap<string, string> {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(name(row), (counts.get(name(row)) ?? 0) + 1);
  const taken = new Set(counts.keys());
  const lastNumber = new Map<string, number>();
  const names = new Map<string, string>();
  for (const row of rows) {
    const base = name(row);
    if (counts.get(base) === 1) {
      names.set(id(row), base);
      continue;
    }
    let number = (lastNumber.get(base) ?? 0) + 1;
    while (taken.has(`${base} (${number})`)) number += 1;
    lastNumber.set(base, number);
    taken.add(`${base} (${number})`);
    names.set(id(row), `${base} (${number})`);
  }
  return names;
}
