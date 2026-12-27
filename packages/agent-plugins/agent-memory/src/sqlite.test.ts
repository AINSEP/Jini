import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { openTestSqlite, type TestSqlite } from './test-sqlite.js';
import type { MemoryType, SaveMemory } from './index.js';
import { createSqliteMemoryStore, migrateMemory, type SqliteMemoryStore } from './sqlite.js';

const author = { createdBy: 'user' };
let db: TestSqlite;
let store: SqliteMemoryStore;

beforeEach(() => {
  db = openTestSqlite(':memory:');
  store = createSqliteMemoryStore({ db });
});
afterEach(() => db.close());

function record(type: MemoryType, title: string): SaveMemory {
  return type === 'note'
    ? { type, title, body: 'stir before serving', kind: 'preference' }
    : { type, title, whenToUse: 'before serving', steps: 'stir thoroughly', watchFor: 'lumps' };
}

it('reopens both memory types from a private database per host', () => {
  const root = mkdtempSync(join(tmpdir(), 'memory-store-'));
  const connections: TestSqlite[] = [];
  onTestFinished(() => {
    for (const connection of connections) connection.close();
    rmSync(root, { recursive: true, force: true });
  });
  const firstHost = join(root, 'first');
  const secondHost = join(root, 'second');
  mkdirSync(firstHost);
  mkdirSync(secondHost);

  const initial = openTestSqlite(join(firstHost, 'memory.db'));
  let noteId: string;
  let procedureId: string;
  try {
    const memory = createSqliteMemoryStore({ db: initial });
    noteId = memory.save(record('note', 'Serving preference'), author).id;
    procedureId = memory.save(record('procedure', 'Serving instructions'), author).id;
  } finally {
    initial.close();
  }

  const reopened = openTestSqlite(join(firstHost, 'memory.db'));
  connections.push(reopened);
  const other = openTestSqlite(join(secondHost, 'memory.db'));
  connections.push(other);

  const memory = createSqliteMemoryStore({ db: reopened });
  expect(memory.read({ type: 'note', id: noteId })).toMatchObject({ body: 'stir before serving' });
  expect(memory.read({ type: 'procedure', id: procedureId })).toMatchObject({ steps: 'stir thoroughly' });
  expect(createSqliteMemoryStore({ db: other }).list()).toEqual([]);
});

describe.each(['note', 'procedure'] as const)('%s index', type => {
  it('tracks SQL inserts, edits and physical removal and survives remounts', () => {
    const first = store.save({ ...record(type, 'Mortar'), tags: ['granite'] }, author);
    migrateMemory(db);
    expect(store.search({ query: 'granite' })).toEqual([
      { type, id: first.id, title: 'Mortar', appId: null, snippet: 'granite' },
    ]);

    db.prepare('UPDATE mem_records SET title = ?, tags = ? WHERE type = ? AND id = ?')
      .run('Pestles', JSON.stringify(['marble']), type, first.id);
    db.exec('VACUUM');
    expect(store.search({ query: 'granite mortar' })).toEqual([]);
    expect(store.search({ query: 'pestle' }).map(hit => hit.title)).toEqual(['Pestles']);

    db.prepare('DELETE FROM mem_records WHERE type = ? AND id = ?').run(type, first.id);
    expect(db.prepare('SELECT title FROM mem_search').all()).toEqual([]);
    expect(store.search({ query: 'marble' })).toEqual([]);
  });

  it('removes deleted records from search and restores the same fields and identity', () => {
    const first = store.save(record(type, 'Tea'), author);
    const ref = { id: first.id, type };
    expect(store.delete(ref).deletedAt).toEqual(expect.any(Number));
    expect(store.list()).toEqual([]);
    expect(store.list({ deleted: true })).toEqual([{ id: first.id, type, appId: null, title: 'Tea' }]);
    expect(() => store.read(ref)).toThrow('Memory record not found.');
    expect(store.read(ref, { includeDeleted: true }).id).toBe(first.id);
    expect(() => store.save({ ...ref, title: 'Changed' }, author)).toThrow('Restore a deleted record before editing it.');
    expect(store.search({ query: 'tea' })).toEqual([]);
    expect(store.search({ query: 'tea', deleted: true }).map(hit => hit.id)).toEqual([first.id]);
    expect(store.restore(ref)).toEqual({ ...first, updatedAt: expect.any(Number) });
    expect(store.search({ query: 'tea' }).map(hit => hit.id)).toEqual([first.id]);
    expect(store.list({ deleted: true })).toEqual([]);
  });
});

