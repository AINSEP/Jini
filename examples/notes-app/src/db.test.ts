import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { it } from 'node:test';
import { SqlEntryRepo } from '@jini-ai/cms/entries/sql';
import { createAppDeps } from './app-deps.ts';
import { createNoteEntityPort } from './notes-entity.ts';
import { createSqlEntryRepo } from './notes-repo.ts';
import { WORKSPACE_ID } from './ports.ts';
import { databaseFixture, inspectDatabase, sampleEntry } from './test-support/database.ts';

it('opens a fresh host with the public SQL repository and one recorded migration', async (t) => {
  const f = databaseFixture({ t });
  const database = await f.open();
  const repo = createSqlEntryRepo({ kernel: database.kernel });
  assert.equal(repo instanceof SqlEntryRepo, true);
  const saved = sampleEntry({ id: 'new' });
  await repo.save(saved, { expectedVersion: null });
  assert.deepEqual(await repo.findById({ workspaceId: WORKSPACE_ID, id: saved.id }), saved);
  inspectDatabase({ filePath: f.filePath, read(db) {
    assert.deepEqual(db.prepare('SELECT id FROM notes_migrations').all(), [{ id: '0001_notes_sql_entries' }]);
    assert.equal(db.prepare<[], { n: number }>("SELECT count(*) AS n FROM sqlite_schema WHERE name = 'p_notes_app__entries'").get()?.n, 0);
  } });
  assert.equal(existsSync(`${f.filePath}.before-notes-sql.sqlite`), false);
});

it('copies every legacy field and workspace without inventing revisions, and retains the original and backup', async (t) => {
  const entries = [
    sampleEntry({ id: 'published' }, { status: 'published', publishedAt: '2026-11-02T10:00:00.000Z', bodyJson: { text: 'π\n"quoted"' } }),
    sampleEntry({ id: 'other' }, { workspaceId: 'another-workspace', slug: 'published', bodyJson: null }),
    sampleEntry({ id: 'scalars' }, { status: 'unpublished', bodyJson: false, fieldsJson: { ext: { site: { zero: 0, yes: true, empty: '' } } } }),
  ];
  const f = databaseFixture({ t }, { legacy: entries });
  const database = await f.open();
  const repo = createSqlEntryRepo({ kernel: database.kernel });
  for (const saved of entries) {
    assert.deepEqual(await repo.findById({ workspaceId: saved.workspaceId, id: saved.id }), saved);
    assert.deepEqual(await repo.findBySlug({ workspaceId: saved.workspaceId, type: saved.type, slug: saved.slug }), saved);
  }
  assert.equal(await repo.findById({ workspaceId: WORKSPACE_ID, id: 'other' }), null);
  inspectDatabase({ filePath: f.filePath, read(db) {
    assert.equal(db.prepare<[], { n: number }>('SELECT count(*) AS n FROM notes_entry_revisions').get()?.n, 0);
    assert.deepEqual(db.prepare('SELECT record_json FROM p_notes_app__entries ORDER BY id').all(),
      [...entries].sort((a, b) => a.id.localeCompare(b.id)).map((row) => ({ record_json: JSON.stringify(row) })));
    assert.deepEqual(db.prepare('SELECT value FROM host_marker').all(), [{ value: 'keep me' }]);
  } });
  assert.equal(existsSync(`${f.filePath}.before-notes-sql.sqlite`), true);
  inspectDatabase({ filePath: `${f.filePath}.before-notes-sql.sqlite`, read(db) {
    assert.equal(db.prepare<[], { n: number }>('SELECT count(*) AS n FROM p_notes_app__entries').get()?.n, entries.length);
    assert.equal(db.prepare<[], { n: number }>("SELECT count(*) AS n FROM sqlite_schema WHERE name = 'notes_entries'").get()?.n, 0);
  } });
});

it('restarts without replaying the legacy snapshot or reseeding the contact form', async (t) => {
  const legacy = sampleEntry({ id: 'retained' });
  const f = databaseFixture({ t }, { legacy: [legacy] });
  const first = await f.open();
  const deps = await createAppDeps({ kernel: first.kernel });
  const port = createNoteEntityPort({ deps: { ...deps, ids: deps.ports.idGen } });
  const edited = await port.update(legacy.id, { title: 'Edited after migration', version: legacy.version });
  first.close();
  const second = await f.open();
  const restarted = await createAppDeps({ kernel: second.kernel });
  assert.equal(restarted.contactForm.id, deps.contactForm.id);
  assert.deepEqual((await restarted.findNoteBySlug({ slug: legacy.slug }))?.title, edited.title);
  assert.deepEqual((await restarted.findNoteBySlug({ slug: legacy.slug }))?.version, 8);
  inspectDatabase({ filePath: f.filePath, read(db) {
    assert.equal(db.prepare<[], { n: number }>('SELECT count(*) AS n FROM notes_migrations').get()?.n, 1);
    assert.equal(db.prepare<[], { n: number }>('SELECT count(*) AS n FROM form_definitions').get()?.n, 1);
    assert.equal(db.prepare<[], { n: number }>('SELECT count(*) AS n FROM notes_entry_revisions').get()?.n, 1);
  } });
  inspectDatabase({ filePath: `${f.filePath}.before-notes-sql.sqlite`, read(db) {
    const row = db.prepare('SELECT record_json FROM p_notes_app__entries').get() as { record_json: string };
    assert.deepEqual(JSON.parse(row.record_json), legacy);
    assert.equal(db.prepare<[], { n: number }>("SELECT count(*) AS n FROM sqlite_schema WHERE name = 'notes_entries'").get()?.n, 0);
  } });
});

for (const badJson of ['{"private-note":', JSON.stringify({ ...sampleEntry({ id: 'broken' }), version: null })]) {
  it(`rolls back an invalid legacy ${badJson.startsWith('{"private-note"') ? 'JSON document' : 'required field'} and permits repair`, async (t) => {
    const entry = sampleEntry({ id: 'broken' });
    const good = sampleEntry({ id: 'a-good' });
    const f = databaseFixture({ t }, { legacy: [good, entry] });
    inspectDatabase({ filePath: f.filePath, read(db) {
      db.prepare('UPDATE p_notes_app__entries SET record_json = ? WHERE id = ?').run(badJson, entry.id);
    } });
    await assert.rejects(f.open(), { message: 'Notes migration 0001_notes_sql_entries could not copy the legacy entries. No entries were changed. Repair the legacy data and restart; a backup is stored beside the database.' });
    inspectDatabase({ filePath: f.filePath, read(db) {
      assert.deepEqual(db.prepare('SELECT record_json FROM p_notes_app__entries ORDER BY id').all(),
        [{ record_json: JSON.stringify(good) }, { record_json: badJson }]);
      assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema WHERE name IN ('notes_entries', 'notes_entry_revisions', 'notes_migrations')").all(), []);
      db.prepare('UPDATE p_notes_app__entries SET record_json = ? WHERE id = ?').run(JSON.stringify(entry), entry.id);
    } });
    const repaired = await f.open();
    const repo = createSqlEntryRepo({ kernel: repaired.kernel });
    assert.deepEqual(await repo.findById({ workspaceId: WORKSPACE_ID, id: entry.id }), entry);
    assert.deepEqual(await repo.findById({ workspaceId: WORKSPACE_ID, id: good.id }), good);
  });
}
