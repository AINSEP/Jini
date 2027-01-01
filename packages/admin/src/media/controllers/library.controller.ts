import { createControllerStore, describeApiError } from '@jini-ai/core/admin-runtime';
import { queryMedia, countMediaTabs, canRestoreMedia, canTrashMedia, isRetryableMediaError } from '../rules.js';
import type { MediaApiPort, MediaFoldersPort } from '../ports.js';
import type { MediaAsset, MediaQuery, UploadInput } from '../models.js';
export interface LibraryState {
  readonly nextCursor?: string | null;
  readonly items: readonly MediaAsset[] | null;
  readonly query: MediaQuery;
  readonly loading: boolean;
  readonly busy: boolean;
  readonly pendingIds: readonly string[];
  readonly error: string | null;
  readonly pendingPurge: MediaAsset | null;
  readonly hasUntyped: boolean;
  readonly counts: ReturnType<typeof countMediaTabs> | null;
}
type LibraryStore = ReturnType<typeof createControllerStore<LibraryState>>;
type LibraryPage = Awaited<ReturnType<MediaFoldersPort['listItems']>>;

/** Mutable closure state shared by the library actions; one instance per controller. */
interface LibraryCtx {
  readonly store: LibraryStore;
  readonly api: MediaApiPort;
  library: readonly MediaAsset[] | null;
  readFailed: boolean;
  retryAttempt: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
  readAbort: AbortController | null;
  generation: number;
  writes: Promise<unknown>;
  exclusiveWrite: boolean;
}
function cancelRetry({ ctx }: { ctx: LibraryCtx }) {
  if (ctx.retryTimer !== null) clearTimeout(ctx.retryTimer);
  ctx.retryTimer = null;
}
/** Store patch for an accepted full library: filtered rows plus whole-library tab counts.
 * @complexity O(n) in the library size. */
function libraryView({ ctx, media }: { ctx: LibraryCtx; media: readonly MediaAsset[] }) {
  if (ctx.api.folders) return { items: media, counts: null };
  return { items: queryMedia({ media, query: ctx.store.getSnapshot().query }), counts: countMediaTabs({ media }) };
}
/** Commits a read that is still the latest one; items are frozen so consumers cannot mutate rows. */
function acceptRead({ ctx, all }: { ctx: LibraryCtx; all: readonly MediaAsset[] }) {
  ctx.readFailed = false;
  ctx.retryAttempt = 0;
  ctx.library = all;
  const { items, counts } = libraryView({ ctx, media: all });
  ctx.store.set({
    patch: {
      items: Object.freeze(items.map((item) => Object.freeze({ ...item }))),
      counts,
      hasUntyped: all.some((item) => item.contentType === null),
      error: null,
    },
  });
}
/** Publishes the latest read's failure and, when the failure is transient, schedules a retry. */
function failRead({ ctx, error }: { ctx: LibraryCtx; error: unknown }) {
  ctx.readFailed = true;
  ctx.store.set({
    patch: { loading: false, error: describeApiError({ e: error, fallback: 'Failed to load media' }) },
  });
  // Retry reads only, never destructive writes. Keep trying at a capped delay so
  // recovery needs no manual repair, while an offline service isn't hammered.
  if (isRetryableMediaError({ error })) {
    const delay = Math.min(1000 * 2 ** Math.min(ctx.retryAttempt, 5), 30000);
    ctx.retryAttempt += 1;
    ctx.retryTimer = setTimeout(() => { ctx.retryTimer = null; void load({ ctx }); }, delay);
  }
}

function folderPageQuery({ query, cursor }: { query: MediaQuery; cursor: string | undefined }) {
  return { ...query, folderId: query.folderId ?? null, ...(cursor === undefined ? {} : { cursor }) };
}
function itemsFromFolderPage({ ctx, page, cursor }: { ctx: LibraryCtx; page: LibraryPage; cursor: string | undefined }) {
  return cursor ? [...(ctx.library ?? []), ...page.items] : page.items;
}
function acceptLatestRead({ ctx, ticket, page, all }: {
  ctx: LibraryCtx; ticket: number; page: LibraryPage | undefined; all: readonly MediaAsset[];
}) {
  if (ticket !== ctx.generation) return;
  if (page) ctx.store.set({ patch: { nextCursor: page.nextCursor } });
  acceptRead({ ctx, all });
}

