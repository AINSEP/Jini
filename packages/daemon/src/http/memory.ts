import { randomUUID } from 'node:crypto';
import { createDictionaryTranslator } from '@jini-ai/core/text';
import { readOptionalString } from './optional-fields.js';
import { parseIdParam } from './resource-request.js';
import { isNonArrayRecord } from '@jini-ai/core/records';
import { errorMessageOf } from '@jini-ai/core/primitives';
/**
 * @module memory
 *
 * Generic memory/notes HTTP surface — thin route wrappers over a
 * frontmatter-backed note store, an extraction-attempt log, and a
 * verify-outcome log, plus a multiplexed SSE change feed. Ported from OD's
 * `apps/daemon/src/routes/memory.ts` (690 lines) — see `archived provenance ledger`'s
 * 2026-07-21 memory-routes section for the full per-route classification.
 *
 * **Deliberately does NOT depend on `@jini-ai/memory`.** That package exists in
 * this repo (`packages/memory/`, `createNoteStore`/`createExtractionLog`/
 * `createVerifyLog` structurally match every collaborator type below field
 * for field). The host supplies the concrete memory implementation rather than
 * making the daemon transport depend on that implementation's release policy.
 * The types below (`MemoryNoteStore`/`MemoryExtractionLog`/`MemoryVerifyLog`) are
 * structural mirrors of `@jini-ai/memory`'s real `NoteStore`/`ExtractionLog`/
 * `VerifyLog` interfaces — a real instance satisfies them with zero adapter
 * code, following the dependency-injection convention established by
 * `daemon-status.ts`/`host-tools.ts`/`db-ops.ts`. The route pack remains replaceable, locked
 * or not. If/when `@jini-ai/memory` is promoted to `"stable"`, a follow-up can
 * replace these local types with direct imports — a mechanical change, not
 * a redesign, since the shapes already match.
 *
 * **Ported (generic, no OD coupling):** the config `enabled` toggle, entry
 * CRUD (`POST /api/memory`, `GET/PUT/DELETE /api/memory/:id`), the tree
 * view and single-node patch, the raw index text, the extraction/
 * verification history lists + clear/remove, and the multiplexed
 * `change`/`extraction`/`verify` SSE feed.
 *
 * **Explicitly NOT ported (OD-PRODUCT or missing-primitive, see
 * `archived provenance ledger` for the full reasoning per route):**
 * - `POST /api/memory/rules/suggest` — OD's canvas/deck-annotation shape.
 * - `POST /api/memory/connectors/suggest` / `.../connectors/extract` — OD's
 *   project-scoped connector-mining pipeline.
 * - `POST /api/memory/extract` — the heuristic-regex pre-turn phase and the
 *   BYOK-chat-provider-passthrough LLM post-turn phase are both OD-specific
 *   composition, per this repo's root `AGENTS.md`'s existing note that
 *   `@jini-ai/memory`'s "heuristic-regex... prompt-composition pieces" were
 *   "explicitly left un-ported."
 * - `GET /api/memory/system-prompt` — depends on `composeMemoryBody`, which
 *   does not exist anywhere in `@jini-ai/memory` yet (same `AGENTS.md` note).
 * - The four extra `MemoryConfigPatch` boolean toggles
 *   (`chatExtractionEnabled`/`profileEnabled`/`rewriteEnabled`/
 *   `verifyEnabled`) and the whole `extraction` (LLM-provider) config
 *   sub-object: `@jini-ai/memory`'s `NoteStoreOptions` is `{enabled: boolean}`
 *   only — a real, documented capability gap in the underlying store, not a
 *   route-level scoping choice. A host needing those toggles today has to
 *   layer its own config storage alongside `NoteStore.writeConfig`.
 */
