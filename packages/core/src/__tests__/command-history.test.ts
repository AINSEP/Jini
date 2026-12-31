import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, onTestFinished } from 'vitest';
import { commandHistorySizeBytes, createCommandHistoryRecorder, type CommandHistoryPort } from '../command-history.js';

const scope = 'document';
const step = (id: string, undo: string, redo: string) => ({ id, actor: 'person', label: id, undo, redo });

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'command-history-'));
  const path = join(directory, 'history.sqlite');
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }));
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  // A throwaway database: waiting for the disk on every commit made these tests time out on busy runners.
  db.exec('PRAGMA synchronous = OFF');
  db.exec("CREATE TABLE documents (id TEXT PRIMARY KEY, revision INTEGER, content TEXT, history TEXT); INSERT INTO documents VALUES ('document', 1, 'first', NULL)");
  return { db, path };
}

function sqlPort(db: DatabaseSync): CommandHistoryPort {
  return {
    async load({ scope }) {
      const row = db.prepare('SELECT revision, history FROM documents WHERE id = ?').get(scope);
      return row ? { checkpointId: String(row.revision), history: row.history === null ? null : JSON.parse(String(row.history)) } : null;
    },
    async save({ scope, checkpointId, expectedHistory, history, effect }) {
      const result = db.prepare(`
        UPDATE documents SET history = ?, content = coalesce(?, content), revision = revision + ?
        WHERE id = ? AND revision = ? AND history IS ?
      `).run(JSON.stringify(history), effect ? String(effect.value) : null, Number(Boolean(effect)),
        scope, Number(checkpointId), expectedHistory === null ? null : JSON.stringify(expectedHistory));
      return result.changes === 1;
    },
  };
}

it('round-trips directional snapshots across reopen and discards redo on a new edit', async () => {
  const { db, path } = fixture();
  const first = { scope, checkpointId: '1' };
  const edit = step('edit', 'before', 'first');
  const recorder = createCommandHistoryRecorder({ port: sqlPort(db) });
  expect(await recorder.record({ ...first, step: edit })).toEqual({ status: 'recorded' });
  const reopened = new DatabaseSync(path);
  onTestFinished(() => reopened.close());
  const history = createCommandHistoryRecorder({ port: sqlPort(reopened) });
  expect(await history.undo(first)).toEqual({ status: 'applied', step: edit });
  expect(db.prepare('SELECT content, revision FROM documents').get()).toEqual({ content: 'before', revision: 2 });
  expect(await history.record({ scope, checkpointId: '2', step: edit })).toEqual({ status: 'duplicate' });
  expect(await history.redo({ scope, checkpointId: '2' })).toEqual({ status: 'applied', step: edit });
  expect(db.prepare('SELECT content, revision FROM documents').get()).toEqual({ content: 'first', revision: 3 });
  await history.undo({ scope, checkpointId: '3' });
  const branch = step('branch', 'before', 'second');
  expect(await history.record({ scope, checkpointId: '4', step: branch })).toEqual({ status: 'recorded' });
  expect(await history.redo({ scope, checkpointId: '4' })).toEqual({ status: 'empty' });
});

it('joins a caller transaction and prevents a concurrent stale save', async () => {
  const { db } = fixture();
  const port = sqlPort(db);
  const checkpoint = { scope, checkpointId: '1' };
  const recorder = createCommandHistoryRecorder({ port });
  const edit = step('first', 'before', 'first');
  db.exec("BEGIN; UPDATE documents SET content = 'uncommitted', revision = 2");
  expect(await recorder.record({ scope, checkpointId: '2', step: edit })).toEqual({ status: 'recorded' });
  db.exec('ROLLBACK');
  expect(db.prepare('SELECT content, revision, history FROM documents').get()).toEqual({ content: 'first', revision: 1, history: null });
  expect(await Promise.all([
    recorder.record({ ...checkpoint, step: edit }),
    recorder.record({ ...checkpoint, step: step('other', 'first', 'other') }),
  ])).toEqual([{ status: 'recorded' }, { status: 'stale' }]);
  expect(await recorder.undo({ scope, checkpointId: '0' })).toEqual({ status: 'stale' });
  expect((await port.load({ scope }))?.history).toEqual({ past: [edit], future: [] });
});

