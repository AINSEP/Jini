/**
 * @file Agent tools for site search (lot S6), subpath `@jini-ai/search/tools`.
 *
 * `search_query` and `search_status` are reads. `search_reindex` (bulk vendor writes = cost) and
 * `search_set_provider` (a settings change plus a full backfill into another backend) ask the human
 * first through core's approval lifecycle; only the reindex grant may be remembered, per provider.
 *
 * Agents only ever see PUBLIC results: `search_query` never passes viewer audiences to the service,
 * so a members-only document cannot reach a model context through this tool.
 *
 * Permission is checked through an injected `requirePermission` port (the `@jini-ai/db` transfer
 * tools' shape) rather than `@jini-ai/cms/core`'s helper, so this generic package keeps its single
 * `@jini-ai/core` dependency; the host binds the port to its own permission catalog.
 */
import {
  buildDomainRegistrations, createApprovalHandler, indexCatalogById, optionalString, readToolLimit, requireInputRecord, requireNoInput, requireString, ToolInputError, withToolMetadata,
  type AgentToolDefinition, type ApprovalAnswer, type AgentToolSideEffect, type RememberedApprovalPort, type ToolExecutionContext, type ToolExecutionOptions, type ToolHandler, type ToolRegistration,
} from '@jini-ai/core';
import { toolMetadata } from '@jini-ai/core/tool-metadata/search';
import type { ProviderRegistry } from '@jini-ai/core/provider-registry';
import type { SearchProvider, SearchQuery } from '@jini-ai/core/contracts/site/search';
import type { SearchIndexer, SearchService } from './api.js';
import { BUILTIN_SEARCH_PROVIDER_ID } from './contract.js';

export const SEARCH_TOOL_DOMAIN = 'search';
/** Reads: the setting and index health are site settings; results are public content only. */
export const SEARCH_READ_PERMISSION = 'settings.read';
/** Writes: choosing and re-filling a search backend is an integration change. */
export const SEARCH_MANAGE_PERMISSION = 'admin.integrations.manage';

/** What the human is asked to approve. */
export interface SearchApprovalDescription {
  readonly action: 'reindex' | 'set_provider';
  readonly siteId: string;
  readonly providerId: string;
  /** The provider the site uses now (null when search was never configured). */
  readonly fromProviderId: string | null;
  readonly summary: string;
}

export interface SearchToolDeps {
  readonly workspaceId: string;
  readonly siteId: string;
  readonly service: SearchService;
  readonly indexer: Pick<SearchIndexer, 'startRebuild'>;
  readonly registry: ProviderRegistry<SearchProvider>;
  /** @throws When the principal lacks the permission (the host's own error). */
  requirePermission(required: { readonly principalId: string; readonly permission: string }): Promise<void>;
  /** The host's confirmation transport (e.g. an approval card). */
  askHuman(required: { readonly ctx: ToolExecutionContext; readonly description: SearchApprovalDescription }, optional: ToolExecutionOptions): Promise<ApprovalAnswer>;
  /**
   * Persist the per-site `search.provider` setting. `principalId` is the calling tool principal, so
   * the host's settings ledger records who made the change (added 2026-10-21, additive).
   */
  setProviderSetting(required: { readonly siteId: string; readonly providerId: string; readonly principalId: string }): Promise<void>;
}

const NO_INPUT = { type: 'object', additionalProperties: false, properties: {} } as const;

