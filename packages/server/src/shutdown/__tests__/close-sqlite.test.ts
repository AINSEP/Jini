import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { expect, it } from 'vitest';
import { closeWithinBound } from '../close-store-on-shutdown.js';

it.each(['sync', 'async'])('reports a %s final commit failure once and lets shutdown finish', async mode => {
  const dir = mkdtempSync(join(tmpdir(), 'close-commit-'));
  try {
    using db = new DatabaseSync(join(dir, 'store.sqlite'));
    db.exec('PRAGMA foreign_keys = ON; CREATE TABLE drafts(id INTEGER PRIMARY KEY); CREATE TABLE edits(draft INTEGER REFERENCES drafts(id) DEFERRABLE INITIALLY DEFERRED)');
    db.exec('BEGIN; INSERT INTO edits VALUES (1)');
    function finalCommit() {
      db.exec('COMMIT');
      return Promise.resolve();
    }
    const entries: unknown[] = [];
    const logger = createConsoleLogger({ prefix: '' }, { diagnostics: entry => { entries.push(entry); } });
    const close = mode === 'sync' ? finalCommit : async () => finalCommit();
    await expect(closeWithinBound({ label: 'draft store', close, logger })).resolves.toBeUndefined();
    expect(entries).toMatchObject([{ level: 'error', message: '[shutdown] closing draft store failed',
      error: { message: expect.stringMatching(/foreign key constraint failed/i), stack: expect.stringMatching(/finalCommit.*close-sqlite.test.ts:\d+/) } }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