import { createApiError } from '@jini-ai/protocol';
import {
  withHostReporter,
  createSseStream,
  defineJsonRoute,
  err,
  ok,
  routeReply,
  sameOriginRefusal,
  validationError,
  type ReportRouteInternalError,
  type Result,
  type RouteInputContext,
  type RouteReply,
  type SseEvent,
} from '@jini-ai/core/contracts/server';
import type { DaemonRouteHost } from './route-host.js';
import { gated, gatedJsonRoute, type DaemonRoute } from './route-table.js';
import { SSE_CHARSET_HEADERS } from './sse-wire.js';

// ---------------------------------------------------------------------------
// Local structural mirrors of @jini-ai/memory's NoteStore/ExtractionLog/VerifyLog
// (see module doc for why these are not imported).
// ---------------------------------------------------------------------------

export interface MemoryNoteEntrySummary {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly type: string;
  readonly updatedAt: number;
}

export interface MemoryNoteEntry extends MemoryNoteEntrySummary {
  readonly body: string;
}

export interface MemoryTreeNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly path: string;
  readonly name: string;
  readonly description: string;
  readonly kind: 'folder' | 'entry';
  readonly type: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly childrenCount: number;
}

export interface MemoryNoteStoreOptions {
  readonly enabled: boolean;
}

/** Minimal event-emitter surface every collaborator's `events` field needs — satisfied structurally by a real `node:events` `EventEmitter`. Its positional methods are a framework ABI, exempt from the object-argument convention. */
export interface MemoryChangeEmitter {
  on(event: string, listener: (event: unknown) => void): unknown;
  off(event: string, listener: (event: unknown) => void): unknown;
}

export interface MemoryNoteStore {
  readonly events: MemoryChangeEmitter;
  dir({ dataDir }: { dataDir: string }): string;
  readConfig({ dataDir }: { dataDir: string }): Promise<MemoryNoteStoreOptions>;
  writeConfig({ dataDir, patch }: { dataDir: string; patch: Partial<MemoryNoteStoreOptions> }): Promise<MemoryNoteStoreOptions>;
  readIndex({ dataDir }: { dataDir: string }): Promise<string>;
  writeIndex({ dataDir, body }: { dataDir: string; body: string }): Promise<void>;
  listEntries({ dataDir }: { dataDir: string }): Promise<readonly MemoryNoteEntrySummary[]>;
  readEntry({ dataDir, id }: { dataDir: string; id: string }): Promise<MemoryNoteEntry | null>;
  /** The default id used by upsertEntry when no id is supplied. */
  deriveId?(input: { type: string; name: string }): string;
  /** Atomic creation and replacement, where supported by the host store. */
  createEntry?(required: { dataDir: string; input: MemoryEntryInput }, optional?: { replace?: boolean }): Promise<MemoryCreateOutcome>;
  upsertEntry({ dataDir, input }: { dataDir: string; input: { id?: string; name: string; description?: string; type: string; body?: string } }
  ): Promise<MemoryNoteEntry>;
  deleteEntry({ dataDir, id }: { dataDir: string; id: string }): Promise<void>;
  updateTreeNode({ dataDir, id, patch }: { dataDir: string; id: string; patch: { name?: string; description?: string; type?: string; body?: string } }
  ): Promise<MemoryNoteEntry>;
  buildTree({ dataDir }: { dataDir: string }): Promise<readonly MemoryTreeNode[]>;
}

export interface MemoryExtractionLog {
  readonly events: MemoryChangeEmitter;
  list(): readonly unknown[];
  remove({ id }: { id: string }): number;
  clear(): number;
}

export type MemoryVerifyLog = MemoryExtractionLog;

export interface MemoryHttpDeps {
  readonly notes: MemoryNoteStore;
  readonly extractions: MemoryExtractionLog;
  readonly verifications: MemoryVerifyLog;
  /** Forwarded verbatim to every `MemoryNoteStore`/log call — the same `dataDir` a host passes to its own `createNoteStore`-backed instance. */
  readonly dataDir: string;
}

/** What every memory route's `handle` is given: the host's deps plus the reporter {@link memoryRoutes} takes from the host (it makes the request ID and writes the log line for a store failure). */
export interface MemoryRouteDeps extends MemoryHttpDeps {
  readonly reportInternalError: ReportRouteInternalError;
}