export const catalog: AgentToolDefinition[] = [
  {
    name: 'search_query',
    purpose: 'Search this site’s published public content with optional collection, locale, and field filters.',
    description: `Searches this site's published PUBLIC content only and returns ranked plain-text hits with highlight ranges.
Use when: Finding published posts, pages, or other public site documents matching a search query.
Don't use when: Checking which search backend is configured or how indexing is progressing (use search_status), or rebuilding a stale index (use search_reindex).
Arguments: Pass text (required non-empty query string); optionally pass collections (array of collection names such as ["post","page"]), locale, filters (exact-match object of string, number, or boolean values), limit (positive integer, capped at 100, default 10), and cursor (nextCursor from the previous page).
Returns: {status: "ok", providerId, page: {hits: [{key, url, title, snippet, highlights, score}], nextCursor?}}, or {status: "invalid", message} or {status: "unavailable", reason}.
Side effects: None; read-only. Never passes viewer audiences, so members-only and draft documents are never returned.
Fails when: Caller lacks settings.read (host permission error), or text, collections, filters, limit, locale, or cursor is malformed (ToolInputError); bad query syntax returns status "invalid" and backend outages return status "unavailable".`,
    metadata: {
      search: {
        keywords: 'site search find published content query articles posts pages full text results lookup',
        queries: [
          'Search the site for published articles mentioning pricing.',
          'Find public pages in the blog collection about onboarding.',
          'Search my site for posts about pricing.',
          'Which pages mention our refund policy?',
          'Find published content matching a phrase.',
        ],
      },
    },
    sideEffects: 'none',
    authorization: { permission: SEARCH_READ_PERMISSION },
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['text'],
      properties: {
        text: { type: 'string', minLength: 1, description: 'What to search for.' },
        collections: { type: 'array', items: { type: 'string' }, description: 'Limit to these collections, e.g. ["post","page"].' },
        locale: { type: 'string' },
        filters: { type: 'object', additionalProperties: { type: ['string', 'number', 'boolean'] }, description: 'Exact-match field filters.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Hits per page (default 10, server-capped at 100).' },
        cursor: { type: 'string', description: 'nextCursor from the previous page of the same query.' },
      },
    },
  },
  {
    name: 'search_status',
    purpose: 'Inspect this site’s active and building search providers, generation, and indexing counts.',
    description: `Reports this site's current search backend configuration, active and building index generations, and document indexing counts.
Use when: Checking which search provider is active, whether a provider plugin is loaded, or whether a reindex or provider switch is currently building.
Don't use when: Searching published content (use search_query), starting a rebuild (use search_reindex), or switching backends (use search_set_provider).
Arguments: None; pass an empty object or omit arguments.
Returns: {siteId, active, building}, where active and building are each null or {providerId, generation, registered, counts: {pending, indexed, unknown, failed}}.
Side effects: None; read-only.
Fails when: Caller lacks settings.read (host permission error) or unexpected arguments are supplied (ToolInputError).`,
    metadata: {
      search: {
        keywords: 'search status index health search backend progress provider indexed pending failed builtin',
        queries: [
          'Which search engine is our site using right now?',
          'Check if the search index rebuild has finished yet.',
          'Is site search working?',
          'Which search provider does my site use?',
          'How many documents are indexed?',
        ],
      },
    },
    sideEffects: 'none',
    authorization: { permission: SEARCH_READ_PERMISSION },
    inputSchema: NO_INPUT,
  },
  {
    name: 'search_reindex',
    purpose: 'Rebuild this site’s search index in the active provider after human approval.',
    description: `Starts a full background rebuild of this site's search index into a new generation on the active search provider, after human approval.
Use when: Re-indexing all public site documents from scratch in the current search provider because results are missing or stale.
Don't use when: Switching to a different search provider (use search_set_provider) or checking rebuild progress (use search_status).
Arguments: None; pass an empty object or omit arguments.
Returns: {started: true, providerId, generation} after approval or a remembered grant and a successful start, {started: false, code, message} when refused (not_configured or provider_not_registered), or {started: false, reason} when approval is not confirmed.
Side effects: After human approval (may be remembered per provider), persists a new building generation and writes every public document to the provider in the background while the old index keeps serving; changes nothing if refused or not confirmed.
Fails when: Caller lacks admin.integrations.manage (host permission error) or unexpected arguments are supplied (ToolInputError); returns code "not_configured" when no active provider is set or "provider_not_registered" when the active provider is not loaded.`,
    metadata: {
      search: {
        keywords: 'rebuild search index reindex refresh search results full backfill',
        queries: [
          'Rebuild our site search index from scratch.',
          'Refresh the search index so missing pages show up.',
        ],
      },
    },
    sideEffects: 'mutates-durable-state',
    authorization: { permission: SEARCH_MANAGE_PERMISSION },
    actorClassRule: 'confirmer-must-equal-own-delegatedBy',
    inputSchema: NO_INPUT,
  },
  {
    name: 'search_set_provider',
    inputExample: { providerId: BUILTIN_SEARCH_PROVIDER_ID },
    purpose: 'Switch this site’s search backend to a registered provider and start backfilling it after human approval.',
    description: `Switches this site's search backend to a registered providerId and starts filling a new index generation in the background, after mandatory human confirmation.
Use when: Moving site search from one configured backend (or none) to another registered provider such as "builtin".
Don't use when: Rebuilding the index in the already-active provider (use search_reindex) or checking which provider is currently active (use search_status).
Arguments: Pass providerId (required non-empty id of a registered search provider, e.g. "builtin").
Returns: {started: true, providerId, generation} after confirmation, or {started: false, reason} when not confirmed.
Side effects: Always asks the human for approval (never remembered); on approval, persists the site's search.provider setting and starts a background backfill generation while the current provider keeps serving; changes nothing if refused or not confirmed.
Fails when: Caller lacks admin.integrations.manage (host permission error), or providerId is missing or not registered (ToolInputError listing the registered provider ids).`,
    metadata: {
      search: {
        keywords: 'change search provider switch search backend configure search builtin engine',
        queries: [
          'Switch site search to the built-in search provider.',
          'Change which search backend our website uses.',
        ],
      },
    },
    sideEffects: 'mutates-durable-state',
    authorization: { permission: SEARCH_MANAGE_PERMISSION },
    actorClassRule: 'confirmer-must-equal-own-delegatedBy',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['providerId'],
      properties: { providerId: { type: 'string', minLength: 1, description: 'A registered search provider id, e.g. "builtin".' } },
    },
  },
];

