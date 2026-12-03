import {sqlSessionContract} from './sql-contract.js';
import {sqliteFixture} from './fixtures.js';
import {createAgentSessionStoreForKernel} from '../sql/kernel.js';
import { expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import { createSqliteAgentSessionStore } from '../sql/sqlite.js';

sqlSessionContract(sqliteFixture,(input)=>createAgentSessionStoreForKernel(input));

it('the SQLite-specific factory borrows the migrated kernel and persists, replaces and clears its mapping', async () => {
  const f = await sqliteFixture();
  const run = vi.spyOn(f.kernel, 'run');
  const execute = vi.spyOn(f.kernel, 'execute');
  const close = vi.spyOn(f.kernel, 'close');
  try {
    const store = createSqliteAgentSessionStore({ kernel: f.kernel, clock: { nowMs: () => 987654 } });
    expect(run).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    const scope = { conversationId: 'a:b', agentId: 'c' };
    expect(await store.getSessionId(scope)).toBeNull();
    await store.setSessionId({ ...scope, sessionId: 'first' });
    expect(await f.store.getSessionId(scope)).toBe('first');
    await store.setSessionId({ ...scope, sessionId: 'replacement' });
    expect(await store.getSessionId(scope)).toBe('replacement');
    expect(await f.kernel.query(sql`SELECT * FROM assistant_agent_sessions`)).toEqual([{
      conversation_id: 'a:b', agent_id: 'c', session_id: 'replacement', updated_at: 987654,
    }]);
    await store.clearSessionId(scope);
    expect(await f.store.getSessionId(scope)).toBeNull();
    expect(close).not.toHaveBeenCalled();
  } finally {
    run.mockRestore(); execute.mockRestore(); close.mockRestore();
    await f.close();
  }
});

it.each([
  { dialect: 'postgres', transport: 'better-sqlite3' },
  { dialect: 'sqlite', transport: 'pglite' },
] as const)('the SQLite-specific factory rejects $dialect/$transport before querying', async identity => {
  const f = await sqliteFixture();
  const run = vi.spyOn(f.kernel, 'run');
  const close = vi.spyOn(f.kernel, 'close');
  try {
    expect(() => createSqliteAgentSessionStore({
      kernel: { ...f.kernel, ...identity }, clock: { nowMs: () => 0 },
    })).toThrowError(expect.objectContaining({
      name: 'AgentSessionStoreError', code: 'invalid-input', message: 'invalid agent session kernel',
    }));
    expect(run).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  } finally {
    run.mockRestore(); close.mockRestore();
    await f.close();
  }
});
