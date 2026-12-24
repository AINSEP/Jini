/**
 * @module composer-draft-cache
 *
 * Per-conversation composer draft cache, keyed by conversation id. Exists so whatever the operator
 * was typing comes back — across a `ChatPane` remount (a host re-keying the pane on a conversation
 * switch, so a user-initiated switch re-seeds the transcript from `initialMessages` — a documented
 * pattern for this component: the pane owns its own transcript and takes no `conversationId`-change
 * effect of its own), across a navigation away and back, and across a full page reload or a server
 * restart that takes the page down with it. `useComposer.ts` reads/writes this on every
 * `conversationId` it is given, with zero host wiring required.
 *
 * Two tiers, same key:
 * - a module-level `Map`, which answers instantly and is the only tier that works when storage is
 *   unavailable;
 * - `localStorage` under {@link COMPOSER_DRAFT_STORAGE_PREFIX}, which is what actually survives a
 *   reload. Every access is wrapped: a private window, blocked site data, a quota rejection, or a
 *   non-browser runtime degrades this module to memory-only. It never throws at a caller and it
 *   never returns a wiped draft in place of a live one — a failed read falls back to the in-memory
 *   tier rather than reporting "no draft".
 *
 * Durability is deliberately NOT gated behind `ComposerDraftPersistence` (`useComposer`'s
 * host-supplied port). That port is a single opaque host-owned slot with no conversation key, and
 * grep across every known host finds nothing passing it — an opt-in seam nobody opted into would
 * not have fixed the reported bug (an operator lost a half-written message to a site-server
 * restart, 2026-09-18). The port still works and still takes precedence at mount for a host that
 * wires one.
 *
 * Scope limits worth knowing: `localStorage` is per-browser and per-origin, so a draft never
 * reaches the server, never follows the operator to another machine, and is visible to anything
 * else running on that origin. Two tabs open on the same conversation last-write-wins. None of
 * that is a regression — before this, the draft simply did not survive at all.
 *
 * @tradeoffs A module-level singleton (rather than a per-instance store a host constructs and
 * passes down) was chosen so the fix works for every host with no new prop plumbing. The risk a
 * singleton usually carries — two unrelated call sites sharing state that should be isolated (see
 * `create-daemon-attachment-uploader.ts`'s per-uploader `batchUsage` map, which exists for exactly
 * that reason) — does not apply the same way here: the partition key (`conversationId`) is already
 * globally unique per backend, so two `ChatPane` instances showing two different conversations can
 * never collide on it. Tests must call {@link __resetComposerDraftCacheForTests} between cases to
 * avoid cross-test leakage; that is the real cost of this choice.
 *
 * Both tiers are bounded to `MAX_CACHED_CONVERSATION_DRAFTS` distinct conversations so a long
 * session visiting many conversations cannot grow without limit — the oldest entry is evicted once
 * the cap is exceeded (insertion order in memory, stored timestamp in storage, since storage
 * outlives insertion order). A cleared/empty draft is deleted from both tiers outright rather than
 * kept as `''`, so the common case (drafted, then sent) leaves nothing behind to resurrect on the
 * next load.
 */

import type { ChatAttachment } from '../../core/index.js';
import type { ChatMessageOrigin } from '../../core/message-origin.js';
import { browserStorage } from '../util/browser-storage.js';

/** Cap on distinct conversations tracked at once, per tier; see the module doc's `@tradeoffs`. */
export const MAX_CACHED_CONVERSATION_DRAFTS = 50;

/**
 * Key prefix for the `localStorage` tier. Versioned (`.v1.`) so a future change to the stored shape
 * can be introduced without having to interpret, or mis-interpret, entries written by this one.
 */
export const COMPOSER_DRAFT_STORAGE_PREFIX = 'jini.chat.composer-draft.v1.';

/**
 * Key prefix for a conversation's staged attachment REFERENCES. Deliberately a separate entry from
 * the draft text rather than one combined record: text and attachments must degrade independently,
 * so a corrupt or unwritable attachment entry can never cost the operator their words, and vice
 * versa. See {@link readCachedAttachments} for what these references are and are not.
 */
const COMPOSER_FOLDERS_STORAGE_PREFIX = 'jini.chat.composer-folders.v1.';
const folderDrafts = new Map<string, readonly string[]>();
interface StoredFolders { v: 1; t: number; folders: readonly string[] }

