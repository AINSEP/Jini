import { expect, it, vi } from 'vitest';

const loaded = vi.hoisted(() => vi.fn());
vi.mock('@jini-ai/db/kernel/sqlite', async importOriginal => {
  loaded();
  return importOriginal();
});
import { createSqliteChatMaintenance, createSqliteChatStore } from '../sqlite/index.js';

it('does not load the database module for an injected SQLite kernel', () => {
  const kernel = { dialect: 'sqlite', transport: 'better-sqlite3' } as const;
  const scope = { scopeId: 'workspace', ownerKind: 'user', ownerId: 'reader' } as const;
  const store = createSqliteChatStore({ kernel: kernel as never, scope, clock: { nowMs: () => 0 } });
  expect(store.list).toBeTypeOf('function');
  expect(createSqliteChatMaintenance({ kernel: kernel as never }).sweepExpired).toBeTypeOf('function');
  expect(loaded).not.toHaveBeenCalled();
});
