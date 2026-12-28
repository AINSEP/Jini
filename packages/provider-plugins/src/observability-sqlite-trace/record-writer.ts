import { redactSecrets } from '@jini-ai/core/redaction';
import { defineRecordKind, validRecordValue, type RecordInput, type RecordKind, type RecordValue } from '@jini-ai/core/contracts/observability-module';
import { validTestRunId } from '@jini-ai/core/contracts/observability';
import type { SqliteTraceTags, SqlValue } from './contract.js';
import type { createEvidenceMasking } from './withheld-evidence.js';
import type { createWriteQueue } from './write-queue.js';
import { RECORDS, recordLimits, trimRecordSlice, writeLimits } from './record-storage.js';
import { scopeValues } from './scope.js';

type Drops = Map<string, Map<string, number>>;
type Options = {
  queue: ReturnType<typeof createWriteQueue>;
  evidence: ReturnType<typeof createEvidenceMasking>;
  tags: SqliteTraceTags;
  secrets: readonly string[];
  launchId: string | null;
  version: string | null;
  kinds: readonly RecordKind[];
  maxBytes: () => number;
  /** Kinds the open file cannot take from this build. Empty until the file has been opened. */
  refused: ReadonlySet<string>;
};

const CONFLICT = 'conflicting declaration';

class InvalidRecord extends TypeError {
  constructor(readonly reason: string) { super(`Declared record dropped: ${reason}.`); }
}

const IDENTIFIER = /^[\p{L}\p{N}][\p{L}\p{N}_.:@/-]{0,95}$/u;
const OUTCOMES = new Set(['succeeded', 'failed', 'cancelled']);
const ENVELOPE = new Set(['fields', 'at', 'traceId', 'runId', 'testRunId', 'outcome', 'durationMs']);

function dataObject(value: unknown, allowed?: ReadonlySet<string>): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(value))) return false;
  // Check descriptors before enumeration so no record value executes code on admission.
  return Reflect.ownKeys(value).every(key => typeof key === 'string' && (allowed?.has(key) ?? true) &&
    Object.hasOwn(Object.getOwnPropertyDescriptor(value, key) ?? {}, 'value'));
}

function identifier(value: unknown, mask: (text: string) => string): string | null {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !IDENTIFIER.test(value) || mask(value) !== value) throw new InvalidRecord('invalid envelope id');
  return value;
}

function quantity(value: unknown, whole: boolean): number | null {
  if (value === undefined) return null;
  if (typeof value !== 'number' || value < 0 || !(whole ? Number.isSafeInteger(value) : Number.isFinite(value))) {
    throw new InvalidRecord('invalid envelope number');
  }
  return value;
}

function fieldValue(kind: RecordKind, key: string, value: unknown, mask: (text: string) => string): RecordValue {
  const field = Object.hasOwn(kind.fields, key) ? kind.fields[key] : undefined;
  if (!field) throw new InvalidRecord('unknown field');
  if (!validRecordValue(field, value)) throw new InvalidRecord('invalid field value');
  if (typeof value !== 'string') return value;
  // Bound work before masking, and cap the displayed value only after secrets have been matched.
  if (value.length > 16_384) throw new InvalidRecord('text too long');
  const masked = mask(value);
  if (field.type === 'shortText') return [...masked].slice(0, 500).join('');
  if (masked !== value) throw new InvalidRecord('secret in structured field');
  return value;
}

function readFields(kind: RecordKind, input: RecordInput, mask: (text: string) => string) {
  if (!dataObject(input.fields)) throw new InvalidRecord('invalid fields object');
  const entries = Object.entries(input.fields);
  if (entries.length > 32) throw new InvalidRecord('too many fields');
  const fields = Object.fromEntries(entries.map(([key, value]) => [key, fieldValue(kind, key, value, mask)]));
  if (kind.latestBy && !Object.hasOwn(fields, kind.latestBy)) throw new InvalidRecord('missing latest id');
  return fields;
}

function envelope(input: RecordInput, mask: (text: string) => string) {
  if (!dataObject(input, ENVELOPE)) throw new InvalidRecord('invalid envelope');
  const traceId = identifier(input.traceId, mask);
  const runId = identifier(input.runId, mask);
  const testRunId = identifier(input.testRunId, mask);
  if (testRunId !== null && !validTestRunId(testRunId)) throw new InvalidRecord('invalid test run id');
  if (input.outcome !== undefined && !OUTCOMES.has(input.outcome)) throw new InvalidRecord('invalid outcome');
  return { traceId, runId, testRunId, outcome: input.outcome ?? null,
    at: quantity(input.at, true) ?? Date.now(), duration: quantity(input.durationMs, false) };
}

