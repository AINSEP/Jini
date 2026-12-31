import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createSqliteTraceProvider, createSqliteObservabilityProvider } from '../index.js';
import { migrate } from '../schema.js';
import { createSignalTable } from '../signal-tables.js';
import { openTestTraceDatabase } from './trace-database.js';

it.each([createSqliteTraceProvider, createSqliteObservabilityProvider])('merges history once, preserving destination rows and source bytes', async factory => {
  const dir = mkdtempSync(join(tmpdir(), 'trace-merge-'));
  const path = join(dir, 'dest.sqlite');
  const source = join(dir, 'source.sqlite');
  const dest = openTestTraceDatabase(path);
  const provider = factory({ path, app: 'test', scenario: 'test', commit: 'test' }, { open: () => dest.db });
  try {
    const from = openTestTraceDatabase(source);
    await migrate({ db: from.db });
    await migrate({ db: dest.db });
    const insert = 'INSERT INTO runs (app,scenario,"commit",trace_id,model) VALUES ';
    dest.sqlite.exec(insert + "('app','test','a','one','original')");
    from.sqlite.exec(insert + "('app','test','a','one','other'),('app','test','b','one','new')");
    for (const { sql } of createSignalTable('page_paints')) from.sqlite.exec(sql);
    from.sqlite.exec(`INSERT INTO page_paints (app,scenario,"commit",at,page) VALUES ('app','test','b',1,'home')`);
    from.sqlite.close();
    const bytes = readFileSync(source);
    const before = statSync(source).mtimeMs;
    expect(await provider.importTrace({ path: source })).toEqual({ inserted: 2 });
    expect(await provider.importTrace({ path: source })).toEqual({ inserted: 0 });
    expect(dest.sqlite.prepare('SELECT model FROM runs ORDER BY model').all()).toEqual([{ model: 'new' }, { model: 'original' }]);
    expect(dest.sqlite.prepare('SELECT page FROM page_paints').all()).toEqual([{ page: 'home' }]);
    expect(readFileSync(source).equals(bytes)).toBe(true);
    expect(statSync(source).mtimeMs).toBe(before);
  } finally {
    await provider.dispose({});
    dest.db.close({});
    rmSync(dir, { recursive: true, force: true });
  }
});

it('rolls back the whole merge when a later row cannot be written', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trace-atomic-'));
  const path = join(dir, 'dest.sqlite');
  const source = join(dir, 'source.sqlite');
  const dest = openTestTraceDatabase(path);
  const provider = createSqliteTraceProvider({ path }, { open: () => dest.db });
  try {
    const from = openTestTraceDatabase(source);
    await migrate({ db: from.db });
    await migrate({ db: dest.db });
    from.sqlite.exec(`INSERT INTO runs (app,scenario,"commit",trace_id)
      VALUES ('app','test','a','one'),('app','test','a','two')`);
    from.sqlite.close();
    dest.sqlite.exec(`CREATE TRIGGER stop_second BEFORE INSERT ON runs WHEN NEW.trace_id = 'two'
      BEGIN SELECT RAISE(ABORT,'second row'); END`);
    await expect(provider.importTrace({ path: source })).rejects.toThrow('second row');
    expect(dest.sqlite.prepare('SELECT * FROM runs').all()).toEqual([]);
    await expect(provider.importTrace({ path })).rejects.toThrow('another trace');
  } finally {
    await provider.dispose({});
    dest.db.close({});
    rmSync(dir, { recursive: true, force: true });
  }
});
