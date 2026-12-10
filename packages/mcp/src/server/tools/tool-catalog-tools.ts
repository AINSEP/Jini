/**
 * @module @jini-ai/mcp/server/tools/tool-catalog-tools
 *
 * `search_tools` / `describe_tool` — the discovery half of `ai-control-plane.md` §29 /
 * `PROP-tool-catalog-discovery-2026-07-26.md` §6.1, proxying `@jini-ai/http-kit`'s
 * `GET /api/tools/search` / `GET /api/tools/:id` exactly as `run-tools.ts`'s tools proxy
 * `runs.ts` — no separate authorization mechanism or catalog cache.
 *
 * v0 scope: no principal scoping, no versioning, no schema narrowing. Execution is unchanged —
 * a caller runs a discovered id through the delegated gateway (`../tools/delegated-tool.js`),
 * either with its legacy wrapper or a concrete definition published after a successful describe.
 * Both reach the same `ToolExecutor`.
 * Finding a tool id here grants nothing (`PROP` §6.3).
 * A host-bound catalog instead supplies caller-scoped reads and never publishes a concrete tool.
 */
import { getDaemonJson, postDaemonJson, safeDiagnostic } from '../daemon-client.js';
import { isNonArrayRecord, ToolInputError, type ToolDescriptor, type ToolMetadata } from '@jini-ai/core';
import { discoveryInputSignature, inputSignature, MAX_SIGNATURE_BYTES, toolCallText } from '@jini-ai/core/tool-call-text';
import type { CallToolResult } from '../adapters/sdk-wire.js';
import { META_TOOLS } from '../command-meta.js';
import type { SurfaceCommand, UnavailableTool } from '../command-surface-types.js';
import { inspectCommand } from '../command-validation.js';
import { daemonCallOptions, READ_ONLY_ANNOTATIONS, requireString, type McpToolContext, type McpToolDef } from '../tool-protocol.js';

/** Project the daemon descriptor after the handler has checked its shape and identity.
 * Unknown risk remains unclassified and therefore cannot claim a read-only annotation.
 * @complexity O(1); no effects. The schema is checked by the publication boundary.
 */
function describedDescriptor({ id, data }: { id: string; data: Record<string, unknown> }): ToolDescriptor & { readonly source?: string } {
  return {
    id,
    ...(typeof data.description === 'string' ? { description: data.description } : {}),
    ...(typeof data.source === 'string' ? { source: data.source } : {}),
    ...(typeof data.readOnly === 'boolean' ? { readOnly: data.readOnly } : {}),
    ...(data.inputSchema === undefined ? {} : { inputSchema: data.inputSchema }),
    ...(data.inputExample === undefined ? {} : { inputExample: data.inputExample as NonNullable<ToolDescriptor['inputExample']> }),
    ...(typeof data.usageNotes === 'string' ? { usageNotes: data.usageNotes } : {}),
    ...(typeof data.unavailableReason === 'string' ? { unavailableReason: data.unavailableReason } : {}),
  };
}

/** MCP publication metadata travels with the run view, not with the remote tool's annotations. */
export function gatewayOnlyDescriptor({ descriptor }: { descriptor: ToolDescriptor }): ToolDescriptor {
  const metadata = { ...descriptor.metadata, mcpGatewayOnly: true };
  return { ...descriptor, metadata };
}

function allowsMcpPublication({ id, data }: { id: string; data: Record<string, unknown> }): boolean {
  const metadata = { value: data.metadata };
  if (!isNonArrayRecord(metadata)) return true;
  if (metadata.value.callerScope === 'authenticated-frontend' || metadata.value.callerScope === 'host-only') {
    throw new ToolInputError({ message: `Tool '${id}' is unavailable for this caller` });
  }
  return metadata.value.mcpGatewayOnly !== true;
}

type DescriptorCall = 'publish' | 'gateway' | 'none';

function descriptorCall({ id, data }: { id: string; data: Record<string, unknown> }): DescriptorCall {
  const publish = allowsMcpPublication({ id, data });
  // A family can describe its members without owning an executable input contract.
  if (data.inputSchema == null) return 'none';
  return publish ? 'publish' : 'gateway';
}

