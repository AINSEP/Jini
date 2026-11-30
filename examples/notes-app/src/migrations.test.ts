import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { sourceChecksum } from '@jini-ai/db/migrate';
import { notesSqlEntriesMigration } from './migrations/0001_notes_sql_entries.ts';
import { databaseFixture, inspectDatabase } from './test-support/database.ts';

it('pins the complete Notes migration source, including its legacy copy and refusal policy', () => {
  const source = readFileSync(new URL('./migrations/0001_notes_sql_entries.ts', import.meta.url), 'utf8');
  const normalized = source.replace(/checksum: '[a-f0-9]{64}'/, "checksum: '<sha256>'");
  assert.equal(sourceChecksum({ text: normalized }), notesSqlEntriesMigration.checksum);
});

it('refuses changed recorded history before altering existing notes', async (t) => {
  const f = databaseFixture({ t });
  const database = await f.open();
  database.close();
  inspectDatabase({ filePath: f.filePath, read(db) {
    db.prepare('UPDATE notes_migrations SET checksum = ?').run('0'.repeat(64));
  } });
  await assert.rejects(f.open(), {
    name: 'MigrationChecksumError',
    message: `migration 0001_notes_sql_entries was applied with checksum ${'0'.repeat(64)}, but this runtime's 0001_notes_sql_entries has ${notesSqlEntriesMigration.checksum}; an applied migration must never change`,
  });
  inspectDatabase({ filePath: f.filePath, read(db) {
    assert.deepEqual(db.prepare('SELECT * FROM notes_entries').all(), []);
    assert.deepEqual(db.prepare('SELECT checksum FROM notes_migrations').all(), [{ checksum: '0'.repeat(64) }]);
  } });
});
