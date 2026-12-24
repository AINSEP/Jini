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
