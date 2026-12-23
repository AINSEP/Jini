import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { removeCrashFiles, writeCrashFile } from '../crash-files.js';

// Real files throughout; only the moment of one rename is chosen by the test.
vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});

let directory: string;

beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'trace-crash-files-')); });
afterEach(() => { rmSync(directory, { recursive: true, force: true }); });

it('a clear of older rows keeps a crash still being saved, and a full clear removes it', () => {
  const report = vi.fn();
  writeFileSync(join(directory, 'saving.json.1.tmp'), '{}');
  writeFileSync(join(directory, 'abandoned.json.2.tmp'), '{}');
  const anHourAgo = new Date(Date.now() - 60 * 60_000);
  utimesSync(join(directory, 'abandoned.json.2.tmp'), anHourAgo, anHourAgo);

  removeCrashFiles(directory, Date.now(), report);
  expect(readdirSync(directory)).toEqual(['saving.json.1.tmp']);

  removeCrashFiles(directory, undefined, report);
  expect(readdirSync(directory)).toEqual([]);
  expect(report).not.toHaveBeenCalled();
});

it('saves again when a clear removed the temporary file before its rename', () => {
  vi.mocked(renameSync).mockImplementationOnce((from, to) => {
    removeCrashFiles(directory, undefined, () => {});
    renameSync(from, to);
  });

  writeCrashFile({ directory, name: 'crash.json', text: 'saved' });

  expect(readdirSync(directory)).toEqual(['crash.json']);
  expect(readFileSync(join(directory, 'crash.json'), 'utf8')).toBe('saved');
});
