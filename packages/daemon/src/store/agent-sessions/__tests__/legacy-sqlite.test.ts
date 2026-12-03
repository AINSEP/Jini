import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearAgentSession, getAgentSession, getAgentSessionRecord,
  latestCompletedAssistantMessageId, LEGACY_AGENT_SESSIONS_DDL,
  updateAgentSessionStableHash, upsertAgentSession,
} from '../sql/sqlite.js';

const databases: Database.Database[] = [];

function legacyFixture(_input: Record<string, never>) {
  const db = new Database(':memory:');
  databases.push(db);
  db.pragma('foreign_keys=ON');
  db.exec(`CREATE TABLE conversations (id TEXT PRIMARY KEY);
    INSERT INTO conversations VALUES ('chat-1'), ('chat-2');
    CREATE TABLE messages (
      id TEXT PRIMARY KEY, conversation_id TEXT, role TEXT,
      run_status TEXT, position INTEGER NOT NULL
    );`);
  db.exec(LEGACY_AGENT_SESSIONS_DDL);
  return db;
}

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  vi.restoreAllMocks();
});

describe('rich legacy agent sessions', () => {
  it('bootstraps idempotently and enforces required columns, pair uniqueness and conversation ownership', () => {
    const db = legacyFixture({});
    db.exec(LEGACY_AGENT_SESSIONS_DDL);
    const insert = db.prepare(`INSERT INTO agent_sessions
      (conversation_id, agent_id, session_id, updated_at) VALUES (?, ?, ?, ?)`);
    insert.run('chat-1', 'agent-1', 'session-1', 101);
    expect(() => insert.run('chat-1', 'agent-1', 'duplicate', 102))
      .toThrow('UNIQUE constraint failed: agent_sessions.conversation_id, agent_sessions.agent_id');
    expect(() => insert.run('chat-1', 'agent-2', null, 103))
      .toThrow('NOT NULL constraint failed: agent_sessions.session_id');
    expect(() => insert.run('chat-1', 'agent-2', 'missing-time', null))
      .toThrow('NOT NULL constraint failed: agent_sessions.updated_at');
    expect(() => insert.run(null, 'agent-2', 'missing-conversation', 103))
      .toThrow('NOT NULL constraint failed: agent_sessions.conversation_id');
    expect(() => insert.run('chat-1', null, 'missing-agent', 103))
      .toThrow('NOT NULL constraint failed: agent_sessions.agent_id');
    expect(() => insert.run('unknown', 'agent-2', 'orphan', 104))
      .toThrow('FOREIGN KEY constraint failed');
    insert.run('chat-1', 'agent-2', 'same-conversation', 105);
    insert.run('chat-2', 'agent-1', 'same-agent', 106);
    db.prepare('DELETE FROM conversations WHERE id = ?').run('chat-1');
    expect(db.prepare('SELECT * FROM agent_sessions').all()).toEqual([{
      conversation_id: 'chat-2', agent_id: 'agent-1', session_id: 'same-agent',
      stable_prompt_hash: null, model: null, cwd: null, last_message_id: null, updated_at: 106,
    }]);
  });

  it('returns null for missing pairs and rejects a non-text session identity', () => {
    const db = legacyFixture({});
    const scope = { db, conversationId: 'chat-1', agentId: 'agent-1' };
    expect(getAgentSession(scope)).toBeNull();
    expect(getAgentSessionRecord(scope)).toBeNull();
    // SQLite's TEXT affinity still permits blobs in a non-STRICT legacy table.
    db.prepare(`INSERT INTO agent_sessions
      (conversation_id, agent_id, session_id, updated_at) VALUES (?, ?, ?, ?)`)
      .run('chat-1', 'agent-1', Buffer.from('not-text'), 101);
    expect(getAgentSession(scope)).toBeNull();
    expect(getAgentSessionRecord(scope)).toBeNull();
  });

  it('upserts the complete resume identity and timestamp without changing neighboring pairs', () => {
    const db = legacyFixture({});
    const input = { conversationId: 'chat-1', agentId: 'agent-1', sessionId: 'before',
      stablePromptHash: 'hash-before', model: 'model-before', cwd: '/before', lastMessageId: 'turn-before' };
    upsertAgentSession({ db, input }, { nowMs: () => 101 });
    upsertAgentSession({ db, input: { ...input, agentId: 'agent-2', sessionId: 'other-agent' } }, { nowMs: () => 102 });
    upsertAgentSession({ db, input: { ...input, conversationId: 'chat-2', sessionId: 'other-chat' } }, { nowMs: () => 103 });
    const nowMs = vi.fn(() => 909);
    upsertAgentSession({ db, input: { ...input, sessionId: 'after', stablePromptHash: 'hash-after',
      model: 'model-after', cwd: '/after', lastMessageId: 'turn-after' } }, { nowMs });
    const scope = { db, conversationId: 'chat-1', agentId: 'agent-1' };
    expect(getAgentSession(scope)).toBe('after');
    expect(getAgentSessionRecord(scope)).toEqual({ sessionId: 'after', stablePromptHash: 'hash-after',
      model: 'model-after', cwd: '/after', lastMessageId: 'turn-after' });
    expect(db.prepare('SELECT updated_at FROM agent_sessions WHERE conversation_id = ? AND agent_id = ?')
      .get('chat-1', 'agent-1')).toEqual({ updated_at: 909 });
    expect(nowMs).toHaveBeenCalledTimes(1);
    expect(getAgentSession({ ...scope, agentId: 'agent-2' })).toBe('other-agent');
    expect(getAgentSession({ ...scope, conversationId: 'chat-2' })).toBe('other-chat');
  });

  it.each([
    { label: 'omitted', fields: {}, expected: null },
    { label: 'explicit null', fields: { stablePromptHash: null, model: null, cwd: null, lastMessageId: null }, expected: null },
    { label: 'empty strings', fields: { stablePromptHash: '', model: '', cwd: '', lastMessageId: '' }, expected: '' },
  ])('replaces old nullable metadata with $label', ({ fields, expected }) => {
    const db = legacyFixture({});
    const scope = { conversationId: 'chat-1', agentId: 'agent-1' };
    upsertAgentSession({ db, input: { ...scope, sessionId: 'old', stablePromptHash: 'hash',
      model: 'model', cwd: '/work', lastMessageId: 'turn' } }, { nowMs: () => 101 });
    upsertAgentSession({ db, input: { ...scope, sessionId: 'new', ...fields } }, { nowMs: () => 202 });
    expect(getAgentSessionRecord({ db, ...scope })).toEqual({ sessionId: 'new', stablePromptHash: expected,
      model: expected, cwd: expected, lastMessageId: expected });
    expect(db.prepare('SELECT stable_prompt_hash, model, cwd, last_message_id, updated_at FROM agent_sessions').get())
      .toEqual({ stable_prompt_hash: expected, model: expected, cwd: expected, last_message_id: expected, updated_at: 202 });
  });

  it.each(['stable_prompt_hash', 'model', 'cwd', 'last_message_id'] as const)
    ('normalizes only malformed %s metadata while preserving valid identity fields', column => {
      const db = legacyFixture({});
      upsertAgentSession({ db, input: { conversationId: 'chat-1', agentId: 'agent-1', sessionId: 'session',
        stablePromptHash: 'hash', model: 'model', cwd: '/work', lastMessageId: 'turn' } }, { nowMs: () => 101 });
      // The column is from the closed test table above; the value remains bound.
      db.prepare(`UPDATE agent_sessions SET ${column} = ?`).run(Buffer.from('malformed'));
      const key = { stable_prompt_hash: 'stablePromptHash', model: 'model', cwd: 'cwd', last_message_id: 'lastMessageId' }[column];
      expect(getAgentSessionRecord({ db, conversationId: 'chat-1', agentId: 'agent-1' }))
        .toEqual({ sessionId: 'session', stablePromptHash: 'hash', model: 'model', cwd: '/work', lastMessageId: 'turn', [key]: null });
    });

  it('updates only the selected stable hash and timestamp, preserving all other resume fields', () => {
    const db = legacyFixture({});
    const input = { conversationId: 'chat-1', agentId: 'agent-1', sessionId: 'session',
      stablePromptHash: 'old-hash', model: 'model', cwd: '/work', lastMessageId: 'turn' };
    for (const fields of [{}, { agentId: 'agent-2' }, { conversationId: 'chat-2' }]) {
      upsertAgentSession({ db, input: { ...input, ...fields } }, { nowMs: () => 101 });
    }
    const nowMs = vi.fn(() => 303);
    updateAgentSessionStableHash({ db, conversationId: 'chat-1', agentId: 'agent-1', stablePromptHash: 'new-hash' }, { nowMs });
    expect(getAgentSessionRecord({ db, conversationId: 'chat-1', agentId: 'agent-1' }))
      .toEqual({ sessionId: 'session', stablePromptHash: 'new-hash', model: 'model', cwd: '/work', lastMessageId: 'turn' });
    expect(db.prepare('SELECT conversation_id, agent_id, stable_prompt_hash, updated_at FROM agent_sessions ORDER BY conversation_id, agent_id').all())
      .toEqual([
        { conversation_id: 'chat-1', agent_id: 'agent-1', stable_prompt_hash: 'new-hash', updated_at: 303 },
        { conversation_id: 'chat-1', agent_id: 'agent-2', stable_prompt_hash: 'old-hash', updated_at: 101 },
        { conversation_id: 'chat-2', agent_id: 'agent-1', stable_prompt_hash: 'old-hash', updated_at: 101 },
      ]);
    expect(nowMs).toHaveBeenCalledTimes(1);
  });

  it('uses the default clock for legacy writes when no clock override is supplied', () => {
    const db = legacyFixture({});
    const now = vi.spyOn(Date, 'now').mockReturnValue(123456);
    const scope = { conversationId: 'chat-1', agentId: 'agent-1' };
    upsertAgentSession({ db, input: { ...scope, sessionId: 'session' } });
    expect(db.prepare('SELECT updated_at FROM agent_sessions').get()).toEqual({ updated_at: 123456 });
    now.mockReturnValue(234567);
    updateAgentSessionStableHash({ db, ...scope, stablePromptHash: 'current' });
    expect(db.prepare('SELECT stable_prompt_hash, updated_at FROM agent_sessions').get())
      .toEqual({ stable_prompt_hash: 'current', updated_at: 234567 });
  });

  it('clears only the requested populated pair and remains idempotent', () => {
    const db = legacyFixture({});
    const scope = { db, conversationId: 'chat-1', agentId: 'agent-1' };
    for (const input of [
      { conversationId: 'chat-1', agentId: 'agent-1', sessionId: 'remove' },
      { conversationId: 'chat-1', agentId: 'agent-2', sessionId: 'keep-agent' },
      { conversationId: 'chat-2', agentId: 'agent-1', sessionId: 'keep-chat' },
    ]) upsertAgentSession({ db, input }, { nowMs: () => 101 });
    expect(getAgentSession(scope)).toBe('remove');
    clearAgentSession(scope);
    clearAgentSession(scope);
    expect(getAgentSession(scope)).toBeNull();
    expect(getAgentSessionRecord(scope)).toBeNull();
    expect(db.prepare('SELECT conversation_id, agent_id, session_id FROM agent_sessions ORDER BY conversation_id, agent_id').all())
      .toEqual([
        { conversation_id: 'chat-1', agent_id: 'agent-2', session_id: 'keep-agent' },
        { conversation_id: 'chat-2', agent_id: 'agent-1', session_id: 'keep-chat' },
      ]);
  });
});