/** Diagnostic detail for a store failure the public answer deliberately does not disclose: stores throw filesystem paths, driver text and the like. */
export interface MemoryInternalErrorContext {
  /** Which route's store call failed, e.g. `memory/entry-create`. */
  readonly source: string;
  readonly correlationId: string;
  readonly error: unknown;
}

/** Reads a required, non-empty string field, refusing with a per-field validation issue. */
function readRequiredString(body: Record<string, unknown>, key: string): Result<string> {
  const value = body[key];
  if (typeof value === 'string' && value.length > 0) return ok({ value });
  return err({ error: validationError({ message: `${key} is required` }, { issues: [{ path: key, message: 'required non-empty string' }] }) });
}

/**
 * What every mutating route answers when its store call throws: one fixed sentence and a request ID,
 * never the store's own text (it can carry a filesystem path or a driver message). The real error
 * goes to the injected reporter under the same ID.
 */
function storeFailure({ deps, source, error }: { readonly deps: MemoryRouteDeps; readonly source: string; readonly error: unknown }, _optional: Record<string, never> = {}): Result<never> {
  const failure = deps.reportInternalError<Omit<MemoryInternalErrorContext, 'correlationId'>>(
    { report: { source, error }, logSource: source, message: 'The memory store could not complete the request. Copy the request ID and report this problem.' }
  );
  return err({ error: failure });
}

// ---------------------------------------------------------------------------
// GET /api/memory
// ---------------------------------------------------------------------------

export interface MemoryOverviewResponse {
  readonly enabled: boolean;
  readonly rootDir: string;
  readonly index: string;
  readonly entries: readonly MemoryNoteEntrySummary[];
}

export const memoryOverviewRoute = defineJsonRoute<void, MemoryOverviewResponse, MemoryRouteDeps>({
  method: 'get',
  path: '/api/memory',
  parse: () => ok({ value: undefined }),
  handle: async ({ input: _input, deps }) => {
    const [config, index, entries] = await Promise.all([
      deps.notes.readConfig({ dataDir: deps.dataDir }),
      deps.notes.readIndex({ dataDir: deps.dataDir }),
      deps.notes.listEntries({ dataDir: deps.dataDir }),
    ]);
    return ok({ value: { enabled: config.enabled, rootDir: deps.notes.dir({ dataDir: deps.dataDir }), index, entries } });
  },
});

// ---------------------------------------------------------------------------
// GET /api/memory/tree, PATCH /api/memory/tree/:id
// ---------------------------------------------------------------------------

export interface MemoryTreeResponse {
  readonly enabled: boolean;
  readonly rootDir: string;
  readonly tree: readonly MemoryTreeNode[];
}

export const memoryTreeRoute = defineJsonRoute<void, MemoryTreeResponse, MemoryRouteDeps>({
  method: 'get',
  path: '/api/memory/tree',
  parse: () => ok({ value: undefined }),
  handle: async ({ input: _input, deps }) => {
    const [config, tree] = await Promise.all([deps.notes.readConfig({ dataDir: deps.dataDir }), deps.notes.buildTree({ dataDir: deps.dataDir })]);
    return ok({ value: { enabled: config.enabled, rootDir: deps.notes.dir({ dataDir: deps.dataDir }), tree } });
  },
});

export interface MemoryTreeNodePatch {
  readonly name?: string;
  readonly description?: string;
  readonly type?: string;
  readonly body?: string;
}

interface MemoryUpdateTreeNodeInput {
  readonly id: string;
  readonly patch: MemoryTreeNodePatch;
}

export interface MemoryUpdateTreeNodeResponse {
  readonly entry: MemoryNoteEntry;
  readonly tree: readonly MemoryTreeNode[];
}

