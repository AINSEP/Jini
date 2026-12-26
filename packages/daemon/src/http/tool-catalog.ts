import type { ToolCatalogProvenance } from '@jini-ai/core/tool-search-ranker';
/**
 * @module tool-catalog
 *
 * `GET /api/tools/search` / `GET /api/tools/:id` — the discovery half of
 * `ai-control-plane.md` §29 / `PROP-tool-catalog-discovery-2026-07-26.md` §6.1's staged verbs
 * (`search_tools`/`describe_tool`), v0 scope: principal scoping through the host's `catalogFor` (or an explicitly unscoped host), no versioning, no schema
 * narrowing. `@jini-ai/mcp`'s `search_tools`/`describe_tool` tool defs proxy these two routes,
 * exactly mirroring how `run-tools.ts`'s tools proxy `runs.ts`.
 *
 * This module does not depend on `@jini-ai/registry/tool-catalog/sqlite` or `better-sqlite3` — `ToolCatalogQuery` is a
 * plain injected interface, structurally compatible with `@jini-ai/registry/tool-catalog/sqlite`'s
 * `searchToolCatalog`/`getToolCatalogEntry` so a caller wires those in with zero adapter code,
 * matching `db-ops.ts`'s established convention.
 *
 * **Deliberately not routed through `ToolExecutor`.** Unlike `db-ops.ts`'s three tools, nothing
 * here executes a handler or has a side effect — it is a read over a snapshot table. `PROP` §6.3:
 * "discovery is not permission... the catalog is never consulted for authorization." The actual
 * gate is still `ToolExecutor`, reached only via `execute_delegated_tool`
 * (`packages/daemon/src/delegated-tool-bridge.ts`) — finding a tool id here grants nothing.
 */
import type { AgentToolSideEffect, ToolDescriptor, ToolMetadata } from '@jini-ai/core';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { compactCommandDescription, EMPTY_COMMAND_INPUT_SCHEMA } from '@jini-ai/core/tool-command-validation';
import { inspectRegisteredCommand, reportIgnoredCommandExample } from '../tool-command-validation.js';
import { createApiError } from '@jini-ai/protocol';
import { defineJsonRoute, err, ok, type JsonRoutePorts, type Result } from '@jini-ai/core/contracts/server';
import { DEFAULT_TOOL_SEARCH_LIMIT } from '@jini-ai/core/tool-call-text';
import { parseCatalogBatchInput, parseCatalogDescribeInput, parseCatalogSearchInput } from './catalog-route-input.js';
import type { DaemonRouteHost } from './route-host.js';
import { gatedJsonRoute, type DaemonRoute } from './route-table.js';

export interface ToolCatalogSearchHit extends ToolCatalogProvenance {
  readonly unavailableReason?: string;
  /** Host-reviewed approval metadata is descriptive, never an execution grant. */
  readonly metadata?: Pick<ToolMetadata, 'approval' | 'connector'>;
  readonly readOnly?: boolean;
  readonly sideEffects?: AgentToolSideEffect | 'unknown';
  readonly id: string;
  readonly description: string;
  readonly source: string;
  readonly score: number;
  /** The standard discovery projection fills this for older catalog adapters. */
  readonly inputSignature?: string;
  readonly signature?: string;
}

export interface ToolCatalogEntry extends ToolCatalogProvenance {
  readonly metadata?: Pick<ToolMetadata, 'approval' | 'connector'> & { readonly mcpGatewayOnly?: true };
  readonly readOnly?: boolean;
  readonly sideEffects?: AgentToolSideEffect | 'unknown';
  readonly id: string;
  readonly description: string;
  readonly purpose?: string;
  readonly inputSchema?: unknown;
  readonly inputExample?: NonNullable<ToolDescriptor['inputExample']>;
  readonly usageNotes?: string;
  /** A bad model contract disables this entry, without breaking the other commands. */
  readonly unavailableReason?: string;
  readonly source: string;
  /**
   * Set only on guidance entries that are not tools themselves (a retired-alias pointer, a
   * namespace overview): every tool id the guidance points at. A read-only view shows guidance
   * only when each target is a registered read-only tool, and hides guidance without targets.
   */
  readonly targetToolIds?: readonly string[];
}

