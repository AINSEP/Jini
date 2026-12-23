/**
 * @file What an error is grouped by: its origin, type and the first place in the application's own
 * code. Line numbers move between builds, so they are kept for reading and left out of the group.
 */
import { createHash } from 'node:crypto';
import type { ErrorLocation, ErrorOrigin } from '@jini-ai/core/contracts/observability-module';
import type { SqliteTraceTags, TraceErrorRecord } from './contract.js';
import { crashFacts } from './crash-locations.js';
import { label } from './launch.js';
import { mask, maskErrorText } from './redaction.js';
import { createSignalTable } from './signal-tables.js';
import { ERROR_KEY, upsert, type Statement } from './statements.js';

const GROUP_ID_CHARS = 32;

export interface ErrorFactSettings {
  readonly tags: SqliteTraceTags;
  readonly secrets: readonly string[];
  readonly homeDir?: string | undefined;
  readonly appRoot?: string | undefined;
  /** Errors from these origins arrive with no usable code locations, so they group by operation. */
  readonly minifiedOrigins?: readonly ErrorOrigin[] | undefined;
  readonly launchId: string | null;
}

export interface GroupFacts {
  readonly type: string | null;
  readonly code: string | null;
  readonly operation: string;
  readonly locations: readonly ErrorLocation[];
}

/** Also how a reader groups an error that was stored with no facts. */
export function errorGroup({ type, code, operation, locations }: GroupFacts) {
  const location = locations.find(({ file }) => !/^(?:node:|node_modules\/|<)/.test(file) && file !== '') ?? null;
  const basis = location === null
    ? ['operation', type ?? 'unknown', code, operation]
    : ['location', type ?? 'unknown', location.file, location.functionName];
  return {
    groupId: createHash('sha256').update(JSON.stringify(basis)).digest('hex').slice(0, GROUP_ID_CHARS),
    groupedBy: location === null ? 'operation' as const : 'location' as const,
    type: type ?? 'unknown',
    code,
    location,
  };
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

/** Errors from a minified origin keep no code locations, so they group by operation. */
function keptLocations({ found, origin, minifiedOrigins, text }: {
  found: readonly ErrorLocation[]; origin: ErrorOrigin | undefined;
  minifiedOrigins: readonly ErrorOrigin[] | undefined;
  text: (value: string | null, max: number) => string | null;
}): readonly ErrorLocation[] {
  if (origin !== undefined && (minifiedOrigins?.includes(origin) ?? false)) return [];
  return found.map(location => ({
    file: text(location.file, 512) ?? '', line: location.line, functionName: text(location.functionName, 256),
  }));
}

/**
 * The facts of one reported error, read from the raw value now, before it can change. Nothing is
 * returned for a record that carries neither the value nor an origin. Never throws: `crashFacts`
 * reads a hostile value safely.
 */
export function reportedErrorFacts(input: TraceErrorRecord, settings: ErrorFactSettings): readonly Statement[] {
  if (input.origin === undefined && !('thrown' in input)) return [];
  const secrets = [...settings.secrets, ...(input.exactSecrets ?? [])];
  const text = (value: string | null | undefined, max = 128): string | null => (value === null || value === undefined
    ? null : label(maskErrorText({ text: value, secrets, homeDir: settings.homeDir }), max));
  const found = crashFacts(input.thrown, settings.appRoot, value => mask({ text: value, secrets }));
  const locations = keptLocations({
    found: found.locations, origin: input.origin, minifiedOrigins: settings.minifiedOrigins, text,
  });
  return errorFactStatements({
    errorId: input.errorId, origin: text(input.origin), synthetic: input.synthetic ?? false,
    occurredAt: input.occurredAt, tags: settings.tags, launchId: settings.launchId,
    keepExisting: input.keepExisting,
    facts: {
      type: text(found.errorType), code: text(input.code ?? found.errorCode),
      operation: text(input.operation, 256) ?? 'unknown', locations,
    },
  });
}