it('ranks title above tags and tags above body for comparable notes', () => {
  store.save({ type: 'note', title: 'Blank', body: 'Lavender', tags: ['blank'] }, author);
  store.save({ type: 'note', title: 'Empty', body: 'Blank', tags: ['lavender'] }, author);
  store.save({ type: 'note', title: 'Lavender', body: 'Blank', tags: ['blank'] }, author);
  expect(store.search({ query: 'lavender' }).map(hit => hit.title)).toEqual(['Lavender', 'Empty', 'Blank']);
});

it('finds all procedure fields and weights title over tags and steps', () => {
  store.save({ type: 'procedure', title: 'Record', tags: ['record'], steps: 'Cleaning', whenToUse: 'before guests', watchFor: 'scratches' }, author);
  store.save({ type: 'procedure', title: 'Dusting', tags: ['cleaning'], steps: 'Record', whenToUse: 'before guests', watchFor: 'dents' }, author);
  store.save({ type: 'procedure', title: 'Cleaning', tags: ['record'], steps: 'Record', whenToUse: 'before guests', watchFor: 'marks' }, author);
  expect(store.search({ query: 'clean' }).map(hit => hit.title)).toEqual(['Cleaning', 'Dusting', 'Record']);
  expect(store.search({ query: 'scratches' })[0]?.snippet).toBe('before guests\nCleaning\nscratches');
  expect(store.search({ query: 'guests' })).toHaveLength(3);
});

it('returns both record types with general and current app before other scopes', () => {
  const remote = store.save({ ...record('note', 'Garden'), appId: 'other' }, author);
  const current = store.save({ ...record('procedure', 'Water flowers'), tags: ['garden'], appId: 'current' }, author);
  const general = store.save({ ...record('note', 'Watering'), tags: ['garden'] }, author);
  const hits = store.search({ query: 'garden', appId: 'current' });
  expect(hits.slice(0, 2).map(hit => hit.id).sort()).toEqual([current.id, general.id].sort());
  expect(hits).toHaveLength(2);
  expect(store.search({ query: 'garden', appId: 'current', limit: 1, offset: 2 })).toEqual([]);
  expect(store.search({ query: 'garden', appId: 'other' }).map(hit => hit.id).sort()).toEqual([remote.id, general.id].sort());
  expect(store.search({ query: 'garden' }).map(hit => hit.id)).toContain(remote.id);
  expect(hits.find(hit => hit.type === 'procedure')).toMatchObject({ id: current.id, snippet: 'garden' });
  expect(store.search({ query: 'garden', limit: 1 })[0]?.id).toBe(general.id);
});

it.each(['"', '***^()', 'title:("NEAR(/'])('treats %j as plain search text', query => {
  store.save(record('note', 'Pencils'), author);
  expect(store.search({ query })).toEqual([]);
  expect(store.search({ query: `${query} pencils"` })[0]?.title).toBe('Pencils');
});

it('validates query and list bounds and refuses credentials before persisting', () => {
  expect(() => store.search({ query: 'a'.repeat(1001) })).toThrow('query must be at most 1000 characters.');
  expect(() => store.search({ query: 'a', limit: 101 })).toThrow('limit must be an integer from 1 to 100.');
  expect(() => store.list({ offset: -1 })).toThrow('offset must be a nonnegative integer.');
  const credential = ['ghp', 'A0b1C2d3E4f5G6h7I8j9K0l1M2n3O4p5Q6r7'].join('_');
  expect(() => store.save({ type: 'note', title: 'Credentials', tags: [credential] }, author)).toThrow('Memory cannot store API keys');
  expect(() => store.save({ type: 'procedure', title: 'Credentials', whenToUse: 'On demand', steps: 'Contact the owner', watchFor: `Token ${credential}` }, author)).toThrow('Memory cannot store API keys');
  expect(store.list()).toEqual([]);
});

it('rolls back a record and its index together and preserves the host connection', () => {
  db.exec('BEGIN');
  migrateMemory(db);
  store.save(record('procedure', 'Wash dishes'), author);
  expect(store.search({ query: 'wash' })).toHaveLength(1);
  db.exec('ROLLBACK');
  expect(store.list()).toEqual([]);
  expect(store.search({ query: 'wash' })).toEqual([]);
});

it.each([
  [{ type: 'note', title: '  ' }, 'title must not be blank.'],
  [{ type: 'note', title: 'First\nSecond' }, 'title must be on a single line.'],
  [{ type: 'note', title: 'Note', body: 'before\0after' }, 'body must not contain NUL characters.'],
  [{ type: 'note', title: 'Note', kind: 'memo' }, 'kind must be preference, location, note, person, project, account or thing.'],
  [{ type: 'note', title: 'Note', tags: 'tag' }, 'tags must be an array of strings.'],
  [{ type: 'note', title: 'Note', tags: Array(33).fill('tag') }, 'tags must contain at most 32 entries.'],
])('rejects invalid content before creating a row', (input, message) => {
  expect(() => store.save(input as SaveMemory, author)).toThrow(message);
  expect(store.list()).toEqual([]);
});

