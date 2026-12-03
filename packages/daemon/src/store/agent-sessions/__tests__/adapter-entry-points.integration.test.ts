import { expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import { createPgliteAgentSessionStore } from '../sql/pglite.js';
import { createPostgresAgentSessionStore } from '../sql/postgres.js';
import { AgentSessionStoreError } from '../errors.js';
import { pgliteFixture } from './fixtures.js';

it.each([
  [createPgliteAgentSessionStore, 'pglite'],
  [createPgliteAgentSessionStore, 'pglite-socket'],
  [createPostgresAgentSessionStore, 'node-postgres'],
] as const)('%s borrows a %s kernel and persists, overwrites and clears session mappings', async (create, transport) => {
  const fixture = await pgliteFixture();
  try {
    // These adapters borrow a kernel, not a driver. Exercise their transport declarations
    // against real PostgreSQL SQL in PGlite without opening a socket or external database.
    const kernel = { ...fixture.kernel, transport };
    const run = vi.spyOn(kernel, 'run');
    const execute = vi.spyOn(kernel, 'execute');
    const close = vi.spyOn(kernel, 'close');
    const clock = { nowMs: vi.fn(() => 123_456) };
    const store = create({ kernel, clock });
    expect(run).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    const pair = { conversationId: 'a:b', agentId: 'fixture' };
    expect(await store.getSessionId(pair)).toBeNull();
    await store.setSessionId({ ...pair, sessionId: 'first' });
    expect(await fixture.store.getSessionId(pair)).toBe('first');
    clock.nowMs.mockReturnValue(123_457);
    await store.setSessionId({ ...pair, sessionId: 'successor' });
    expect(await store.getSessionId(pair)).toBe('successor');
    const rows = await fixture.kernel.query<{ session_id: string; updated_at: string | number }>(sql`SELECT session_id, updated_at FROM assistant_agent_sessions WHERE conversation_id = ${'a:b'} AND agent_id = ${'fixture'}`);
    expect(rows.map(row => ({ sessionId: row.session_id, updatedAt: Number(row.updated_at) }))).toEqual([{ sessionId: 'successor', updatedAt: 123_457 }]);
    expect(clock.nowMs).toHaveBeenCalledTimes(2);
    await store.clearSessionId(pair);
    await store.clearSessionId(pair);
    expect(await fixture.store.getSessionId(pair)).toBeNull();
    expect(close).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    await fixture.close();
  }
});

it('both entry points reject incompatible dialects and transports before touching a borrowed kernel', async () => {
  const fixture = await pgliteFixture();
  try {
    const run = vi.spyOn(fixture.kernel, 'run');
    const execute = vi.spyOn(fixture.kernel, 'execute');
    const close = vi.spyOn(fixture.kernel, 'close');
    for (const [create, dialect, transport] of [
      [createPgliteAgentSessionStore, 'sqlite', 'pglite'],
      [createPgliteAgentSessionStore, 'postgres', 'node-postgres'],
      [createPostgresAgentSessionStore, 'sqlite', 'node-postgres'],
      [createPostgresAgentSessionStore, 'postgres', 'pglite'],
      [createPostgresAgentSessionStore, 'postgres', 'pglite-socket'],
    ] as const) {
      const construct = () => create({ kernel: { ...fixture.kernel, dialect, transport }, clock: { nowMs: () => 7 } });
      expect(construct).toThrowError(AgentSessionStoreError);
      expect(construct).toThrowError(expect.objectContaining({ code: 'invalid-input', message: 'invalid agent session kernel' }));
    }
    expect(run).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    await fixture.close();
  }
});