/** Optional describe inputs. */
export interface ToolCatalogDescribeOptions {
  /**
   * When set, the caller may use only these tool ids; guidance that lists tools (a namespace
   * overview) should list only these. Never consulted for a registered tool's own entry.
   */
  readonly visibleToolIds?: ReadonlySet<string>;
}

type ToolCatalogDescribeEntry = ToolCatalogEntry & {
  /** Keep the registry's descriptor identity so discovery reuses its inspection. Never sent on the wire. */
  readonly registeredDescriptor?: ToolDescriptor;
};

/** Structurally identical to `@jini-ai/registry/tool-catalog/sqlite`'s `searchToolCatalog`/`getToolCatalogEntry` — defined locally so this package incurs no `better-sqlite3` dependency. */
export interface ToolCatalogQuery {
  readonly search: ({ query }: { readonly query: string }, optionalArgs?: { readonly limit?: number | undefined }) => readonly ToolCatalogSearchHit[];
  readonly describe: ({ id }: { readonly id: string }, optional?: ToolCatalogDescribeOptions) => ToolCatalogDescribeEntry | null;
  /**
   * The same scoped entry as `describe`, read by the server itself when it publishes a run's startup
   * tools. An audited catalog leaves these reads out of the tool-call history, because the model did
   * not ask for them. Falls back to `describe` when absent.
   */
  readonly describeForStartup?: ({ id }: { readonly id: string }, optional?: ToolCatalogDescribeOptions) => ToolCatalogDescribeEntry | null;
}

/**
 * A principal-scoped host: the catalog view the requesting principal may discover (typically
 * `filterReadOnlyToolCatalog({ principal, registry, catalog })`). Called once per request and the
 * result is never kept, so one principal's view cannot be served to another. A throw fails the
 * request closed (generic internal error); it never falls back to an unscoped catalog.
 */
export interface ScopedToolCatalogHttpDeps {
  readonly catalogFor: (required: { readonly request: Request }) => ToolCatalogQuery | Promise<ToolCatalogQuery>;
}

/**
 * A single-principal host that has said so: every caller discovers the whole `catalog`. `unscoped`
 * must be the literal `true`; a host that passes only a catalog is refused, never served it.
 */
export interface UnscopedToolCatalogHttpDeps {
  readonly catalog: ToolCatalogQuery;
  readonly unscoped: true;
}

export type ToolCatalogHttpDeps = ScopedToolCatalogHttpDeps | UnscopedToolCatalogHttpDeps;

/**
 * The view this request may discover, resolved once during authentication. Fails closed: a host
 * that neither scopes the catalog nor declared itself unscoped gets an error, not the catalog.
 */
function resolveCatalogView({ request, deps }: { readonly request: Request; readonly deps: ToolCatalogHttpDeps }): ToolCatalogQuery | Promise<ToolCatalogQuery> {
  if ('catalogFor' in deps && typeof deps.catalogFor === 'function') return deps.catalogFor({ request });
  if ('unscoped' in deps && deps.unscoped === true) return deps.catalog;
  throw new Error('tool catalog: the host supplied no per-principal catalogFor and did not declare itself unscoped');
}

/** Both routes resolve the view the same way, before parsing. The batch uses that same view. */
const scopedCatalogPorts: JsonRoutePorts<ToolCatalogHttpDeps, ToolCatalogQuery> = {
  authenticate: ({ request, deps }) => resolveCatalogView({ request, deps }),
};

