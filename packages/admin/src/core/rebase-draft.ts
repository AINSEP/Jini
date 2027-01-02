/**
 * @file One rule for every editor that saves while the person keeps typing: after a save, a field
 * takes the stored value only if it still holds what that save sent. Anything typed since stays, and
 * therefore still differs from the new baseline, so the form stays marked as changed.
 */

/** Content equality for small JSON-like form values, the same comparison the unsaved-changes guard makes. */
function sameValue(a: unknown, b: unknown): boolean {
  return Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);
}

/** One field after a save: `saved`, or `current` when it was edited since `sent`. @complexity O(n) in the value's JSON size. */
export function keepNewerEdit<T>({ current, sent, saved }: { current: T; sent: unknown; saved: T }, _optional: Record<string, never> = {}): T {
  return sameValue(current, sent) ? saved : current;
}

/** {@link keepNewerEdit} for each field of a draft. A field added or removed since the save stays that way.
 * @complexity O(n) in the draft's JSON size. */
export function rebaseDraft<Draft extends object>({ current, sent, saved }: { current: Draft; sent: Draft; saved: Draft }, _optional: Record<string, never> = {}): Draft {
  const keys = new Set([...Object.keys(saved), ...Object.keys(current)]) as Set<keyof Draft>;
  const rebased = [...keys].flatMap((key) => {
    const untouched = key in current === key in sent && sameValue(current[key], sent[key]);
    const source = untouched ? saved : current;
    return key in source ? [[key, source[key]] as const] : [];
  });
  return Object.fromEntries(rebased) as Draft;
}