describe('completed assistant cursor', () => {
  it('chooses the greatest position in scope, ignoring other roles, unfinished turns and the excluded placeholder', () => {
    const db = legacyFixture({});
    const insert = db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?)');
    for (const row of [
      ['older', 'chat-1', 'assistant', 'succeeded', 10],
      ['latest', 'chat-1', 'assistant', 'succeeded', 20],
      ['failed', 'chat-1', 'assistant', 'failed', 30],
      ['cancelled', 'chat-1', 'assistant', 'cancelled', 40],
      ['in-flight', 'chat-1', 'assistant', null, 50],
      ['user', 'chat-1', 'user', 'succeeded', 60],
      ['foreign', 'chat-2', 'assistant', 'succeeded', 70],
      ['excluded', 'chat-1', 'assistant', 'succeeded', 80],
    ]) insert.run(...row);
    expect(latestCompletedAssistantMessageId({ db, conversationId: 'chat-1', excludeMessageId: 'excluded' })).toBe('latest');
  });

  it('admits only the named resumable failed turn and still detects a later succeeded turn', () => {
    const db = legacyFixture({});
    db.exec(`INSERT INTO messages VALUES
      ('succeeded', 'chat-1', 'assistant', 'succeeded', 10),
      ('resumable', 'chat-1', 'assistant', 'failed', 20),
      ('different-failure', 'chat-1', 'assistant', 'failed', 30),
      ('cancelled', 'chat-1', 'assistant', 'cancelled', 40);`);
    const scope = { db, conversationId: 'chat-1', excludeMessageId: 'in-flight' };
    expect(latestCompletedAssistantMessageId(scope, { resumableMessageId: null })).toBe('succeeded');
    expect(latestCompletedAssistantMessageId(scope, { resumableMessageId: 'resumable' })).toBe('resumable');
    expect(latestCompletedAssistantMessageId({ ...scope, excludeMessageId: 'resumable' }, { resumableMessageId: 'resumable' })).toBe('succeeded');
    db.exec("INSERT INTO messages VALUES ('advanced', 'chat-1', 'assistant', 'succeeded', 25)");
    expect(latestCompletedAssistantMessageId(scope, { resumableMessageId: 'resumable' })).toBe('advanced');
  });

  it('returns null when there is no eligible turn or the selected legacy id is not text', () => {
    const db = legacyFixture({});
    const scope = { db, conversationId: 'chat-1', excludeMessageId: 'placeholder' };
    expect(latestCompletedAssistantMessageId(scope)).toBeNull();
    db.exec("INSERT INTO messages VALUES ('failed', 'chat-1', 'assistant', 'failed', 20)");
    expect(latestCompletedAssistantMessageId(scope)).toBeNull();
    db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?)')
      .run(Buffer.from('not-text'), 'chat-1', 'assistant', 'succeeded', 30);
    expect(latestCompletedAssistantMessageId(scope)).toBeNull();
  });
});