function matchingDescription({ id, data }: { id: string; data: unknown }, _optional: Record<string, never> = {}): Record<string, unknown> | undefined {
  const checked = { value: data };
  return isNonArrayRecord(checked) && checked.value.id === id ? checked.value : undefined;
}

/** Check every position and MCP caller restriction before exposing any descriptor. */
export async function fetchStartupToolDescriptors({ ids, ctx }: { ids: readonly string[]; ctx: McpToolContext },
  _optional: Record<string, never> = {},
): Promise<readonly ToolDescriptor[]> {
  const data = await postDaemonJson({ baseUrl: ctx.baseUrl, route: '/api/tools/describe-batch', body: { ids } }, daemonCallOptions({ ctx }));
  const response = { value: data };
  const descriptors: unknown = isNonArrayRecord(response) ? response.value.descriptors : undefined;
  if (!Array.isArray(descriptors) || descriptors.length !== ids.length) throw new Error('The daemon returned an incomplete startup tool catalog.');
  // Gateway-only descriptors stay unpublished here too, matching the one-by-one describe path.
  return ids.flatMap((id, index) => {
    const entry = matchingDescription({ id, data: descriptors[index] });
    if (!entry) throw new Error('The daemon returned a mismatched startup tool descriptor.');
    const mode = descriptorCall({ id, data: entry });
    const descriptor = describedDescriptor({ id, data: entry });
    return mode === 'publish' || descriptor.unavailableReason !== undefined ? [descriptor] : [];
  });
}

interface ToolCatalogSearchResponse {
  readonly hits: ReadonlyArray<{
    readonly readOnly?: boolean;
    readonly sideEffects?: string;
    readonly id: string;
    readonly description: string;
    readonly source: string;
    readonly score: number;
    readonly signature?: string;
    readonly inputSignature?: string;
    readonly inputSchema?: unknown;
    readonly metadata?: Pick<ToolMetadata, 'approval' | 'connector'>;
  }>;
}

type ToolCatalogHit = ToolCatalogSearchResponse['hits'][number];
type CatalogRead<T> = T | null | undefined | Promise<T | null | undefined>;
export type ToolCatalogDescriptor = Pick<ToolDescriptor, 'id' | 'description' | 'readOnly' | 'inputSchema' | 'inputExample' | 'usageNotes' | 'unavailableReason'> & {
  readonly sideEffects?: NonNullable<ToolDescriptor['sideEffects']> | 'unknown';
};

export interface ToolCatalogBinding {
  readonly search: (required: { query: string }, options?: { limit?: number }) => CatalogRead<readonly ToolCatalogHit[]>;
  readonly describe: (required: { id: string }) => CatalogRead<ToolCatalogDescriptor>;
}

export interface ToolCatalogOptions {
  readonly executeInstruction: (required: { descriptor: ToolDescriptor }) => string;
  /** Safe to show the caller. Missing and hidden entries get the same reason. */
  readonly unavailableReason?: string;
  /** Optional vocabulary for finding tools, not extra tool arguments. */
  readonly hints?: { readonly sources?: readonly string[]; readonly keywords?: readonly string[] };
}

// FTS5 floors common-term IDF at 1e-6 and caps each term's multiplier at 2.2.
// Below 1e-5 a few ubiquitous terms can explain the entire score. Memory scores start at
// 1, and a complete lexical match still counts (the run catalog can give those score 0).
const MIN_CATALOG_MATCH_SCORE = 1e-5;
const NO_MATCH_HINT = 'This capability is not available here. Tell the user instead of searching again.';

function explainsSearchHit({ hit, terms }: { hit: ToolCatalogHit; terms: readonly string[] }): boolean {
  // An older daemon can return unscored hits. Their rank alone does not prove a miss.
  if (typeof hit.score !== 'number' || hit.score >= MIN_CATALOG_MATCH_SCORE) return true;
  const text = `${hit.id} ${hit.description}`.toLowerCase();
  return terms.length > 0 && terms.every(term => text.includes(term));
}

