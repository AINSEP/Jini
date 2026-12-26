/** Preserve the visible action label at the start of the accessible name. */
export function rowActionName(
  { action, rowLabel }: { action: string; rowLabel: string },
  { separator = " " }: { separator?: string } = {},
): string {
  return `${action}${separator}${rowLabel}`;
}

/** Number matching names by row order so a repeated visible label still identifies one target. */
export function distinguishRowActionNames(names: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);

  const used = new Set(names);
  return names.map((name, index) => {
    if (counts.get(name) === 1) return name;
    let number = index + 1;
    let candidate = `${name} (${number})`;
    while (used.has(candidate)) {
      number += 1;
      candidate = `${name} (${number})`;
    }
    used.add(candidate);
    return candidate;
  });
}
