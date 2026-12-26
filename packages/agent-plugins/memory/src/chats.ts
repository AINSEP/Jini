import type { MemoryAccess, MemorySearch } from './index.js';
import { accessValues, QUALIFIED_ACCESS_SQL } from './access.js';
import { buildRecordQueries } from './record-query.js';
import { migrateMemory } from './schema.js';
import type { MemorySqliteDb } from './sqlite.js';
import { authorId, invalid, nonblank, safeValue, text } from './validation.js';

export interface MemoryChatSource {
  get(input: { readonly id: string }): Promise<{
    readonly id: string; readonly title: string | null; readonly createdAt: number; readonly updatedAt: number;
  } | null>;
}

export interface ChatMemoryHit {
  readonly type: 'chat';
  readonly id: string;
  readonly title: string;
  readonly appId: string | null;
  readonly snippet: string;
}

type Owner = MemoryAccess & { readonly userId: string };

export function createMemoryChats({ db, chatsFor, timeZone = 'UTC' }: {
  db: MemorySqliteDb; timeZone?: string; chatsFor: (owner: Owner) => MemoryChatSource;
}) {
  migrateMemory(db);
  const summaries = buildRecordQueries(db, () => undefined, timeZone);
  const persist = db.prepare<[string, string, string, string | null, string, string, number, number]>(`
    INSERT INTO mem_records(type, id, title, body, tags, app_id, user_id, visibility, created_by, created_at, updated_at, source)
    VALUES('chat', ?, ?, ?, '[]', ?, ?, 'private', ?, ?, ?, 'inferred')
    ON CONFLICT(type, id) DO UPDATE SET title = excluded.title, body = excluded.body, updated_at = excluded.updated_at
    WHERE mem_records.user_id = excluded.user_id AND mem_records.app_id IS excluded.app_id
  `);
  const read = db.prepare<[string, string | null, string | null, string | null], { id: string; summary: string; title: string }>(`
    SELECT n.id, n.body AS summary, n.title FROM mem_records n
    WHERE n.type = 'chat' AND n.id = ? AND ${QUALIFIED_ACCESS_SQL}
  `);
  async function visible<T extends { type: string; id: string }>(hits: readonly T[], owner: Owner): Promise<T[]> {
      const source = chatsFor(owner);
      const available = await Promise.all(hits.map(async hit => hit.type !== 'chat' || Boolean(await source.get({ id: hit.id }))));
      return hits.filter((_hit, index) => available[index]);
  }
  return {
    async saveSummary(id: string, summary: string, owner: Owner): Promise<boolean> {
      const userId = authorId(owner.userId);
      const [, app] = accessValues(owner);
      const chat = await chatsFor(owner).get({ id: nonblank(id, 'chat ID', 200) });
      if (!chat || chat.id !== id) return false;
      const clean = safeValue(text(summary, 'Chat summary', 2048));
      if (Buffer.byteLength(clean) > 2048) invalid('Chat summary must fit in 2048 UTF-8 bytes.');
      const title = safeValue(nonblank(chat.title ?? 'Conversation', 'Chat title', 200));
      return Boolean(persist.run(id, title, clean, app, userId, userId, chat.createdAt, chat.updatedAt).changes);
    },
    async readSummary(id: string, owner: Owner) {
      const record = read.get(id, ...accessValues(owner));
      if (!record || !await chatsFor(owner).get({ id })) return null;
      return record;
    },
    visible,
    async search(search: MemorySearch, owner: Owner): Promise<ChatMemoryHit[]> {
      return visible(summaries.chats({ ...search, ...owner }), owner);
    },
    remove(id: string, owner: Owner): void {
      const [userId, app] = accessValues(owner);
      db.prepare('DELETE FROM mem_records WHERE type = ? AND id = ? AND user_id = ? AND app_id IS ?')
        .run('chat', id, userId, app);
    },
  };
}

export type MemoryChats = ReturnType<typeof createMemoryChats>;