function searchResult({ query, hits, previews }: { query: string; hits: readonly ToolCatalogHit[]; previews: readonly ToolCatalogHit[] }): readonly ToolCatalogHit[] | CallToolResult {
  const terms = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  // Truncation is presentation only: a weak hit may still match text beyond its preview.
  if (hits.some(hit => explainsSearchHit({ hit, terms }))) return previews;
  const guidance = { matched: false, nearest: previews.slice(0, 3).map(({ id }) => ({ id })), hint: NO_MATCH_HINT };
  // Keep the legacy hits array as the first content block. The extra text also reaches clients
  // that only show the model MCP content, while structuredContent gives hosts a typed signal.
  return { content: [{ type: 'text', text: JSON.stringify(previews) }, { type: 'text', text: JSON.stringify(guidance) }],
    structuredContent: guidance };
}

function searchDescription(instruction: string): string {
  return `Search the durable tool catalog. Ranked hits include short descriptions and inputSignature, not full schemas. Supply all required arguments on the first call. For full details or an unclear signature, call describe_tool ${instruction}. If matched is false, the nearest ids are alternatives, not matches. Follow the stop hint. Otherwise, if nothing fits, try a higher limit or different phrasing.`;
}

/** `search_tools` -> `GET /api/tools/search` (`packages/daemon/src/http/tool-catalog.ts`'s `toolCatalogSearchRoute`). */
const daemonSearchTool: McpToolDef = {
  name: META_TOOLS.search,
  description: searchDescription('before calling execute_delegated_tool'),
  inputSchema: {
    type: 'object',
    properties: {
      // Descriptive phrasing, NOT keywords — and the example matters as much as the instruction.
      // The catalog is matched on tool *descriptions* (BM25 over description text), so a query
      // written in the register of a description retrieves far better than a keyword bag. Measured
      // on an independent n=130 blind set: terse keywords 25% top-1, descriptive phrasing 72%.
      // This field previously read 'Keywords to search for, e.g. "navigate page" or "fill form"',
      // which is the 25% form. It also directly contradicted the descriptive guidance a host server
      // may inject upstream (a host's agent-daemon systemOverlay said the opposite), so a caller was
      // given two conflicting instructions — with this one sitting on the parameter itself, read at
      // the moment the query is composed.
      //
      // NOT measured: which instruction won. The hypothesis was that a two-word example outranks
      // prose guidance, but the conflict was removed before anyone measured it, so treat that as
      // untested rather than established. What IS measured, on the coherent state after this fix:
      // 35/35 real search_tools calls across 24 live CLI sessions used descriptive phrasing.
      // Keep the example long-form; shortening it re-creates the 25% form.
      query: {
        type: 'string',
        description:
          'Describe what the tool you need DOES, the way its own documentation would describe it — a full phrase, not a keyword bag. Name the thing being acted on and the action, and include likely synonyms for both. Example: for a request like "how many people visited last week", write "retrieve site traffic and visitor analytics counts for a date range" rather than "visitors last week". Descriptive phrasing retrieves substantially better than terse keywords, because the catalog is matched on tool descriptions. Required.',
      },
      // Bounds mirror `packages/daemon/src/http/tool-catalog.ts`'s `parseSearchInput`
      // exactly (`MAX_SEARCH_LIMIT = 25`, `DEFAULT_SEARCH_LIMIT = 10`, integers only,
      // `>= 1`). Declared rather than left as a bare `number` so MCP validation and the
      // route agree: otherwise `0`/`1.5` pass here and are refused downstream, and `26`
      // passes here and is silently clamped — the caller is told one contract and given
      // another.
      // The escalation clause is the cheap half of a measured ceiling. On the same n=130 blind set,
      // with the host's operator-vocabulary + doc2query index folded in, the right tool is in the
      // default top 10 for 98% of cases and in the top 20 for 100% — so the residual misses are
      // ranked just below the cutoff, never absent. Raising the DEFAULT to 20 would buy those 2
      // cases at ~900 extra tokens on every single call; telling the caller to escalate on demand
      // buys the same ceiling only when it is needed. Same lever as the descriptive-phrasing fix
      // above: a prompt change, not an LLM call. Those numbers stay HERE, never in the description:
      // retrieval varies with each host's catalog and index, so one benchmark promises nothing to a caller.
      // Only escalate if the result did not explicitly mark the query as a no-match.
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: 25,
        clamp: true,
        description:
          'Max hits to return (1-25). Optional, defaults to 10. If the result says matched is false, stop and follow the hint. Otherwise, if none of the candidates fit, a HIGHER limit (try 25) or different phrasing may find a tool below the default cutoff.',
      },
      max_results: {
        type: 'integer',
        minimum: 1,
        maximum: 25,
        clamp: true,
        description: 'Alias of limit (1-25). Supply only one value when using both names.',
      },
    },
    required: ['query'],
    additionalProperties: false,
  },
  // Models also use this conventional search argument; normalize only the declared alias.
  argumentNormalization: { aliases: { max_results: 'limit' }, clamp: true },
  annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Search the tool catalog' },
  handler: async ({ args, ctx }) => {
    const query = requireString({ value: args.query, name: 'query' });
    const params = new URLSearchParams({ q: query });
    if (typeof args.limit === 'number') params.set('limit', String(args.limit));
    const data = await getDaemonJson<ToolCatalogSearchResponse>({ baseUrl: ctx.baseUrl, route: `/api/tools/search?${params.toString()}` }, daemonCallOptions({ ctx }));
    return searchResult({ query, hits: data.hits, previews: data.hits.map(hit => projectCatalogHit({ hit })) });
  },
};

