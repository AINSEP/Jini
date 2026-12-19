import { redactSecrets } from '@jini-ai/core/redaction';
import type { OperationAttributes } from '@jini-ai/core/contracts/observability';

/** One redaction owner for every stored string: shared lexical rules plus the host's exact secrets.
 * Callers send content here and keep generated IDs and fixed labels intact for correlation.
 */
export function mask({ text, secrets }: { text: string; secrets: readonly string[] }): string {
  return redactSecrets({ input: text }, { exactSecrets: secrets });
}

/** Attribute values are masked before they are serialized; numbers stay numbers. */
export function attributeJson({ value, secrets }: { value: OperationAttributes | undefined; secrets: readonly string[] }): string {
  if (value === undefined) return '{}';
  return JSON.stringify(Object.fromEntries(Object.entries(value).map(([name, entry]) => [
    mask({ text: name, secrets }).slice(0, 64),
    typeof entry === 'number' ? entry : mask({ text: entry, secrets }).slice(0, 512),
  ])));
}