function parseUpdateTreeNode(input: RouteInputContext): Result<MemoryUpdateTreeNodeInput> {
  const parsedId = parseIdParam(input);
  if (!parsedId.ok) return parsedId;
  const bodyRecord = { value: input.body };
  if (!isNonArrayRecord(bodyRecord)) return err({ error: validationError({ message: 'body must be a JSON object' }) });
  const patch: MemoryTreeNodePatch = {};
  for (const key of ['name', 'description', 'type', 'body'] as const) {
    const value = readOptionalString({ body: bodyRecord.value, key });
    if (!value.ok) return value;
    if (value.value !== undefined) (patch as Record<string, string>)[key] = value.value;
  }
  return ok({ value: { id: parsedId.value, patch } });
}

export const memoryUpdateTreeNodeRoute = defineJsonRoute<
  MemoryUpdateTreeNodeInput,
  MemoryUpdateTreeNodeResponse,
  MemoryRouteDeps
>({
  method: 'patch',
  path: '/api/memory/tree/:id',
  parse: parseUpdateTreeNode,
  handle: async ({ input: { id, patch }, deps }) => {
    try {
      const entry = await deps.notes.updateTreeNode({ dataDir: deps.dataDir, id, patch });
      const tree = await deps.notes.buildTree({ dataDir: deps.dataDir });
      return ok({ value: { entry, tree } });
    } catch (error) {
      // The store's one expected refusal keeps its own answer; anything else is a store failure.
      if (errorMessageOf({ error }) === 'note not found') return err({ error: createApiError({ code: 'NOT_FOUND', message: 'note not found' }) });
      return storeFailure({ deps, source: 'memory/tree-node-update', error });
    }
  },
}, { requireSameOrigin: true });

// ---------------------------------------------------------------------------
// PUT /api/memory/index
// ---------------------------------------------------------------------------

export interface MemoryIndexResponse {
  readonly index: string;
}

/**
 * Requires `index` to be present and a string — it is not defaulted.
 *
 * Coercing anything else to `''` meant a malformed PUT *succeeded* and wrote an empty document over
 * the caller's entire memory index: a misspelled field (`{ notes: "…" }`), a client that sent the
 * value as a number, or a body that failed to serialize all landed on the same destructive path and
 * returned 200. Clearing the index is still supported, because it is a real thing to want — it just
 * has to be asked for explicitly with `{ index: "" }`, which no typo and no serialization accident
 * produces by chance.
 */
function parseIndexBody(input: RouteInputContext): Result<string> {
  const bodyRecord = { value: input.body };
  if (!isNonArrayRecord(bodyRecord)) return err({ error: validationError({ message: 'body must be a JSON object' }) });
  const index = bodyRecord.value.index;
  if (typeof index !== 'string') {
    return err({
      error: validationError({ message: 'index must be a string — send an explicit empty string to clear it' }, {
        issues: [
          { path: 'index', message: 'required string' },
        ]
      })
    });
  }
  return ok({ value: index });
}

export const memoryWriteIndexRoute = defineJsonRoute<string, MemoryIndexResponse, MemoryRouteDeps>({
  method: 'put',
  path: '/api/memory/index',
  parse: parseIndexBody,
  handle: async ({ input: index, deps }) => {
    try {
      await deps.notes.writeIndex({ dataDir: deps.dataDir, body: index });
      return ok({ value: { index } });
    } catch (error) {
      return storeFailure({ deps, source: 'memory/index-write', error });
    }
  },
}, { requireSameOrigin: true });

// ---------------------------------------------------------------------------
// PATCH /api/memory/config — `enabled` only, see module doc for the gap
// ---------------------------------------------------------------------------

export interface MemoryConfigResponse {
  readonly enabled: boolean;
}

function parseConfigPatch(input: RouteInputContext): Result<Partial<MemoryNoteStoreOptions>> {
  const bodyRecord = { value: input.body };
  if (!isNonArrayRecord(bodyRecord)) return err({ error: validationError({ message: 'body must be a JSON object' }) });
  if (bodyRecord.value.enabled === undefined) return ok({ value: {} });
  if (typeof bodyRecord.value.enabled !== 'boolean') return err({ error: validationError({ message: 'enabled must be a boolean when provided' }) });
  return ok({ value: { enabled: bodyRecord.value.enabled } });
}