export const COMPOSER_ATTACHMENTS_STORAGE_PREFIX = 'jini.chat.composer-attachments.v1.';

/** The stored shape. `t` is a write timestamp, used only to pick an eviction victim at the cap. */
interface StoredDraft {
  readonly v: 1;
  readonly t: number;
  readonly d: string;
  /** Present only for a draft the person typed; see `ChatMessageOrigin`. */
  readonly o?: 'composer';
}

interface CachedDraft {
  readonly draft: string;
  readonly origin: ChatMessageOrigin;
  readonly typed: string;
}

/**
 * The attachment entry's stored shape; `a` holds plain references, never file bytes. `b` is the
 * upload batch those references were uploaded under (see {@link readCachedAttachmentBatchId}).
 * Optional so entries written before it existed still restore — they just carry no batch.
 */
interface StoredAttachments {
  readonly v: 1;
  readonly t: number;
  readonly a: readonly ChatAttachment[];
  readonly b?: string;
}

/** What one stored attachment entry decodes to. */
interface StoredStagedAttachments {
  readonly attachments: readonly ChatAttachment[];
  readonly batchId: string | null;
}

const drafts = new Map<string, CachedDraft>();
const stagedAttachments = new Map<string, readonly ChatAttachment[]>();
// Kept beside `stagedAttachments` rather than inside it so `writeCachedAttachments` keeps its
// attachments-only signature: `useComposer` persists the list and never sees a batch id, while
// `useChatPane` (the one caller that uploads in batches) records the batch here.
const stagedBatchIds = new Map<string, string>();

/**
 * Sets `key` in one of the in-memory tiers, evicting the oldest-inserted entry first if this would
 * introduce a new key past {@link MAX_CACHED_CONVERSATION_DRAFTS}.
 * @complexity Time/space: O(1) amortized.
 */
function setBounded<V>(map: Map<string, V>, { key, value }: { key: string; value: V }): void {
  if (!map.has(key) && map.size >= MAX_CACHED_CONVERSATION_DRAFTS) {
    // `size >= MAX_CACHED_CONVERSATION_DRAFTS > 0`, so there is always a first key to evict.
    map.delete(map.keys().next().value!);
  }
  map.set(key, value);
}

/**
 * Reads the entry at `prefix + conversationId` and hands its parsed JSON to `decode`.
 *
 * Anything `decode` rejects (returns `null` for) is treated as foreign or corrupt and deleted rather
 * than returned — a stale format, another tool writing under a colliding key, or a truncated write
 * must not surface as composer state.
 *
 * @returns The decoded value, or `null` when there is no entry, storage is unavailable, or the entry
 * failed validation.
 * @complexity Time/space: O(n) in the stored entry's length (the JSON parse) plus `decode`.
 */
function readStoredEnvelope<T>(prefix: string, { conversationId, decode }: { conversationId: string; decode: (parsed: unknown) => T | null }): T | null {
  const store = browserStorage({});
  if (!store) return null;
  const key = `${prefix}${conversationId}`;
  try {
    const raw = store.getItem(key);
    if (raw === null) return null;
    const decoded = decode(JSON.parse(raw));
    if (decoded === null) store.removeItem(key);
    return decoded;
  } catch {
    // A parse failure leaves the bad entry behind on purpose when `removeItem` is what threw —
    // there is nothing further this module can do, and memory-only is still a working composer.
    try {
      store.removeItem(key);
    } catch {
      /* storage is unusable; the in-memory tier still serves this conversation */
    }
    return null;
  }
}

/**
 * Validates a parsed draft envelope.
 * @returns Its draft, or `null` when it is not this module's envelope or holds a blank draft.
 * @complexity Time/space: O(1).
 */
function decodeStoredDraft(parsed: unknown): CachedDraft | null {
  const draft = (parsed as StoredDraft | null)?.d;
  if (typeof draft !== 'string' || draft === '') return null;
  const { o } = parsed as StoredDraft;
  // Per-character claims live in memory only: a recovered draft vouches for none of its text.
  return { draft, origin: o === 'composer' ? 'composer' : 'programmatic', typed: '' };
}

