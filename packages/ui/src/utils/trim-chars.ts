/** Trim a trailing character class a plain list cannot spell (e.g. one including `\s`). */
export function trimTrailingWhere({ value, isTrimmed }: { value: string; isTrimmed: (char: string) => boolean }, _optional: Record<string, never> = {}): string {
  let end = value.length;
  while (end > 0 && isTrimmed(value[end - 1]!)) end -= 1;
  return value.slice(0, end);
}
