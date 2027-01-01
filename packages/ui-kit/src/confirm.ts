import type { AgentSpec } from './attrs.js';
export type ConfirmTone = 'default' | 'warning' | 'danger';
export type DismissReason = 'cancel-button' | 'escape' | 'backdrop' | 'close';
export interface ConfirmInput {
  readonly open: boolean; readonly title: string; readonly confirmLabel: string;
  readonly cancelLabel?: string; readonly tone?: ConfirmTone; readonly pending?: boolean;
  readonly consequence?: string; readonly agentHandle?: string | false; readonly agentMayConfirm?: boolean;
}
const defaultConsequences: ReadonlyMap<ConfirmTone, string> = new Map<ConfirmTone, string>([
  ['warning', 'changes access, but is reversible'], ['danger', 'cannot be undone'],
]);
/** A host's wording for the consequence a tone supplies when the caller gives none. Each is a clause:
 * it follows a semicolon in the action label and is shown as a sentence. */
export type ConfirmConsequences = Readonly<Partial<Record<Exclude<ConfirmTone, 'default'>, string>>>;
function consequenceClause({ own, tone, consequences }: { own: string | undefined; tone: ConfirmTone; consequences: ConfirmConsequences }): string | undefined {
  const translated = tone === 'default' ? undefined : consequences[tone]?.trim();
  return own?.trim() || translated || defaultConsequences.get(tone);
}
/** The visible line is a sentence; the action label keeps the bare clause after its semicolon. */
function asSentence({ clause }: { clause: string | undefined }): string | undefined {
  if (clause === undefined) return undefined;
  const text = clause.charAt(0).toLocaleUpperCase() + clause.slice(1);
  return /[.!?\u2026\u3002\uff01\uff1f]$/.test(text) ? text : `${text}.`;
}
/** A consequence as words alone, so that case, spacing and end punctuation do not hide a match. */
export function consequenceWords({ text }: { text: string }): string {
  const normalized = text.toLowerCase().replace(/can[\u2019']t\b/g, 'cannot').replace(/\s+/g, ' ');
  let end = normalized.length;
  while (end && /[\s.!?\u2026\u3002\uff01\uff1f]/.test(normalized.charAt(end - 1))) end -= 1;
  return normalized.slice(0, end);
}
export function planConfirm(required: ConfirmInput, optional: { consequences?: ConfirmConsequences } = {}) {
  const pending = required.pending === true, tone = required.tone ?? 'default';
  const consequence = consequenceClause({ own: required.consequence, tone, consequences: optional.consequences ?? {} });
  const consequenceLabel = consequence ? '; ' + consequence : '';
  const confirmLabel = `${required.confirmLabel} — ${required.title}${consequenceLabel}`;
  const cancelLabel = required.cancelLabel ?? 'Cancel';
  const agent = (action: string, label: string): AgentSpec | undefined => typeof required.agentHandle !== 'string' ? undefined :
    { handle: `${required.agentHandle}-${action}`, role: 'button', label };
  return Object.freeze({ initialFocus: 'cancel' as const, pending, dismissible: required.open && !pending,
    cancelDisabled: pending, confirmDisabled: pending, cancelLabel, confirmLabel, consequence, consequenceSentence: asSentence({ clause: consequence }),
    confirmVariant: tone === 'default' ? 'primary' as const : tone,
    cancel: agent('cancel', `${cancelLabel} — leaves "${required.title}" unconfirmed; no action taken`),
    confirm: required.agentMayConfirm === false ? undefined : agent('confirm', confirmLabel) });
}
/** Reads current policy on every invocation, so stale view callbacks cannot bypass a pending update. */
export function createConfirmController(required: {
  read: (required: Record<string, never>, optional?: Record<string, never>) => ConfirmInput;
  onConfirm: (required: Record<string, never>, optional?: Record<string, never>) => void | Promise<void>;
  onCancel: (required: Record<string, never>, optional?: Record<string, never>) => void;
}, _optional: Record<string, never> = {}) {
  let executing = false;
  return Object.freeze({
    requestDismiss(_required: { reason: DismissReason }, _optional: Record<string, never> = {}): boolean {
      if (executing || !planConfirm(required.read({})).dismissible) return false;
      required.onCancel({}); return true;
    },
    async confirm(input: { actor?: 'human' | 'agent' } = {}, _optional: Record<string, never> = {}): Promise<boolean> {
      const policy = required.read({});
      if (executing || !policy.open || policy.pending) return false;
      if (input.actor === 'agent' && policy.agentMayConfirm === false) return false;
      // Set synchronously before calling the port: two clicks in one React frame must not execute twice.
      executing = true;
      try { await required.onConfirm({}); return true; } finally { executing = false; }
    },
    isExecuting(_required: Record<string, never>, _optional: Record<string, never> = {}): boolean { return executing; },
  });
}