/**
 * Deletes every stored draft past the cap, oldest write first, so an operator who abandons drafts
 * in many conversations cannot fill the origin's quota and silently break persistence for the
 * conversation they actually care about.
 *
 * @param keep How many entries may remain. Entries whose envelope does not parse are treated as
 * oldest (timestamp `0`) so corrupt rows are the first to go.
 * @complexity Time O(n log n) in the number of this module's stored keys (a sort), bounded in
 * practice by `MAX_CACHED_CONVERSATION_DRAFTS` plus whatever a previous session left behind. Space
 * O(n) in the same.
 */
function pruneStored(prefix: string, keep: number, store = browserStorage({})): void {
  if (!store) return;
  try {
    const entries = storedEntries(store, { prefix });
    if (entries.length <= keep) return;
    entries.sort((a, b) => a.at - b.at);
    for (const entry of entries.slice(0, entries.length - keep)) store.removeItem(entry.key);
  } catch {
    /* storage is unusable; nothing to prune and nothing to report */
  }
}

/**
 * Every stored key under `prefix`, with its envelope's write timestamp (`0` when the envelope does
 * not parse or carries none).
 * @complexity Time/space: O(n) in the number of stored keys.
 */
function storedEntries(store: Storage, { prefix }: { prefix: string }): { key: string; at: number }[] {
  const entries: { key: string; at: number }[] = [];
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i);
    if (key?.startsWith(prefix)) entries.push({ key, at: storedTimestamp(store, { key }) });
  }
  return entries;
}

/**
 * The write timestamp of the envelope at `key`, or `0` when it cannot be read or parsed.
 * @complexity Time/space: O(n) in the stored entry's length.
 */
function storedTimestamp(store: Storage, { key }: { key: string }): number {
  try {
    // `String(null)` is `'null'`, which parses to `null` and so reads as timestamp `0` — the same
    // answer a missing entry got before, without a branch for a key `store.key` just returned.
    const parsed = JSON.parse(String(store.getItem(key))) as { t?: unknown } | null;
    return typeof parsed?.t === 'number' ? parsed.t : 0;
  } catch {
    return 0;
  }
}

/**
 * Writes or removes the stored entry at `prefix + conversationId`.
 *
 * @param envelope `null` removes the entry. A quota rejection is swallowed: the in-memory tier
 * has already accepted the value, so the composer keeps working and only reload-survival is lost.
 * @complexity Time O(n) in the envelope's size, plus a prune (see {@link pruneStored}) only
 * when this introduces a new key at the cap. Space O(n) in the envelope's size.
 */
function writeStoredEnvelope(prefix: string, { conversationId, envelope }: {
  conversationId: string; envelope: StoredDraft | StoredAttachments | StoredFolders | StoredContinueLevel | null;
}, store = browserStorage({})): boolean {
  if (!store) return false;
  const key = `${prefix}${conversationId}`;
  try {
    if (envelope === null) {
      store.removeItem(key);
      return true;
    }
    if (store.getItem(key) === null) pruneStored(prefix, MAX_CACHED_CONVERSATION_DRAFTS - 1, store);
    store.setItem(key, JSON.stringify(envelope));
    return true;
  } catch {
    /* blocked, full, or unusable storage — memory-only is the documented degraded mode */
    /* (on a removal: blocked storage; the in-memory tier is already correct) */
    return false;
  }
}

/**
 * Reads the cached draft for `conversationId`, in memory first and storage second.
 *
 * A storage hit is promoted into memory so the reload-survival path costs one read, not one per
 * keystroke-triggered re-render.
 *
 * @returns The cached draft, or `null` when there is none — including when `conversationId` itself
 * is absent (an untitled/new conversation has nothing to key on yet). Never returns `''`; callers
 * treat `null` as "nothing to restore".
 * @complexity Time/space: O(1) on an in-memory hit, O(n) in the stored draft's length otherwise.
 */
export function readCachedDraft({ conversationId }: { conversationId: string | null | undefined }): string | null {
  return readCachedEntry({ conversationId })?.draft ?? null;
}

/** The recorded origin of the cached draft; `'programmatic'` when there is none. */
export function readCachedDraftOrigin({ conversationId }: { conversationId: string | null | undefined }, _options = {}): ChatMessageOrigin {
  return readCachedEntry({ conversationId })?.origin ?? 'programmatic';
}

export function readCachedDraftProvenance({ conversationId }: { conversationId: string | null | undefined }): string {
  return readCachedEntry({ conversationId })?.typed ?? '';
}