function isFailed(kind: RecordKind, fields: Record<string, RecordValue>, outcome: RecordInput['outcome'] | null) {
  const rule = kind.failedWhen;
  return outcome === 'failed' || (rule !== undefined && fields[rule.field] === rule.equals);
}

function sizeOf(params: readonly SqlValue[], json: string) {
  // Charge envelope, JSON, and an allowance for the row header and five indexes.
  return Buffer.byteLength(JSON.stringify(params)) + Buffer.byteLength(json) + 256;
}

function countDrop(drops: Drops, kind: string, reason: string) {
  const reasons = drops.get(kind) ?? new Map<string, number>();
  reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  drops.set(kind, reasons);
}

export function prepareRecordKinds(declarations: readonly RecordKind[]): RecordKind[] {
  const kinds = declarations.map(defineRecordKind);
  if (new Set(kinds.map(kind => kind.name)).size !== kinds.length) throw new TypeError('Duplicate declared record kind.');
  return kinds;
}

function saveRecord(
  options: Options, kind: RecordKind, input: RecordInput, dropLater: (reason: string) => void,
): void {
  if (options.refused.has(kind.name)) throw new InvalidRecord(CONFLICT);
  const mask = (text: string) => redactSecrets({ input: text }, { exactSecrets: options.secrets });
  const { traceId, runId, testRunId, outcome, at, duration } = envelope(input, mask);
  const fields = readFields(kind, input, mask);
  const latest = kind.latestBy === undefined ? null : String(fields[kind.latestBy]);
  const failed = isFailed(kind, fields, outcome);
  const args = [kind.name, at, ...scopeValues(options.tags), options.version, options.launchId, traceId,
    runId, testRunId, failed ? 'failed' : outcome, duration, latest, Number(failed)];
  const bytes = sizeOf(args, JSON.stringify(fields));
  if (bytes > recordLimits(options.maxBytes()).kind) throw new InvalidRecord('over size limit');
  const queued = options.queue.writeRecord(async (db, cache) => {
    // Opening the file is what finds a conflict, so a record admitted before that is checked here.
    if (options.refused.has(kind.name)) return dropLater(CONFLICT);
    const rule = await options.evidence.rule(db, cache, traceId);
    const safeFields = rule === null ? {} : Object.fromEntries(Object.entries(fields).map(([name, value]) =>
      [name, typeof value === 'string' ? redactSecrets({ input: value }, { exactSecrets: rule ?? [], policy: 'exact-only' }) : value]));
    const safeLatest = typeof safeFields[kind.latestBy ?? ''] === 'string' && safeFields[kind.latestBy ?? ''] === latest ? latest : null;
    const json = JSON.stringify(safeFields);
    const limits = await writeLimits(db, options.maxBytes(), kind.name);
    await db.run({
      sql: `INSERT INTO ${RECORDS} (kind, at, app, scenario, "commit", version, launch_id, trace_id, run_id,
        test_run_id, outcome, duration_ms, latest_id, failed, fields, bytes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [...args.slice(0, 12), safeLatest, args[13]!, json, sizeOf(args, json)],
    });
    while (await trimRecordSlice(db, limits)) {
      // The queue commits insertion and any required oldest-row deletions together.
    }
  });
  if (!queued) throw new InvalidRecord('write queue full');
}

export function recordWriter(options: Options) {
  const byName = new Map(options.kinds.map(kind => [kind.name, kind]));
  const drops: Drops = new Map();
  return {
    drops,
    record: async (name: string, input: RecordInput): Promise<void> => {
      const kind = byName.get(name);
      try {
        if (kind === undefined) throw new InvalidRecord('unknown kind');
        saveRecord(options, kind, input, reason => countDrop(drops, kind.name, reason));
      } catch (error) {
        // Count unknown names together so arbitrary strings never reach the screen or grow a map.
        countDrop(drops, kind?.name ?? '', error instanceof InvalidRecord ? error.reason : 'invalid record');
        if (process.env.NODE_ENV === 'test') throw error;
      }
    },
  };
}