/** Independently derived from the calls each handler below makes. */
// Spell out the readonly map because the guard cannot resolve the registration kit's type alias.
export const derivedRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map([
  // service.query -> provider.query + access.visibleKeys: reads only.
  ['search_query', 'none'],
  // service.status -> targets.get + state.counts: reads only.
  ['search_status', 'none'],
  // indexer.startRebuild -> targets.setBuilding: persists a new building generation.
  ['search_reindex', 'mutates-durable-state'],
  // setProviderSetting + indexer.startRebuild: persists the setting and a building generation.
  ['search_set_provider', 'mutates-durable-state'],
]);

type FilterValue = string | number | boolean;

function optionalStringList(input: Record<string, unknown>, key: string): string[] | undefined {
  const value = input[key];
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) throw new ToolInputError({ message: `'${key}' must be an array of strings` });
  return value as string[];
}

function optionalFilters(input: Record<string, unknown>): Record<string, FilterValue> | undefined {
  const value = input.filters;
  if (value === undefined) return undefined;
  const scalar = (item: unknown) => ['string', 'number', 'boolean'].includes(typeof item);
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !Object.values(value).every(scalar)) {
    throw new ToolInputError({ message: "'filters' must be an object of string, number or boolean values" });
  }
  return value as Record<string, FilterValue>;
}

/** The tool input as a service query; audiences can never be part of it. */
function readQuery(rawInput: unknown): Omit<SearchQuery, 'audiences'> {
  const input = requireInputRecord({ input: rawInput });
  const optionals = {
    collections: optionalStringList(input, 'collections'),
    locale: optionalString({ input, key: 'locale' }),
    filters: optionalFilters(input),
    cursor: optionalString({ input, key: 'cursor' }),
  };
  const present = Object.fromEntries(Object.entries(optionals).filter(([, value]) => value !== undefined));
  return { text: requireString({ input, key: 'text' }), limit: readToolLimit({ input, max: 100, fallback: 10 }), ...present };
}

type Prepared = { readonly providerId: string; readonly fromProviderId: string | null } | { readonly refusal: { readonly started: false; readonly code: string; readonly message: string } };

/**
 * Build the four search tool registrations.
 * @param required - Site scope, the service/indexer/registry and the host's permission, approval and
 *   setting ports.
 * @param optional.remembered - Persisted approval grants; only `search_reindex:<providerId>` uses it.
 * @returns Registrations through core's `buildDomainRegistrations` (risk corroborated, schemas required).
 * @throws Permission and port failures propagate; malformed input is a `ToolInputError`.
 * @complexity O(1) wiring; each handler is one or two port calls.
 */
