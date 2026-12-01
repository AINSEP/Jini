/** Retained project, agent-session and core contracts over an explicitly seeded test database. */
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { LEGACY_PROJECTS_DDL, listProjects,listLatestProjectRunStatuses,listLatestConversationRunStatuses,listFirstConversationRunStatuses,listLatestRunStatuses,listProjectsAwaitingInput,listConversationsAwaitingInput,getProject,insertProject,updateProject,deleteProject } from '../../store/projects/sqlite.js';
import { LEGACY_AGENT_SESSIONS_DDL, getAgentSession,upsertAgentSession,getAgentSessionRecord,latestCompletedAssistantMessageId,updateAgentSessionStableHash,clearAgentSession } from '@jini-ai/daemon/store/agent-sessions/sqlite';
import { parseJsonOrUndef, row, rows } from '@jini-ai/core/contracts/storage';
import type { SqliteDb } from '@jini-ai/core/contracts/storage';
import { LEGACY_CHAT_TEST_DDL, seedConversation, seedHistoryMessage } from './legacy-chat-fixture.js';

const handles: SqliteDb[] = [];

/** The live project/session readers still query historical tables; fixtures own their schema. */
function freshDb(_required: Record<string, never> = {}): SqliteDb {
  const db = new Database(':memory:');
  handles.push(db);
  db.pragma('foreign_keys = ON');
  db.exec(LEGACY_PROJECTS_DDL + LEGACY_CHAT_TEST_DDL + LEGACY_AGENT_SESSIONS_DDL);
  db.prepare('INSERT INTO projects (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run('p1', 'P', 1, 1);
  return db;
}

afterEach(() => { for (const db of handles.splice(0)) db.close(); });

/**
 * Wraps a real SqliteDb so that `.prepare(sql)` calls matching `matches(sql)` return a stub
 * statement instead of the real prepared statement, while every other statement passes through
 * to the real database untouched. Used to force otherwise-unreachable defensive branches (e.g. "the
 * row vanished between write and read") that cannot be produced through normal SQLite query
 * results — the same fake-driver technique `db-inspect.test.ts` already established in this
 * package for its own otherwise-unreachable error paths.
 * @param realDb - The live database handle to wrap.
 * @param matches - Predicate over the raw SQL text identifying which statement to stub.
 * @param stub - Partial stand-in results; omitted methods default to empty/no-op.
 */
function withStubbedStatement(
  realDb: SqliteDb,
  matches: (sql: string) => boolean,
  stub: { get?: () => unknown; all?: () => unknown[] },
): SqliteDb {
  return new Proxy(realDb, {
    get(target, prop, receiver) {
      if (prop === 'prepare') {
        return (sql: string) => {
          if (matches(sql)) {
            return {
              get: stub.get ?? (() => undefined),
              all: stub.all ?? (() => []),
              run: () => ({ changes: 0, lastInsertRowid: 0 }),
            };
          }
          return target.prepare(sql);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as SqliteDb;
}
describe('projects CRUD', () => {
  it('inserts a project with all fields populated and reads it back', () => {
    const db = freshDb();
    const created = insertProject({ db, project: {
      id: 'p2',
      name: 'Widgets',
      pendingPrompt: 'draft something',
      metadata: { theme: 'dark' },
      customInstructions: 'be terse',
      createdAt: 1,
      updatedAt: 2,
    } });
    expect(created).toMatchObject({
      id: 'p2',
      name: 'Widgets',
      pendingPrompt: 'draft something',
      metadata: { theme: 'dark' },
      customInstructions: 'be terse',
      createdAt: 1,
      updatedAt: 2,
    });
    expect(getProject({ db, id: 'p2' })).toMatchObject({ id: 'p2', name: 'Widgets' });
    expect(getProject({ db, id: 'missing' })).toBeNull();
  });

  it('inserts a project with optional fields omitted, defaulting them to undefined', () => {
    const db = freshDb();
    const created = insertProject({ db, project: { id: 'p2', name: 'Bare', createdAt: 1, updatedAt: 1 } });
    expect(created).toMatchObject({
      id: 'p2',
      name: 'Bare',
      pendingPrompt: undefined,
      metadata: undefined,
      customInstructions: undefined,
    });
  });

  it('lists projects newest-updated first', () => {
    const db = freshDb(); // seeds 'p1' with updatedAt: 1
    insertProject({ db, project: { id: 'pa', name: 'A', createdAt: 1, updatedAt: 2 } });
    insertProject({ db, project: { id: 'pb', name: 'B', createdAt: 1, updatedAt: 5 } });
    expect(listProjects({ db }).map((p) => p.id)).toEqual(['pb', 'pa', 'p1']);
  });

  it('recovers from malformed metadata_json by treating it as absent', () => {
    const db = freshDb();
    insertProject({ db, project: { id: 'p2', name: 'X', createdAt: 1, updatedAt: 1 } });
    db.prepare(`UPDATE projects SET metadata_json = ? WHERE id = ?`).run('not-json', 'p2');
    expect(getProject({ db, id: 'p2' })!.metadata).toBeUndefined();
  });

  it('updates name/pendingPrompt/metadata/customInstructions, defaults updatedAt, and returns null for a missing id', () => {
    const db = freshDb();
    insertProject({ db, project: { id: 'p2', name: 'Old', createdAt: 1, updatedAt: 1 } });

    const updated = updateProject({ db, id: 'p2', patch: { name: 'New', pendingPrompt: 'go', metadata: { a: 1 }, customInstructions: 'terse', updatedAt: 99 } });
    expect(updated).toMatchObject({ name: 'New', pendingPrompt: 'go', metadata: { a: 1 }, customInstructions: 'terse', updatedAt: 99 });

    const before = Date.now();
    const again = updateProject({ db, id: 'p2', patch: { name: 'Newer' } });
    expect(again).toMatchObject({ name: 'Newer', pendingPrompt: 'go' });
    expect(again!.updatedAt).toBeGreaterThanOrEqual(before);

    expect(updateProject({ db, id: 'missing', patch: { name: 'X' } })).toBeNull();
  });

  it('updates a bare project (no pendingPrompt/metadata/customInstructions) with a patch that also omits them, persisting null for all three', () => {
    const db = freshDb();
    insertProject({ db, project: { id: 'p2', name: 'Bare', createdAt: 1, updatedAt: 1 } });
    const updated = updateProject({ db, id: 'p2', patch: { name: 'Still Bare' } });
    expect(updated).toMatchObject({
      name: 'Still Bare',
      pendingPrompt: undefined,
      metadata: undefined,
      customInstructions: undefined,
    });
  });

  it('deletes a project', () => {
    const db = freshDb();
    insertProject({ db, project: { id: 'p2', name: 'X', createdAt: 1, updatedAt: 1 } });
    deleteProject({ db, id: 'p2' });
    expect(getProject({ db, id: 'p2' })).toBeNull();
  });

  describe('run-status aggregation (latest/first, per-project/per-conversation/per-run)', () => {
    function seedRunMessage(db: SqliteDb, cid: string, m: { id: string; runId?: string; runStatus?: string; position: number; endedAt?: number; startedAt?: number; createdAt?: number }): void {
      db.prepare(
        `INSERT INTO messages (id, conversation_id, role, content, position, created_at, run_id, run_status, started_at, ended_at)
         VALUES (@id, @cid, 'assistant', '', @position, @createdAt, @runId, @runStatus, @startedAt, @endedAt)`,
      ).run({
        id: m.id,
        cid,
        position: m.position,
        createdAt: m.createdAt ?? m.position,
        runId: m.runId ?? null,
        runStatus: m.runStatus ?? null,
        startedAt: m.startedAt ?? null,
        endedAt: m.endedAt ?? null,
      });
    }

    it('collapses repeated runs per project/conversation/run to only the latest, ordered by recency', () => {
      const db = freshDb();
      seedConversation({ db, c: { id: 'c1', projectId: 'p1', createdAt: 1, updatedAt: 1 } });
      seedRunMessage(db, 'c1', { id: 'm0', runId: 'run-a', runStatus: 'starting', position: 0, endedAt: 100 });
      seedRunMessage(db, 'c1', { id: 'm1', runId: 'run-a', runStatus: 'succeeded', position: 1, endedAt: 200 });

      const byProject = listLatestProjectRunStatuses({ db });
      expect(byProject.get('p1')).toMatchObject({ value: 'succeeded', runId: 'run-a' });

      const byConversation = listLatestConversationRunStatuses({ db });
      expect(byConversation.get('c1')).toMatchObject({ value: 'succeeded' });

      const byRun = listLatestRunStatuses({ db });
      expect(byRun.get('run-a')).toMatchObject({ value: 'succeeded' });

      const firstByConversation = listFirstConversationRunStatuses({ db });
      expect(firstByConversation.get('c1')).toMatchObject({ value: 'running' }); // 'starting' normalizes to 'running'
    });

    it('reports runId: undefined for a run-status row with no run_id (the project/conversation queries have no run_id filter)', () => {
      const db = freshDb();
      seedConversation({ db, c: { id: 'c1', projectId: 'p1', createdAt: 1, updatedAt: 1 } });
      seedRunMessage(db, 'c1', { id: 'm0', runStatus: 'succeeded', position: 0, endedAt: 100 }); // no runId
      expect(listLatestProjectRunStatuses({ db }).get('p1')).toMatchObject({ value: 'succeeded', runId: undefined });
      expect(listLatestConversationRunStatuses({ db }).get('c1')).toMatchObject({ value: 'succeeded', runId: undefined });
    });

    it('normalizes a defensively-null runId to undefined in the per-run/first-turn queries (unreachable via real rows since both queries require run_id IS NOT NULL; exercised via a stubbed row)', () => {
      const db = freshDb();
      seedConversation({ db, c: { id: 'c1', projectId: 'p1', createdAt: 1, updatedAt: 1 } });

      const proxiedFirst = withStubbedStatement(
        db,
        (sql) => sql.includes('run_id IS NOT NULL') && sql.includes('conversationId'),
        { all: () => [{ conversationId: 'c1', runId: null, status: 'succeeded', updatedAt: 100, position: 0 }] },
      );
      expect(listFirstConversationRunStatuses({ db: proxiedFirst }).get('c1')).toMatchObject({ value: 'succeeded', runId: undefined });

      const proxiedLatestRun = withStubbedStatement(
        db,
        (sql) => sql.includes('run_id IS NOT NULL') && !sql.includes('conversationId'),
        { all: () => [{ runId: null, status: 'succeeded', updatedAt: 100, position: 0 }] },
      );
      const [onlyEntry] = [...listLatestRunStatuses({ db: proxiedLatestRun }).values()];
      expect(onlyEntry).toMatchObject({ value: 'succeeded', runId: undefined });
    });

    it('normalizes cancelled -> canceled and unknown statuses -> not_started', () => {
      const db = freshDb();
      seedConversation({ db, c: { id: 'c1', projectId: 'p1', createdAt: 1, updatedAt: 1 } });
      seedRunMessage(db, 'c1', { id: 'm0', runId: 'run-a', runStatus: 'cancelled', position: 0, endedAt: 100 });
      expect(listLatestRunStatuses({ db }).get('run-a')).toMatchObject({ value: 'canceled' });
    });

    it.each(['queued', 'running', 'succeeded', 'failed', 'canceled'])('passes the known status %s through unchanged', (status) => {
      const db = freshDb();
      seedConversation({ db, c: { id: 'c1', projectId: 'p1', createdAt: 1, updatedAt: 1 } });
      seedRunMessage(db, 'c1', { id: 'm0', runId: 'run-a', runStatus: status, position: 0, endedAt: 100 });
      expect(listLatestRunStatuses({ db }).get('run-a')).toMatchObject({ value: status });
    });

    it('defaults an unrecognized status to not_started', () => {
      const db = freshDb();
      seedConversation({ db, c: { id: 'c1', projectId: 'p1', createdAt: 1, updatedAt: 1 } });
      seedRunMessage(db, 'c1', { id: 'm0', runId: 'run-a', runStatus: 'some-future-status', position: 0, endedAt: 100 });
      expect(listLatestRunStatuses({ db }).get('run-a')).toMatchObject({ value: 'not_started' });
    });

    it('returns empty maps when no message carries a run_status', () => {
      const db = freshDb();
      seedConversation({ db, c: { id: 'c1', projectId: 'p1', createdAt: 1, updatedAt: 1 } });
      seedRunMessage(db, 'c1', { id: 'm0', position: 0 });
      expect(listLatestProjectRunStatuses({ db }).size).toBe(0);
      expect(listLatestConversationRunStatuses({ db }).size).toBe(0);
      expect(listFirstConversationRunStatuses({ db }).size).toBe(0);
      expect(listLatestRunStatuses({ db }).size).toBe(0);
    });
  });

  describe('awaiting-input detection', () => {
    it('flags a project/conversation whose latest assistant turn asked a question-form and has no user reply yet', () => {
      const db = freshDb();
      seedConversation({ db, c: { id: 'c1', projectId: 'p1', createdAt: 1, updatedAt: 1 } });
      seedHistoryMessage({ db, conversationId: 'c1', m: { id: 'm1', role: 'assistant', content: 'Please fill out <question-form>...</question-form>', createdAt: 10 } });

      expect(listProjectsAwaitingInput({ db })).toEqual(new Set(['p1']));
      expect(listConversationsAwaitingInput({ db })).toEqual(new Set(['c1']));
    });

    it('recognizes the <ask-question> alias tag', () => {
      const db = freshDb();
      seedConversation({ db, c: { id: 'c1', projectId: 'p1', createdAt: 1, updatedAt: 1 } });
      seedHistoryMessage({ db, conversationId: 'c1', m: { id: 'm1', role: 'assistant', content: '<ask-question>Which one?</ask-question>', createdAt: 10 } });
      expect(listConversationsAwaitingInput({ db })).toEqual(new Set(['c1']));
    });

    it('clears once the user replies after the question', () => {
      const db = freshDb();
      seedConversation({ db, c: { id: 'c1', projectId: 'p1', createdAt: 1, updatedAt: 1 } });
      seedHistoryMessage({ db, conversationId: 'c1', m: { id: 'm1', role: 'assistant', content: '<question-form/>', createdAt: 10 } });
      seedHistoryMessage({ db, conversationId: 'c1', m: { id: 'm2', role: 'user', content: 'here is my answer', createdAt: 20 } });
      expect(listProjectsAwaitingInput({ db })).toEqual(new Set());
      expect(listConversationsAwaitingInput({ db })).toEqual(new Set());
    });

    it('does not flag ordinary assistant messages with no question artifact', () => {
      const db = freshDb();
      seedConversation({ db, c: { id: 'c1', projectId: 'p1', createdAt: 1, updatedAt: 1 } });
      seedHistoryMessage({ db, conversationId: 'c1', m: { id: 'm1', role: 'assistant', content: 'just chatting', createdAt: 10 } });
      expect(listProjectsAwaitingInput({ db })).toEqual(new Set());
      expect(listConversationsAwaitingInput({ db })).toEqual(new Set());
    });
  });
});

describe('agent-sessions CRUD', () => {
  it('returns null/not-found shapes when no session exists yet', () => {
    const db = freshDb();
    expect(getAgentSession({ db, conversationId: 'c1', agentId: 'a1' })).toBeNull();
    expect(getAgentSessionRecord({ db, conversationId: 'c1', agentId: 'a1' })).toBeNull();
  });

  it('creates a session with all optional fields populated and reads it back both ways', () => {
    const db = freshDb();
    seedConversation({ db, c: { id: 'c1', projectId: 'p1', createdAt: 1, updatedAt: 1 } });
    upsertAgentSession({ db, input: {
      conversationId: 'c1',
      agentId: 'a1',
      sessionId: 's1',
      stablePromptHash: 'hash1',
      model: 'gpt',
      cwd: '/work',
      lastMessageId: 'm1',
    } });
    expect(getAgentSession({ db, conversationId: 'c1', agentId: 'a1' })).toBe('s1');
    expect(getAgentSessionRecord({ db, conversationId: 'c1', agentId: 'a1' })).toEqual({
      sessionId: 's1',
      stablePromptHash: 'hash1',
      model: 'gpt',
      cwd: '/work',
      lastMessageId: 'm1',
    });
  });

  it('creates a session with optional fields omitted, defaulting them to null', () => {
    const db = freshDb();
    seedConversation({ db, c: { id: 'c1', projectId: 'p1', createdAt: 1, updatedAt: 1 } });
    upsertAgentSession({ db, input: { conversationId: 'c1', agentId: 'a1', sessionId: 's1' } });
    expect(getAgentSessionRecord({ db, conversationId: 'c1', agentId: 'a1' })).toEqual({
      sessionId: 's1',
      stablePromptHash: null,
      model: null,
      cwd: null,
      lastMessageId: null,
    });
  });

  it('upserts (replaces) the session for the same (conversation, agent) pair on conflict', () => {
    const db = freshDb();
    seedConversation({ db, c: { id: 'c1', projectId: 'p1', createdAt: 1, updatedAt: 1 } });
    upsertAgentSession({ db, input: { conversationId: 'c1', agentId: 'a1', sessionId: 's1', model: 'gpt' } });
    upsertAgentSession({ db, input: { conversationId: 'c1', agentId: 'a1', sessionId: 's2', model: 'claude' } });
    expect(getAgentSession({ db, conversationId: 'c1', agentId: 'a1' })).toBe('s2');
    expect(getAgentSessionRecord({ db, conversationId: 'c1', agentId: 'a1' })?.model).toBe('claude');
  });

  it('updates only the stable prompt hash, leaving other fields untouched', () => {
    const db = freshDb();
    seedConversation({ db, c: { id: 'c1', projectId: 'p1', createdAt: 1, updatedAt: 1 } });
    upsertAgentSession({ db, input: { conversationId: 'c1', agentId: 'a1', sessionId: 's1', model: 'gpt', cwd: '/work' } });
    updateAgentSessionStableHash({ db, conversationId: 'c1', agentId: 'a1', stablePromptHash: 'hash2' });
    expect(getAgentSessionRecord({ db, conversationId: 'c1', agentId: 'a1' })).toMatchObject({ sessionId: 's1', model: 'gpt', cwd: '/work', stablePromptHash: 'hash2' });
  });

  it('clears a session, forcing the next lookup to miss', () => {
    const db = freshDb();
    seedConversation({ db, c: { id: 'c1', projectId: 'p1', createdAt: 1, updatedAt: 1 } });
    upsertAgentSession({ db, input: { conversationId: 'c1', agentId: 'a1', sessionId: 's1' } });
    clearAgentSession({ db, conversationId: 'c1', agentId: 'a1' });
    expect(getAgentSession({ db, conversationId: 'c1', agentId: 'a1' })).toBeNull();
  });

  describe('latestCompletedAssistantMessageId (resume identity guard cursor)', () => {
    function seedAssistant(db: SqliteDb, cid: string, id: string, position: number, runStatus: string | null): void {
      db.prepare(
        `INSERT INTO messages (id, conversation_id, role, content, position, created_at, run_status)
         VALUES (?, ?, 'assistant', '', ?, ?, ?)`,
      ).run(id, cid, position, position, runStatus);
    }

    it('returns null when there is no prior completed assistant turn', () => {
      const db = freshDb();
      seedConversation({ db, c: { id: 'c1', projectId: 'p1', createdAt: 1, updatedAt: 1 } });
      expect(latestCompletedAssistantMessageId({ db, conversationId: 'c1', excludeMessageId: 'in-flight' })).toBeNull();
    });

    it('finds the latest succeeded turn, excluding the current in-flight placeholder', () => {
      const db = freshDb();
      seedConversation({ db, c: { id: 'c1', projectId: 'p1', createdAt: 1, updatedAt: 1 } });
      seedAssistant(db, 'c1', 'm1', 0, 'succeeded');
      seedAssistant(db, 'c1', 'm2', 1, null); // in-flight placeholder
      expect(latestCompletedAssistantMessageId({ db, conversationId: 'c1', excludeMessageId: 'm2' })).toBe('m1');
    });

    it('excludes a failed/canceled turn unless it matches resumableMessageId', () => {
      const db = freshDb();
      seedConversation({ db, c: { id: 'c1', projectId: 'p1', createdAt: 1, updatedAt: 1 } });
      seedAssistant(db, 'c1', 'm1', 0, 'succeeded');
      seedAssistant(db, 'c1', 'm2', 1, 'failed');

      // a different later failed turn stays excluded -> falls back to the last succeeded one
      expect(latestCompletedAssistantMessageId({ db, conversationId: 'c1', excludeMessageId: 'm3' }, { resumableMessageId: null })).toBe('m1');

      // the failed turn's own id, passed as resumableMessageId, is admitted through the filter
      expect(latestCompletedAssistantMessageId({ db, conversationId: 'c1', excludeMessageId: 'm3' }, { resumableMessageId: 'm2' })).toBe('m2');
    });
  });
});

describe('core helpers', () => {
  it('parseJsonOrUndef parses valid JSON and swallows everything else', () => {
    expect(parseJsonOrUndef({ s: '{"a":1}' })).toEqual({ a: 1 });
    expect(parseJsonOrUndef({ s: '[1,2]' })).toEqual([1, 2]);
    expect(parseJsonOrUndef({ s: 'not json' })).toBeUndefined();
    expect(parseJsonOrUndef({ s: '' })).toBeUndefined();
    expect(parseJsonOrUndef({ s: null })).toBeUndefined();
    expect(parseJsonOrUndef({ s: 42 })).toBeUndefined();
  });

  it('row narrows a get() result to DbRow | null', () => {
    expect(row({ value: { a: 1 } })).toEqual({ a: 1 });
    expect(row({ value: null })).toBeNull();
    expect(row({ value: 'x' })).toBeNull();
    expect(row({ value: 0 })).toBeNull();
  });

  it('rows maps an all() result, replacing non-objects with {}', () => {
    expect(rows({ value: [{ a: 1 }, null, 'x'] })).toEqual([{ a: 1 }, {}, {}]);
    expect(rows({ value: [] })).toEqual([]);
  });
});
