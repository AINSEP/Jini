import { openNodeSqlite } from '@jini-ai/db/sqlite';
import { withSyncSqliteTransaction } from '@jini-ai/db/kernel/sqlite';
import { afterEach, expect, it } from 'vitest';
import { bindNoteSourceWriteback, createNotes } from '../src/notes.js';
import { createSqliteNotesStorage, migrateStickies, notesSchemaV1 } from '../src/notes/sqlite.js';
import { createStickies } from '../src/stickies.js';
import { createSqliteStickies } from '../src/stickies/sqlite.js';
import type { SourceRef } from '../src/storage.js';

const open: ReturnType<typeof openNodeSqlite>[] = [];
afterEach(() => { for (const db of open.splice(0)) db.close(); });

function fixture(options: { taskLimits?: { text: number; links: number }; noteLimits?: { body: number; results: number } } = {}) {
  const tasks: unknown[] = [];
  const db = openNodeSqlite(':memory:');
  open.push(db);
  db.exec(notesSchemaV1);
  migrateStickies(db);
  db.exec('CREATE TABLE trash (id TEXT PRIMARY KEY)');
  const live = (column: string) => `NOT EXISTS (SELECT 1 FROM trash WHERE trash.id = ${column})`;
  const transaction = ({ work }: { work: () => void }) => withSyncSqliteTransaction({ db, work }, { mode: 'savepoint' });
  let sequence = 0;
  const makeId = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`;
  const notes = createNotes({ storage: createSqliteNotesStorage({ db, live, transaction }), now: () => sequence, newId: makeId, limits: options.noteLimits });
  const storage = createSqliteStickies({ db, live });
  const stickies = createStickies({
    taskLimits: options.taskLimits, storage, notes, transaction, changed() {}, desktopAvailable: true,
    moveToTrash(id) {
      transaction({ work() {
        const { color, order, bounds } = stickies.get(id);
        storage.save(id, { color, order, pinned: false, bounds });
        db.prepare('INSERT INTO trash VALUES (?)').run(id);
      } });
    },
    createTask({ input, record }) {
      tasks.push(input);
      const task = { id: makeId() };
      transaction({ work: () => record({ task }) });
      return task;
    },
  });
  return { db, notes, stickies, tasks };
}

it('keeps persisted note links, uncapped search and stale writeback consistent', async () => {
  const { notes } = fixture();
  const first = notes.create({ title: 'Résumé', body: 'Plan', tags: ['Work', 'work'], links: [] });
  expect(first.tags).toEqual(['work']);
  for (let index = 0; index < 52; index++) {
    notes.create({ title: 'Planning', body: 'plan', tags: [], links: [{ kind: 'note', id: first.id }] });
  }
  expect(notes.find({ query: 'plan' }).notes).toHaveLength(53);
  expect(notes.backlinks({ kind: 'note', id: first.id })).toHaveLength(52);
  const writeback = bindNoteSourceWriteback(notes, ref => ref);
  const ref = first.id as SourceRef;
  await expect(writeback.writeback({ ref, expectedRevision: 1, content: 'New plan' })).resolves.toMatchObject({ revision: 2 });
  await expect(writeback.writeback({ ref, expectedRevision: 1, content: 'Stale plan' })).rejects.toMatchObject({ code: 'stale-revision' });
  expect(notes.get({ id: ref })).toMatchObject({ body: 'New plan', revision: 2 });
  expect(() => notes.restore({ note: first, expected: 1 })).toThrow(expect.objectContaining({ code: 'stale-revision' }));
});

it('retains sticky window bounds through trash and restore and preserves converted task backlinks', () => {
  const { db, notes, stickies } = fixture();
  const first = stickies.create({ text: 'First', color: 'yellow' });
  const second = stickies.create({ text: 'Second', color: 'pink' });
  expect(stickies.move({ id: second.id, position: 1 }).order).toBe(0);
  const bounds = { x: -15, y: 20, width: 240, height: 180 };
  expect(stickies.pin({ id: first.id, pinned: true, bounds })).toMatchObject({ pinned: true, bounds });
  expect(() => stickies.update({ id: first.id, revision: 2, text: 'Stale', color: 'green' })).toThrow(expect.objectContaining({ code: 'stale-revision' }));
  expect(stickies.get(first.id).color).toBe('yellow');
  stickies.remove(first.id, { actor: 'user' });
  expect(stickies.find(first.id)).toBeUndefined();
  db.prepare('DELETE FROM trash WHERE id = ?').run(first.id);
  expect(stickies.get(first.id)).toMatchObject({ pinned: false, bounds });
  const task = stickies.toTodo({ id: first.id }, { actor: 'user' });
  expect(stickies.find(first.id)).toBeUndefined();
  expect(notes.get({ id: first.id })).toMatchObject({ body: 'First', links: [{ kind: 'task', id: task.id }] });
  expect(notes.backlinks({ kind: 'task', id: task.id })).toMatchObject([{ id: first.id }]);
});

it('shortens the to-do text and holds the note link limit on conversion', () => {
  const { notes, stickies, tasks } = fixture({ taskLimits: { text: 3, links: 1 } });
  const { id } = stickies.create({ text: 'Buy milk', color: 'yellow' });
  const other = notes.create({ title: 'Other', body: '', tags: [], links: [] });
  const links = [{ kind: 'note' as const, id: other.id }];
  notes.update({ id, revision: 1, title: 'Buy milk', body: 'Buy milk', tags: [], links });
  stickies.toTodo({ id }, { actor: 'user' });
  expect(tasks).toMatchObject([{ title: 'Buy milk', fields: { notes: 'Buy' } }]);
  expect(notes.get({ id }).links).toEqual(links);
});

it('holds optional note length limits and caps results', () => {
  const { notes } = fixture({ noteLimits: { body: 5, results: 1 } });
  const first = notes.create({ title: 'One', body: 'plan', tags: [], links: [] });
  notes.create({ title: 'Two', body: 'plan', tags: [], links: [] });
  expect(() => notes.append({ id: first.id, revision: 1, markdown: 'more' })).toThrow(
    expect.objectContaining({ code: 'invalid-data', message: 'A note can have at most 5 body characters. This one has 10.' }),
  );
  expect(notes.find({ query: 'plan' })).toMatchObject({ truncated: true, notes: [expect.anything()] });
});

it('refuses To-do conversion with a coded error and keeps the sticky when tasks are not connected', () => {
  const db = openNodeSqlite(':memory:');
  open.push(db);
  db.exec(notesSchemaV1);
  migrateStickies(db);
  db.exec('CREATE TABLE trash (id TEXT PRIMARY KEY)');
  const live = (column: string) => `NOT EXISTS (SELECT 1 FROM trash WHERE trash.id = ${column})`;
  const transaction = ({ work }: { work: () => void }) => withSyncSqliteTransaction({ db, work }, { mode: 'savepoint' });
  const id = '00000000-0000-4000-8000-000000000001';
  const notes = createNotes({ storage: createSqliteNotesStorage({ db, live, transaction }), now: () => 1, newId: () => id });
  const stickies = createStickies({
    storage: createSqliteStickies({ db, live }), notes, transaction, changed() {}, moveToTrash() {},
  });
  stickies.create({ text: 'First', color: 'yellow' });
  expect(() => stickies.toTodo({ id }, { actor: 'agent' })).toThrow(
    expect.objectContaining({ code: 'missing-capability', message: 'The host has not connected tasks.' }),
  );
  expect(stickies.get(id).text).toBe('First');
});
