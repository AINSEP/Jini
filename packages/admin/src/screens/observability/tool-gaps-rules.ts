import type { ToolGapEntry } from '@jini-ai/core/contracts/site/daemon-tool-audit';

/** Identical gaps (everything an operator reads is the same) shown as one row. */
export interface ToolGapGroup {
  key: string;
  /** Newest first, so `entries[0]` carries the last-seen time. */
  entries: ToolGapEntry[];
}

/**
 * Groups entries that differ only in id, time, chat and run; the most recently seen group first.
 * @complexity O(n log n) time, O(n) space.
 */
export function groupToolGaps({ entries }: { entries: readonly ToolGapEntry[] }): ToolGapGroup[] {
  const groups = new Map<string, ToolGapGroup>();
  for (const entry of [...entries].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))) {
    const key = JSON.stringify([entry.type, entry.provider, entry.toolUsed, entry.site, entry.summary, entry.gapLine]);
    const group = groups.get(key);
    if (group) group.entries.push(entry);
    else groups.set(key, { key, entries: [entry] });
  }
  return [...groups.values()];
}

/** Localized date and time; an unreadable timestamp or locale shows the stored text. */
export function formatToolGapTime({ at, locale }: { at: string; locale?: string | undefined }): string {
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(at));
  } catch {
    return at;
  }
}
