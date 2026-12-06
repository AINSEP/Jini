import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSubjectErasure, type ErasureParticipant, type ErasureRepo } from '../index.js';
import { createMemoryErasureRepo, createTestLane } from './memory-repo.js';

const locator = { requestId: 'request-oauth', subject: { scope: 'workspace-a', id: 'principal-a' } };
let directory: string;
let db: DatabaseSync;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'jini-erasure-'));
  db = new DatabaseSync(join(directory, 'owned.db'));
  db.exec(`
    CREATE TABLE connection (token TEXT NOT NULL);
    INSERT INTO connection VALUES ('retry-token');
    CREATE TABLE remote_revocation (key TEXT PRIMARY KEY);
    CREATE TABLE media (id TEXT PRIMARY KEY, owner TEXT, uploader TEXT, referenced INTEGER);
    INSERT INTO media VALUES
      ('owned', 'principal-a', 'other', 0),
      ('owned-referenced', 'principal-a', 'principal-a', 1),
      ('shared', 'other', 'principal-a', 1);
  `);
});

afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

function reopen(): void {
  db.close();
  db = new DatabaseSync(join(directory, 'owned.db'));
}

function rowCount(table: 'connection' | 'remote_revocation'): number {
  return Number(db.prepare(`SELECT count(*) AS count FROM ${table}`).get()?.count);
}

function fixture() {
  const repo = createMemoryErasureRepo();
  const withSubjectLane = createTestLane();
  const clock = { nowMs: () => 123 };
  const compose = (participant: ErasureParticipant, port: ErasureRepo = repo) =>
    createSubjectErasure({ participants: [participant], repo: port, withSubjectLane, clock });
  return { repo, compose };
}

class TestCheckpointAbort extends Error {}

it('holds the retry credential until revocation confirms and verifies the effect after a real DB reopen', async () => {
  const { repo, compose } = fixture();
  let providerConfirmed = false;
  const run: ErasureParticipant['run'] = async ({ idempotencyKey }) => {
    if (db.prepare('SELECT 1 FROM remote_revocation WHERE key = ?').get(idempotencyKey)) return 'completed';
    expect(db.prepare('SELECT token FROM connection').get()?.token).toBe('retry-token');
    if (!providerConfirmed) return 'pending';
    db.prepare('INSERT INTO remote_revocation VALUES (?)').run(idempotencyKey);
    db.exec('DELETE FROM connection');
    return 'completed';
  };
  const observed = vi.fn(run);
  const participant = { id: 'revoke', version: 1, run: observed };
  const original = compose(participant, {
    ...repo,
    checkpoint: async () => { throw new TestCheckpointAbort('Injected failure before the checkpoint commit'); },
  });
  const pending = await original.request(locator);
  expect(await original.resume(locator)).toEqual(pending);
  expect(rowCount('connection')).toBe(1);
  expect(rowCount('remote_revocation')).toBe(0);
  providerConfirmed = true;
  await expect(original.resume(locator)).rejects.toThrow(TestCheckpointAbort);
  expect(await original.status(locator)).toEqual(pending);
  expect(repo.isBlocked(locator.subject)).toBe(true);
  reopen();
  const resumed = await compose(participant).resume(locator);
  expect(resumed).toEqual({
    state: 'completed', receipt: { requestId: locator.requestId, completedAtMs: 123, completedStepIds: ['revoke'] },
  });
  expect(rowCount('connection')).toBe(0);
  expect(rowCount('remote_revocation')).toBe(1);
  expect(observed).toHaveBeenCalledTimes(3);
  const key = observed.mock.calls[0]?.[0].idempotencyKey;
  expect(key).toBe(JSON.stringify([locator.subject.scope, locator.requestId, 'revoke', 1]));
  expect(observed.mock.calls.map(([input]) => input.idempotencyKey)).toEqual([key, key, key]);
});

it('keeps shared media and withholds completion while a required owned asset is referenced', async () => {
  const { repo, compose } = fixture();
  const participant: ErasureParticipant = { id: 'media', version: 1, async run({ subject }) {
    db.prepare('DELETE FROM media WHERE owner = ? AND referenced = 0').run(subject.id);
    const retained = db.prepare('SELECT id FROM media WHERE owner = ?').get(subject.id);
    return retained ? 'pending' : 'completed';
  } };
  const coordinator = compose(participant);
  const pending = await coordinator.request(locator);
  expect(await coordinator.resume(locator)).toEqual(pending);
  expect(db.prepare('SELECT id FROM media ORDER BY id').all().map(row => row.id)).toEqual(['owned-referenced', 'shared']);
  expect(repo.isBlocked(locator.subject)).toBe(true);
  db.exec("UPDATE media SET referenced = 0 WHERE id = 'owned-referenced'");
  expect((await coordinator.resume(locator))?.state).toBe('completed');
  expect(db.prepare('SELECT id FROM media').all().map(row => row.id)).toEqual(['shared']);
});
