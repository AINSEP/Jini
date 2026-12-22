import { expect, it } from 'vitest';
import { sql } from 'kysely';
import { sqliteFixture } from './fixtures.js';
import { scrubStoredChatSecrets } from '../runtime/scrub-secrets.js';

// Assembled at run time so the repository holds no key-shaped literal.
const KEY = `sk-${'a1b2'.repeat(6)}`;

it('removes keys from old titles, text and error rows without touching order or times', async () => {
  const fixture = await sqliteFixture();
  try {
    const store = fixture.make({ scopeId: 's', ownerKind: 'user', ownerId: 'u' });
    await store.create({ id: 'c', title: `use ${KEY}` });
    await store.appendMessage({ conversationId: 'c', message: { id: 'm1', role: 'user', content: 'clean' } });
    await store.appendMessage({ conversationId: 'c', message: { id: 'm2', role: 'assistant', content: 'done', events: [{ kind: 'status', label: 'error', detail: `rejected ${KEY}` }] } });
    await store.appendMessage({ conversationId: 'c', message: { id: 'm3', role: 'assistant', content: KEY, runId: 'r', runStatus: 'running' } });
    // Legacy rows predate the write-time guard, so the key goes in underneath it.
    await fixture.kernel.query(sql`update ai_chat_messages set content = ${`key ${KEY}`} where id = 'm1'`);
    const stamps = () => fixture.kernel.query(sql`select m.id, m.position, m.created_at, c.updated_at from ai_chat_messages m join ai_chats c on c.id = m.conversation_id order by m.position`);
    const before = await stamps();

    const dry = await scrubStoredChatSecrets({ kernel: fixture.kernel }, { dryRun: true, batchSize: 1 });
    expect(dry).toEqual({ scanned: 4, titles: 1, messages: 2, attempts: 0, events: 0, skipped: 1, cursor: null });
    expect((await store.get({ id: 'c' }))?.title).toContain(KEY);

    const run = await scrubStoredChatSecrets({ kernel: fixture.kernel }, { batchSize: 1 });
    expect(run).toEqual(dry);
    expect(JSON.stringify([await store.get({ id: 'c' }), (await store.messages({ conversationId: 'c' })).slice(0, 2)])).not.toContain(KEY);
    expect(await stamps()).toEqual(before);
    expect(await scrubStoredChatSecrets({ kernel: fixture.kernel })).toMatchObject({ titles: 0, messages: 0 });
  } finally { await fixture.close(); }
});

it('leaves a message edited between the read and the write, and resumes from its cursor', async () => {
  const fixture = await sqliteFixture();
  try {
    const store = fixture.make({ scopeId: 's', ownerKind: 'user', ownerId: 'u' });
    await store.create({ id: 'c' });
    await store.appendMessage({ conversationId: 'c', message: { id: 'm', role: 'assistant', content: KEY } });
    const abort = new AbortController();
    const first = await scrubStoredChatSecrets({ kernel: fixture.kernel }, { signal: abort.signal, onPage: () => abort.abort() });
    expect(first.cursor).toEqual({ table: 'titles', afterId: 'c' });
    let edited: Promise<unknown> = Promise.resolve();
    const run = await scrubStoredChatSecrets({ kernel: fixture.kernel }, {
      cursor: first.cursor!,
      redactUserText: ({ text }) => {
        if (text === KEY) edited = fixture.kernel.query(sql`update ai_chat_messages set content = 'edited' where id = 'm'`);
        return { text: text.replace(KEY, ''), secretRedacted: true, count: 1 };
      },
    });
    await edited;
    expect(run).toMatchObject({ messages: 0, skipped: 1 });
    expect((await store.messages({ conversationId: 'c' }))[0]?.content).toBe('edited');
  } finally { await fixture.close(); }
});

it('removes keys from saved attempt bases and the run event log, leaving an active run', async () => {
  const fixture = await sqliteFixture();
  try {
    const store = fixture.make({ scopeId: 's', ownerKind: 'user', ownerId: 'u' });
    await store.create({ id: 'c' });
    await store.appendMessage({ conversationId: 'c', message: { id: 'done', role: 'assistant', content: '', runId: 'r1', runStatus: 'succeeded' } });
    await store.appendMessage({ conversationId: 'c', message: { id: 'live', role: 'assistant', content: '', runId: 'r2', runStatus: 'running' } });
    await fixture.kernel.query(sql`create table assistant_run_attempts (message_id text primary key, accepted_json text not null, attempt_base_json text not null)`);
    await fixture.kernel.query(sql`create table jini_event_log_entries (run_id text not null, cursor integer not null, data text not null, primary key (run_id, cursor))`);
    const json = JSON.stringify([{ kind: 'text', text: KEY }]);
    const accepted = JSON.stringify({ agentId: 'a', contextRef: JSON.stringify({ prompt: `use ${KEY}` }) });
    await fixture.kernel.query(sql`insert into assistant_run_attempts values ('done', ${accepted}, ${json}), ('live', ${accepted}, ${json})`);
    await fixture.kernel.query(sql`insert into jini_event_log_entries values ('r1', 1, ${json}), ('r1', 2, ${json}), ('r2', 1, ${json})`);

    expect(await scrubStoredChatSecrets({ kernel: fixture.kernel }, { batchSize: 1 }))
      .toMatchObject({ attempts: 1, events: 2, skipped: 3, cursor: null });
    const left = await fixture.kernel.query(sql<{ id: string }>`select message_id as id from assistant_run_attempts where instr(attempt_base_json, ${KEY}) > 0 or instr(accepted_json, ${KEY}) > 0
      union all select run_id as id from jini_event_log_entries where instr(data, ${KEY}) > 0`);
    expect(JSON.stringify(left)).toContain('live');
    expect(JSON.stringify(left)).toContain('r2');
    expect(JSON.stringify(left)).not.toMatch(/done|r1/);
  } finally { await fixture.close(); }
});