/** A handler reached without the resolved view (called directly, or mounted without the port) refuses. */
const missingCatalogView = () => err({ error: createApiError({ code: 'UNAUTHORIZED', message: 'tool discovery needs an authenticated catalog view' }) });

/** `GET /api/tools/search?q=...&limit=...` — ranked candidates only, never schemas (`PROP` §6.1). */
export const toolCatalogSearchRoute = defineJsonRoute<
  { query: string; limit: number },
  { hits: readonly ToolCatalogSearchHit[] },
  ToolCatalogHttpDeps,
  ToolCatalogQuery
>({
  method: 'get',
  path: '/api/tools/search',
  parse: (input) => parseCatalogSearchInput({ input, defaultLimit: DEFAULT_TOOL_SEARCH_LIMIT }),
  handle: ({ input, context }) => (context ? ok({ value: { hits: context.search({ query: input.query }, { limit: input.limit }) } }) : missingCatalogView()),
}, { requireSameOrigin: true, ports: scopedCatalogPorts });


/**
 * `GET /api/tools/:id` — full descriptor (schema included), paid for only once a candidate survives
 * search.
 *
 * An unknown tool id is **404 `NOT_FOUND`**, not 400. A well-formed request naming a catalog entry
 * that does not exist is a missing resource, not a malformed request — and the three sibling route
 * families in this package that have the same "the referenced thing isn't there" case
 * (`memory.ts`'s `memory not found`, `routines.ts`'s `routine not found`, `media.ts`'s
 * `media task not found`) all already answer 404. This route answered 400 until 2026-07-29 purely
 * because it reached for `validationError` — the same helper its `parse` step uses, where 400 *is*
 * correct — so a caller could not distinguish "you sent a bad request" from "that tool is gone".
 * `parse` failures here (a missing `:id` segment) are still 400.
 */
export const toolCatalogDescribeRoute = defineJsonRoute<{ id: string }, ToolCatalogEntry, ToolCatalogHttpDeps, ToolCatalogQuery>({
  method: 'get',
  path: '/api/tools/:id',
  parse: (input) => parseCatalogDescribeInput({ input }),
  handle: ({ input, context, deps }, { reporter } = {}) => {
    if (!context) return missingCatalogView();
    const entry = context.describe({ id: input.id });
    if (!entry) return missingEntry({ id: input.id, deps });
    const descriptor = describedEntry({ entry, reporter });
    // Like batch describe, publish the registry's validated example, including {} for no arguments.
    // Guidance is not a command: a closed empty schema would tell the model to call it with no arguments.
    if (entry.registeredDescriptor !== undefined || isGuidanceOnly(entry)) return ok({ value: descriptor });
    return ok({ value: compactCommandDescription({
      descriptor: descriptor.inputSchema == null ? { ...descriptor, inputSchema: EMPTY_COMMAND_INPUT_SCHEMA } : descriptor,
    }) });
  },
}, { requireSameOrigin: true, ports: scopedCatalogPorts });

// Scoped discovery and invocation must not reveal whether a missing id belongs to another caller.
export const SCOPED_TOOL_MISS = 'This tool is not available in this chat. Use search_tools to find available tools.';

function missingEntry({ id, deps }: { id: string; deps: ToolCatalogHttpDeps }, _optional: Record<string, never> = {}): Result<never> {
  if ('catalogFor' in deps) return err({ error: createApiError({ code: 'UNKNOWN_TOOL', message: SCOPED_TOOL_MISS }) });
  return err({ error: createApiError({ code: 'NOT_FOUND', message: `no catalog entry for tool id "${id}"` }) });
}

function inspectDescribedCommand<D extends ToolCatalogEntry | ToolDescriptor>(descriptor: D, reporter: Pick<ErrorReporter, 'record'> | undefined) {
  const inspection = inspectRegisteredCommand(descriptor);
  if ('reason' in inspection) reporter?.record({ error: new Error(inspection.reason), step: 'Describe command contract', operation: 'tool.catalog.describe' });
  else reportIgnoredCommandExample({ inspection, reporter });
  return inspection.descriptor;
}

