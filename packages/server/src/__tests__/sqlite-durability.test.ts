import Database from 'better-sqlite3';
import type { SqliteDb } from '@jini-ai/core/contracts/storage';
import { expect, it } from 'vitest';
import { createSqliteDurabilitySetting } from '../sqlite-durability.js';

it('applies full by default, and a stored level to every connection on the next open', async () => {
  const store = new Database(':memory:') as unknown as SqliteDb;
  const levels: string[] = [];
  const connections = [{ pragma: (source: string) => levels.push(source) }, { pragma: (source: string) => levels.push(source) }];
  const settings = createSqliteDurabilitySetting({ sqlite: store, connections });
  expect(settings.get()).toEqual({ synchronous: 'full' });
  await settings.set({ synchronous: 'normal' });
  expect(createSqliteDurabilitySetting({ sqlite: store, connections }).get()).toEqual({ synchronous: 'normal' });
  expect(levels).toEqual([
    'synchronous = FULL', 'synchronous = FULL', 'synchronous = NORMAL', 'synchronous = NORMAL',
    'synchronous = NORMAL', 'synchronous = NORMAL',
  ]);
  store.close();
});