/**
 * How the model calls a described tool, by the name this server actually offers: a published tool by its wire
 * name (`direct`), any other tool through the gateway with its registry id (`gateway`, also when the publication
 * was skipped because the tool list or schema budget is full), and a schema-less group not at all (`none`).
 * Publishing happens here, so the answer is what `tools/list` shows, never a guess.
 *
 * @returns `{ callAs, call }`, or `{ callAs: 'none' }` for a descriptor without an input schema.
 * @throws Whatever `publishTool` throws (a malformed schema), before any call text is built.
 * @complexity O(1) plus one `publishTool` call; no daemon I/O.
 */
async function callInstructions({ descriptor, ctx, mode }: { descriptor: ToolDescriptor; ctx: McpToolContext; mode: DescriptorCall }): Promise<{ callAs: 'direct' | 'gateway' | 'none'; call?: string }> {
  if (mode === 'none') return { callAs: 'none' };
  const readOnly = descriptor.readOnly === true;
  const publication = mode === 'publish' ? await ctx.publishTool?.({ descriptor }) : undefined;
  if (publication !== undefined && 'wireName' in publication) {
    return { callAs: 'direct', call: toolCallText({ toolId: descriptor.id }, { wireName: publication.wireName }) };
  }
  return { callAs: 'gateway', call: toolCallText({ toolId: descriptor.id }, { readOnly }) };
}

function describeDescription(fallback = ''): string {
  return `Get the full descriptor for one tool id found via search_tools — description, input schema, readOnly and sideEffects. Schema-less descriptors are information only. The result's callAs and call fields say exactly how to call it.${fallback} Supply id (aliases: toolId or name). Paid for only on the candidates that survive search, per the tool catalog's staged-discovery design.`;
}

/** Retain an owner-visible reason without exposing a rejected schema or example. */
export function unavailableCommandDescription({ id, reason, ctx }: { id: string; reason: string; ctx: McpToolContext }) {
  return { id, callAs: 'none', unavailableReason: safeDiagnostic({ text: reason }, daemonCallOptions({ ctx })) };
}

export function commandSource(command: SurfaceCommand): string {
  if ('input' in command) return 'local';
  if ('source' in command && typeof command.source === 'string') return command.source;
  return command.metadata?.mcpSource?.id ?? 'registry';
}

export function unavailableCommandLogText({ id, source, reason }: UnavailableTool): string {
  return `${reason.includes(id) ? reason : `Command ${id}. ${reason}`} Source: ${source}.`;
}

function describeFields(data: Record<string, unknown>, callable: boolean) {
  const { inputSignature: _preview, ...descriptor } = data;
  const signature = callable ? inputSignature({ inputSchema: descriptor.inputSchema }) : undefined;
  return signature === undefined || signature.includes(META_TOOLS.describe)
    ? descriptor
    : { ...descriptor, inputSignature: signature };
}