function readCachedEntry({ conversationId }: { conversationId: string | null | undefined }): CachedDraft | null {
  if (!conversationId) return null;
  const remembered = drafts.get(conversationId);
  if (remembered !== undefined) return remembered;
  const stored = readStoredEnvelope(COMPOSER_DRAFT_STORAGE_PREFIX, { conversationId, decode: decodeStoredDraft });
  if (stored === null) return null;
  setBounded(drafts, { key: conversationId, value: stored });
  return stored;
}

/**
 * Stores `draft` for `conversationId` in both tiers. Returns whether durable storage accepted it.
 *
 * @param conversationId No-ops when absent (`null`/`undefined`) — there is nothing to key on yet.
 * `useComposer` covers that window by adopting the typed text once an id arrives; see its own doc.
 * @param draft A blank (or whitespace-only) draft deletes the entry from both tiers instead of
 * storing `''`. This is what makes a successful send clear the draft for free: `useComposer.reset`
 * writes `''` here.
 * @complexity Time/space: O(n) in the draft's length; see {@link writeStoredEnvelope}.
 */
export function writeCachedDraft({ conversationId, draft }: { conversationId: string | null | undefined; draft: string },
  { origin = 'programmatic', typed = '' }: { origin?: ChatMessageOrigin; typed?: string } = {},
): boolean {
  if (!conversationId) return false;
  rememberCachedDraft({ conversationId: conversationId, draft: draft }, { origin, typed });
  const envelope: StoredDraft | null = draft.trim() === '' ? null
    : { v: 1, t: Date.now(), d: draft, ...(origin === 'composer' ? { o: origin } : {}) };
  return writeStoredEnvelope(COMPOSER_DRAFT_STORAGE_PREFIX, { conversationId, envelope });
}

/**
 * Stores `draft` for `conversationId` in the in-memory tier only, leaving `localStorage` alone.
 *
 * `useComposer` calls this on every keystroke and defers the durable {@link writeCachedDraft} until
 * typing pauses: the memory tier is what a conversation switch or `ChatPane` remount reads back, so
 * keeping it current per keystroke means debouncing the storage write can never lose text to either.
 *
 * @param draft A blank (or whitespace-only) draft deletes the in-memory entry, same rule as
 * {@link writeCachedDraft}.
 * @complexity Time/space: O(1) amortized.
 */
export function rememberCachedDraft({ conversationId, draft }: { conversationId: string | null | undefined; draft: string },
  { origin = 'programmatic', typed = '' }: { origin?: ChatMessageOrigin; typed?: string } = {},
): void {
  if (!conversationId) return;
  if (draft.trim() === '') {
    drafts.delete(conversationId);
    return;
  }
  setBounded(drafts, { key: conversationId, value: { draft, origin, typed } });
}

/**
 * Explicitly evicts `conversationId`'s draft from both tiers, for a host that wants to free it
 * immediately (e.g. on conversation delete) rather than waiting for the cap-triggered eviction.
 * Not currently called by any host — a host's own conversation-delete flow is a candidate
 * follow-up caller, out of scope here (that flow lives outside this package).
 * @complexity Time/space: O(1).
 */
export function clearCachedDraft({ conversationId }: { conversationId: string | null | undefined }): void {
  if (!conversationId) return;
  drafts.delete(conversationId);
  writeStoredEnvelope(COMPOSER_DRAFT_STORAGE_PREFIX, { conversationId, envelope: null });
  writeCachedAttachments({ conversationId: conversationId, attachments: [] });
}

/**
 * Narrows one parsed array element to a `ChatAttachment`.
 *
 * Validated field by field rather than trusted, for the same reason the draft envelope is: this
 * data came back from storage, where anything on the origin could have written it. `size`/`order`
 * are optional in the type, so they are checked only when present.
 * @complexity Time/space: O(1).
 */
function isChatAttachment(candidate: unknown): candidate is ChatAttachment {
  if (typeof candidate !== 'object' || candidate === null) return false;
  const { path, name, kind, size, order } = candidate as Record<string, unknown>;
  if (typeof path !== 'string' || path === '') return false;
  if (typeof name !== 'string') return false;
  if (kind !== 'image' && kind !== 'file') return false;
  return isOptionalNumber(size) && isOptionalNumber(order);
}

