/**
 * @file The row of facts kept beside an error: what it is grouped by. The rule itself is core's, which
 * export uses too.
 */
import { randomUUID } from 'node:crypto';
import type { ErrorOrigin } from '@jini-ai/core/contracts/observability-module';
import { errorGroupFacts, type GroupFacts } from '@jini-ai/core/errors/group';
import type { SqliteTraceTags, TraceErrorRecord } from './contract.js';
import { errorGroup } from './error-group.js';
import { maskLinkedEvidence, type createEvidenceMasking } from './evidence-masking.js';
import { label } from './launch.js';
import { errorStatement } from './observability-rows.js';
import { maskErrorText } from './redaction.js';
import { createSignalTable } from './signal-tables.js';
import { ERROR_KEY, upsert, type Statement } from './statements.js';
import { markPendingEvidence, removePendingEvidence } from './pending-evidence.js';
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
  return [...createSignalTable('error_facts'), upsert({
    table: 'error_facts', conflictOn: ERROR_KEY,
    unless: keepExisting ? { table: 'errors', where: { ...tags, error_id: errorId } } : undefined,
    updateWhere: 'error_facts.synthetic = 1 AND excluded.synthetic = 0', row: {
      ...tags, launch_id: launchId, error_id: errorId, group_id: group.groupId, grouped_by: group.groupedBy, origin,
      type: group.type, code: group.code, file: group.location?.file ?? null, line: group.location?.line ?? null,
      function_name: group.location?.functionName ?? null, synthetic: synthetic ? 1 : 0, occurred_at: occurredAt,
    },
  })];
}

/**
 * The facts of one reported error, read from the raw value now, before it can change. Nothing is
 * returned for a record that carries neither the value nor an origin.
 */
export function reportedErrorFacts(input: TraceErrorRecord, settings: ErrorFactSettings): readonly Statement[] {
  if (input.origin === undefined && !('thrown' in input)) return [];
  const exactSecrets = [...settings.secrets, ...(input.exactSecrets ?? [])];
  const origin = input.origin === undefined ? null
    : label(maskErrorText({ text: input.origin, secrets: exactSecrets, homeDir: settings.homeDir }));
  return errorFactStatements({
    errorId: input.errorId, origin, synthetic: input.synthetic ?? false,
    occurredAt: input.occurredAt, tags: settings.tags, launchId: settings.launchId,
    keepExisting: input.keepExisting,
    facts: errorGroupFacts(
      { error: input.thrown, operation: input.operation, code: input.code, origin: input.origin, label: input.label },
      { exactSecrets, homeDir: settings.homeDir, appRoot: settings.appRoot, minifiedOrigins: settings.minifiedOrigins },
    ),
  });
}

/** Queues one reported error: its row, its facts and the masking of evidence already saved for its trace. */
export function errorRecorder({ queue, settings, factSettings, evidence }: {
  queue: Pick<ReturnType<typeof createWriteQueue>, 'writeRecord'>;
  settings: { tags: SqliteTraceTags; secrets: readonly string[]; homeDir?: string | undefined };
  factSettings: ErrorFactSettings;
  evidence: ReturnType<typeof createEvidenceMasking>;
}) {
  return (input: TraceErrorRecord) => {
    const secrets = [...(input.exactSecrets ?? [])];
    evidence.remember(input.traceId, secrets.length === 0 ? undefined : secrets);
    // Read before queueing: the thrown value may change by the time the batch is written.
    // A self-test's row is never grouped, so it stores no facts.
    const facts = input.selfTest ? [] : reportedErrorFacts(input, evidence.settings(input.traceId, factSettings));
    const traceId = input.traceId;
    const marker = traceId != null && secrets.length > 0 ? randomUUID() : undefined;
    const write: QueuedWrite = async db => {
      const scoped = evidence.settings(traceId, settings);
      const row = errorStatement({ input, settings: scoped });
      // The facts of a report that must not replace a row look for that row, so they run first.
      const statements = input.keepExisting ? [...facts, row]
        : [...supersededFactStatements({ errorId: input.errorId, tags: settings.tags }), row, ...facts];
      if (marker !== undefined) await removePendingEvidence(db, marker);
      for (const statement of statements) await db.run(statement);
    };
    if (marker === undefined || traceId == null) return queue.writeRecord(write, true);
    const prepare: NonNullable<QueuedWrite['prepare']> = async (db, preparation) => {
      // Every admitted report must leave its marker even if the close budget is already spent.
      await preparation.transaction(() => markPendingEvidence(db, marker, settings.tags, traceId));
      if (!preparation.keepGoing()) return false;
      const { tags, secrets: scoped } = evidence.settings(traceId, settings);
      // The queued report still owns its rule if newer reports filled the trace cache before commit.
      return maskLinkedEvidence(db, { traceId, tags, secrets: [...scoped, ...secrets] }, preparation);
    };
    return queue.writeRecord(Object.assign(write, { prepare }), true);
  };
}