function describeCallableFields({ data, descriptor, ctx }: { data: Record<string, unknown>; descriptor: ToolDescriptor; ctx: McpToolContext }) {
  const { inputExample: _discarded, ...fields } = data;
  const inspection = inspectCommand(descriptor, { generateExample: false });
  if ('reason' in inspection) return describeFields(fields, true);
  if (inspection.exampleDiagnostic !== undefined) ctx.reportIgnoredExample?.({ descriptor, reason: inspection.exampleDiagnostic });
  const { inputSchema, inputExample } = inspection.descriptor;
  return describeFields({ ...fields, inputSchema, ...(inputExample === undefined ? {} : { inputExample }) }, true);
}

/** `describe_tool` -> `GET /api/tools/:id` (`packages/daemon/src/http/tool-catalog.ts`'s `toolCatalogDescribeRoute`). */
const daemonDescribeTool: McpToolDef = {
  name: META_TOOLS.describe,
  description: describeDescription(' Legacy fallback: use execute_readonly_delegated_tool only when readOnly is true.'),
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Tool id returned by search_tools. Supply id, toolId, or name.' },
      toolId: { type: 'string', description: 'Alias of id, matching the delegated-execute wrappers.' },
      name: { type: 'string', description: 'Alias of id.' },
    },
    anyOf: [{ required: ['id'] }, { required: ['toolId'] }, { required: ['name'] }],
    additionalProperties: false,
  },
  argumentNormalization: { aliases: { toolId: 'id', name: 'id' } },
  annotations: { ...READ_ONLY_ANNOTATIONS, title: 'Describe a tool' },
  handler: async ({ args, ctx }) => {
    const id = requireString({ value: args.id, name: 'id' });
    const data = await getDaemonJson({ baseUrl: ctx.baseUrl, route: `/api/tools/${encodeURIComponent(id)}` }, daemonCallOptions({ ctx }));
    // A host that publishes validates the daemon's answer (a mismatch is an error, as before); one that does not
    // passes an answer that is not this tool's descriptor through unchanged, with nothing to say about calling it.
    const checked = matchingDescription({ id, data });
    if (!checked) {
      if (ctx.publishTool === undefined) return data;
      throw new Error('daemon returned a mismatched tool descriptor');
    }
    const mode = descriptorCall({ id, data: checked });
    const descriptor = describedDescriptor({ id, data: checked });
    if (descriptor.unavailableReason !== undefined) {
      await ctx.publishTool?.({ descriptor });
      return unavailableCommandDescription({ id, reason: descriptor.unavailableReason, ctx });
    }
    const instructions = await callInstructions({ descriptor, ctx, mode });
    const fields = mode === 'none' ? describeFields(checked, false) : describeCallableFields({ data: checked, descriptor, ctx });
    return { ...fields, ...instructions };
  },
};

type BindingFor = (ctx: McpToolContext) => ToolCatalogBinding;

function createBoundSearch({ bindingFor, options }: { bindingFor: BindingFor; options: ToolCatalogOptions }): McpToolDef {
  const { hints } = options;
  const guidance = [
    hints?.sources?.length ? `Sources include ${hints.sources.join(', ')}.` : '',
    hints?.keywords?.length ? `Search terms include ${hints.keywords.join(', ')}.` : '',
  ].filter(Boolean).join(' ');
  return {
    ...daemonSearchTool,
    description: [searchDescription('before following its execution instruction'), guidance].filter(Boolean).join(' '),
    async handler({ args, ctx }) {
      const binding = bindingFor(ctx);
      const query = requireString({ value: args.query, name: 'query' });
      const hits = await binding.search({ query }, typeof args.limit === 'number' ? { limit: args.limit } : {});
      if (hits == null) throw new ToolInputError({ message: options.unavailableReason ?? 'The caller has no available tool catalog.' });
      return searchResult({ query, hits, previews: await Promise.all(hits.map(async hit => projectCatalogHit({ hit,
        inputSchema: hit.inputSchema ?? (boundedSignature(hit) === undefined ? (await binding.describe({ id: hit.id }))?.inputSchema : undefined),
      }))) });
    },
  };
}

