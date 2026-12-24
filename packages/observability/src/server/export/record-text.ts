/** @file Applies configured secrets to every text field just before a record enters the queue. */
import { createHash } from 'node:crypto';
import type { ExportedRecord } from '@jini-ai/core/contracts/observability-module';
import { redactSecrets } from '@jini-ai/core/redaction';

const ID_FIELDS: ReadonlyMap<string, number> = new Map([
  ['traceId', 32], ['spanId', 16], ['parentSpanId', 16], ['groupId', 32],
]);

function maskText(input: string, key: string, exactSecrets: readonly string[]): string | null {
  // The builders already applied the rules for each field. Only configured secrets are added here
  // so a date in a model name or digits in a correlation id do not acquire a different meaning.
  const masked = redactSecrets({ input }, { policy: 'exact-only', exactSecrets });
  if (masked === input) return input;
  const width = ID_FIELDS.get(key);
  if (width !== undefined) return createHash('sha256').update(input).digest('hex').slice(0, width);
  if (key === 'role') return null;
  return masked;
}

function maskedFields(fields: object, exactSecrets: readonly string[], metric: boolean): object {
  return Object.fromEntries(Object.entries(fields).map(([key, value]: [string, unknown]) => {
    // Protocol discriminators are fixed vocabulary, never caller text.
    if (key === 'kind' || (metric && key === 'type')) return [key, value];
    if (typeof value === 'string') return [key, maskText(value, key, exactSecrets)];
    if (value !== null && typeof value === 'object') return [key, maskedFields(value, exactSecrets, metric)];
    return [key, value];
  }));
}

export function maskRecordText(record: ExportedRecord, exactSecrets: readonly string[]): ExportedRecord {
  if (exactSecrets.length === 0) return record;
  return maskedFields(record, exactSecrets, record.kind === 'metric') as ExportedRecord;
}