export const memoryWriteConfigRoute = defineJsonRoute<Partial<MemoryNoteStoreOptions>, MemoryConfigResponse, MemoryRouteDeps>({
  method: 'patch',
  path: '/api/memory/config',
  parse: parseConfigPatch,
  handle: async ({ input: patch, deps }) => {
    try {
      const next = await deps.notes.writeConfig({ dataDir: deps.dataDir, patch });
      return ok({ value: { enabled: next.enabled } });
    } catch (error) {
      return storeFailure({ deps, source: 'memory/config-write', error });
    }
  },
}, { requireSameOrigin: true });

// ---------------------------------------------------------------------------
// Extraction history: GET/DELETE /api/memory/extractions, DELETE .../:id
// ---------------------------------------------------------------------------

export interface MemoryExtractionsResponse {
  readonly extractions: readonly unknown[];
}

export interface MemoryRemovedResponse {
  readonly removed: number;
}

export interface MemoryVerificationsResponse {
  readonly verifications: readonly unknown[];
}

/** The histories share operations; each still reads its own store and keeps its own event feed. */
function createHistoryRoutes<Key extends 'extractions' | 'verifications'>({ key }: { readonly key: Key }) {
  const path = `/api/memory/${key}`;
  return {
    list: defineJsonRoute<void, Readonly<Record<Key, readonly unknown[]>>, MemoryRouteDeps>({
      method: 'get', path, parse: () => ok({ value: undefined }),
      handle: async ({ deps }) => ok({ value: { [key]: deps[key].list() } as Readonly<Record<Key, readonly unknown[]>> }),
    }),
    clear: defineJsonRoute<void, MemoryRemovedResponse, MemoryRouteDeps>({
      method: 'delete', path, parse: () => ok({ value: undefined }),
      handle: async ({ deps }) => ok({ value: { removed: deps[key].clear() } }),
    }, { requireSameOrigin: true }),
    remove: defineJsonRoute<string, MemoryRemovedResponse, MemoryRouteDeps>({
      method: 'delete', path: `${path}/:id`, parse: parseIdParam,
      handle: async ({ input: id, deps }) => ok({ value: { removed: deps[key].remove({ id }) } }),
    }, { requireSameOrigin: true }),
  };
}

export const { list: memoryListExtractionsRoute, clear: memoryClearExtractionsRoute, remove: memoryRemoveExtractionRoute } = createHistoryRoutes({ key: 'extractions' });
export const { list: memoryListVerificationsRoute, clear: memoryClearVerificationsRoute, remove: memoryRemoveVerificationRoute } = createHistoryRoutes({ key: 'verifications' });

// ---------------------------------------------------------------------------
// Entry CRUD: POST /api/memory, GET/PUT/DELETE /api/memory/:id
// ---------------------------------------------------------------------------

export interface MemoryEntryInput {
  readonly id?: string;
  readonly name: string;
  readonly description?: string;
  readonly type: string;
  readonly body?: string;
}

export interface MemoryEntryResponse {
  readonly entry: MemoryNoteEntry;
}

function parseEntryInput(input: RouteInputContext): Result<MemoryEntryInput> {
  const bodyRecord = { value: input.body };
  if (!isNonArrayRecord(bodyRecord)) return err({ error: validationError({ message: 'body must be a JSON object' }) });
  const name = readRequiredString(bodyRecord.value, 'name');
  if (!name.ok) return name;
  const type = readRequiredString(bodyRecord.value, 'type');
  if (!type.ok) return type;
  const description = readOptionalString({ body: bodyRecord.value, key: 'description' });
  if (!description.ok) return description;
  const body = readOptionalString({ body: bodyRecord.value, key: 'body' });
  if (!body.ok) return body;
  return ok({
    value: {
      name: name.value,
      type: type.value,
      ...(description.value === undefined ? {} : { description: description.value }),
      ...(body.value === undefined ? {} : { body: body.value }),
    }
  });
}