/** Search previews stay schema-free even if a host store retains schemas on each hit. */
function boundedSignature({ inputSignature, signature }: ToolCatalogHit): string | undefined {
  const value = inputSignature ?? signature;
  return isBoundedSignature(value) ? value : undefined;
}

function isBoundedSignature(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Buffer.byteLength(value, 'utf8') <= MAX_SIGNATURE_BYTES;
}

// Reuse the signature's preview allowance. Paging measures characters, not UTF-8 bytes.
const MAX_DESCRIPTION_CHARS = MAX_SIGNATURE_BYTES;

function descriptionPreview(description: string): string {
  if (description.length <= MAX_DESCRIPTION_CHARS) return description;
  const prefix = description.slice(0, MAX_DESCRIPTION_CHARS - 1);
  const firstSentence = prefix.match(/^.*?[.!?](?=\s)/s)?.[0];
  // A hard cut can leave half of a supplementary Unicode character at the end.
  return firstSentence ?? `${prefix.replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`;
}

function projectCatalogHit({ hit, inputSchema }: { hit: ToolCatalogHit; inputSchema?: unknown }): ToolCatalogHit {
  const { id, description, source, score, readOnly, sideEffects, signature, metadata } = hit;
  return {
    id, description: descriptionPreview(description), source, score,
    inputSignature: boundedSignature(hit) ?? discoveryInputSignature({ inputSchema: inputSchema ?? hit.inputSchema }),
    ...(readOnly === undefined ? {} : { readOnly }),
    ...(sideEffects === undefined ? {} : { sideEffects }),
    ...(isBoundedSignature(signature) ? { signature } : {}),
    ...(metadata === undefined ? {} : { metadata }),
  };
}

function createBoundDescribe({ bindingFor, options }: { bindingFor: BindingFor; options: ToolCatalogOptions }): McpToolDef {
  return {
    ...daemonDescribeTool,
    description: describeDescription(),
    async handler({ args, ctx }) {
      const id = requireString({ value: args.id, name: 'id' });
      const data = await bindingFor(ctx).describe({ id });
      if (data?.id !== id) throw new ToolInputError({ message: options.unavailableReason ?? `Tool '${id}' is unavailable for this caller` });
      if (data.unavailableReason !== undefined) return unavailableCommandDescription({ id, reason: data.unavailableReason, ctx });
      if (data.inputSchema == null) return { ...describeFields(data, false), callAs: 'none' };
      const { sideEffects, ...descriptor } = data;
      const effect = sideEffects === undefined || sideEffects === 'unknown' ? {} : { sideEffects };
      return { ...describeFields(data, true),
        callAs: 'gateway', call: options.executeInstruction({ descriptor: { ...descriptor, ...effect } }) };
    },
  };
}

/** Build the daemon defaults or bind a host's already caller-scoped catalog. */
export function createToolCatalogTools(): readonly [McpToolDef, McpToolDef];
export function createToolCatalogTools(binding: ToolCatalogBinding, options: ToolCatalogOptions): readonly [McpToolDef, McpToolDef];
export function createToolCatalogTools(binding?: ToolCatalogBinding, options?: ToolCatalogOptions): readonly [McpToolDef, McpToolDef] {
  if (!binding || !options) return [{ ...daemonSearchTool }, { ...daemonDescribeTool }];
  return createScopedToolCatalogTools(() => binding, options);
}

export function createScopedToolCatalogTools(bindingFor: BindingFor, options: ToolCatalogOptions): readonly [McpToolDef, McpToolDef] {
  return [createBoundSearch({ bindingFor, options }), createBoundDescribe({ bindingFor, options })];
}

export const [searchToolsTool, describeToolTool] = createToolCatalogTools();

/** Both tool-catalog discovery tools, ready to pass as `createMcpToolServer`'s `tools` option. */
export const TOOL_CATALOG_TOOLS: readonly McpToolDef[] = [searchToolsTool, describeToolTool];
