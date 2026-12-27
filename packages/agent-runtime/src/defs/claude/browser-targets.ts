import type { Frame } from '@jini-ai/core/contracts/agents/live-chat-session';

const TARGET_ROW = /\b\[ref[=:]\s*(ref_\d+)\]/;
const FIND_ROW = /^\s*(?:[-•*]\s*|\d+\.\s*)?(ref_\d+)\s*[:–-]\s*(.+)$/;
const CONTROL_LABEL = /(?:^|\s)(?:button|link|menuitem|input|checkbox|switch|submit)\s+"([^"\r\n]+)"/i;
const TEXT_LIMIT = 64_000;

/** Browser frame values are untyped at the CLI boundary. */
export function browserRecord(value: unknown): Frame {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Frame : {};
}

function labelOnLine(line: string): readonly [string, string] | undefined {
  const tagged = TARGET_ROW.exec(line);
  const label = CONTROL_LABEL.exec(line);
  if (tagged && label) return [tagged[1]!, label[1]!];
  const found = FIND_ROW.exec(line);
  return found ? [found[1]!, CONTROL_LABEL.exec(found[2]!)?.[1] ?? found[2]!] : undefined;
}

/** Associate a label only with the reference on its own result row. */
export function browserTargetLabels(content: unknown): Map<string, string> {
  const labels = new Map<string, string>();
  if (!Array.isArray(content)) return labels;
  for (const block of content.map(browserRecord)) {
    if (block.type !== 'text' || typeof block.text !== 'string') continue;
    for (const line of block.text.slice(0, TEXT_LIMIT).split(/\r?\n/)) {
      const label = labelOnLine(line);
      if (label) labels.set(label[0], label[1].slice(0, 200));
    }
  }
  return labels;
}

export function browserActionHints(input: Frame, labels: ReadonlyMap<string, string> | undefined): string[] {
  const ref = input.ref ?? input.element_ref;
  const target = typeof ref === 'string' ? labels?.get(ref) : undefined;
  const summary = input.action_summary;
  return [target, typeof summary === 'string' ? summary.slice(0, 1000) : undefined]
    .filter((text): text is string => !!text);
}
