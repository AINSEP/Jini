import { createHash } from 'node:crypto';
/**
 * @file The row of facts kept beside an error: what it is grouped by. The rule itself is core's, which
 * export uses too.
 */
import type { ErrorOrigin } from '@jini-ai/core/contracts/observability-module';
import { errorGroupFacts, type GroupFacts } from '@jini-ai/core/errors/group';
import type { SqliteTraceTags, TraceErrorRecord } from './contract.js';
import { errorGroup } from './error-group.js';
import { label } from './launch.js';
import { errorStatement } from './observability-rows.js';
import { maskErrorText, shortened } from './redaction.js';
import { createSignalTable } from './signal-tables.js';
import { ERROR_KEY, upsert, type Statement } from './statements.js';
import { combineRules, traceOf, writeEvidence, type createEvidenceMasking, type TraceOwners } from './withheld-evidence.js';
import { evidenceBudget } from './stored-evidence.js';
import { SAME_TAGS, scopeValues } from './scope.js';
import type { SqliteTraceDatabase } from './contract.js';
import type { createWriteQueue, QueuedWrite } from './write-queue.js';

export interface ErrorFactSettings {
  readonly tags: SqliteTraceTags;
  readonly secrets: readonly string[];
  readonly homeDir?: string | undefined;
  readonly appRoot?: string | undefined;
  /** Errors from these origins arrive with no usable code locations, so they group by operation. */
  readonly minifiedOrigins?: readonly ErrorOrigin[] | undefined;
  readonly launchId: string | null;
}

export { errorGroup } from './error-group.js';

/** Drops the facts of a row saved under an ID from outside, which is about to be replaced. Run it
 * before the replacing row, which clears the mark. */
export function supersededFactStatements({ errorId, tags }: { errorId: string; tags: SqliteTraceTags }): readonly Statement[] {
  const row = 'app = ? AND scenario = ? AND "commit" = ? AND error_id = ?';
  const key = [tags.app, tags.scenario, tags.commit, errorId];
  return [...createSignalTable('error_facts'), {
    sql: `DELETE FROM error_facts WHERE ${row} AND EXISTS (SELECT 1 FROM errors WHERE ${row} AND provisional = 1)`,
    params: [...key, ...key],
  }];
}

/** One row beside an error. `synthetic` follows the error row: only a real cause replaces a placeholder.
 * With `keepExisting` it is written only for a new error, so it must run before the error's own row. */
export function errorFactStatements({ errorId, facts, origin, synthetic, occurredAt, tags, launchId, keepExisting }: {
  errorId: string; facts: GroupFacts; origin: string | null; synthetic: boolean; occurredAt: number;
  tags: SqliteTraceTags; launchId: string | null; keepExisting?: boolean | undefined;
}): readonly Statement[] {
  const group = errorGroup(facts);
  const statement = upsert({
    table: 'error_facts', conflictOn: ERROR_KEY,
    unless: keepExisting ? { table: 'errors', where: { ...tags, error_id: errorId } } : undefined,
    updateWhere: 'error_facts.synthetic = 1 AND excluded.synthetic = 0', row: {
      ...tags, launch_id: launchId, error_id: errorId, group_id: group.groupId, grouped_by: group.groupedBy, origin,
      type: group.type, code: group.code, file: group.location?.file ?? null, line: group.location?.line ?? null,
      function_name: group.location?.functionName ?? null, synthetic: synthetic ? 1 : 0, occurred_at: occurredAt,
    },
  });
  return [...createSignalTable('error_facts'), { ...statement, bound: { ...statement.bound!, operation: facts.operation } }];
}

/**
 * The facts of one reported error, read from the raw value now, before it can change. Nothing is
 * returned for a record that carries neither the value nor an origin.
 */
export function reportedErrorFacts(input: TraceErrorRecord, settings: ErrorFactSettings, family?: (key: string) => void): readonly Statement[] {
  if (input.origin === undefined && !('thrown' in input)) return [];
  const exactSecrets = [...settings.secrets, ...(input.exactSecrets ?? [])];
  const origin = input.origin === undefined ? null
    : label(maskErrorText({ text: input.origin, secrets: exactSecrets, homeDir: settings.homeDir }));
  const facts = errorGroupFacts(
    { error: input.thrown, operation: input.operation, code: input.code, origin: input.origin, label: input.label },
    { exactSecrets, homeDir: settings.homeDir, appRoot: settings.appRoot, minifiedOrigins: settings.minifiedOrigins },
  );
  family?.(errorGroup(facts).groupId);
  return errorFactStatements({
    errorId: input.errorId, origin, synthetic: input.synthetic ?? false,
    occurredAt: input.occurredAt, tags: settings.tags, launchId: settings.launchId,
    keepExisting: input.keepExisting,
    facts,
  });
}

