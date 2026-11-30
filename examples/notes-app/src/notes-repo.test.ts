import assert from 'node:assert/strict';
import { it } from 'node:test';
import { VersionConflictError } from '@jini-ai/cms/entries';
import { createAppDeps } from './app-deps.ts';
import { createNoteEntityPort } from './notes-entity.ts';
import { createSqlEntryRepo } from './notes-repo.ts';
import { OWNER_ID, WORKSPACE_ID } from './ports.ts';
import { databaseFixture, inspectDatabase, sampleEntry } from './test-support/database.ts';

it('retains exact create, update, publish and unpublish revisions across a restart', async (t) => {
  const f = databaseFixture({ t });
  const first = await f.open();
  const deps = await createAppDeps({ kernel: first.kernel });
  const port = createNoteEntityPort({ deps: { ...deps, ids: deps.ports.idGen } });
  const created = await port.create({ title: 'Durable', body: 'first\nline' });
  const updated = await port.update(created.id, { title: 'Durable edit', body: 'second', version: 1 });
  const published = await port.update(created.id, { status: 'published', version: 2 });
  const unpublished = await port.update(created.id, { status: 'unpublished', version: 3 });
  await assert.rejects(port.update(created.id, { title: 'Stale write', version: 1 }), {
    code: 'CONFLICT', message: `expected version 1 for entry '${created.id}', found 4`,
  });
  const snapshots = [created, updated, published, unpublished];
  first.close();
  const second = await f.open();
  const stored = await createSqlEntryRepo({ kernel: second.kernel }).findById({ workspaceId: WORKSPACE_ID, id: created.id });
  assert.deepEqual({ title: stored?.title, body: stored?.bodyJson, status: stored?.status, version: stored?.version },
    { title: unpublished.title, body: { text: 'second' }, status: 'unpublished', version: 4 });
  inspectDatabase({ filePath: f.filePath, read(db) {
    const rows = db.prepare('SELECT * FROM notes_entry_revisions ORDER BY seq').all() as Record<string, unknown>[];
    assert.equal(rows.length, 4);
    assert.deepEqual(rows.map((row) => row.op), ['create', 'update', 'publish', 'unpublish']);
    for (const [index, row] of rows.entries()) {
      const snapshot = snapshots[index];
      assert.ok(snapshot);
      const state = JSON.parse(String(row.state_json)) as Record<string, unknown>;
      assert.deepEqual(state, {
        id: created.id, workspaceId: WORKSPACE_ID, type: 'note', slug: created.slug,
        title: snapshot.title, bodyJson: { text: snapshot.body }, fieldsJson: { ext: { site: {} } },
        status: snapshot.status, version: snapshot.version, updatedAt: snapshot.updatedAt,
        createdAt: stored?.createdAt, publishedAt: index >= 2 ? stored?.publishedAt : null,
      });
      assert.deepEqual({ workspace: row.workspace_id, entry: row.entry_id, actor: row.actor_id,
        delegatedWorkspace: row.delegated_by_workspace_id, delegatedId: row.delegated_by_id, recordedAt: row.recorded_at },
      { workspace: WORKSPACE_ID, entry: created.id, actor: OWNER_ID, delegatedWorkspace: null, delegatedId: null, recordedAt: state.updatedAt });
    }
  } });
});

it('allows exactly one racing compare-and-set writer and leaves its title in storage', async (t) => {
  const f = databaseFixture({ t });
  const database = await f.open();
  const repo = createSqlEntryRepo({ kernel: database.kernel });
  const entry = sampleEntry({ id: 'race' }, { version: 1 });
  await repo.save(entry);
  const attempts = ['First', 'Second'].map((title) => ({ ...entry, title, version: 2 }));
  const results = await Promise.allSettled(attempts.map((row) => repo.save(row, { expectedVersion: 1 })));
  const winners = results.flatMap((result, index) => result.status === 'fulfilled' ? [attempts[index]] : []);
  assert.equal(winners.length, 1);
  const failures = results.filter((result) => result.status === 'rejected');
  assert.equal(failures.length, 1);
  const failure = failures[0];
  assert.ok(failure);
  assert.ok(failure.reason instanceof VersionConflictError);
  assert.equal(failure.reason.message, "expected version 1 for entry 'race', found 2");
  assert.deepEqual(await repo.findById({ workspaceId: WORKSPACE_ID, id: entry.id }), winners[0]);
});

it('rolls back both an entry save and its revision when their transaction fails', async (t) => {
  const f = databaseFixture({ t });
  const database = await f.open();
  const repo = createSqlEntryRepo({ kernel: database.kernel });
  const entry = sampleEntry({ id: 'rollback' });
  const failure = new Error('The test cancelled the complete write');
  await assert.rejects(repo.transaction({ fn: async () => {
    await repo.save(entry);
    await repo.appendRevision({ entryId: entry.id, workspaceId: WORKSPACE_ID, op: 'create', stateJson: entry,
      actorId: OWNER_ID, delegatedByWorkspaceId: null, delegatedById: null, recordedAt: entry.updatedAt });
    throw failure;
  } }), (error) => error === failure);
  assert.equal(await repo.findById({ workspaceId: WORKSPACE_ID, id: entry.id }), null);
  inspectDatabase({ filePath: f.filePath, read(db) {
    assert.deepEqual(db.prepare('SELECT * FROM notes_entry_revisions').all(), []);
  } });
});