it('caps entries and counts UTF-8 bytes while retaining the newest oversized entry', async () => {
  const { db } = fixture();
  const port = sqlPort(db);
  const checkpoint = { scope, checkpointId: '1' };
  const recorder = createCommandHistoryRecorder({ port }, { entryLimit: 2 });
  const first = step('a', '', 'a');
  const second = step('b', '', 'b');
  const third = step('c', '', 'c');
  for (const edit of [first, second, third]) await recorder.record({ ...checkpoint, step: edit });
  expect((await port.load({ scope }))?.history).toEqual({ past: [second, third], future: [] });

  const large = step('large', '', 'é'.repeat(100));
  const snapshot = { past: [large], future: [] };
  expect(commandHistorySizeBytes(snapshot)).toBe(Buffer.byteLength(JSON.stringify(snapshot)));
  expect(commandHistorySizeBytes(snapshot)).toBeGreaterThan(JSON.stringify(snapshot).length);
  const byteBound = createCommandHistoryRecorder({ port }, { byteLimit: 100 });
  await byteBound.record({ ...checkpoint, step: large });
  expect((await port.load({ scope }))?.history).toEqual(snapshot);
  const barrier = { id: 'barrier', actor: 'person', label: 'barrier', reason: 'unverified' } as const;
  await byteBound.record({ ...checkpoint, step: barrier });
  expect(await byteBound.undo(checkpoint)).toEqual({ status: 'blocked', reason: 'unverified' });
});

it('trims to the host budget using the persisted order and a cleared redo stack', async () => {
  const { db } = fixture();
  const port = sqlPort(db);
  const checkpoint = { scope, checkpointId: '1' };
  const recorder = createCommandHistoryRecorder({ port }, {
    byteLimit: 5,
    measureSize: ({ past, future }) => {
      expect(future).toEqual([]);
      return past.map(entry => entry.redo).join('|').length;
    },
  });
  const first = step('a', '', 'éé');
  const second = step('b', '', '😀');
  const third = step('c', '', '漢字');
  for (const edit of [first, second, third]) await recorder.record({ ...checkpoint, step: edit });
  expect((await port.load({ scope }))?.history).toEqual({ past: [second, third], future: [] });
});

it('appends synchronously to caller-owned history using the host size budget', () => {
  const recorder = createCommandHistoryRecorder({}, {
    byteLimit: 5,
    measureSize: ({ past, future }) => {
      expect(future).toEqual([]);
      return past.map(entry => entry.redo).join('|').length;
    },
  });
  const first = step('first', '', '123');
  const second = step('second', '', '45');
  const undone = step('undone', '', '67');
  const third = step('third', '', '89');
  const history = { past: [first, second], future: [undone] };
  expect(recorder.append({ history: null, step: first })).toEqual({ past: [first], future: [] });
  expect(recorder.append({ history, step: second })).toBe(history);
  expect(recorder.append({ history, step: undone })).toBe(history);
  expect(recorder.append({ history, step: third })).toEqual({ past: [second, third], future: [] });
  expect(history).toEqual({ past: [first, second], future: [undone] });
});

it('appends a repeated revision and clears redo when ID deduplication is disabled', async () => {
  const { db } = fixture();
  const port = sqlPort(db);
  const recorder = createCommandHistoryRecorder({ port }, { deduplicateById: false });
  const first = step('revision', 'before', 'first');
  const redo = step('redo', 'first', 'undone');
  const next = step('revision', 'first', 'next');
  const checkpoint = { scope, checkpointId: '1' };
  await recorder.record({ ...checkpoint, step: first });
  await recorder.record({ ...checkpoint, step: redo });
  await recorder.undo(checkpoint);
  const history = { past: [first], future: [redo] };
  const expected = { past: [first, next], future: [] };
  expect(recorder.append({ history, step: next })).toEqual(expected);
  expect(await recorder.record({ scope, checkpointId: '2', step: next })).toEqual({ status: 'recorded' });
  expect((await port.load({ scope }))?.history).toEqual(expected);
});