interface ReportScope {
  db: SqliteTraceDatabase;
  cache: TraceOwners;
  evidence: ReturnType<typeof createEvidenceMasking>;
  tags: SqliteTraceTags;
  input: TraceErrorRecord;
  /**
   * The new secrets of this report alone. `owner` also holds those of earlier reports on its trace.
   * The rule stored in SQLite now carries the earlier secrets in place of the in-memory owner.
   */
  secrets: readonly string[];
}

/**
 * The rule for the report's own rows, and what to run once they have committed.
 * The latter used to be an in-memory update. The rule now commits with the report itself.
 */
async function reportRule({ db, cache, evidence, tags, input, secrets }: ReportScope) {
  const [old] = await db.query({
    sql: `SELECT trace_id, provisional FROM errors WHERE ${SAME_TAGS} AND error_id = ?`,
    params: [...scopeValues(tags), input.errorId],
  });
  const existing = old?.provisional === 1 && !input.keepExisting ? undefined : traceOf(old);
  const trace = input.traceId;
  const budget = evidenceBudget();
  if (secrets.length > 0 && trace != null) await evidence.withhold(db, cache, trace, secrets, budget);
  // The report may name another trace, or none, while its error is already saved under this one.
  if (secrets.length > 0 && existing !== undefined && existing !== trace) {
    await evidence.withhold(db, cache, existing, secrets, budget);
  }
  return combineRules(await evidence.rule(db, cache, trace),
    existing === trace ? undefined : await evidence.rule(db, cache, existing));
}

function occurrenceOf(input: TraceErrorRecord, family: string, isolated: boolean) {
  if (isolated || input.selfTest || input.synthetic || input.keepExisting) return undefined;
  // Use the same tool reason as the reader. Each receipt has a different ID.
  const prefix = 'Error ' + input.errorId + ': ';
  const reason = input.operation === 'tool.call' && input.message.startsWith(prefix)
    ? input.message.slice(prefix.length) : input.message;
  const key = createHash('sha256').update(JSON.stringify([family, input.operation, input.code, input.origin,
    reason, input.attributes?.['tool.id']])).digest('hex');
  return { key, id: input.errorId, first: input.occurredAt, last: input.occurredAt, count: 1 };
}

function summarized(input: TraceErrorRecord, group: QueuedWrite['occurrence']): TraceErrorRecord {
  const attributes = input.attributes;
  if (attributes && ('error.first' in attributes || 'error.last' in attributes || 'error.occurrences' in attributes)) {
    const other = { ...attributes };
    delete other['error.first'];
    delete other['error.last'];
    delete other['error.occurrences'];
    input = { ...input, attributes: other };
  }
  if (!group || group.count === 1) return input;
  return { ...input, attributes: { ...input.attributes, 'error.occurrences': group.count,
    'error.first': group.first, 'error.last': group.last } };
}

/** Queues one reported error: its row, its facts and the masking of evidence already saved for its trace. */
export function errorRecorder({ queue, settings, factSettings, evidence }: {
  queue: Pick<ReturnType<typeof createWriteQueue>, 'writeRecord' | 'countCut'>;
  settings: { tags: SqliteTraceTags; secrets: readonly string[]; homeDir?: string | undefined };
  factSettings: ErrorFactSettings;
  evidence: ReturnType<typeof createEvidenceMasking>;
}) {
  return (input: TraceErrorRecord) => {
    // A reporter repeats the secrets it was configured with. The store masks its own as each record is saved.
    const secrets = [...(input.exactSecrets ?? [])].filter(secret => secret && !settings.secrets.includes(secret));
    // Read before queueing: the thrown value may change by the time the batch is written.
    // A self-test's row is never grouped, so it stores no facts.
    let family = '';
    const facts = input.selfTest ? [] : reportedErrorFacts(input, factSettings, key => { family = key; });
    const occurrence = occurrenceOf(input, family, secrets.length > 0);
    const superseded = input.keepExisting ? [] : supersededFactStatements({ errorId: input.errorId, tags: settings.tags });
    const write: QueuedWrite = async (db, cache) => {
      const rule = await reportRule({ db, cache, evidence, tags: settings.tags, input, secrets });
      const saved = summarized(input, occurrence);
      const row = errorStatement({ input: saved, settings, blank: rule === null });
      // The facts of a report that must not replace a row look for that row, so they run first.
      const statements = input.keepExisting ? [...facts, row] : [...superseded, row, ...facts];
      await writeEvidence(db, statements, rule);
      if (shortened.has(saved) || (saved.attributes && shortened.has(saved.attributes))) return queue.countCut;
      return undefined;
    };
    if (occurrence) return queue.writeRecord(Object.assign(write, { occurrence }), true);
    if (secrets.length === 0) return queue.writeRecord(write, true);
    return queue.writeRecord(Object.assign(write, { isolated: true as const }), true);
  };
}
