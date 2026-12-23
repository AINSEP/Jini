/** @file What an exporting adapter may send as a name or an attribute: a closed list of attribute
 * names, and values that look like names from code. Text a person typed does not look like one. */
import { redactSecrets } from '@jini-ai/core';
import type { AiExportFields } from '@jini-ai/core/contracts/observability-module';

/** What a host allows about AI work to be sent. Absent sends none of it. */
export type AllowedAiFields = Partial<AiExportFields>;

const ALWAYS = [
  'agentId', 'process', 'operation', 'operation.name', 'operation.kind', 'operation.outcome', 'operation.failed',
  'route', 'jobName', 'outcome', 'origin', 'kind', 'surface', 'agent.run.status',
];
const AI: readonly (readonly [keyof AiExportFields, readonly string[]])[] = [
  ['model', ['provider', 'model']],
  ['toolNames', ['toolName', 'tool.id']],
];

/** Spaces only after a request method, so sentences and postal addresses do not pass. */
const NAME = /^(?:[A-Z]{3,7} )?[A-Za-z0-9_$.:/{}()[\]*-]{1,128}$/;
/** A web address, or a long run of digits or hex such as a phone number or a key. */
const NOT_A_NAME = /:\/\/|\d{9,}|[0-9a-f]{24,}/i;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface ExportFilter {
  readonly exactSecrets?: readonly string[] | undefined;
}

const clean = (input: string, { exactSecrets = [] }: ExportFilter) => redactSecrets({ input }, { exactSecrets }) === input;

/** The value when it is a name, otherwise nothing: a doubtful name is left out whole, never cut up. */
export function exportName(value: unknown, filter: ExportFilter = {}): string | undefined {
  if (typeof value !== 'string' || !NAME.test(value) || NOT_A_NAME.test(value)) return undefined;
  return clean(value, filter) ? value : undefined;
}

/** A request, run or incident id. */
export function exportId(value: unknown, filter: ExportFilter = {}): string | undefined {
  return typeof value === 'string' && ID.test(value) && clean(value, filter) ? value : undefined;
}

export interface ExportAttributeOptions extends ExportFilter {
  readonly aiFields?: AllowedAiFields | undefined;
  /** More names an adapter writes itself. Their values are filtered the same way. */
  readonly also?: readonly string[] | undefined;
}

export function exportAttributes(
  attributes: Readonly<Record<string, unknown>>,
  { aiFields = {}, exactSecrets, also = [] }: ExportAttributeOptions = {},
): Record<string, string | number> {
  const names = [...ALWAYS, ...also, ...AI.flatMap(([field, listed]) => (aiFields[field] === true ? listed : []))];
  return Object.fromEntries(names.flatMap(name => {
    const value = attributes[name];
    const safe = typeof value === 'number' && Number.isFinite(value) ? value : exportName(value, { exactSecrets });
    return safe === undefined ? [] : [[name, safe] as const];
  }));
}