async function load({ ctx, cursor }: { ctx: LibraryCtx; cursor?: string }) {
  const { store } = ctx;
  if (store.signal.aborted) return;
  cancelRetry({ ctx });
  ctx.readAbort?.abort();
  const abort = new AbortController();
  ctx.readAbort = abort;
  ctx.generation += 1;
  const ticket = ctx.generation;
  store.set({ patch: { loading: true, error: null } });
  try {
    const { query } = store.getSnapshot();
    const page = ctx.api.folders
      ? await ctx.api.folders.listItems(folderPageQuery({ query, cursor }), { signal: abort.signal })
      : undefined;
    const all = page ? itemsFromFolderPage({ ctx, page, cursor }) : await ctx.api.list({}, { signal: abort.signal });
    acceptLatestRead({ ctx, ticket, page, all });
  } catch (error) {
    // A later background failure must not blank an already-rendered screen.
    if (!abort.signal.aborted && ticket === ctx.generation) failRead({ ctx, error });
  } finally {
    if (ticket === ctx.generation) store.set({ patch: { loading: false } });
  }
}
// A reactive cache observer may refresh this library without calling load again. Keep
// filtering/counts in the headless domain; accepting cache data must spend no extra read.
function settleLibrary({ ctx, all, error }: { ctx: LibraryCtx; all?: readonly MediaAsset[]; error?: Error | null }) {
  if (ctx.store.signal.aborted || ctx.api.folders) return;
  if (all) {
    ctx.library = all;
    ctx.store.set({ patch: { ...libraryView({ ctx, media: all }), hasUntyped: all.some(item => item.contentType === null), error: null } });
  }
  if (error) ctx.store.set({ patch: { error: describeApiError({ e: error, fallback: 'Failed to load media' }) } });
}
/** True when a write for this id (or an exclusive write) must be refused. */
function writeBlocked({ ctx, id }: { ctx: LibraryCtx; id: string | undefined }) {
  const snapshot = ctx.store.getSnapshot();
  if (ctx.store.signal.aborted || ctx.exclusiveWrite) return true;
  return id === undefined ? snapshot.busy : snapshot.pendingIds.includes(id);
}
/** Runs one accepted write, then reloads; resolves true only when it saved and the store is live. */
const cancelled = Symbol("cancelled");
async function runWrite({ ctx, run, id }: { ctx: LibraryCtx; run: () => Promise<unknown>; id: string | undefined }) {
  const { store } = ctx;
  if (store.signal.aborted) return false;
  // Starting a write clears other writes' failures, so a stale failure from one must
  // not survive past the start of an unrelated one.
  ctx.generation++; ctx.readAbort?.abort(); cancelRetry({ ctx });
  store.set({ patch: { loading: false, error: null } });
  // A single exit: a write disposed mid-flight or a failed write reports false.
  let saved = false;
  try {
    if (await run() === cancelled) return false;
    if (!store.signal.aborted) {
      await load({ ctx });
      saved = true;
    }
  } catch (error) {
    // The store ignores patches once disposed, so a write failing after dispose publishes nothing.
    store.set({ patch: { loading: false, error: describeApiError({ e: error, fallback: 'Media write failed' }) } });
  } finally {
    if (id === undefined) ctx.exclusiveWrite = false;
    const pendingIds = store.getSnapshot().pendingIds.filter(value => value !== id);
    store.set({ patch: { busy: pendingIds.length > 0, pendingIds } });
  }
  return saved;
}
function write({ ctx, run, id }: { ctx: LibraryCtx; run: () => Promise<unknown>; id?: string }) {
  const { store } = ctx;
  if (writeBlocked({ ctx, id })) return Promise.resolve(false);
  if (id === undefined) ctx.exclusiveWrite = true;
  // Serialize accepted writes rather than dropping another card's click. Reserve
  // each id immediately so a double click on the same asset cannot enqueue twice.
  const reserved = store.getSnapshot().pendingIds;
  store.set({ patch: { busy: true, pendingIds: id === undefined ? reserved : [...reserved, id] } });
  const operation = ctx.writes.then(() => runWrite({ ctx, run, id }));
  ctx.writes = operation.catch(() => undefined);
  return operation;
}
async function confirmPurge({ ctx, confirmed }: { ctx: LibraryCtx; confirmed: boolean }) {
  const { store, api } = ctx;
  const item = store.getSnapshot().pendingPurge;
  if (!confirmed || !item) return false;
  const saved = await write({ ctx, run: async () => {
    if (api.reviewDelete && await api.reviewDelete(item, { signal: store.signal }) !== true) {
      store.set({ patch: { pendingPurge: null } });
      return cancelled;
    }
    if (store.signal.aborted) return cancelled;
    const result = await api.delete({ id: item.id }, { signal: store.signal });
    if (result.cancelled && !result.purged) {
      store.set({ patch: { pendingPurge: null } });
      return cancelled;
    }
    if (!result.purged) throw new Error('The file was not permanently deleted');
    // A failed follow-up read must not leave a permanently deleted card focusable.
    if (ctx.library) {
      ctx.library = ctx.library.filter(row => row.id !== item.id);
      store.set({ patch: libraryView({ ctx, media: ctx.library }) });
    }
    return undefined;
  } });
  if (saved) store.set({ patch: { pendingPurge: null } });
  return saved;
}
async function setQuery({ ctx, query }: { ctx: LibraryCtx; query: MediaQuery }) {
  if (ctx.api.folders) {
    ctx.library = null;
    ctx.store.set({ patch: { query, items: null, nextCursor: null } });
    return load({ ctx });
  }
  // Already-fetched full library owns display order/filtering. Tab/search/order changes
  // never spend another request or flash a loading zero badge.
  const { library } = ctx;
  ctx.store.set({ patch: { query, ...(library ? { items: queryMedia({ media: library, query }) } : {}) } });
  if (!library || ctx.readFailed) await load({ ctx });
}
async function trash({ ctx, id }: { ctx: LibraryCtx; id: string }) {
  const { api, store } = ctx;
  if (!canTrashMedia({ api })) {
    store.set({ patch: { error: 'Trashing media is unavailable' } });
    return false;
  }
  return write({ ctx, run: () => api.trash!({ id }, { signal: store.signal }), id });
}
async function restore({ ctx, id }: { ctx: LibraryCtx; id: string }) {
  const { api, store } = ctx;
  if (!canRestoreMedia({ api })) {
    store.set({ patch: { error: 'Restoring media is unavailable' } });
    return false;
  }
  return write({ ctx, run: () => api.restore!({ id }, { signal: store.signal }), id });
}

