import type { MemoryHit, MemorySearch } from './index.js';
import type { ChatMemoryHit, MemoryChats } from './chats.js';
import type { SqliteMemoryStore } from './sqlite.js';
import { browseOffset, invalid, resultLimit } from './validation.js';

export const MEMORY_CATEGORIES = ['facts', 'what-happened', 'how-to-act'] as const;
export type MemoryCategory = typeof MEMORY_CATEGORIES[number];
export type UnifiedMemoryHit = MemoryHit | ChatMemoryHit | {
  readonly type: 'external'; readonly source: string; readonly id: string; readonly title: string; readonly snippet: string;
};

export type SearchMemoryInput = MemorySearch & { readonly category?: MemoryCategory };
export type MemorySearchHandler = (input: SearchMemoryInput) => Promise<readonly UnifiedMemoryHit[]>;

export interface ExtraMemorySource {
  readonly id: string;
  readonly category: MemoryCategory;
  search(input: { readonly query: string; readonly userId: string; readonly appId: string | null; readonly limit: number }):
    Promise<readonly { readonly id: string; readonly title: string; readonly snippet: string }[]>;
}

export function memoryCategory(value: unknown): MemoryCategory | undefined {
  if (value === undefined) return undefined;
  return MEMORY_CATEGORIES.find(category => category === value)
    ?? invalid('category must be facts, what-happened or how-to-act.');
}

function recordTypes(category: MemoryCategory | undefined, chats: boolean): readonly ('note' | 'procedure' | 'chat')[] {
  switch (category) {
    case 'facts': return ['note'];
    case 'how-to-act': return ['procedure'];
    case 'what-happened': return chats ? ['chat'] : [];
    default: return chats ? ['note', 'procedure', 'chat'] : ['note', 'procedure'];
  }
}

async function extraHits(sources: readonly ExtraMemorySource[], input: SearchMemoryInput, take: number): Promise<UnifiedMemoryHit[]> {
  if (!input.userId) return [];
  const request = { query: input.query ?? '', userId: input.userId, appId: input.appId ?? null, limit: take };
  const enabled = sources.filter(source => !input.category || input.category === source.category);
  const hits = await Promise.all(enabled.map(async source => (await source.search(request)).slice(0, take).map(hit => ({
    type: 'external' as const, source: source.id, id: hit.id, title: hit.title.slice(0, 200), snippet: hit.snippet.slice(0, 500),
  }))));
  return hits.flat();
}

function localWindow(store: SqliteMemoryStore, input: SearchMemoryInput,
  types: readonly ('note' | 'procedure' | 'chat')[], take: number) {
  const local: (MemoryHit | ChatMemoryHit)[] = [];
  for (let at = 0; at < take;) {
    const chunk = store.searchTypes({ ...input, offset: at, limit: Math.min(100, take - at) }, types);
    local.push(...chunk);
    at += chunk.length;
    if (chunk.length < 100) break;
  }
  return local;
}

function supportsExternal(input: SearchMemoryInput, count: number): boolean {
  return count > 0 && !input.filters?.length && !input.sort && !input.deleted;
}

export function createUnifiedMemorySearch({ store, chats, sources = [] }: {
  store: SqliteMemoryStore; chats?: MemoryChats; sources?: readonly ExtraMemorySource[];
}): MemorySearchHandler {
  async function visible(hits: readonly (MemoryHit | ChatMemoryHit)[], input: SearchMemoryInput) {
    return chats && input.userId ? chats.visible(hits, { ...input, userId: input.userId }) : hits;
  }
  return async input => {
    const category = memoryCategory(input.category);
    const types = recordTypes(category, Boolean(chats && input.userId));
    const limit = resultLimit(input.limit ?? 20);
    const offset = browseOffset(input.offset ?? 0);
    if (!supportsExternal(input, sources.length)) {
      return visible(store.searchTypes(input, types), input);
    }
    const take = offset + limit;
    if (take > 500) return invalid('Search across external sources supports the first 500 results. Use a more specific query.');
    const local = localWindow(store, input, types, take);
    const all = await visible(local, input);
    const extra = all.length < take ? await extraHits(sources, input, take) : [];
    return [...all, ...extra].slice(offset, take);
  };
}
