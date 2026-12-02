import type { Database as SqliteDatabase } from 'better-sqlite3';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deleteConversation, getConversation, insertConversation, listConversations,
  normalizeConversationSessionMode, updateConversation,
} from '../conversations.js';
import { upsertMessage, listMessages } from '../messages.js';
import { LEGACY_CHAT_DDL } from '../schema.js';
import { legacyFixture } from './legacy-fixture.js';

const Database = createRequire(new URL('../../../../../../db/package.json', import.meta.url))('better-sqlite3');
let db: SqliteDatabase;
beforeEach(() => { db = legacyFixture({ db: new Database(':memory:') }); vi.spyOn(Date, 'now').mockReturnValue(1_000); });
afterEach(() => { vi.restoreAllMocks(); db.close(); });

describe('legacy conversations on the borrowed SQLite handle', () => {
  it('creates project-scoped summaries, orders by activity, and returns null for missing ids', () => {
    insertConversation({ db, c: { id: 'z', projectId: 'p', createdAt: 10, updatedAt: 30 } });
    insertConversation({ db, c: { id: 'a', projectId: 'p', title: 'older', sessionMode: 'plan', createdAt: 5, updatedAt: 20 } });
    insertConversation({ db, c: { id: 'foreign', projectId: 'other', title: 'private', createdAt: 1, updatedAt: 99 } });
    expect(listConversations({ db, projectId: 'p' })).toEqual([
      { id: 'z', projectId: 'p', title: null, sessionMode: 'design', messageCount: 0, createdAt: 10, updatedAt: 30, latestRun: undefined },
      { id: 'a', projectId: 'p', title: 'older', sessionMode: 'plan', messageCount: 0, createdAt: 5, updatedAt: 20, latestRun: undefined },
    ]);
    expect(listConversations({ db, projectId: 'missing' })).toEqual([]);
    expect(getConversation({ db, id: 'missing' })).toBeNull();
  });

  it.each([
    ['chat', 'chat'], ['plan', 'plan'], ['design', 'design'], ['unknown', 'design'],
    [null, 'design'], [undefined, 'design'], [42, 'design'],
  ])('normalizes session mode %s to %s', (value, expected) => {
    expect(normalizeConversationSessionMode({ value })).toBe(expected);
  });

  it('merges patches, normalizes explicit modes, and uses the clock only when no numeric timestamp is supplied', () => {
    insertConversation({ db, c: { id: 'c', projectId: 'p', title: 'original', sessionMode: 'chat', createdAt: 10, updatedAt: 20 } });
    expect(updateConversation({ db, id: 'c', patch: { title: 'renamed', updatedAt: 77 } })).toMatchObject({ title: 'renamed', sessionMode: 'chat', createdAt: 10, updatedAt: 77 });
    updateConversation({ db, id: 'c', patch: { title: null, sessionMode: 'invalid' } });
    expect(getConversation({ db, id: 'c' })).toMatchObject({ title: null, sessionMode: 'design', updatedAt: 1_000 });
    updateConversation({ db, id: 'c', patch: { sessionMode: 'plan', updatedAt: 0 } });
    expect(getConversation({ db, id: 'c' })).toMatchObject({ sessionMode: 'plan', updatedAt: 0 });
    expect(updateConversation({ db, id: 'missing', patch: { title: 'no insert' } })).toBeNull();
    expect(listConversations({ db, projectId: 'p' }).map(c => c.id)).toEqual(['c']);
  });

  it('counts all messages but sums only terminal assistant runs and selects the latest run by position', () => {
    insertConversation({ db, c: { id: 'c', projectId: 'p', createdAt: 1, updatedAt: 1 } });
    const messages = [
      { id: 'user', role: 'user', content: 'question', runStatus: 'succeeded', startedAt: 0, endedAt: 999 },
      { id: 'wall', role: 'assistant', content: 'done', runStatus: 'succeeded', startedAt: 10, endedAt: 30 },
      { id: 'backwards', role: 'assistant', content: 'failed', runStatus: 'failed', startedAt: 40, endedAt: 30 },
      { id: 'usage', role: 'assistant', content: 'stopped', runStatus: 'canceled', events: [{ kind: 'usage', durationMs: 3 }, { kind: 'usage', durationMs: 7 }, { kind: 'usage', durationMs: 'bad' }, null] },
      { id: 'active', role: 'assistant', content: 'working', runStatus: 'running', startedAt: 0, endedAt: 500 },
      { id: 'latest', role: 'assistant', content: 'final', runStatus: 'succeeded', events: [{ kind: 'usage', durationMs: -4 }] },
      { id: 'no-run', role: 'assistant', content: 'ordinary' },
    ];
    for (const m of messages) upsertMessage({ db, conversationId: 'c', m });
    const summary = { messageCount: 7, totalDurationMs: 27, latestRun: { status: 'succeeded', durationMs: 0 } };
    expect(getConversation({ db, id: 'c' })).toMatchObject(summary);
    expect(listConversations({ db, projectId: 'p' })).toEqual([expect.objectContaining(summary)]);
  });

  it.each([
    ['forward', 10, 31, { status: 'running', startedAt: 10, endedAt: 31, durationMs: 21 }],
    ['backward', 31, 10, { status: 'running', startedAt: 31, endedAt: 10, durationMs: 0 }],
    ['zero', 0, 0, { status: 'running', startedAt: 0, endedAt: 0, durationMs: 0 }],
  ])('prefers %s wall clocks over usage events', (_name, startedAt, endedAt, latestRun) => {
    insertConversation({ db, c: { id: 'c', projectId: 'p', createdAt: 1, updatedAt: 1 } });
    upsertMessage({ db, conversationId: 'c', m: { id: 'm', role: 'assistant', content: '', runStatus: 'running', startedAt, endedAt, events: [{ kind: 'usage', durationMs: 999 }] } });
    expect(getConversation({ db, id: 'c' })?.latestRun).toEqual(latestRun);
  });

  it.each([
    ['null', null, undefined], ['empty', '', undefined], ['malformed', '{', undefined],
    ['object', '{}', undefined], ['no usage', '[null,5,"text",{}, {"kind":"usage","durationMs":"7"}]', undefined],
    ['latest numeric usage', '[{"kind":"usage","durationMs":4},{"kind":"usage","durationMs":12},{"kind":"status","durationMs":99}]', 12],
    ['negative usage', '[{"kind":"usage","durationMs":-2}]', 0],
    ['nonfinite usage', '[{"kind":"usage","durationMs":1e400}]', undefined],
  ])('recovers duration from %s historical events', (_name, events, durationMs) => {
    insertConversation({ db, c: { id: 'c', projectId: 'p', createdAt: 1, updatedAt: 1 } });
    upsertMessage({ db, conversationId: 'c', m: { id: 'm', role: 'assistant', content: '', runStatus: 'running' } });
    db.prepare('UPDATE messages SET events_json = ? WHERE id = ?').run(events, 'm');
    const expected = durationMs === undefined ? { status: 'running' } : { status: 'running', durationMs };
    expect(getConversation({ db, id: 'c' })?.latestRun).toEqual(expected);
  });

  it('keeps an incomplete finite clock but omits corrupt clocks from historical summaries', () => {
    insertConversation({ db, c: { id: 'c', projectId: 'p', createdAt: 1, updatedAt: 1 } });
    upsertMessage({ db, conversationId: 'c', m: { id: 'm', role: 'assistant', content: '', runStatus: 'running', startedAt: 8, events: [{ kind: 'usage', durationMs: 6 }] } });
    expect(getConversation({ db, id: 'c' })?.latestRun).toEqual({ status: 'running', startedAt: 8, durationMs: 6 });
    db.prepare('UPDATE messages SET started_at = ?, ended_at = ? WHERE id = ?').run('invalid', 'Infinity', 'm');
    expect(getConversation({ db, id: 'c' })?.latestRun).toEqual({ status: 'running', durationMs: 6 });
  });

  it('bootstraps idempotently and cascades only the deleted project or conversation', () => {
    db.exec(LEGACY_CHAT_DDL);
    for (const [id, projectId] of [['c', 'p'], ['keep', 'other']] as const) {
      insertConversation({ db, c: { id, projectId, createdAt: 1, updatedAt: 1 } });
      upsertMessage({ db, conversationId: id, m: { id: `m-${id}`, role: 'assistant', content: id } });
    }
    deleteConversation({ db, id: 'c' });
    expect(getConversation({ db, id: 'c' })).toBeNull();
    expect(listMessages({ db, conversationId: 'c' })).toEqual([]);
    expect(listMessages({ db, conversationId: 'keep' }).map(m => [m.id, m.content])).toEqual([['m-keep', 'keep']]);
    db.prepare('DELETE FROM projects WHERE id = ?').run('other');
    expect(getConversation({ db, id: 'keep' })).toBeNull();
    expect(listMessages({ db, conversationId: 'keep' })).toEqual([]);
  });
});
