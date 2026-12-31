import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { createSqliteChartStore } from '../src/core/index.js';

it('preserves old chart data, links and revision checks across trash and undo', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('./fixtures/older-charts.sql', import.meta.url), 'utf8'));
  let i = 2;
  const store = createSqliteChartStore({ db, mintRevision: () => 'v' + ++i, validateFolder() {} }, {
    names: { table: 'chart list', scope: 'owner', id: 'ref', revision: 'version', data: 'payload', previous: 'undo' },
  });
  const key = { id: ' a ', scope: 'one' };
  const input = { ...key, now: '2026', expectedRevision: 'v1' };
  expect(await store.get({ ...key, scope: 'two' })).toBeNull();
  expect(await store.undo!(input)).toBeNull();
  expect((await store.list({ scope: 'one', limit: 1 })).nextCursor).toBe(key.id);
  const edit = { ...input, patch: { title: 'Edited' } };
  expect(await store.editMetadata!(edit)).toMatchObject({ revision: 'v3', extra: 7 });
  expect(await store.editMetadata!(edit)).toBeNull();
  await store.change({ ...input, expectedRevision: 'v3', change: { kind: 'trash' } });
  expect((await store.list({ scope: 'one', limit: 2 })).items.map(item => item.id)).toEqual(['b']);
  expect(await store.undo!({ ...input, expectedRevision: 'v4' })).toMatchObject({
    revision: 'v5', title: 'Edited', trashed: false, snapshot: { spec: { legacyFormat: { digits: 2 } } },
  });
  expect(db.prepare('SELECT link FROM "chart list" WHERE ref = ?').get(key.id)).toEqual({ link: 'card' });
  const chart = {
    id: 'c', title: 'New', pinned: false, trashed: false, createdAt: '2026', updatedAt: '2026',
    snapshot: { kind: 'table', columns: [], rows: [] } as const,
  };
  const added = await store.insert({ scope: 'one', chart });
  const save = { ...input, id: 'c', expectedRevision: added.revision, snapshot: chart.snapshot };
  const saved = await store.replace!(save);
  expect(saved?.revision).toBe('v7');
  expect(await store.replace!(save)).toBeNull();
  expect(await store.list({ scope: 'one', cursor: 'b', limit: 1 })).toMatchObject({ items: [{ id: 'c' }] });
  db.exec(`CREATE TRIGGER refuse AFTER UPDATE ON "chart list" BEGIN SELECT RAISE(FAIL,'refused'); END`);
  await expect(store.editMetadata!({ ...edit, expectedRevision: 'v5' })).rejects.toThrow('refused');
  expect(await store.get(key)).toMatchObject({ revision: 'v5' });
  db.close();
});