/** @complexity Time/space: O(1). */
function isOptionalNumber(value: unknown): boolean {
  return value === undefined || typeof value === 'number';
}

/**
 * Validates stored references individually; malformed rows are dropped, never trusted.
 * A missing or malformed batch id costs only the batch, never the valid references.
 * @complexity Time/space: O(n) in the number of stored references.
 */
function decodeStoredAttachments(parsed: unknown): StoredStagedAttachments | null {
  const list = (parsed as StoredAttachments | null)?.a;
  const batchId: unknown = (parsed as StoredAttachments | null)?.b;
  if (!Array.isArray(list)) return null;
  const valid = list.filter(isChatAttachment);
  if (valid.length === 0) return null;
  return { attachments: valid, batchId: typeof batchId === 'string' && batchId !== '' ? batchId : null };
}

/**
 * Reads the cached attachment references for `conversationId`, in memory first, storage second.
 *
 * **These are references, never bytes.** By the time an attachment reaches the composer it has
 * already been uploaded (`ChatPane` blocks sending while uploads are in flight), so what is cached
 * here is the server-side record — a path, a name, a kind. The file itself lives wherever the host
 * put it and is subject to that host's retention, which is why a caller must not treat a returned
 * reference as proof the file still exists. `useComposer` restores these only when the host supplies
 * a validator; see its `validateAttachments` option.
 *
 * @returns The cached references, or `null` when there are none.
 * @complexity Time/space: O(1) on an in-memory hit, O(n) in the stored count otherwise.
 */
export function readCachedAttachments({ conversationId }: { conversationId: string | null | undefined }
): readonly ChatAttachment[] | null {
  if (!conversationId) return null;
  const remembered = stagedAttachments.get(conversationId);
  if (remembered !== undefined) return remembered;
  const stored = readStoredEnvelope(COMPOSER_ATTACHMENTS_STORAGE_PREFIX, { conversationId, decode: decodeStoredAttachments });
  if (stored === null) return null;
  stagedAttachments.set(conversationId, stored.attachments);
  if (stored.batchId !== null) stagedBatchIds.set(conversationId, stored.batchId);
  return stored.attachments;
}

/**
 * The upload batch `conversationId`'s cached attachments were uploaded under, so a pane that
 * restores those attachments uploads the next file into the SAME batch.
 *
 * Why this exists: the daemon grants the agent exactly one batch directory per turn and refuses a
 * turn whose attachments span two ("Attachments must belong to one batch"). A pane that restored an
 * attachment after a remount, reload, or conversation switch used to upload the next file under a
 * brand-new batch id, so every such turn failed before the agent started (2026-10-06).
 *
 * @returns The batch id, or `null` when there are no cached attachments to stay consistent with
 * (none staged, attachment persistence off because the host supplied no validator, or an entry
 * written before batch ids were recorded) — the caller then starts a fresh batch.
 * @complexity Time/space: O(1) on an in-memory hit, O(n) in the stored count otherwise.
 */
export function readCachedAttachmentBatchId({ conversationId }: { conversationId: string | null | undefined },
  _options: Record<string, never> = {},
): string | null {
  if (!conversationId) return null;
  if (readCachedAttachments({ conversationId: conversationId }) === null) return null;
  return stagedBatchIds.get(conversationId) ?? null;
}

/**
 * Records the upload batch of an attachment about to be staged in `conversationId`'s composer.
 * Memory only: the stored envelope picks it up on the {@link writeCachedAttachments} that persists
 * that attachment, so it is never written ahead of the references it describes.
 *
 * @complexity Time/space: O(1) amortized.
 */
export function writeCachedAttachmentBatchId({ conversationId, batchId }: { conversationId: string | null | undefined; batchId: string },
  _options: Record<string, never> = {},
): void {
  if (!conversationId) return;
  setBounded(stagedBatchIds, { key: conversationId, value: batchId });
}

/**
 * Stores `attachments` for `conversationId` in both tiers. Returns whether storage accepted it.
 *
 * @param attachments An empty list deletes the entry, so a sent or cleared turn leaves nothing to
 * restore — the same rule the draft text follows.
 * @complexity Time/space: O(n) in the number of references.
 */
