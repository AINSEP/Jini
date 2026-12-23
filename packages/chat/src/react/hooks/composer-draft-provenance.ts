import type { ChatInputProvenance } from '../../core/message-origin.js';

function commandAtStart(text: string): RegExpExecArray | null {
  return /^\s*\/[^\s/]+/.exec(text);
}

export function draftProvenance(text: string, typed: string): ChatInputProvenance {
  const command = commandAtStart(text);
  const start = text.length - text.trimStart().length;
  const end = text.trimEnd().length;
  const known = typed.length === text.length;
  return {
    leadingCommandTyped: known && command !== null && /^1+$/.test(typed.slice(start, command[0].length)),
    allTextOwn: known && end > start && !typed.slice(start, end).includes('0'),
  };
}

/** Restoring a refused message only knows the two claims, so preserve exactly those claims. */
export function restoredDraftProvenance(text: string, source: ChatInputProvenance): string {
  const mark = source.allTextOwn === true ? '2' : '0';
  const end = source.leadingCommandTyped === true ? commandAtStart(text)?.[0].length ?? 0 : 0;
  return '1'.repeat(end) + mark.repeat(text.length - end);
}

/** Preserve the unaffected spans. The field's caret identifies the end of a native insertion,
 * including when identical neighboring letters would make a string diff ambiguous. */
export function editDraftProvenance({ previous, next, typed, mark, caret, editStart }: {
  previous: string; next: string; typed: string; mark: '0' | '1' | '2'; caret?: number | undefined; editStart?: number | undefined;
}): string {
  let start = 0;
  let end = 0;
  const prefixLimit = Math.min(previous.length, editStart ?? caret ?? next.length);
  while (start < prefixLimit && previous[start] === next[start]) start++;
  const suffixLimit = Math.min(previous.length - start, next.length - (caret ?? start));
  while (end < suffixLimit && previous.at(-end - 1) === next.at(-end - 1)) end++;
  const prior = typed.length === previous.length ? typed : '0'.repeat(previous.length);
  return prior.slice(0, start) + mark.repeat(next.length - start - end) + prior.slice(previous.length - end);
}