export function createLibraryController(
  { api }: { api: MediaApiPort },
  { query = {} }: { query?: MediaQuery } = {},
) {
  const store = createControllerStore<LibraryState>({
    initial: {
      items: null,
      query,
      loading: false,
      busy: false,
      pendingIds: [],
      error: null,
      pendingPurge: null,
      hasUntyped: false,
      counts: null,
    },
  });
  const ctx: LibraryCtx = {
    store, api, library: null, readFailed: false, retryAttempt: 0, retryTimer: null,
    readAbort: null, generation: 0, writes: Promise.resolve(), exclusiveWrite: false,
  };
  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    load: (_required: Record<string, never> = {}, _optional: Record<string, never> = {}) => load({ ctx }),
    async loadMore() {
      const { nextCursor, loading } = store.getSnapshot();
      if (nextCursor && !loading) await load({ ctx, cursor: nextCursor });
    },
    moveItem({ item, folderId }: { item: Pick<MediaAsset, 'id' | 'version'>; folderId: string | null }) {
      const folders = api.folders;
      if (!folders) return Promise.resolve(false);
      return write({ ctx, id: item.id, run: () => folders.moveItem({ id: item.id, folderId, expectedRevision: String(item.version) }, { signal: store.signal }) });
    },
    settleLibrary: (args: { all?: readonly MediaAsset[]; error?: Error | null }, _optional: Record<string, never> = {}) => settleLibrary({ ctx, ...args }),
    setQuery: (args: { query: MediaQuery }, _optional: Record<string, never> = {}) => setQuery({ ctx, ...args }),
    upload: ({ input, alt = '' }: { input: UploadInput; alt?: string }, _optional: Record<string, never> = {}) =>
      write({ ctx, run: () => api.upload(api.folders ? { ...input, folderId: store.getSnapshot().query.folderId ?? null } : input, { alt, signal: store.signal }) }),
    // Trashing (the reversible first rung of the ladder) has no confirm step — only
    // the irreversible purge step gates on the dialog, matching the original asymmetry.
    trash: (args: { id: string }, _optional: Record<string, never> = {}) => trash({ ctx, ...args }),
    restore: (args: { id: string }, _optional: Record<string, never> = {}) => restore({ ctx, ...args }),
    requestPurge({ item }: { item: MediaAsset }, _optional: Record<string, never> = {}) {
      // With no trash there is no first rung, so any asset may go straight to the dialog.
      if (store.getSnapshot().busy || (item.status !== 'trashed' && canTrashMedia({ api }))) return;
      store.set({ patch: { pendingPurge: item } });
      if (api.reviewDelete) void confirmPurge({ ctx, confirmed: true });
    },
    cancelPurge(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
      if (!store.getSnapshot().busy) store.set({ patch: { pendingPurge: null } });
    },
    confirmPurge: (args: { confirmed: boolean }, _optional: Record<string, never> = {}) => confirmPurge({ ctx, ...args }),
    dispose(_required: Record<string, never> = {}, _optional: Record<string, never> = {}) {
      ctx.generation++;
      cancelRetry({ ctx });
      ctx.readAbort?.abort();
      store.dispose();
    },
  };
}