type MemoryCreateInput = MemoryEntryInput & { readonly replace?: boolean };
type MemoryCreateOutcome = { kind: 'exists'; reason?: 'id-collision' } | { kind: 'created' | 'replaced'; entry: MemoryNoteEntry };
const translateMemory = createDictionaryTranslator({ featureDictionary: {} });

function parseCreateEntry(request: RouteInputContext): Result<MemoryCreateInput> {
  const parsed = parseEntryInput(request);
  const body = { value: request.body };
  if (!parsed.ok || !isNonArrayRecord(body)) return parsed;
  const { replace } = body.value;
  if (replace === undefined) return parsed;
  if (typeof replace !== 'boolean') return err({ error: validationError({
    message: translateMemory({ locale: 'en', key: 'Replace must be true or false.' }),
  }) });
  return ok({ value: { ...parsed.value, replace } });
}

async function createMemoryEntry({ deps, input, replace }: { deps: MemoryRouteDeps; input: MemoryEntryInput; replace: boolean }): Promise<MemoryCreateOutcome> {
  const { notes, dataDir } = deps;
  if (notes.createEntry) return notes.createEntry({ dataDir, input }, { replace });
  return queueLegacyCreate({ store: notes, run: () => createWithoutAtomicPort({ notes, dataDir, input, replace }) });
}

/** A legacy store's check and write are separate calls, so only one create per store may be between them. */
function createStoreQueue() {
  const tails = new WeakMap<MemoryNoteStore, Promise<unknown>>();
  return <T>({ store, run }: { store: MemoryNoteStore; run: () => Promise<T> }): Promise<T> => {
    const result = (tails.get(store) ?? Promise.resolve()).then(run);
    tails.set(store, result.catch(() => undefined));
    return result;
  };
}

const queueLegacyCreate = createStoreQueue();

async function createWithoutAtomicPort({ notes, dataDir, input, replace }: {
  notes: MemoryNoteStore; dataDir: string; input: MemoryEntryInput; replace: boolean;
}): Promise<MemoryCreateOutcome> {
  // A legacy store can still refuse a duplicate it already sees. Only its atomic port can arbitrate a concurrent write.
  const entries = await notes.listEntries({ dataDir });
  const existing = entries.find(note => note.type === input.type && note.name === input.name);
  if (existing) {
    if (!replace) return { kind: 'exists' };
    return { kind: 'replaced', entry: await notes.upsertEntry({ dataDir, input: { ...input, id: existing.id } }) };
  }
  return createLegacyMemoryEntry({ notes, dataDir, input, entries });
}

async function createLegacyMemoryEntry({ notes, dataDir, input, entries }: {
  notes: MemoryNoteStore; dataDir: string; input: MemoryEntryInput; entries: readonly MemoryNoteEntrySummary[];
}): Promise<MemoryCreateOutcome> {
  const derivedId = notes.deriveId?.(input);
  // If a store cannot tell us its default id, supply a fresh one so a renamed note is never the implicit target.
  const id = input.id ?? derivedId ?? `note_${randomUUID().replaceAll('-', '')}`;
  if (entries.some(entry => entry.id === id) || await notes.readEntry({ dataDir, id })) {
    return { kind: 'exists', reason: 'id-collision' };
  }
  // A legacy store's reads can answer "absent" when they failed. An id the index still links to is a note
  // that could not be read, so writing to it could destroy that note.
  if ((await notes.readIndex({ dataDir })).includes(`](${id}.md)`)) {
    throw new Error(`memory store: the index lists note "${id}" but it could not be read; nothing was written`);
  }
  const entry = await notes.upsertEntry({ dataDir, input: derivedId === id ? input : { ...input, id } });
  return { kind: 'created', entry };
}

