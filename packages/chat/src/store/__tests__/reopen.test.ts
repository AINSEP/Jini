/** C1 file compatibility: borrowed adapters neither rewrite schema nor convert legacy rows. */
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createChatHistoryStore, ensureChatHistoryTables, createSqliteChatStore } from '../sqlite/index.js';
import type { ChatDatabase } from '../sql/tables.js';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';

// A package test supplies its own clock port; the system clock lives in the platform package.
const testClock = { nowMs: () => Date.now() };
const require=createRequire(new URL('../../../../db/package.json',import.meta.url));
const Database=require('better-sqlite3');
const scope={scopeId:'ws',ownerKind:'user',ownerId:'alice'} as const;
it('reopening existing rows leaves schema, values and host ledger untouched',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'chat-reopen-'));let db=new Database(join(dir,'chat.sqlite'));
 try{
  db.pragma('foreign_keys=ON');ensureChatHistoryTables({ db: db });
  db.exec('CREATE TABLE host_migrations (id TEXT PRIMARY KEY, checksum TEXT); INSERT INTO host_migrations VALUES (\'frozen\',\'bytes\')');
  const s=createChatHistoryStore({ db: db, scope: scope, clock: { nowMs: ()=>1790000000000 } });await s.create({id:'c',title:'retained',expiresAt:1790000000100});
  await s.appendMessage({ conversationId: 'c', message: {id:'m',role:'assistant',content:'old text',createdAt:1790000000001} });
  db.prepare('UPDATE ai_chat_messages SET events_json=? WHERE id=?').run('{legacy damage','m');
  const snapshot=()=>({schema:db.prepare('SELECT type,name,sql FROM sqlite_master ORDER BY name').all(),chats:db.prepare('SELECT * FROM ai_chats').all(),messages:db.prepare('SELECT * FROM ai_chat_messages').all(),ledger:db.prepare('SELECT * FROM host_migrations').all(),foreignKeys:db.pragma('foreign_keys',{simple:true})});
  const before=snapshot();db.close();db=new Database(join(dir,'chat.sqlite'));db.pragma('foreign_keys=ON');
  const store=createSqliteChatStore({ clock: testClock,kernel:sqliteKernel<ChatDatabase>({ source: db }),scope});
  expect(snapshot()).toEqual(before);
  expect(await store.pageMessages({conversationId:'c'})).toEqual({items:[{id:'m',role:'assistant',content:'old text',createdAt:1790000000001}]});
  expect((await store.get({ id: 'c' }))?.title).toBe('retained');expect(snapshot()).toEqual(before);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

it('reads conversation summaries from a read-only file that predates pinning', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-pre-pinning-'));
  const file = join(dir, 'chat.sqlite');
  const writer = new Database(file);
  try {
    ensureChatHistoryTables({ db: writer });
    writer.exec('DROP INDEX idx_ai_chats_owner_cleanup; ALTER TABLE ai_chats DROP COLUMN pinned_at');
    writer.prepare('INSERT INTO ai_chats (id, scope_id, owner_kind, owner_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('legacy', scope.scopeId, scope.ownerKind, scope.ownerId, 'Legacy chat', 41, 42);
    writer.close();

    const reader = new Database(file, { readonly: true });
    try {
      const store = createChatHistoryStore({ db: reader, scope, clock: testClock });
      const expected = { id: 'legacy', title: 'Legacy chat', titleSource: 'fallback', messageCount: 0, createdAt: 41, updatedAt: 42 };
      expect(await store.get({ id: 'legacy' })).toEqual(expected);
      expect(await store.pageConversations({})).toEqual({ items: [expected] });
    } finally { reader.close(); }
  } finally {
    if (writer.open) writer.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
