import { redactErrorText, redactSecrets } from '@jini-ai/core/redaction';
import type { OperationAttributes } from '@jini-ai/core/contracts/observability';

const ID_ATTRIBUTES: ReadonlySet<string> = new Set(['agent.run.id', 'budget.run_id', 'gen_ai.conversation.id', 'guard.open_chat_id']);
const PSEUDONYM = /^~[A-Za-z0-9_-]{43}$/;

export function isIdentityAttribute(name: string): boolean {
  return ID_ATTRIBUTES.has(name);
}

export function isTracePseudonym(text: string): boolean {
  return PSEUDONYM.test(text);
}

/** One redaction owner for every stored string: shared lexical rules plus the host's exact secrets.
 * Callers send content here and keep generated IDs and fixed labels intact for correlation.
 */
export function mask({ text, secrets }: { text: string; secrets: readonly string[] }): string {
  return redactSecrets({ input: text }, { exactSecrets: secrets });
}

/** Every stored error message and stack passes through here, just before it is saved. */
export function maskErrorText({ text, secrets, homeDir }: { text: string; secrets: readonly string[]; homeDir?: string | undefined }): string {
  return redactErrorText({ text }, { exactSecrets: secrets, homeDir });
}

// Admission creates fresh row inputs and attribute maps. Track a cut across stages
// without persisting a marker or incrementing counters before the transaction commits.
export const shortened = new WeakSet<object>();

export function boundedField(owner: object, text: string, limit: number): string {
  if (text.length <= limit) return text;
  shortened.add(owner);
  return text.slice(0, limit);
}

/** Attribute values are masked before they are serialized; numbers stay numbers. */
export function attributeJson({ value, masked }: {
  value: OperationAttributes | undefined;
  /** The masking of the row being written: `mask`, or `maskErrorText` for a saved error. */
  masked: (text: string) => string;
}): string {
  if (value === undefined) return '{}';
  return JSON.stringify(Object.fromEntries(Object.entries(value).map(([name, entry]) => {
    // Budget owners are independently bounded IDs; truncating them would break exact joins.
    if (name === 'budget.run_id' && typeof entry === 'string') return [name, masked(entry)];
    // Keep admitted pseudonyms and their fixed field names stable for the reader's joins.
    if (isIdentityAttribute(name) && typeof entry === 'string' && isTracePseudonym(entry)) return [name, entry];
    return [
      boundedField(value, masked(name), 64),
      typeof entry === 'number' ? entry : boundedField(value, masked(entry), 512),
    ];
  })));
}