export function buildSearchToolRegistrations(required: SearchToolDeps, optional: { readonly remembered?: RememberedApprovalPort } = {}): ToolRegistration[] {
  const { workspaceId, siteId, service, indexer, registry } = required;
  const allow = (ctx: ToolExecutionContext, permission: string) => required.requirePermission({ principalId: ctx.principal.id, permission });
  const activeProviderId = async () => (await service.status({ siteId })).active?.providerId ?? null;

  /** Shared approval lifecycle for the two writes; `run` re-checks permission after the human wait. */
  const approvalTool = createSearchApprovalTool(required, optional, { siteId, workspaceId, indexer, allow });

  const reindex = approvalTool({
    action: 'reindex',
    prepare: createSearchReindexPreparation({ registry, allow, activeProviderId }),
    // A reindex of the same provider is a repeatable cost decision, so a grant may be remembered per provider.
    rememberKey: providerId => `search_reindex:${providerId}`,
    summary: ({ providerId }) => `Rebuild the search index in '${providerId}' (writes every public document to it).`,
  });

  const setProvider = approvalTool({
    action: 'set_provider',
    prepare: async ctx => {
      const providerId = requireString({ input: requireInputRecord({ input: ctx.input }), key: 'providerId' });
      await allow(ctx, SEARCH_MANAGE_PERMISSION);
      if (!registry.has({ id: providerId })) {
        throw new ToolInputError({ message: `unknown search provider '${providerId}'; registered: ${registry.list().map(entry => entry.id).join(', ') || 'none'}` });
      }
      return { providerId, fromProviderId: await activeProviderId() };
    },
    // Never remembered: each switch moves the site's content to a different backend.
    rememberKey: () => undefined,
    summary: ({ providerId, fromProviderId }) => `Switch site search from '${fromProviderId ?? 'none'}' to '${providerId}' and copy every public document into it.`,
    effect: (providerId, ctx) => required.setProviderSetting({ siteId, providerId, principalId: ctx.principal.id }),
  });

  const registrations = buildDomainRegistrations({
    domain: SEARCH_TOOL_DOMAIN, catalogModule: '@jini-ai/search/tools',
    catalog: indexCatalogById({ catalog }), derivedRisk,
    handlers: {
      search_query: async ctx => {
        const query = readQuery(ctx.input);
        await allow(ctx, SEARCH_READ_PERMISSION);
        // No audiences: agents get public results only.
        return service.query({ siteId, workspaceId, query });
      },
      search_status: async ctx => {
        requireNoInput({ input: ctx.input });
        await allow(ctx, SEARCH_READ_PERMISSION);
        return service.status({ siteId });
      },
      search_reindex: reindex,
      search_set_provider: setProvider,
    },
  });
  return withToolMetadata({ registrations, metadata: toolMetadata });
}

function createSearchReindexPreparation({ registry, allow, activeProviderId }: { registry: SearchToolDeps['registry']; allow: (ctx: ToolExecutionContext, permission: string) => Promise<void>; activeProviderId: () => Promise<string | null> }): (ctx: ToolExecutionContext) => Promise<Prepared> {
  return async ctx => {
      requireNoInput({ input: ctx.input });
      await allow(ctx, SEARCH_MANAGE_PERMISSION);
      const providerId = await activeProviderId();
      if (providerId === null) return { refusal: { started: false, code: 'not_configured', message: 'search has no active provider yet; use search_set_provider' } };
      if (!registry.has({ id: providerId })) return { refusal: { started: false, code: 'provider_not_registered', message: `the active search provider '${providerId}' is not loaded` } };
      return { providerId, fromProviderId: providerId };
    };
}

function createSearchApprovalTool(required: SearchToolDeps, optional: { readonly remembered?: RememberedApprovalPort }, { siteId, workspaceId, indexer, allow }: { siteId: string; workspaceId: string; indexer: SearchToolDeps['indexer']; allow: (ctx: ToolExecutionContext, permission: string) => Promise<void> }) {
  return (spec: {
    action: SearchApprovalDescription['action'];
    prepare(ctx: ToolExecutionContext): Promise<Prepared>;
    rememberKey(providerId: string): string | undefined;
    summary(prepared: { providerId: string; fromProviderId: string | null }): string;
    effect?(providerId: string, ctx: ToolExecutionContext): Promise<void>;
  }): ToolHandler => createApprovalHandler<Prepared, SearchApprovalDescription | undefined>({
    prepare: ({ ctx }) => spec.prepare(ctx),
    describe: ({ prepared }) => {
      if ('refusal' in prepared) return { ask: false, description: undefined };
      const key = spec.rememberKey(prepared.providerId);
      const description: SearchApprovalDescription = { action: spec.action, siteId, ...prepared, summary: spec.summary(prepared) };
      return { ask: true, description, ...(key === undefined ? {} : { rememberKey: key }) };
    },
    askHuman: ({ ctx, description }, options) => required.askHuman({ ctx, description: description as SearchApprovalDescription }, options),
    notConfirmed: ({ reason }) => ({ started: false, reason }),
    run: async ({ ctx, prepared }) => {
      if ('refusal' in prepared) return prepared.refusal;
      await allow(ctx, SEARCH_MANAGE_PERMISSION);
      await spec.effect?.(prepared.providerId, ctx);
      const targets = await indexer.startRebuild({ siteId, workspaceId, providerId: prepared.providerId });
      return { started: true, providerId: prepared.providerId, generation: targets.building?.generation ?? null };
    },
  }, optional.remembered ? { remembered: optional.remembered } : {});
}
