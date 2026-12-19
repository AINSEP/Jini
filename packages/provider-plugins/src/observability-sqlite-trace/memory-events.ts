/**
 * @file The memory-observability vocabulary: validation for budget and guard labels, and the
 * bounded evidence a guard incident row carries. Labels are fixed identifiers, never user text;
 * the message names the actual numbers so "why did it restart" is answerable from the row alone.
 */
import type { OperationAttributes } from '@jini-ai/core/contracts/observability';
import type { GuardIncidentRecord, GuardHolders, ResourceSampleRecord } from './contract.js';

/** Samples kept in one incident row: enough to see the climb, bounded so one row cannot grow the file. */
export const MAX_GUARD_SAMPLES = 12;

const LABEL = /^[a-z][a-z0-9]*(?:[._][a-z0-9]+)*$/;

function assertLabel({ name, value }: { name: string; value: string }): void {
  if (typeof value !== 'string' || value.length > 64 || !LABEL.test(value)) {
    throw new TypeError(`${name} must be a lowercase dotted label of at most 64 characters, got ${JSON.stringify(value)}`);
  }
}

function assertByteCount({ name, value }: { name: string; value: number }): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer, got ${String(value)}`);
  }
}

/** Validates one budget report before anything is written. */
export function assertBudget({ budget, originalBytes, keptBytes }: {
  readonly budget: string; readonly originalBytes: number; readonly keptBytes: number;
}): void {
  assertLabel({ name: 'budget', value: budget });
  assertByteCount({ name: 'budget.originalBytes', value: originalBytes });
  assertByteCount({ name: 'budget.keptBytes', value: keptBytes });
  if (keptBytes > originalBytes) {
    throw new RangeError(`budget.keptBytes (${keptBytes}) cannot exceed budget.originalBytes (${originalBytes}) for ${budget}`);
  }
}

/** Validates a guard's own code and message; the host owns both, the engine owns their shape. */
export function assertGuardIncident({ code, message }: { readonly code: string; readonly message: string }): void {
  assertLabel({ name: 'guard code', value: code });
  if (typeof message !== 'string' || message.trim().length === 0) {
    throw new TypeError(`guard message must be non-empty specific text, got ${JSON.stringify(message)}`);
  }
}

/** Human units for a message; decimal so it matches how process meters report RSS. */
export function megabytes({ bytes }: { readonly bytes: number }): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

// Omit missing and empty chat IDs from incident descriptions.
export function hasOpenChatId(id: GuardHolders['openChatId']): id is string {
  return id !== undefined && id !== null && id !== '';
}

/** The incident's one-line message, built from what the guard actually saw. */
export function describeGuardIncident({ code, holders, samples }: {
  readonly code: string; readonly holders: GuardHolders; readonly samples: readonly ResourceSampleRecord[];
}): string {
  const last = samples.at(-1);
  const parts = [`Memory guard restart (${code})`];
  if (last !== undefined) parts.push(`rss ${megabytes({ bytes: last.rss })}`);
  const eventLogBytes = last?.eventLogRetainedBytes ?? holders.eventLogBytes;
  if (eventLogBytes !== undefined && eventLogBytes !== null) parts.push(`event log ${megabytes({ bytes: eventLogBytes })}`);
  if (hasOpenChatId(holders.openChatId)) {
    parts.push(`open chat ${holders.openChatId}`);
  }
  if (holders.largestMessageBytes !== undefined && holders.largestMessageBytes !== null) {
    parts.push(`largest message ${megabytes({ bytes: holders.largestMessageBytes })}`);
  }
  return `${parts.join('; ')}.`;
}

/** Short, redaction-safe attributes stored beside the incident row. */
export function guardAttributes({ holders, samples }: {
  readonly holders: GuardHolders; readonly samples: readonly ResourceSampleRecord[];
}): OperationAttributes {
  const last = samples.at(-1);
  const entries: Readonly<Record<string, string | number | undefined>> = {
    'guard.open_chat_id': holders.openChatId ?? undefined,
    'guard.largest_message_bytes': holders.largestMessageBytes ?? undefined,
    'guard.event_log_bytes': holders.eventLogBytes ?? last?.eventLogRetainedBytes,
    'guard.rss_bytes': last?.rss,
    'guard.heap_used_bytes': last?.heapUsed,
    'guard.sample_count': samples.length,
  };
  return Object.fromEntries(Object.entries(entries).filter((entry): entry is [string, string | number] => entry[1] !== undefined));
}

/** The samples and holders as bounded JSON for the `errors.details` column. */
export function guardDetails({ holders, samples }: {
  readonly holders: GuardHolders; readonly samples: readonly ResourceSampleRecord[];
}): Pick<GuardIncidentRecord, 'holders' | 'samples'> {
  return { holders, samples: samples.slice(-MAX_GUARD_SAMPLES) };
}