function projectRegisteredCommand({ entry, descriptor }: { entry: ToolCatalogDescribeEntry; descriptor: ToolDescriptor }): ToolCatalogEntry {
  const { registeredDescriptor: _registered, inputSchema: _schema, inputExample: _example,
    usageNotes: _notes, unavailableReason: _reason, ...catalogFields } = entry;
  const { inputSchema, inputExample, usageNotes, unavailableReason } = descriptor;
  return { ...catalogFields, ...(inputSchema === undefined ? {} : { inputSchema }),
    ...(inputExample === undefined ? {} : { inputExample }), ...(usageNotes === undefined ? {} : { usageNotes }),
    ...(unavailableReason === undefined ? {} : { unavailableReason }) };
}

/** `targetToolIds` (even empty) marks guidance; without a schema there is nothing to call. */
function isGuidanceOnly(entry: ToolCatalogEntry): boolean {
  return entry.targetToolIds !== undefined && entry.inputSchema == null;
}

function describedEntry({ entry, reporter }: { entry: ToolCatalogDescribeEntry; reporter: Pick<ErrorReporter, 'record'> | undefined }): ToolCatalogEntry {
  if (entry.registeredDescriptor !== undefined) {
    // Inspect before projecting onto the row. Re-inspecting the merged row could regenerate an
    // example that the registry deliberately dropped and would lose diagnostic deduplication.
    return projectRegisteredCommand({ entry, descriptor: inspectDescribedCommand(entry.registeredDescriptor, reporter) });
  }
  // An informational catalog row has no input schema and can never be delegated as a command.
  if (entry.inputSchema == null && entry.unavailableReason === undefined) return entry;
  return inspectDescribedCommand(entry, reporter);
}

function describeBatch({ input, context, reporter, deps }: {
  deps: ToolCatalogHttpDeps;
  input: { ids: readonly string[] }; context?: ToolCatalogQuery | undefined; reporter: Pick<ErrorReporter, 'record'> | undefined;
}, _optional: Record<string, never> = {},
): Result<{ descriptors: readonly ToolCatalogEntry[] }> {
  if (!context) return missingCatalogView();
  const descriptors: ToolCatalogEntry[] = [];
  for (const id of input.ids) {
    const entry = context.describeForStartup ? context.describeForStartup({ id }) : context.describe({ id });
    if (!entry) return missingEntry({ id, deps });
    descriptors.push(describedEntry({ entry, reporter }));
  }
  return ok({ value: { descriptors } });
}

/** Resolve the full ordered batch under one caller view. Unknown IDs fail the whole request. */
export const toolCatalogDescribeBatchRoute = defineJsonRoute<{ ids: readonly string[] }, { descriptors: readonly ToolCatalogEntry[] }, ToolCatalogHttpDeps, ToolCatalogQuery>({
  method: 'post',
  path: '/api/tools/describe-batch',
  parse: (input) => parseCatalogBatchInput({ input }),
  handle: (required, { reporter } = {}) => describeBatch({ ...required, reporter }),
}, { requireSameOrigin: true, ports: scopedCatalogPorts });

/**
 * Both tool-catalog routes as data, each behind the same-origin gate its spec declares. A host
 * mounts the list; the routes never see the host's app. Batch uses the same gate and scoped catalog.
 */
export function toolCatalogRoutes({ deps, host }: { readonly deps: ToolCatalogHttpDeps; readonly host: DaemonRouteHost }, _optional: Record<string, never> = {}): DaemonRoute[] {
  return [
    gatedJsonRoute({ spec: toolCatalogSearchRoute, deps, host }), gatedJsonRoute({ spec: toolCatalogDescribeRoute, deps, host }),
    gatedJsonRoute({ spec: toolCatalogDescribeBatchRoute, deps, host }),
  ];
}