it.each(['location', 'note'] as const)('preserves the explicit %s kind', kind => {
  const stored = store.save({ type: 'note', title: 'Place', kind }, author);
  expect(store.read(stored)).toMatchObject({ type: 'note', kind });
});

it('migrates legacy memory by its owned trigger and keeps host schema versions intact', () => {
  const legacy = openTestSqlite(':memory:');
  try {
    legacy.exec(`
      PRAGMA user_version = 73;
      CREATE TABLE notes(id TEXT PRIMARY KEY, title TEXT, tags TEXT, app_id TEXT,
        created_by TEXT, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER, body TEXT, kind TEXT);
      CREATE VIRTUAL TABLE notes_fts USING fts5(title);
      CREATE TRIGGER notes_fts_insert AFTER INSERT ON notes BEGIN
        INSERT INTO notes_fts(rowid, title) VALUES(new.rowid, new.title);
      END;
      INSERT INTO notes VALUES('legacy', 'Existing note', '[]', NULL, 'owner', 1, 2, NULL, 'marigold', 'note');
      CREATE TABLE procedures(host_data TEXT);
      INSERT INTO procedures VALUES('host content');
    `);
    const mounted = createSqliteMemoryStore({ db: legacy });
    expect(mounted.search({ query: 'marigold' }).map(hit => hit.id)).toEqual(['legacy']);
    expect(mounted.read({ type: 'note', id: 'legacy' })).toMatchObject({ body: 'marigold', createdAt: 1 });
    expect(legacy.prepare('SELECT host_data FROM procedures').get()).toEqual({ host_data: 'host content' });
    expect(legacy.pragma('user_version', { simple: true })).toBe(73);
    migrateMemory(legacy);
    expect(legacy.prepare('SELECT id FROM mem_migrations').all()).toEqual([{ id: 1 }, { id: 2 }, { id: 6 }, { id: 7 }, { id: 8 }]);
  } finally {
    legacy.close();
  }
});

it('keeps full-text row identity through VACUUM after a physical deletion', () => {
  const removed = store.save(record('note', 'Unneeded'), author);
  const procedure = store.save(record('procedure', 'Compass'), author);
  const note = store.save(record('note', 'Map'), author);
  db.prepare('DELETE FROM mem_records WHERE id = ?').run(removed.id);
  db.exec('VACUUM');
  expect(store.search({ query: 'compass' }).map(hit => [hit.type, hit.id])).toEqual([['procedure', procedure.id]]);
  expect(store.search({ query: 'map' }).map(hit => [hit.type, hit.id])).toEqual([['note', note.id]]);
});

it('isolates private rows by the authenticated user and both kinds by application scope', () => {
  const one = { userId: 'one', appId: 'current', createdBy: 'one' };
  const two = { userId: 'two', appId: 'current', createdBy: 'two' };
  const personal = store.save({ type: 'note', title: 'Private garden', fields: [{ name: 'Private field', type: 'text', value: 'Hidden' }] }, one);
  const shared = store.save({ type: 'note', title: 'Shared garden', visibility: 'shared' }, one);
  expect(store.read(personal, one)).toMatchObject({ userId: 'one', visibility: 'private', appId: 'current' });
  expect(() => store.read(personal, two)).toThrow('Memory record not found');
  expect(() => store.delete(personal, two)).toThrow('Active memory record not found');
  expect(store.search({ ...two, query: 'garden' }).map(hit => hit.id)).toEqual([shared.id]);
  expect(store.list(two).map(record => record.id)).toEqual([shared.id]);
  expect(store.listFields(two)).toEqual([]);
  expect(store.listFields(one)).toEqual([{ name: 'Private field', type: 'text' }]);
  expect(store.search({ userId: 'one', appId: 'other', query: 'garden' })).toEqual([]);
  expect(() => store.save({ type: 'note', title: 'Wrong app', appId: 'other' }, one)).toThrow('another app');
  expect(store.search({ ...one, query: 'garden' }).map(hit => hit.id).sort()).toEqual([personal.id, shared.id].sort());
});

it.each(['person', 'project', 'account', 'thing'] as const)('recalls an entity note of kind %s by another name', kind => {
  const saved = store.save({ type: 'note', title: 'Primary name', kind, aliases: ['Little Orchard'] }, author);
  expect(store.search({ query: 'little orchard' }).map(hit => hit.id)).toEqual([saved.id]);
  expect(store.read(saved)).toMatchObject({ kind, aliases: ['Little Orchard'] });
});
