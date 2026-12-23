/** Keep an imported or generated id when free, even with a generator that repeats. */
export function availableMessageId(id: string, occupied: ReadonlySet<string>): string {
  if (!occupied.has(id)) return id;
  let suffix = 1;
  while (occupied.has(id + ':' + suffix)) suffix += 1;
  return id + ':' + suffix;
}
