import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, realpathSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { deleteCodexSession } from '../defs/codex/delete-session.js';

const target = '12345678-0000-4000-8000-000000000001';
const other = '12345678-0000-4000-8000-000000000002';
const filename = (id: string) => `rollout-2026-01-01T00-00-00-${id}.jsonl`;

it('deletes exact session rollouts and index rows, with idempotent retries and link refusal', () => {
  const fixture = mkdtempSync(join(realpathSync(tmpdir()), 'session-store-'));
  try {
    const dir = join(fixture, 'store');
    const sessions = join(dir, 'sessions');
    const archived = join(dir, 'archived_sessions');
    const sqlite = join(dir, 'sqlite');
    for (const path of [sessions, archived, sqlite]) mkdirSync(path, { recursive: true });
    for (const path of [sessions, archived]) writeFileSync(join(path, filename(target)), '');
    const neighbor = join(sessions, filename(other));
    writeFileSync(neighbor, '');
    const db = new DatabaseSync(join(sqlite, 'state_5.sqlite'));
    try {
      db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT)');
      const insert = db.prepare('INSERT INTO threads VALUES (?, ?)');
      insert.run(target, join(dir, 'run-homes', 'alias', 'sessions', filename(target)));
      insert.run(other, neighbor);
      const outside = join(fixture, filename(target));
      writeFileSync(outside, '');
      const link = join(sessions, 'redirected');
      symlinkSync(fixture, link, 'junction');
      expect(() => deleteCodexSession({ dir, threadId: target })).toThrow(/symbolic links/);
      expect(existsSync(outside)).toBe(true);
      expect(db.prepare('SELECT id FROM threads WHERE id = ?').get(target)?.id).toBe(target);
      rmSync(link);
      expect(deleteCodexSession({ dir, threadId: target })).toEqual({ removedRollouts: 2, removedIndexRows: 1 });
      expect(deleteCodexSession({ dir, threadId: target })).toEqual({ removedRollouts: 0, removedIndexRows: 0 });
      expect(db.prepare('SELECT id FROM threads').all().map(row => row.id)).toEqual([other]);
      expect(existsSync(neighbor)).toBe(true);
      expect(existsSync(outside)).toBe(true);
    } finally {
      db.close();
    }
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
