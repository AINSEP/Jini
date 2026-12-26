import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { openTestSqlite, type TestSqlite } from './test-sqlite.js';
import { createNoteStore } from '@jini-ai/memory';
import { importMarkdownMemory } from './import.js';
import { createSqliteMemoryStore, type SqliteMemoryStore } from './sqlite.js';

let folder: string;
let db: TestSqlite;
let store: SqliteMemoryStore;

beforeEach(async () => {
  folder = await fs.mkdtemp(path.join(tmpdir(), 'memory-import-'));
  db = openTestSqlite(':memory:');
  store = createSqliteMemoryStore({ db });
});
afterEach(async () => {
  db.close();
  await fs.rm(folder, { recursive: true, force: true });
});

it('recursively imports Markdown, reports refused files, and keeps local edits and trash on a repeat run', async () => {
  const markdown = '# Herb bed\n\nWater in the afternoon.\n';
  const nested = path.join(folder, 'nested');
  await fs.mkdir(nested);
  await fs.writeFile(path.join(nested, 'garden.md'), markdown);
  await fs.writeFile(path.join(folder, 'second.markdown'), 'A second note.');
  const credential = ['ghp', 'A0b1C2d3E4f5G6h7I8j9K0l1M2n3O4p5Q6r7'].join('_');
  await fs.writeFile(path.join(folder, 'refused.md'), `Bearer ${credential}`);
  await fs.symlink(path.join(nested, 'garden.md'), path.join(folder, 'linked.md'));

  const args = { store, source: { folder }, createdBy: 'operator' };
  const first = await importMarkdownMemory(args);
  expect(first).toEqual({
    imported: 2, alreadyPresent: 0, failures: [
      { file: 'linked.md', reason: 'Symbolic links are skipped.' },
      { file: 'refused.md', reason: 'Memory cannot store API keys, tokens or other credentials. Remove the credential and try again.' },
    ],
  });
  const garden = store.search({ query: 'herbs' })[0]!;
  const second = store.search({ query: 'second' })[0]!;
  expect(store.read(garden)).toMatchObject({ type: 'note', body: markdown, appId: null });
  store.save({ type: 'note', id: garden.id, title: 'Edited' }, { createdBy: 'operator' });
  store.delete(second);
  expect(await importMarkdownMemory(args)).toEqual({ ...first, imported: 0, alreadyPresent: 2 });
  expect(store.read(garden).title).toBe('Edited');
  expect(store.list({ deleted: true }).map(record => record.id)).toEqual([second.id]);
  expect(await fs.readFile(path.join(nested, 'garden.md'), 'utf8')).toBe(markdown);
});

it('imports the existing note store with its metadata and keeps the source index and files untouched', async () => {
  const legacy = createNoteStore({ validTypes: ['preference'], defaultType: 'preference' }, { subdir: 'notes' });
  const entry = await legacy.upsertEntry({
    dataDir: folder, input: { name: 'Tea', description: 'Afternoon drink', type: 'preference', body: 'Use loose leaves.' },
  });
  const index = await legacy.readIndex({ dataDir: folder });
  const source = { legacy, dataDir: folder };
  await fs.writeFile(path.join(legacy.dir({ dataDir: folder }), 'unreadable id.md'), 'Invalid legacy ID');
  expect(await importMarkdownMemory({ store, source, createdBy: 'operator' })).toEqual({
    imported: 1, alreadyPresent: 0, failures: [{ file: 'unreadable id.md', reason: 'The note store could not read this entry.' }],
  });
  const hit = store.search({ query: 'afternoon' })[0]!;
  expect(store.read(hit)).toMatchObject({ title: 'Tea', kind: 'preference', body: 'Afternoon drink\n\n' + entry.body });
  expect(await legacy.readEntry({ dataDir: folder, id: entry.id })).toEqual(entry);
  expect(await legacy.readIndex({ dataDir: folder })).toBe(index);
});

