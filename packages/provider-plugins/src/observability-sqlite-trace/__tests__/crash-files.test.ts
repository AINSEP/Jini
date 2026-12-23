import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SqliteTraceDatabase } from '../contract.js';
import { removeCrashFiles, writeCrashFile } from '../crash-files.js';
import { importCrashes } from '../crash-import.js';

// Real files throughout; only the moment of one rename is chosen by the test.
vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});

let directory: string;

beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'trace-crash-files-')); });
afterEach(() => { rmSync(directory, { recursive: true, force: true }); });

it('keeps a crash still being saved in a clear of older rows and in a full clear', () => {
  const report = vi.fn();
  writeFileSync(join(directory, 'saving.json.1.tmp'), '{}');
  writeFileSync(join(directory, 'abandoned.json.2.tmp'), '{}');
  const anHourAgo = new Date(Date.now() - 60 * 60_000);
  utimesSync(join(directory, 'abandoned.json.2.tmp'), anHourAgo, anHourAgo);

  removeCrashFiles(directory, Date.now(), report);
  expect(readdirSync(directory)).toEqual(['saving.json.1.tmp']);

  writeFileSync(join(directory, 'waiting.json'), '{}');
  removeCrashFiles(directory, undefined, report);
  expect(readdirSync(directory)).toEqual(['saving.json.1.tmp']);
  expect(report).not.toHaveBeenCalled();
});

it('saves a crash although a full clear runs between its write and its rename', () => {
  vi.mocked(renameSync).mockImplementationOnce((from, to) => {
    removeCrashFiles(directory, undefined, () => {});
    renameSync(from, to);
  });

  writeCrashFile({ directory, name: 'crash.json', text: 'saved' });

  expect(readdirSync(directory)).toEqual(['crash.json']);
  expect(readFileSync(join(directory, 'crash.json'), 'utf8')).toBe('saved');
});

it('tells about each crash once, on its first import, with the text its record kept', async () => {
  const imported = vi.fn();
  const rows = new Set<unknown>();
  const db = {
    query: async ({ sql, params }: { sql: string; params?: readonly unknown[] }) =>
      (sql.startsWith('SELECT 1 FROM crashes') && rows.has(params?.[3]) ? [{ 1: 1 }] : []),
    run: async ({ sql, params }: { sql: string; params?: readonly unknown[] }) => {
      if (sql.includes('crashes')) rows.add(params?.find(value => value === 'crash-1'));
      return 1;
    },
    exec: async () => {},
    transaction: async ({ work }: { work: () => Promise<void> }) => work(),
  } as unknown as SqliteTraceDatabase;
  const record = {
    version: 1, crashId: 'crash-1', at: 5, role: 'renderer', launchId: null, appVersion: '1.0.0', reason: 'oom', exitCode: 9,
    lastOperation: null, traceId: null, errorType: 'RangeError', errorCode: null, message: 'private', stack: 'private',
    locations: [], tags: { app: 'app', scenario: 'dev', commit: 'abc' },
  };
  for (const name of ['first.json', 'again.json']) {
    writeCrashFile({ directory, name, text: JSON.stringify(record) });
    await importCrashes({ db, directory, report: () => {}, imported });
  }
  expect(imported.mock.calls).toEqual([
    [{ at: 5, role: 'renderer', appVersion: '1.0.0', errorType: 'RangeError', errorCode: null, traceId: null,
      message: 'private', stack: 'private', groupId: expect.stringMatching(/^[0-9a-f]{32}$/) }],
  ]);
});
