/** @file What an exporting adapter may send as a name or an attribute: a closed list of attribute
 * names, and values that look like names from code. Text a person typed does not look like one. */
import { redactSecrets } from '@jini-ai/core';
import { exportSafeHost, exportSafeModel, exportSafeName, exportSafeRequestName, exportSafeRoute } from '@jini-ai/core/redaction';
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

const ID = /^[A-Za-z0-9_-]{1,64}$/;
// The engine's own error id. Its digit groups can pass for a card number, which would drop the one
// value that finds the saved error, so only the secrets the host named apply to it.
const ERROR_ID = /^ERR-[0-9A-F]{4}(?:-[0-9A-F]{4}){3}$/;

export interface ExportFilter {
  readonly exactSecrets?: readonly string[] | undefined;
}

/** The value when it is a name, otherwise nothing: a doubtful name is left out whole, never cut up. */
export function exportName(value: unknown, filter: ExportFilter = {}): string | undefined {
  return exportSafeName(value, filter);
}

/** An operation or span name, which may be a request such as `GET /runs/:id`. */
export function exportOperationName(value: unknown, filter: ExportFilter = {}): string | undefined {
  return exportSafeName(value, filter) ?? exportSafeRequestName(value, filter);
}

/** A request, run or incident id. */
export function exportId(value: unknown, filter: ExportFilter = {}): string | undefined {
  if (typeof value !== 'string' || !ID.test(value)) return undefined;
  const exactSecrets = filter.exactSecrets ?? [];
  const masked = redactSecrets({ input: value }, ERROR_ID.test(value) ? { exactSecrets, policy: 'exact-only' } : { exactSecrets });
  return masked === value ? value : undefined;
}

/** The attributes that hold something wider than a name, and the rule for each. */
const BY_KEY: Readonly<Record<string, (value: unknown, filter: ExportFilter) => string | undefined>> = {
  operation: exportOperationName,
  'operation.name': exportOperationName,
  route: routeOrName,
  'http.route': routeOrName,
  'http.target': routeOrName,
  'server.address': exportSafeHost,
  model: exportSafeModel,
  // A tool from a server is named `server/tool`, the same shape as `vendor/model`.
  toolName: exportSafeModel,
  'tool.id': exportSafeModel,
};

function routeOrName(value: unknown, filter: ExportFilter): string | undefined {
  return exportSafeRoute(value, filter) ?? exportSafeName(value, filter);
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
    const rule = Object.hasOwn(BY_KEY, name) ? BY_KEY[name]! : exportName;
    const safe = typeof value === 'number' && Number.isFinite(value) ? value : rule(value, { exactSecrets });
    return safe === undefined ? [] : [[name, safe] as const];
  }));
}