export const memoryCreateEntryRoute = defineJsonRoute<MemoryCreateInput, MemoryEntryResponse | RouteReply<MemoryEntryResponse & { readonly replaced: true }>, MemoryRouteDeps>({
  method: 'post',
  path: '/api/memory',
  parse: parseCreateEntry,
  handle: async ({ input: { replace = false, ...input }, deps }) => {
    try {
      const result = await createMemoryEntry({ deps, input, replace });
      if (result.kind === 'exists') return err({ error: createApiError({ code: 'CONFLICT', message: translateMemory({
        locale: 'en', key: result.reason === 'id-collision'
          ? 'This name maps to an ID already used by a different note. Choose another name.'
          : 'A note of this type with this name already exists. Read it before explicitly replacing it.',
      }) }) });
      const entry = { entry: result.entry };
      return result.kind === 'replaced' ? ok({ value: routeReply({ status: 200, body: { ...entry, replaced: true } }) }) : ok({ value: entry });
    } catch (error) {
      return storeFailure({ deps, source: 'memory/entry-create', error });
    }
  },
}, { requireSameOrigin: true, successStatus: 201 });

export const memoryReadEntryRoute = defineJsonRoute<string, MemoryEntryResponse, MemoryRouteDeps>({
  method: 'get',
  path: '/api/memory/:id',
  parse: parseIdParam,
  handle: async ({ input: id, deps }) => {
    const entry = await deps.notes.readEntry({ dataDir: deps.dataDir, id });
    return entry === null ? err({ error: createApiError({ code: 'NOT_FOUND', message: 'memory not found' }) }) : ok({ value: { entry } });
  },
});

interface MemoryUpdateEntryInput {
  readonly id: string;
  readonly input: MemoryEntryInput;
}

function parseUpdateEntry(input: RouteInputContext): Result<MemoryUpdateEntryInput> {
  const parsedId = parseIdParam(input);
  if (!parsedId.ok) return parsedId;
  const parsedInput = parseEntryInput(input);
  if (!parsedInput.ok) return parsedInput;
  return ok({ value: { id: parsedId.value, input: parsedInput.value } });
}

export const memoryUpdateEntryRoute = defineJsonRoute<MemoryUpdateEntryInput, MemoryEntryResponse, MemoryRouteDeps>({
  method: 'put',
  path: '/api/memory/:id',
  parse: parseUpdateEntry,
  handle: async ({ input: { id, input }, deps }) => {
    try {
      const entry = await deps.notes.upsertEntry({ dataDir: deps.dataDir, input: { ...input, id } });
      return ok({ value: { entry } });
    } catch (error) {
      return storeFailure({ deps, source: 'memory/entry-update', error });
    }
  },
}, { requireSameOrigin: true });

export interface MemoryDeleteEntryResponse {
  readonly ok: true;
}

export const memoryDeleteEntryRoute = defineJsonRoute<string, MemoryDeleteEntryResponse, MemoryRouteDeps>({
  method: 'delete',
  path: '/api/memory/:id',
  parse: parseIdParam,
  handle: async ({ input: id, deps }) => {
    try {
      await deps.notes.deleteEntry({ dataDir: deps.dataDir, id });
      return ok({ value: { ok: true } });
    } catch (error) {
      return storeFailure({ deps, source: 'memory/entry-delete', error });
    }
  },
}, { requireSameOrigin: true });

// ---------------------------------------------------------------------------
// GET /api/memory/events — multiplexed SSE change/extraction/verify feed
// ---------------------------------------------------------------------------

interface MemoryStreamEvent extends SseEvent {
  readonly data: unknown;
}

/**
 * `GET /api/memory/events` — one SSE connection multiplexing three channels
 * (matching OD's own reasoning: "so the browser opens one connection instead
 * of two/three"): `connected` (once, on open), `change` (relayed from
 * `deps.notes.events`), `extraction` (relayed from `deps.extractions.events`,
 * whose underlying event name is `'attempt'` — see `@jini-ai/memory`'s
 * `extraction-log.ts`), and `verify` (relayed from `deps.verifications.events`).
 * No Last-Event-ID replay (unlike `runs.ts`) since none of the three
 * underlying emitters buffer history for reconnect — this mirrors the OD
 * origin's own behavior (a live tail only, no replay).
 *
 * Not a JSON route, so it does not get `requireSameOrigin` for free the way the JSON routes below
 * do — the guard is applied here directly, before anything is subscribed, so a cross-origin request
 * never gets a stream and never leaves a listener behind.
 */
