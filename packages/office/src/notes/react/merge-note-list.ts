/**
 * The typed list, with what changed elsewhere since the person started from `base`: entries the note gained
 * since are kept, and entries it lost since stay removed.
 */
export function mergeNoteList<T>(
  { base, typed, latest }: { base: readonly T[]; typed: readonly T[]; latest: readonly T[] },
  keyOf: (value: T) => string,
): T[] {
  const started = new Set(base.map(keyOf));
  const current = new Set(latest.map(keyOf));
  const own = new Set(typed.map(keyOf));
  return [
    ...typed.filter(value => !started.has(keyOf(value)) || current.has(keyOf(value))),
    ...latest.filter(value => !started.has(keyOf(value)) && !own.has(keyOf(value))),
  ];
}

/** Notes store tags in lower case, so "Urgent" typed here is the same tag as the "urgent" the note has or lost. */
export function mergeNoteTags(lists: { base: readonly string[]; typed: readonly string[]; latest: readonly string[] }): string[] {
  return mergeNoteList(lists, (tag) => tag.toLowerCase());
}