it('reports missing and unreadable source roots and continues after oversized files', async () => {
  const tooLarge = path.join(folder, 'big.md');
  await fs.writeFile(tooLarge, 'a'.repeat(128_001));
  await fs.writeFile(path.join(folder, 'small.md'), 'notes here');
  const common = { store, createdBy: 'operator' };
  expect(await importMarkdownMemory({ ...common, source: { folder } })).toEqual({
    imported: 1, alreadyPresent: 0, failures: [{ file: 'big.md', reason: 'The Markdown file is too large.' }],
  });
  expect(await importMarkdownMemory({ ...common, source: { folder: tooLarge } })).toEqual({
    imported: 0, alreadyPresent: 0, failures: [{ file: '.', reason: 'Could not list the source directory.' }],
  });
  expect(await importMarkdownMemory({ ...common, source: { folder: path.join(folder, 'missing') } })).toEqual({
    imported: 0, alreadyPresent: 0, failures: [{ file: '.', reason: 'Could not open the source directory.' }],
  });
});

it('refuses a legacy directory redirected outside its data root', async () => {
  const legacy = createNoteStore({ validTypes: ['note'], defaultType: 'note' }, { subdir: 'notes' });
  const dataDir = path.join(folder, 'data');
  await fs.mkdir(dataDir);
  await fs.symlink(folder, legacy.dir({ dataDir }));
  expect(await importMarkdownMemory({ store, source: { legacy, dataDir }, createdBy: 'operator' })).toEqual({
    imported: 0, alreadyPresent: 0, failures: [{ file: '.', reason: 'The note directory resolves outside its data directory.' }],
  });
  expect(store.list()).toEqual([]);
});

it('infers ordered metadata without changing ambiguous text and reuses relative IDs after a folder moves', async () => {
  const body = '---\nCost: 10.5 USD\nDue: 2026-02-15\nReady: true\nReminder: 09:30\nWindow: PT90M\nIds: [9,10]\nCode: 009 \nAmbiguous: 03/02/2026\n---\n# Receipt\n';
  const before = path.join(folder, 'before');
  const after = path.join(folder, 'after');
  await fs.mkdir(before);
  await fs.writeFile(path.join(before, 'receipt.md'), body);
  const owner = { store, createdBy: 'operator' };
  expect(await importMarkdownMemory({ ...owner, source: { folder: before } })).toMatchObject({ imported: 1 });
  const hit = store.search({ query: 'receipt' })[0]!;
  expect(store.read(hit)).toMatchObject({ body, fields: [
    { name: 'Ambiguous', type: 'text', value: '03/02/2026' },
    { name: 'Code', type: 'text', value: '009 ' },
    { name: 'Cost', type: 'number', unit: 'USD', value: 10.5 },
    { name: 'Due', type: 'date', value: '2026-02-15' },
    { name: 'Ids', type: 'list', itemType: 'number', value: [9, 10] },
    { name: 'Ready', type: 'boolean', value: true },
    { name: 'Reminder', type: 'time', value: '09:30' },
    { name: 'Window', type: 'duration', value: 'PT90M' },
  ] });
  await fs.rename(before, after);
  expect(await importMarkdownMemory({ ...owner, source: { folder: after } })).toMatchObject({ imported: 0, alreadyPresent: 1 });
  expect(await fs.readFile(path.join(after, 'receipt.md'), 'utf8')).toBe(body);
});

it('runs every staged file write inside the same outer SQLite transaction', async () => {
  await fs.writeFile(path.join(folder, 'one.md'), '# One');
  await fs.writeFile(path.join(folder, 'two.md'), '# Two');
  const transactions: boolean[] = [];
  const observed = { ...store, importNote: (...args: Parameters<typeof store.importNote>) => {
    transactions.push(db.inTransaction);
    return store.importNote(...args);
  } };
  expect(await importMarkdownMemory({ store: observed, source: { folder }, createdBy: 'operator' }))
    .toEqual({ imported: 2, alreadyPresent: 0, failures: [] });
  expect(transactions).toEqual([true, true]);
  expect(db.inTransaction).toBe(false);
});