function memoryEventStreamRoute({ deps, host }: { readonly deps: MemoryHttpDeps; readonly host: DaemonRouteHost }): DaemonRoute {
  return gated({
    route: {
      method: 'GET', path: '/api/memory/events',
      handler: ({ request }) => sameOriginRefusal({ request, origin: host.context }) ?? openMemoryStream({ deps, host, signal: request.signal }),
    },
    gates: [{ name: 'same-origin' }],
  });
}

/** Subscribes the three emitters and returns what removes those listeners again. */
function subscribeMemoryEmitters({ deps, emit }: { readonly deps: MemoryHttpDeps; readonly emit: (kind: string, data: unknown) => void }): () => void {
  const onChange = (event: unknown): void => emit('change', event);
  const onExtraction = (event: unknown): void => emit('extraction', event);
  const onVerify = (event: unknown): void => emit('verify', event);
  deps.notes.events.on('change', onChange);
  deps.extractions.events.on('attempt', onExtraction);
  deps.verifications.events.on('verify', onVerify);
  return () => {
    deps.notes.events.off('change', onChange);
    deps.extractions.events.off('attempt', onExtraction);
    deps.verifications.events.off('verify', onVerify);
  };
}

/** The stream itself: no heartbeat (this feed never sent one), every listener removed in the one `onClose`, whichever way the stream ends. */
function openMemoryStream({ deps, host, signal }: { readonly deps: MemoryHttpDeps; readonly host: DaemonRouteHost; readonly signal: AbortSignal }): Response {
  let release: () => void = () => undefined;
  const stream = createSseStream<MemoryStreamEvent>({ scheduler: host.scheduler }, { signal, keepAliveMs: false, headers: SSE_CHARSET_HEADERS, onClose: () => release() });
  let seq = 0;
  const emit = (kind: string, data: unknown): void => {
    const cursor = seq;
    seq += 1;
    stream.send({ event: { opaqueCursor: String(cursor), kind, data } });
  };
  release = subscribeMemoryEmitters({ deps, emit });
  // The client may have left before the listeners existed: `onClose` ran with nothing to remove.
  if (stream.closed) release();
  emit('connected', { at: Date.now() });
  return stream.response;
}

/**
 * Every memory route as data. Static sub-resources (`/tree`, `/index`, `/config`, `/events`,
 * `/extractions`, `/verifications`) and `/api/memory/:id` can be listed in any order: the route table
 * matches a literal segment before a `:name` segment, so an `index`/`config`/`extract` slug can never
 * shadow the real handlers (this replaces OD's "mount static routes first" rule).
 */
export function memoryRoutes({ deps, host }: { readonly deps: MemoryHttpDeps; readonly host: DaemonRouteHost }, _optional: Record<string, never> = {}): DaemonRoute[] {
  const routeDeps = withHostReporter({ deps, host });
  const json = <I, O>(spec: Parameters<typeof gatedJsonRoute<I, O, MemoryRouteDeps>>[0]['spec']): DaemonRoute => gatedJsonRoute({ spec, deps: routeDeps, host });
  return [
    json(memoryOverviewRoute),
    json(memoryTreeRoute),
    json(memoryUpdateTreeNodeRoute),
    json(memoryWriteIndexRoute),
    json(memoryWriteConfigRoute),
    memoryEventStreamRoute({ deps, host }),
    json(memoryListExtractionsRoute),
    json(memoryClearExtractionsRoute),
    json(memoryRemoveExtractionRoute),
    json(memoryListVerificationsRoute),
    json(memoryClearVerificationsRoute),
    json(memoryRemoveVerificationRoute),
    json(memoryCreateEntryRoute),
    json(memoryReadEntryRoute),
    json(memoryUpdateEntryRoute),
    json(memoryDeleteEntryRoute),
  ];
}
