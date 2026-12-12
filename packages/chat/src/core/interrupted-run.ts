/** Older saved cards can contain CLI progress followed by raw JSONL instead of a reason.
 * Keep a later explicit exit receipt when present, without displaying the transcript. */
export function interruptedRunNotice({ text }: { text: string }, _optional = {}): string | undefined {
  const lines = text.split(/\r?\n/).map(line => line.trim());
  const last = lines.filter(Boolean).at(-1) ?? '';
  if (!/Reading prompt from stdin/i.test(text) && !/^\{\s*"type"\s*:\s*"(?:item|turn|thread)\./.test(last)) return undefined;
  const reason = lines.findLast(line => /^The Codex run stopped before finishing \((exit code -?\d+|signal SIG[A-Z0-9]+)\)\. Try again\.( Reference ERR-[A-Z0-9-]+)?$/.test(line));
  return reason ?? 'The Codex run stopped before finishing. Try again.';
}