export function writeCachedAttachments({ conversationId, attachments }: { conversationId: string | null | undefined; attachments: readonly ChatAttachment[] }, _options = {}
): boolean {
  if (!conversationId) return false;
  if (attachments.length === 0) {
    stagedAttachments.delete(conversationId);
    // A sent or cleared turn's batch is spent; the next upload starts a fresh one.
    stagedBatchIds.delete(conversationId);
    return writeStoredEnvelope(COMPOSER_ATTACHMENTS_STORAGE_PREFIX, { conversationId, envelope: null });
  }
  setBounded(stagedAttachments, { key: conversationId, value: attachments });
  const batchId = stagedBatchIds.get(conversationId);
  const envelope: StoredAttachments = { v: 1, t: Date.now(), a: attachments, ...(batchId === undefined ? {} : { b: batchId }) };
  return writeStoredEnvelope(COMPOSER_ATTACHMENTS_STORAGE_PREFIX, { conversationId, envelope });
}

/**
 * Test-only: empties the cache so test cases cannot leak drafts into each other.
 *
 * @param options `keepStorage: true` empties only the in-memory tier, leaving `localStorage`
 * intact. That is the honest simulation of a page reload — fresh module scope, storage that
 * outlived it — and is how the durability tests reproduce the bug this module exists to fix.
 * @complexity Time O(n) in the number of this module's stored keys; space O(n) in the same.
 */
export function __resetComposerDraftCacheForTests(options?: { readonly keepStorage?: boolean }): void {
  drafts.clear();
  folderDrafts.clear();
  stagedAttachments.clear();
  stagedBatchIds.clear();
  if (options?.keepStorage === true) return;
  pruneStored(COMPOSER_FOLDERS_STORAGE_PREFIX, 0);
  pruneStored(COMPOSER_DRAFT_STORAGE_PREFIX, 0);
  pruneStored(COMPOSER_ATTACHMENTS_STORAGE_PREFIX, 0);
}

/** Folder drafts share the bounded cache owner, but never upload liveness or TTL checks. */
export function readCachedFolders({ conversationId }: { conversationId: string | null | undefined }, _options = {}): string[] {
  if (!conversationId) return [];
  const cached = folderDrafts.get(conversationId);
  if (cached) return [...cached];
  const stored = readStoredEnvelope(COMPOSER_FOLDERS_STORAGE_PREFIX, { conversationId, decode: parsed => {
    const value = parsed as Partial<StoredFolders> | null;
    return value?.v === 1 && Array.isArray(value.folders) && value.folders.every(path => typeof path === 'string') ? value.folders as string[] : null;
  } });
  return stored ?? [];
}

/** Persist exact strings independently of text and attachment validation; report storage failure. */
export function writeCachedFolders({ conversationId, folders }: { conversationId: string | null | undefined; folders: readonly string[] }, _options = {}): boolean {
  if (!conversationId) return false;
  setBounded(folderDrafts, { key: conversationId, value: [...folders] });
  return writeStoredEnvelope(COMPOSER_FOLDERS_STORAGE_PREFIX, { conversationId, envelope: folders.length ? { v: 1, t: Date.now(), folders } : null });
}

const CONTINUE_LEVEL_STORAGE_PREFIX = 'jini.chat.continue-dismissed.v1.';
interface StoredContinueLevel { t: number; level: number }

/** Read without modifying storage because warnings consult their dismissal state during render. */
export function readCachedContinueLevel({ conversationId }: { conversationId: string | null | undefined }): number {
  const store = browserStorage({}, { scope: 'session' });
  if (!conversationId || !store) return 0;
  try {
    const entry = JSON.parse(store.getItem(CONTINUE_LEVEL_STORAGE_PREFIX + conversationId) ?? 'null') as Partial<StoredContinueLevel> | null;
    const level = entry?.level;
    return typeof level === 'number' && Number.isSafeInteger(level) && level > 0 ? level : 0;
  } catch {
    return 0;
  }
}

/** Use the same eviction policy as drafts while keeping dismissals scoped to this browser session. */
export function writeCachedContinueLevel({ conversationId, level }: { conversationId: string | null | undefined; level: number }): void {
  if (!conversationId || level <= readCachedContinueLevel({ conversationId })) return;
  writeStoredEnvelope(CONTINUE_LEVEL_STORAGE_PREFIX, { conversationId, envelope: { level, t: Date.now() } },
    browserStorage({}, { scope: 'session' }));
}
